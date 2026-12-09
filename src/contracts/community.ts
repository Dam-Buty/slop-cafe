/**
 * Community meta-backend (`data/community.db`): slops, their Discord channels, their builds, members.
 *
 * Owned by L0, frozen after merge. `CommunityRepo` is implemented by L3 (`src/community/`); the
 * schema is created by `src/community/migrations/001_init.community.sql`.
 *
 * Timestamps in this module are ISO 8601 strings in UTC (e.g. `"2026-12-08T17:11:04.123Z"`).
 * @module
 */

import type { Manifest } from './manifest.js';

/** Allowed slug: lowercase letters, digits and dashes, 1-64 chars, no leading/trailing dash. */
export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/** Allowed build hash: 7-64 lowercase hex chars (a git SHA, short or full). */
export const BUILD_HASH_PATTERN = /^[a-f0-9]{7,64}$/;

/** ISO week `YYYY-WW` of a date, as stored in {@link Slop.week} (ISO 8601: weeks start on Monday, week 1 holds January 4th). */
export function isoWeek(date: Date = new Date()): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-${String(week).padStart(2, '0')}`;
}

/** Lifecycle of a slop. */
export type SlopStatus = 'draft' | 'active' | 'archived';

/**
 * The Discord channels created for each slop, in display order (#30, #38). The whole discussion of
 * the game happens in `game-design`, where the premise is pinned; builds and goals are announced in
 * `last-build`, where players also give their feedback; every poll goes to `votes`. `logbook` is
 * the slop's history, written by the bot only (read-only for players): builds, achievements, issues
 * opened and pull requests merged on the game repo.
 */
export const CHANNEL_KINDS = ['game-design', 'last-build', 'votes', 'logbook'] as const;

/** One of the {@link CHANNEL_KINDS}. */
export type ChannelKind = (typeof CHANNEL_KINDS)[number];

/**
 * The channels where players talk, read by the tracker (#27) and served to the agent by
 * `GET /api/slops/:slug/discussions`. Not `logbook`: only the bot writes there, nothing to learn.
 */
export const DISCUSSION_CHANNEL_KINDS = [
  'game-design',
  'last-build',
  'votes',
] as const satisfies readonly ChannelKind[];

/** True for a channel the tracker follows (see {@link DISCUSSION_CHANNEL_KINDS}). */
export function isDiscussionChannel(kind: ChannelKind): boolean {
  return (DISCUSSION_CHANNEL_KINDS as readonly ChannelKind[]).includes(kind);
}

/** A slop: one game, one week. */
export interface Slop {
  /** Internal numeric id. Public APIs identify slops by `slug`. */
  id: number;
  /** URL identifier, see {@link SLUG_PATTERN}. Unique. */
  slug: string;
  title: string;
  /** The premise, e.g. "éteindre le soleil en commençant par cracher dessus". */
  premise: string;
  /** ISO week of creation, `YYYY-WW` (e.g. `"2026-50"`). */
  week: string;
  status: SlopStatus;
  /** Discord category holding the slop's channels. Null until created. */
  discord_category_id: string | null;
  /** Git repository of the game. */
  repo_url: string | null;
  /** Hash of the build currently served at `/play/:slug`. Null before the first deploy. */
  current_build_hash: string | null;
  /** Creation time. Only commits made after it are credited. */
  created_at: string;
}

/** A Discord channel belonging to a slop. */
export interface SlopChannel {
  slop_id: number;
  kind: ChannelKind;
  discord_channel_id: string;
}

/** A deployed build. Builds are immutable and stay playable forever. */
export interface Build {
  slop_id: number;
  /** See {@link BUILD_HASH_PATTERN}. Unique per slop. */
  hash: string;
  deployed_at: string;
  /** The manifest shipped by the build (`slop.json`), as validated on deploy. */
  manifest: Manifest;
  /** Release notes sent by the CI, shown in the Discord announcement. */
  notes: string | null;
}

/** A Discord member who logged in on the website. */
export interface Member {
  discord_user_id: string;
  username: string;
  avatar_url: string | null;
  created_at: string;
}

/** Input of {@link CommunityRepo.createSlop}. `week` defaults to the current ISO week, `status` to `draft`. */
export interface NewSlop {
  slug: string;
  title: string;
  premise: string;
  week?: string;
  status?: SlopStatus;
  discord_category_id?: string | null;
  repo_url?: string | null;
}

/** Fields of a slop that can be updated. */
export type SlopPatch = Partial<
  Pick<Slop, 'title' | 'premise' | 'status' | 'discord_category_id' | 'repo_url'>
>;

/** Input of {@link CommunityRepo.addBuild}. */
export interface NewBuild {
  hash: string;
  manifest: Manifest;
  notes?: string | null;
}

/** Input of {@link CommunityRepo.upsertMember}. */
export interface MemberInput {
  discord_user_id: string;
  username: string;
  avatar_url?: string | null;
}

/**
 * Access to `community.db`. The only place where SQL on that database lives (other modules may own
 * extra tables in it through their own migrations, e.g. the credits cache).
 *
 * Methods that target a missing slop reject with {@link NotFoundError}; methods that would create a
 * duplicate reject with {@link ConflictError} (see `./errors.ts`).
 */
export interface CommunityRepo {
  /** Slops ordered by `created_at` descending, optionally filtered by status. */
  listSlops(filter?: { status?: SlopStatus | SlopStatus[] }): Promise<Slop[]>;
  getSlop(slug: string): Promise<Slop | null>;
  /** Rejects with `ConflictError` if the slug is taken. */
  createSlop(input: NewSlop): Promise<Slop>;
  /** Rejects with `NotFoundError` if the slop does not exist. Returns the updated slop. */
  updateSlop(slug: string, patch: SlopPatch): Promise<Slop>;

  /** Channels of a slop, in {@link CHANNEL_KINDS} order. */
  listChannels(slug: string): Promise<SlopChannel[]>;
  /** Creates or replaces the channel of that kind for the slop. */
  setChannel(slug: string, kind: ChannelKind, discordChannelId: string): Promise<SlopChannel>;
  /** Forgets a channel (e.g. deleted by hand in Discord). No-op if absent. */
  removeChannel(slug: string, kind: ChannelKind): Promise<void>;
  /** Finds which slop a Discord channel belongs to. */
  findChannel(discordChannelId: string): Promise<{ slop: Slop; channel: SlopChannel } | null>;

  /** Builds of a slop, newest first. */
  listBuilds(slug: string): Promise<Build[]>;
  getBuild(slug: string, hash: string): Promise<Build | null>;
  /** The build at `current_build_hash`, or null. */
  getCurrentBuild(slug: string): Promise<Build | null>;
  /** Records a build. Rejects with `ConflictError` if the hash already exists for that slop. Does not change the current build. */
  addBuild(slug: string, input: NewBuild): Promise<Build>;
  /** Points `current_build_hash` at an existing build. Rejects with `NotFoundError` otherwise. */
  setCurrentBuild(slug: string, hash: string): Promise<Slop>;

  /** Creates the member or updates username and avatar. Keeps `created_at`. */
  upsertMember(input: MemberInput): Promise<Member>;
  getMember(discordUserId: string): Promise<Member | null>;
  /** Members among `discordUserIds`, in any order; unknown ids are skipped. */
  getMembers(discordUserIds: readonly string[]): Promise<Member[]>;
}
