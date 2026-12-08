/**
 * Build manifest (`slop.json`), shipped at the root of every build.
 *
 * Leaderboards and community goals are **declared** here and computed generically from the event
 * journal: the backend contains no game-specific code.
 *
 * Owned by L0, frozen after merge. Validated by L3 on deploy, read by L1 (leaderboards, goals),
 * enriched by L4 (credits).
 * @module
 */

import type { CreditEntry } from './credits.js';
import type { CustomEventType, EventType } from './events.js';

/** File name of the manifest at the root of a build. */
export const MANIFEST_FILENAME = 'slop.json';

/** Sort order of a leaderboard. */
export type SortOrder = 'asc' | 'desc';

/**
 * How a player's events are reduced to one leaderboard value:
 * - `best` (default): the best single value according to `order` (min for `asc`, max for `desc`);
 * - `sum`: the sum of the field over all the player's events;
 * - `count`: the number of matching events (`field` is ignored).
 */
export type LeaderboardAggregate = 'best' | 'sum' | 'count';

/**
 * How all matching events are reduced to one community-wide number:
 * - `sum`, `max`, `min`: over the payload field;
 * - `count`: number of matching events;
 * - `distinct_players`: number of distinct players with at least one matching event.
 */
export type GoalAggregate = 'sum' | 'count' | 'max' | 'min' | 'distinct_players';

/** Type of a declared payload field, for documentation and light validation. */
export type PayloadFieldType = 'number' | 'string' | 'boolean';

/** Declaration of a custom event in the manifest. */
export interface CustomEventDeclaration {
  /** Human-readable description, read by agents analysing the game. */
  description: string;
  /** Declared payload fields and their types, e.g. `{ "liters": "number" }`. */
  payload?: Record<string, PayloadFieldType>;
}

/** A leaderboard declared by a build. */
export interface LeaderboardDefinition {
  /** Identifier, unique within the manifest, used in URLs: `[a-z0-9-]{1,64}`. */
  id: string;
  /** Display title. */
  title: string;
  /** Event type to read. */
  event: EventType;
  /** Payload field holding the value (top-level key or dotted path). Ignored for `count`. */
  field?: string;
  /** `asc`: lowest first (e.g. fastest time). `desc`: highest first. */
  order: SortOrder;
  /** Defaults to `best`. */
  aggregate?: LeaderboardAggregate;
}

/** A community goal declared by a build: everyone contributes to one number until it reaches `target`. */
export interface CommunityGoalDefinition {
  /** Identifier, unique within the manifest: `[a-z0-9-]{1,64}`. */
  id: string;
  title: string;
  event: EventType;
  /** Payload field (top-level key or dotted path). Required unless `aggregate` is `count` or `distinct_players`. */
  field?: string;
  aggregate: GoalAggregate;
  /** Value at which the goal is reached. */
  target: number;
}

/**
 * The manifest as shipped by a build (`slop.json`).
 *
 * @example
 * {
 *   "slop": "put-out-the-sun",
 *   "events": { "x.sun_extinguished": { "description": "Le soleil est éteint", "payload": { "liters": "number" } } },
 *   "leaderboards": [{ "id": "fastest", "title": "Plus rapide", "event": "game_completed", "field": "duration_s", "order": "asc" }],
 *   "community_goals": [{ "id": "total-liters", "title": "Litres versés", "event": "x.sun_extinguished", "field": "liters", "aggregate": "sum", "target": 1e12 }]
 * }
 */
export interface Manifest {
  /** Slug of the slop. Must match the slug the build is deployed to. */
  slop: string;
  /** Custom events emitted by this build, keyed by type. */
  events?: Record<CustomEventType, CustomEventDeclaration>;
  leaderboards?: LeaderboardDefinition[];
  community_goals?: CommunityGoalDefinition[];
}

/**
 * The manifest as served by `GET /play/:slug/b/:hash/slop.json`: the shipped manifest, augmented by
 * the backend. Games may display `credits` on their end screen.
 */
export interface ServedManifest extends Manifest {
  /** The slop's credits. Empty while they are being computed or if none are available. */
  credits: CreditEntry[];
}
