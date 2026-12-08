import { Window as HappyWindow } from 'happy-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreditEntry } from '../contracts/credits.js';
import { MAX_EVENTS_PER_BATCH, type SlopEvent } from '../contracts/events.js';
import {
  createSlop,
  FLUSH_DELAY_MS,
  FLUSH_SIZE,
  HEARTBEAT_MS,
  MAX_QUEUE,
  PLAYER_STORAGE_KEY,
  parsePlayPath,
} from './client.js';

const ORIGIN = 'https://slop-cafe.test';
const SLUG = 'put-out-the-sun';
const BUILD = 'abc1234';
const PLAY_URL = `${ORIGIN}/play/${SLUG}/b/${BUILD}/index.html`;
const NOW = 1_765_000_000_000;

type Sent = Pick<SlopEvent, 'slop' | 'build' | 'player' | 'type' | 'ts' | 'payload'>;

const CREDITS: CreditEntry[] = [
  { name: 'Dam', kind: 'human', job_title: 'Lead Spit Physicist', blurb: 'Crache.', commits: 3 },
];

interface SetupOptions {
  url?: string;
  /** `throws`: every `localStorage` access throws, as in some private modes or sandboxed iframes. */
  storage?: 'ok' | 'throws';
  /** Answer of `GET /api/me`, or a status code. */
  me?: { id: string; name: string } | number;
  /** Answer of `POST /api/events`: a status, or `offline` to reject like a network failure. */
  events?: () => number | 'offline';
  /** Extra routes: path → JSON body or status. */
  routes?: Record<string, unknown>;
  /** `false`: `sendBeacon` refuses the data (quota), so the SDK falls back to `fetch`. */
  beacon?: boolean;
  scriptSrc?: string;
}

const windows: HappyWindow[] = [];

function setup(options: SetupOptions = {}) {
  const happy = new HappyWindow({ url: options.url ?? PLAY_URL });
  windows.push(happy);
  const win = happy as unknown as Window;
  if (options.storage === 'throws') {
    Object.defineProperty(win, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('SecurityError: storage disabled');
      },
    });
  }

  /** Batches received by `POST /api/events`, by fetch or beacon. */
  const batches: { via: 'fetch' | 'beacon'; events: Sent[]; keepalive?: boolean }[] = [];
  const calls: string[] = [];

  const fetch = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    calls.push(`${init.method ?? 'GET'} ${url.pathname}`);
    if (url.pathname === '/api/events') {
      const outcome = options.events?.() ?? 200;
      if (outcome === 'offline') throw new TypeError('Failed to fetch');
      if (outcome < 300) {
        const { events } = JSON.parse(String(init.body)) as { events: Sent[] };
        batches.push({ via: 'fetch', events, keepalive: init.keepalive });
      }
      return Response.json({ accepted: 0, rejected: [] }, { status: outcome });
    }
    if (url.pathname === '/api/me') {
      const me = options.me;
      if (typeof me === 'number') return new Response('', { status: me });
      return Response.json(
        me ? { connected: true, player: { ...me, avatar_url: null } } : { connected: false },
      );
    }
    const route = options.routes?.[url.pathname];
    if (route === undefined)
      return Response.json({ error: { code: 'not_found' } }, { status: 404 });
    if (typeof route === 'number') return new Response('', { status: route });
    return Response.json(route);
  });
  win.fetch = fetch as unknown as typeof win.fetch;

  const sendBeacon = vi.fn((url: string, body: string) => {
    calls.push(`BEACON ${new URL(url).pathname}`);
    if (options.beacon === false) return false;
    batches.push({ via: 'beacon', events: (JSON.parse(body) as { events: Sent[] }).events });
    return true;
  });
  win.navigator.sendBeacon = sendBeacon as unknown as typeof win.navigator.sendBeacon;

  let visibility: DocumentVisibilityState = 'visible';
  Object.defineProperty(win.document, 'visibilityState', {
    configurable: true,
    get: () => visibility,
  });
  const setVisibility = (state: DocumentVisibilityState) => {
    visibility = state;
    win.document.dispatchEvent(new happy.Event('visibilitychange') as unknown as Event);
  };
  const pagehide = () => win.dispatchEvent(new happy.Event('pagehide') as unknown as Event);

  const slop = createSlop(win, { scriptSrc: options.scriptSrc });
  const sent = () => batches.flatMap((b) => b.events);
  const types = () => sent().map((e) => e.type);
  return { win, slop, fetch, sendBeacon, batches, calls, sent, types, setVisibility, pagehide };
}

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(windows.splice(0).map((w) => w.happyDOM.close()));
});

