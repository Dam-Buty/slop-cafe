/**
 * The client SDK, as it runs in the player's browser. Bundled by `./build.ts` into the minified
 * `/sdk.js` (see `./bundle.generated.ts`), which installs `window.Slop`.
 *
 * Golden rule: **the SDK never breaks the game.** Every public method catches its own errors;
 * network and storage failures are swallowed. Only developer mistakes (unknown event type, payload
 * too large) produce a `console.warn`.
 *
 * DOM access goes through the `win` parameter so tests can run it in a happy-dom `Window`. Timers,
 * `Date`, `JSON` and `crypto` are the globals (identical to `window`'s in a browser).
 * @module
 */

import type { MeResponse } from '../contracts/api.js';
import { BUILD_HASH_PATTERN, SLUG_PATTERN } from '../contracts/community.js';
import type { CreditEntry } from '../contracts/credits.js';
import {
  ANONYMOUS_PLAYER_PREFIX,
  isCoreEventType,
  isCustomEventType,
  type JsonObject,
  MAX_BATCH_BYTES,
  MAX_EVENTS_PER_BATCH,
  MAX_PAYLOAD_BYTES,
} from '../contracts/events.js';
import type { BarContext, SlopSaveHandlers } from './bar-contract.js';

export type { SlopSaveHandlers } from './bar-contract.js';

/** Options of {@link SlopSdk.init}. All optional: by default everything is read from the page URL. */
export interface SlopInitOptions {
  /** Slug of the slop. Default: read from `/play/:slug/b/:hash/`. */
  slop?: string;
  /** Build hash. Default: read from `/play/:slug/b/:hash/`. */
  build?: string;
  /** Origin of the slop-cafe backend. Default: the origin `/sdk.js` was loaded from. */
  endpoint?: string;
  /** Shows the meta bar above the game (`/sdk-bar.js`). Default: true. */
  bar?: boolean;
}

/** What {@link SlopSdk.player} returns. */
export interface SlopPlayer {
  /** Discord user id when connected, otherwise the anonymous id (`anon_…`). */
  id: string;
  /** Discord username, when connected. */
  name?: string;
  connected: boolean;
}

/** The `window.Slop` API. */
export interface SlopSdk {
  /**
   * Starts the SDK: reads slop and build from the URL, sends `session_start`, starts the heartbeat.
   * Resolves once the player's identity is known (never rejects). Calling it twice does nothing.
   */
  init(options?: SlopInitOptions): Promise<void>;
  /** Queues an event (core type or `x.…`). Sent in batches, and with `sendBeacon` when the page closes. */
  event(type: string, payload?: JsonObject): void;
  /** The current player. Anonymous until `init()` has resolved and if not logged in. */
  player(): SlopPlayer;
  /** The slop's credits, `[]` if unavailable. */
  credits(): Promise<CreditEntry[]>;
  /** Sends queued events now. Resolves when done (never rejects). */
  flush(): Promise<void>;
  /** Redirects to the Discord login, then back to this page; past anonymous events are kept. */
  login(): void;
  /**
   * Plugs the game's save into the meta bar (export, import, reset). Call it once, before or after
   * `init()`; a second call replaces the handlers.
   */
  registerSave(handlers: SlopSaveHandlers): void;
}

/** Construction options, set by the entry point. */
export interface CreateSlopOptions {
  /** `src` of the `<script>` that loaded the SDK, to find the backend's origin. */
  scriptSrc?: string | undefined;
}

/** `localStorage` key of the anonymous player id, shared by every slop of the origin. */
export const PLAYER_STORAGE_KEY = 'slop-cafe.player';
/** Delay between an event and the flush of its batch. */
export const FLUSH_DELAY_MS = 5_000;
/** A batch is flushed right away once the queue reaches this size. */
export const FLUSH_SIZE = 20;
/** Period of the `heartbeat` event, counted in visible time only. */
export const HEARTBEAT_MS = 30_000;
/** Events kept while the network is down; the oldest are dropped beyond. */
export const MAX_QUEUE = 1_000;
/** Maximum retry delay after a network or server error. */
export const MAX_RETRY_MS = 60_000;
/** Size of one `sendBeacon` body: browsers cap the in-flight beacon data at 64 KiB. */
export const BEACON_BYTES = 60 * 1024;
/** How long `init()` waits for `GET /api/me` before going on as anonymous. */
export const IDENTITY_TIMEOUT_MS = 3_000;
/** The meta bar's bundle, loaded by `init()`. */
export const BAR_PATH = '/sdk-bar.js';

const PLAY_PATH = /\/play\/([^/]+)\/b\/([^/]+)/;

/** Slop and build from a `/play/:slug/b/:hash/…` path, or null if the path does not match. */
export function parsePlayPath(pathname: string): { slop: string; build: string } | null {
  const match = PLAY_PATH.exec(pathname);
  const slop = match?.[1];
  const build = match?.[2];
  return slop && build && SLUG_PATTERN.test(slop) && BUILD_HASH_PATTERN.test(build)
    ? { slop, build }
    : null;
}

