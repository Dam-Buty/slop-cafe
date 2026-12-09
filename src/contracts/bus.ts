/**
 * Internal event bus: how modules react to each other without importing each other.
 * Not to be confused with game events (`./events.ts`).
 *
 * Owned by L0, frozen after merge. Implemented in `src/bus.ts`.
 * @module
 */

import type { Build, Slop, SlopChannel } from './community.js';
import type { CommitRecord } from './credits.js';
import type { PlayerId } from './events.js';
import type { CommunityGoalDefinition } from './manifest.js';

/**
 * Something worth writing in a slop's `logbook` (#38), recorded once by the events module:
 * - `goal`: a community goal of the current build crossed its `target` (once per slop, goal id and
 *   target: a later build raising the target can be reached again);
 * - `game_completed`: a connected player finished the game (once per slop and player; anonymous
 *   players are never announced).
 */
export type Achievement =
  | {
      kind: 'goal';
      /** The goal as declared by the build that reached it. */
      goal: CommunityGoalDefinition;
      /** Aggregated value when the crossing was detected (`>= goal.target`). */
      value: number;
      /** Current build of the slop when the crossing was detected. */
      build: string;
      /** ISO 8601. */
      unlocked_at: string;
    }
  | {
      kind: 'game_completed';
      /** A Discord user id. */
      player: PlayerId;
      /** The member's username, or null if they never logged in on the website. */
      player_name: string | null;
      /** In-game time it took, from the `game_completed` payload. */
      duration_s: number;
      /** Build the player finished. */
      build: string;
      /** ISO 8601. */
      unlocked_at: string;
    };

/** An issue or a pull request of a game repository, as announced in `logbook`. */
export interface GitHubItem {
  number: number;
  title: string;
  /** `html_url`: the page on github.com. */
  url: string;
  /** GitHub login of the author. */
  author: string;
}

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
   * Listened by: discord (L5, announcement in `last-build`), credits (L4, credits computation).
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

  /**
   * An achievement was unlocked (#38): a community goal reached, or a game finished by a connected
   * player. Emitted once per achievement.
   * Emitted by: events (L1), after `POST /api/events`. Listened by: discord (`logbook`).
   */
  'achievement.unlocked': { slop: Slop; achievement: Achievement };

  /**
   * An issue was opened on the game repository of a slop (not archived) (#38).
   * Emitted by: github (`POST /api/github/webhook`). Listened by: discord (`logbook`).
   */
  'issue.opened': { slop: Slop; issue: GitHubItem };

  /**
   * A pull request was merged on the game repository of a slop (not archived) (#38). Pull requests
   * closed without merge are not emitted.
   * Emitted by: github (`POST /api/github/webhook`). Listened by: discord (`logbook`).
   */
  'pull_request.merged': { slop: Slop; pull_request: GitHubItem };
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