describe('parsePlayPath', () => {
  it('reads slop and build from a build URL, at any depth', () => {
    expect(parsePlayPath(`/play/${SLUG}/b/${BUILD}/`)).toEqual({ slop: SLUG, build: BUILD });
    expect(parsePlayPath(`/play/${SLUG}/b/${BUILD}`)).toEqual({ slop: SLUG, build: BUILD });
    expect(parsePlayPath(`/play/${SLUG}/b/${BUILD}/levels/2/index.html`)).toEqual({
      slop: SLUG,
      build: BUILD,
    });
  });

  it('rejects other paths and malformed slugs or hashes', () => {
    expect(parsePlayPath('/')).toBeNull();
    expect(parsePlayPath(`/play/${SLUG}`)).toBeNull();
    expect(parsePlayPath(`/play/${SLUG}/b/`)).toBeNull();
    expect(parsePlayPath(`/play/${SLUG}/b/NOTHEX!`)).toBeNull();
    expect(parsePlayPath(`/play/Bad_Slug/b/${BUILD}/`)).toBeNull();
  });
});

describe('Slop.init', () => {
  it('sends session_start with slop and build from the URL, as the anonymous player', async () => {
    const t = setup();
    await t.slop.init();
    await vi.advanceTimersByTimeAsync(0);

    expect(t.calls).toEqual(['GET /api/me', 'POST /api/events']);
    const [event] = t.sent();
    expect(event).toEqual({
      slop: SLUG,
      build: BUILD,
      player: t.slop.player().id,
      type: 'session_start',
      ts: NOW,
      payload: {},
    });
    expect(event?.player).toMatch(/^anon_[0-9a-f]{32}$/);
  });

  it('runs only once', async () => {
    const t = setup();
    await t.slop.init();
    await t.slop.init();
    await vi.advanceTimersByTimeAsync(FLUSH_DELAY_MS);
    expect(t.types()).toEqual(['session_start']);
  });

  it('accepts slop, build and endpoint as options, e.g. for local development', async () => {
    const t = setup({ url: 'http://localhost:5173/index.html' });
    await t.slop.init({ slop: SLUG, build: 'def5678', endpoint: `${ORIGIN}/ignored/path` });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.fetch.mock.calls.map(([url]) => String(url))).toEqual([
      `${ORIGIN}/api/me`,
      `${ORIGIN}/api/events`,
    ]);
    expect(t.sent()[0]).toMatchObject({ slop: SLUG, build: 'def5678' });
  });

  it('talks to the origin the script was loaded from', async () => {
    const t = setup({ scriptSrc: 'https://other.test/sdk.js' });
    await t.slop.init();
    expect(String(t.fetch.mock.calls[0]?.[0])).toBe('https://other.test/api/me');
  });

  it('outside a build URL, warns once and sends nothing', async () => {
    const t = setup({ url: `${ORIGIN}/somewhere/else` });
    t.slop.event('milestone', { name: 'early' });
    await t.slop.init();
    t.slop.event('milestone', { name: 'late' });
    await t.slop.flush();
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 2);
    t.pagehide();

    expect(t.calls).toEqual([]);
    expect(warn).toHaveBeenCalledOnce();
    expect(await t.slop.credits()).toEqual([]);
  });
});

