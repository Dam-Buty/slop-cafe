/**
 * Types of the slop-cafe SDK, loaded by `index.html` from `/sdk.js` (served by the backend).
 * `window.Slop` is undefined if the script could not be loaded: always use `window.Slop?.…`.
 */

interface SlopPlayer {
  /** Discord user id when connected, otherwise an anonymous id (`anon_…`). */
  id: string;
  /** Discord name, when connected. */
  name?: string;
  connected: boolean;
}

interface SlopCredit {
  name: string;
  kind: 'human' | 'agent';
  job_title: string;
  blurb: string;
  commits: number;
}

/** The game's save, for the meta bar's buttons. */
interface SlopSaveHandlers {
  /** The save as text (JSON with a version number). */
  export(): string | Promise<string>;
  /** Loads an exported save, converting old versions; throws with a readable message if it can't. */
  import(text: string): void | Promise<void>;
  /** Starts over from scratch (the bar asks the player to confirm first). */
  reset(): void | Promise<void>;
}

interface SlopSdk {
  /**
   * Reads slop and build from `/play/:slug/b/:hash/`, sends `session_start`, starts the heartbeat,
   * and shows the meta bar above the game (`bar: false` to do without).
   */
  init(options?: {
    slop?: string;
    build?: string;
    endpoint?: string;
    bar?: boolean;
  }): Promise<void>;
  /** Queues an event: a core type (`milestone`, `score`, `game_completed`…) or a custom `x.…` one. */
  event(type: string, payload?: Record<string, unknown>): void;
  player(): SlopPlayer;
  /** The slop's credits, `[]` while they are being computed. */
  credits(): Promise<SlopCredit[]>;
  /** Sends queued events now. */
  flush(): Promise<void>;
  /** Redirects to the Discord login, then back here. */
  login(): void;
  /** Plugs the game's save into the meta bar (export, import, reset). */
  registerSave(handlers: SlopSaveHandlers): void;
}

interface Window {
  Slop?: SlopSdk;
}