/** A queued event: everything but slop, build and player, stamped when sent. */
interface Queued {
  type: string;
  ts: number;
  /** The payload, serialised when queued (snapshot of the game's object). */
  json: string;
}

const warn = (message: string) => {
  try {
    console.warn(`[slop] ${message}`);
  } catch {}
};

const byteLength = (text: string) => new TextEncoder().encode(text).length;

function randomId(): string {
  const bytes = new Uint8Array(16);
  try {
    crypto.getRandomValues(bytes);
  } catch {
    for (let i = 0; i < 16; i++) bytes[i] = Math.random() * 256;
  }
  return (
    ANONYMOUS_PLAYER_PREFIX + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  );
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Creates the SDK for a window. The entry point calls it once and stores it as `window.Slop`. */
export function createSlop(win: Window, options: CreateSlopOptions = {}): SlopSdk {
  const { document: doc, navigator: nav, location: loc } = win;

  let origin = loc.origin;
  try {
    if (options.scriptSrc) origin = new URL(options.scriptSrc, loc.href).origin;
  } catch {}

  // Anonymous id, stable across slops; in memory only when storage is unavailable.
  let anonId = '';
  try {
    anonId = win.localStorage.getItem(PLAYER_STORAGE_KEY) ?? '';
  } catch {}
  if (!anonId.startsWith(ANONYMOUS_PLAYER_PREFIX)) {
    anonId = randomId();
    try {
      win.localStorage.setItem(PLAYER_STORAGE_KEY, anonId);
    } catch {}
  }

  let me: MeResponse['player'] = null;
  let started = false;
  /** Set by `init()`: where and as what to send. Null: queue only (before init, or disabled). */
  let target: { slop: string; build: string } | null = null;
  let identity: Promise<void> = Promise.resolve();
  let queue: Queued[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retryMs = 0;
  let sending: Promise<void> | null = null;
  let saves: SlopSaveHandlers | null = null;
  let onSaves = () => {};

  // Visible play time not yet reported by a heartbeat.
  let playedMs = 0;
  let visibleSince: number | null = null;

  const url = (path: string) => origin + path;
  const eventsUrl = () => url('/api/events');

  const push = (item: Queued) => {
    queue.push(item);
    if (queue.length > MAX_QUEUE) queue.splice(0, queue.length - MAX_QUEUE);
  };

  /** One serialised event, stamped with the current slop, build and player. */
  const serialize = (item: Queued) => {
    const head = JSON.stringify({
      slop: target?.slop,
      build: target?.build,
      player: me?.id ?? anonId,
      type: item.type,
      ts: item.ts,
    });
    return `${head.slice(0, -1)},"payload":${item.json}}`;
  };

  /** Splits events into request bodies of at most `maxBytes` and `MAX_EVENTS_PER_BATCH` events. */
  const batches = (items: Queued[], maxBytes: number) => {
    const bodies: { body: string; items: Queued[] }[] = [];
    let parts: string[] = [];
    let group: Queued[] = [];
    let bytes = 0;
    const close = () => {
      if (group.length) bodies.push({ body: `{"events":[${parts.join(',')}]}`, items: group });
      parts = [];
      group = [];
      bytes = 0;
    };
    for (const item of items) {
      const part = serialize(item);
      const size = byteLength(part) + 1;
      if (group.length >= MAX_EVENTS_PER_BATCH || (group.length && bytes + size + 12 > maxBytes)) {
        close();
      }
      parts.push(part);
      group.push(item);
      bytes += size;
    }
    close();
    return bodies;
  };

  const schedule = (ms: number) => {
    if (timer !== undefined || !target || !queue.length) return;
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, ms);
  };

  /** Sends one body. True when done (sent, or refused for good); false to retry later. */
  const send = async (body: string) => {
    try {
      // `text/plain` keeps the request "simple" (no CORS preflight); the server ignores the type.
      const res = await win.fetch(eventsUrl(), {
        method: 'POST',
        body,
        headers: { 'content-type': 'text/plain;charset=UTF-8' },
        keepalive: byteLength(body) < BEACON_BYTES,
      });
      return res.status < 500;
    } catch {
      return false;
    }
  };

  const doFlush = async () => {
    await identity;
    if (!target) return;
    while (queue.length) {
      const items = queue;
      queue = [];
      let failed: Queued[] = [];
      for (const batch of batches(items, MAX_BATCH_BYTES)) {
        if (failed.length || !(await send(batch.body))) failed = failed.concat(batch.items);
      }
      if (failed.length) {
        queue = failed.concat(queue);
        if (queue.length > MAX_QUEUE) queue.splice(0, queue.length - MAX_QUEUE);
        retryMs = Math.min(Math.max(retryMs * 2, FLUSH_DELAY_MS), MAX_RETRY_MS);
        schedule(retryMs);
        return;
      }
      retryMs = 0;
    }
  };

  function flush(): Promise<void> {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    sending ??= doFlush()
      .catch(() => {})
      .finally(() => {
        sending = null;
      });
    return sending;
  }

  /** Last chance before the page goes away: everything queued leaves with `sendBeacon`. */
  const flushOnExit = () => {
    if (!target || !queue.length) return;
    const items = queue;
    queue = [];
    for (const { body } of batches(items, BEACON_BYTES)) {
      let sent = false;
      try {
        sent = nav.sendBeacon(eventsUrl(), body);
      } catch {}
      if (!sent) {
        try {
          win
            .fetch(eventsUrl(), {
              method: 'POST',
              body,
              headers: { 'content-type': 'text/plain;charset=UTF-8' },
              keepalive: true,
            })
            .catch(() => {});
        } catch {}
      }
    }
  };

  /** Queues an already validated event, `json` being its serialised payload. */
  const enqueue = (type: string, json: string) => {
    push({ type, ts: Date.now(), json });
    if (queue.length >= FLUSH_SIZE) void flush();
    else schedule(FLUSH_DELAY_MS);
  };

  /** Queues a `heartbeat` with the visible time played since the previous one, in whole seconds. */
  const heartbeat = () => {
    const now = Date.now();
    if (visibleSince !== null) {
      playedMs += now - visibleSince;
      visibleSince = now;
    }
    const played = Math.floor(playedMs / 1000);
    if (played > 0) {
      playedMs -= played * 1000;
      enqueue('heartbeat', `{"played_s":${played}}`);
    }
  };

  const onHide = () => {
    try {
      heartbeat();
      visibleSince = null;
      flushOnExit();
    } catch {}
  };

  const onVisibility = () => {
    try {
      if (doc.visibilityState === 'hidden') onHide();
      else visibleSince ??= Date.now();
    } catch {}
  };

  const loadIdentity = async () => {
    try {
      const res = await Promise.race([win.fetch(url('/api/me')), delay(IDENTITY_TIMEOUT_MS)]);
      if (!res?.ok) return;
      const body = (await res.json()) as MeResponse;
      if (body?.connected && typeof body.player?.id === 'string') me = body.player;
    } catch {}
  };

  const getJson = async (path: string): Promise<{ credits?: unknown } | null> => {
    try {
      const res = await win.fetch(url(path));
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  };

  /** Loads `/sdk-bar.js`, then mounts the bar. A failure only means no bar. */
  const loadBar = (context: BarContext) => {
    const script = doc.createElement('script');
    script.src = url(BAR_PATH);
    script.async = true;
    script.onload = () => {
      try {
        win.SlopBar?.mount(win, context);
      } catch {}
    };
    (doc.head ?? doc.documentElement).append(script);
  };

  const sdk: SlopSdk = {
    init(initOptions = {}) {
      try {
        if (started) return identity;
        started = true;
        if (initOptions.endpoint) origin = new URL(initOptions.endpoint).origin;
        const fromUrl = parsePlayPath(loc.pathname);
        const slop = initOptions.slop ?? fromUrl?.slop;
        const build = initOptions.build ?? fromUrl?.build;
        if (!slop || !build) {
          warn('slop and build not found in the URL (/play/:slug/b/:hash/): events are not sent');
          queue = [];
          return identity;
        }
        target = { slop, build };
        identity = loadIdentity();
        enqueue('session_start', '{}');
        void flush();
        if (doc.visibilityState !== 'hidden') visibleSince = Date.now();
        setInterval(() => {
          try {
            heartbeat();
          } catch {}
        }, HEARTBEAT_MS);
        doc.addEventListener('visibilitychange', onVisibility);
        win.addEventListener('pagehide', onHide);
        if (initOptions.bar !== false) {
          loadBar({
            slop,
            build,
            origin,
            anonId,
            sdk,
            saves: () => saves,
            onSavesChange: (listener) => {
              onSaves = listener;
            },
          });
        }
        return identity;
      } catch {
        return identity;
      }
    },

    event(type, payload = {}) {
      try {
        if (started && !target) return;
        if (!isCoreEventType(type) && !isCustomEventType(type)) {
          warn(`unknown event type "${type}": use a core type or "x.<name>"`);
          return;
        }
        const json = JSON.stringify(payload);
        if (!json.startsWith('{')) {
          warn(`payload of "${type}" must be an object`);
          return;
        }
        if (byteLength(json) > MAX_PAYLOAD_BYTES) {
          warn(`payload of "${type}" is larger than ${MAX_PAYLOAD_BYTES} bytes: event dropped`);
          return;
        }
        enqueue(type, json);
      } catch {}
    },

    player() {
      return me ? { id: me.id, name: me.name, connected: true } : { id: anonId, connected: false };
    },

    async credits() {
      if (!target) return [];
      const { slop, build } = target;
      for (const path of [`/play/${slop}/b/${build}/slop.json`, `/api/slops/${slop}/credits`]) {
        const body = await getJson(path);
        if (Array.isArray(body?.credits)) return body.credits as CreditEntry[];
      }
      return [];
    },

    flush,

    login() {
      try {
        const back = loc.pathname + loc.search + loc.hash;
        loc.assign(url(`/auth/discord?return_to=${encodeURIComponent(back)}&anon_id=${anonId}`));
      } catch {}
    },

    registerSave(handlers) {
      try {
        saves = handlers;
        onSaves();
      } catch {}
    },
  };
  return sdk;
}