describe('Slop.player', () => {
  it('keeps a stable anonymous id in localStorage, shared by every slop of the origin', async () => {
    const first = setup();
    const id = first.slop.player().id;
    expect(first.slop.player()).toEqual({ id, connected: false });
    expect(first.win.localStorage.getItem(PLAYER_STORAGE_KEY)).toBe(id);

    const second = setup({ url: `${ORIGIN}/play/another-slop/b/fff0000/` });
    second.win.localStorage.setItem(PLAYER_STORAGE_KEY, id);
    const again = createSlop(second.win);
    expect(again.player().id).toBe(id);
  });

  it('replaces a corrupted stored id', () => {
    const t = setup();
    t.win.localStorage.setItem(PLAYER_STORAGE_KEY, 'not-an-anon-id');
    const slop = createSlop(t.win);
    expect(slop.player().id).toMatch(/^anon_/);
    expect(t.win.localStorage.getItem(PLAYER_STORAGE_KEY)).toBe(slop.player().id);
  });

  it('is the Discord member once /api/me says the visitor is connected', async () => {
    const t = setup({ me: { id: '80351110224678912', name: 'dam' } });
    expect(t.slop.player().connected).toBe(false);
    await t.slop.init();
    expect(t.slop.player()).toEqual({ id: '80351110224678912', name: 'dam', connected: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.sent()[0]?.player).toBe('80351110224678912');
  });

  it('stays anonymous when /api/me fails or hangs', async () => {
    const failing = setup({ me: 500 });
    await failing.slop.init();
    expect(failing.slop.player().connected).toBe(false);

    const hanging = setup();
    hanging.fetch.mockImplementationOnce(() => new Promise(() => {}));
    const init = hanging.slop.init();
    await vi.advanceTimersByTimeAsync(3_000);
    await init;
    expect(hanging.slop.player().connected).toBe(false);
    expect(hanging.types()).toEqual(['session_start']);
  });
});

describe('Slop.event', () => {
  it('queues events and sends them in one batch after a short delay', async () => {
    const t = setup();
    await t.slop.init();
    await vi.advanceTimersByTimeAsync(0);
    t.slop.event('milestone', { name: 'palier-12' });
    t.slop.event('x.sun_extinguished', { liters: 3.2e9 });
    t.slop.event('score', { name: 'combo', value: 4 });

    await vi.advanceTimersByTimeAsync(FLUSH_DELAY_MS - 1);
    expect(t.batches).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.batches).toHaveLength(2);
    expect(t.batches[1]?.events.map((e) => [e.type, e.payload])).toEqual([
      ['milestone', { name: 'palier-12' }],
      ['x.sun_extinguished', { liters: 3.2e9 }],
      ['score', { name: 'combo', value: 4 }],
    ]);
  });

  it('flushes right away when the queue is full, in batches the API accepts', async () => {
    const t = setup();
    await t.slop.init();
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < FLUSH_SIZE; i++) t.slop.event('x.click', { i });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.batches).toHaveLength(2);

    t.fetch.mockClear();
    for (let i = 0; i < 2 * MAX_EVENTS_PER_BATCH + 50; i++) t.slop.event('x.click', { i });
    await t.slop.flush();
    const sizes = t.batches.slice(2).map((b) => b.events.length);
    expect(sizes.every((n) => n <= MAX_EVENTS_PER_BATCH)).toBe(true);
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(2 * MAX_EVENTS_PER_BATCH + 50);
  });

  it('keeps events sent before init() and sends them once started', async () => {
    const t = setup();
    t.slop.event('milestone', { name: 'loaded' });
    expect(t.calls).toEqual([]);
    await t.slop.init();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.types()).toEqual(['milestone', 'session_start']);
  });

  it('snapshots the payload when queued', async () => {
    const t = setup();
    await t.slop.init();
    const payload = { liters: 1 };
    t.slop.event('x.pour', payload);
    payload.liters = 999;
    await t.slop.flush();
    expect(t.sent().find((e) => e.type === 'x.pour')?.payload).toEqual({ liters: 1 });
  });

  it('drops invalid events with a warning, without throwing', async () => {
    const t = setup();
    await t.slop.init();
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;

    expect(() => {
      t.slop.event('sun_extinguished', {});
      t.slop.event('x.big', { blob: 'x'.repeat(5000) });
      t.slop.event('x.list', [1, 2] as never);
      t.slop.event('x.cyclic', cyclic as never);
      t.slop.event(42 as never);
    }).not.toThrow();
    await t.slop.flush();

    expect(t.types()).toEqual(['session_start']);
    expect(warn).toHaveBeenCalledTimes(4);
  });
});

