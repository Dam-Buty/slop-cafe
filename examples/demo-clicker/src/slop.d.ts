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

interface SlopSdk {
  /** Reads slop and build from `/play/:slug/b/:hash/`, sends `session_start`, starts the heartbeat. */
  init(options?: { slop?: string; build?: string; endpoint?: string }): Promise<void>;
  /** Queues an event: a core type (`milestone`, `score`, `game_completed`…) or a custom `x.…` one. */
  event(type: string, payload?: Record<string, unknown>): void;
  player(): SlopPlayer;
  /** The slop's credits, `[]` while they are being computed. */
  credits(): Promise<SlopCredit[]>;
  /** Sends queued events now. */
  flush(): Promise<void>;
  /** Redirects to the Discord login, then back here. */
  login(): void;
}

interface Window {
  Slop?: SlopSdk;
}
