/**
 * Internal event bus: how modules react to each other without importing each other.
 * Not to be confused with game events (`./events.ts`).
 *
 * Owned by L0, frozen after merge. Implemented in `src/bus.ts`.
 * @module
 */

import type { Build, Slop, SlopChannel } from './community.js';
import type { CommitRecord } from './credits.js';

/** Every internal event and its payload. */
export interface BusEvents {
  /**
   * A slop was created (by `/slop new`), with its Discord channels.
   * Emitted by: discord (L5). Listened by: discord (goals announcement).
   */
  'slop.created': { slop: Slop; channels: SlopChannel[] };

  /**
   * A slop was archived (by `/slop archive`).
   * Emitted by: discord (L5).
   */
  'slop.archived': { slop: Slop };

  /**
   * A build was deployed and is now the current build of its slop.
   * Emitted by: hosting (L3), after the build is extracted and recorded.
   * Listened by: discord (L5, announcement in `playable-build`), credits (L4, credits computation).
   */
  'build.deployed': {
    /** The slop, with `current_build_hash` already pointing at the new build. */
    slop: Slop;
    build: Build;
    /** Commits sent by the CI in `commits.json`, unfiltered. Empty if none were sent. */
    commits: CommitRecord[];
    /** Absolute URL of the build: `${PUBLIC_URL}/play/:slug/b/:hash/`. */
    play_url: string;
  };
}

/** Name of an internal event. */
export type BusEventName = keyof BusEvents;

/** A handler. May be async; its errors are caught and logged by the bus, never propagated. */
export type BusHandler<K extends BusEventName> = (payload: BusEvents[K]) => void | Promise<void>;

export interface Bus {
  /** Subscribes to an event. Returns a function that unsubscribes. */
  on<K extends BusEventName>(name: K, handler: BusHandler<K>): () => void;

  /**
   * Calls every handler of `name` with `payload`. Handlers run concurrently; a failing handler is
   * logged and does not affect the others or the emitter.
   *
   * The returned promise resolves once all handlers have settled. Request handlers should **not**
   * await it (side effects like Discord or DeepSeek must stay off the request path); tests may.
   */
  emit<K extends BusEventName>(name: K, payload: BusEvents[K]): Promise<void>;
}