describe('heartbeat', () => {
  it('reports visible play time only, since the previous heartbeat', async () => {
    const t = setup();
    await t.slop.init();
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS + FLUSH_DELAY_MS);
    expect(
      t
        .sent()
        .filter((e) => e.type === 'heartbeat')
        .map((e) => e.payload),
    ).toEqual([{ played_s: 30 }]);

    // 10 s after the first heartbeat, hidden: the partial heartbeat leaves with the beacon.
    await vi.advanceTimersByTimeAsync(10_000 - FLUSH_DELAY_MS);
    t.setVisibility('hidden');
    expect(t.batches.at(-1)).toMatchObject({ via: 'beacon' });
    expect(t.batches.at(-1)?.events.map((e) => e.payload)).toEqual([{ played_s: 10 }]);

    // Hidden time does not count.
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 4);
    t.setVisibility('visible');
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 2);
    const played = t
      .sent()
      .filter((e) => e.type === 'heartbeat')
      .reduce((sum, e) => sum + (e.payload as { played_s: number }).played_s, 0);
    // 30 s, then 10 s before hiding, then 20 + 30 s on the interval's 30 s ticks after showing again.
    expect(played).toBe(30 + 10 + 20 + 30);
  });
});

describe('closing the page', () => {
  it('sends the queue with sendBeacon on pagehide', async () => {
    const t = setup();
    await t.slop.init();
    await vi.advanceTimersByTimeAsync(0);
    t.slop.event('game_completed', { duration_s: 600 });
    await vi.advanceTimersByTimeAsync(2_000);
    t.pagehide();

    expect(t.sendBeacon).toHaveBeenCalledOnce();
    expect(t.sendBeacon.mock.calls[0]?.[0]).toBe(`${ORIGIN}/api/events`);
    expect(t.batches.at(-1)?.events.map((e) => [e.type, e.payload])).toEqual([
      ['game_completed', { duration_s: 600 }],
      ['heartbeat', { played_s: 2 }],
    ]);

    // Nothing left: the scheduled flush has nothing to send.
    await vi.advanceTimersByTimeAsync(FLUSH_DELAY_MS);
    expect(t.batches).toHaveLength(2);
  });

  it('falls back to fetch with keepalive when sendBeacon refuses', async () => {
    const t = setup({ beacon: false });
    await t.slop.init();
    await vi.advanceTimersByTimeAsync(0);
    t.slop.event('milestone', { name: 'last' });
    t.pagehide();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.batches.at(-1)).toMatchObject({ via: 'fetch', keepalive: true });
    expect(t.batches.at(-1)?.events[0]?.payload).toEqual({ name: 'last' });
  });

  it('splits large queues into beacons under the browser limit', async () => {
    const t = setup();
    await t.slop.init();
    await vi.advanceTimersByTimeAsync(0);
    // Pushed synchronously: the flush triggered on the way has not taken them yet at pagehide.
    for (let i = 0; i < 60; i++) t.slop.event('x.blob', { data: 'y'.repeat(3000) });
    t.pagehide();
    const bodies = t.sendBeacon.mock.calls.map(([, body]) => body.length);
    expect(bodies.length).toBeGreaterThan(1);
    expect(Math.max(...bodies)).toBeLessThanOrEqual(60 * 1024);
    expect(t.sent().filter((e) => e.type === 'x.blob')).toHaveLength(60);
  });
});

describe('without network', () => {
  it('never throws, keeps the events and sends them when the network is back', async () => {
    let online = false;
    const t = setup({ events: () => (online ? 200 : 'offline') });
    t.fetch.mockImplementationOnce(async () => {
      throw new TypeError('Failed to fetch');
    }); // /api/me
    await expect(t.slop.init()).resolves.toBeUndefined();
    t.slop.event('milestone', { name: 'offline' });
    await expect(t.slop.flush()).resolves.toBeUndefined();
    expect(t.batches).toHaveLength(0);

    // Two failed flushes so far: the retry comes after a backoff of 2 × 5 s.
    online = true;
    await vi.advanceTimersByTimeAsync(2 * FLUSH_DELAY_MS - 1);
    expect(t.batches).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.types()).toEqual(['session_start', 'milestone']);
    expect(await t.slop.credits()).toEqual([]);
  });

  it('keeps at most MAX_QUEUE events, dropping the oldest', async () => {
    let online = false;
    const t = setup({ events: () => (online ? 200 : 'offline') });
    await t.slop.init();
    for (let i = 0; i < MAX_QUEUE + 10; i++) t.slop.event('x.tick', { i });
    await t.slop.flush();
    online = true;
    await t.slop.flush();
    const sent = t.sent();
    expect(sent).toHaveLength(MAX_QUEUE);
    expect(sent.at(-1)?.payload).toEqual({ i: MAX_QUEUE + 9 });
  });

  it('drops a batch the server refuses (4xx) instead of retrying forever', async () => {
    const t = setup({ events: () => 400 });
    await t.slop.init();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const withSessionStart = t.fetch.mock.calls.filter(([, init]) =>
      String(init?.body).includes('"session_start"'),
    );
    expect(withSessionStart).toHaveLength(1);
  });
});

describe('without localStorage', () => {
  it('plays with an in-memory anonymous id', async () => {
    const t = setup({ storage: 'throws' });
    const { id } = t.slop.player();
    expect(id).toMatch(/^anon_/);
    await t.slop.init();
    t.slop.event('milestone', { name: 'ok' });
    await t.slop.flush();
    expect(t.sent().map((e) => e.player)).toEqual([id, id]);
  });
});

describe('Slop.credits', () => {
  it('reads the credits from the served slop.json', async () => {
    const t = setup({ routes: { [`/play/${SLUG}/b/${BUILD}/slop.json`]: { credits: CREDITS } } });
    await t.slop.init();
    expect(await t.slop.credits()).toEqual(CREDITS);
  });

  it('falls back to /api/slops/:slug/credits', async () => {
    const t = setup({
      routes: {
        [`/play/${SLUG}/b/${BUILD}/slop.json`]: { slop: SLUG },
        [`/api/slops/${SLUG}/credits`]: { slop: SLUG, credits: CREDITS },
      },
    });
    await t.slop.init();
    expect(await t.slop.credits()).toEqual(CREDITS);
  });

  it('resolves to [] when nothing answers', async () => {
    const t = setup();
    await t.slop.init();
    expect(await t.slop.credits()).toEqual([]);
  });
});

describe('Slop.login', () => {
  it('goes to the Discord login with the way back and the anonymous id', () => {
    const t = setup({ url: `${PLAY_URL}?level=2#end` });
    const assign = vi.spyOn(t.win.location, 'assign').mockImplementation(() => {});
    t.slop.login();
    const target = new URL(String(assign.mock.calls[0]?.[0]));
    expect(target.origin + target.pathname).toBe(`${ORIGIN}/auth/discord`);
    expect(target.searchParams.get('return_to')).toBe(
      `/play/${SLUG}/b/${BUILD}/index.html?level=2#end`,
    );
    expect(target.searchParams.get('anon_id')).toBe(t.slop.player().id);
  });
});
