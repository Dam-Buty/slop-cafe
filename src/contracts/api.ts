/**
 * Shapes of every HTTP request and response of the public API, as listed in BRIEF.md
 * ("API et routes"). {@link ApiRoutes} is the index: one entry per route, with its owner.
 *
 * Conventions:
 * - JSON bodies, `snake_case` keys.
 * - Errors: `ApiErrorBody` (`./errors.ts`) with the matching HTTP status.
 * - Protected routes take `Authorization: Bearer <token>` (`DEPLOY_TOKEN`, `API_READ_TOKEN` or
 *   `AGENT_TOKEN`).
 * - Game event timestamps are ms since epoch; community timestamps are ISO 8601 strings.
 *
 * Owned by L0, frozen after merge.
 * @module
 */

import type { Slop } from './community.js';
import type { CreditEntry } from './credits.js';
import type { Decision, MessagePage, NewPoll, Poll } from './discussions.js';
import type { EventType, IncomingEvent, JsonObject, PlayerId, SlopEvent } from './events.js';
import type {
  CommunityGoalDefinition,
  LeaderboardDefinition,
  Manifest,
  ServedManifest,
} from './manifest.js';

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------

/** `GET /health`: always 200 while the HTTP server runs, even if Discord or DeepSeek are down. */
export interface HealthResponse {
  status: 'ok';
  /** Seconds since the process started. */
  uptime_s: number;
  /** Optional integrations and whether they are configured. */
  integrations: {
    discord_bot: boolean;
    discord_oauth: boolean;
    deepseek: boolean;
  };
}

// ---------------------------------------------------------------------------
// Slops and builds
// ---------------------------------------------------------------------------

/** A slop as exposed publicly (no internal id, no Discord ids). */
export interface PublicSlop
  extends Pick<
    Slop,
    | 'slug'
    | 'title'
    | 'premise'
    | 'week'
    | 'status'
    | 'repo_url'
    | 'current_build_hash'
    | 'created_at'
  > {
  /** Path of the playable current build (`/play/:slug`), or null before the first deploy. */
  play_url: string | null;
}

/** A build as exposed publicly. */
export interface PublicBuild {
  hash: string;
  deployed_at: string;
  notes: string | null;
  /** Immutable path of this build: `/play/:slug/b/:hash/`. */
  url: string;
}

/** `GET /api/slops`: every slop, newest first, all statuses except `draft`. */
export interface SlopListResponse {
  slops: PublicSlop[];
}

/** `GET /api/slops/:slug`: one slop, its builds (newest first) and its current manifest. */
export interface SlopDetailResponse {
  slop: PublicSlop;
  builds: PublicBuild[];
  /** Manifest of the current build as shipped (not enriched), or null before the first deploy. */
  manifest: Manifest | null;
}

/**
 * `POST /api/slops/:slug/builds` (`Authorization: Bearer <DEPLOY_TOKEN>`), sent by the game's CI as
 * `multipart/form-data` with these fields. Responds 201 with {@link DeployBuildResponse}, 404 if the
 * slop does not exist, 409 if the hash was already deployed (build URLs are immutable).
 */
export interface DeployBuildForm {
  /** Build identifier, usually the game repo's commit SHA (see `BUILD_HASH_PATTERN`). */
  hash: string;
  /** `.tar.gz` of the build folder: `index.html` and `slop.json` at its root. */
  archive: File;
  /** Optional `commits.json` (a `CommitsFile`), as a file or a JSON string. */
  commits?: File | string;
  /** Optional release notes, shown in the Discord announcement. */
  notes?: string;
}

/** Response of a successful deploy. Credits are computed afterwards, in the background. */
export interface DeployBuildResponse {
  slop: PublicSlop;
  build: PublicBuild;
}

// ---------------------------------------------------------------------------
// Game events
// ---------------------------------------------------------------------------

/**
 * `POST /api/events`: a batch of events from a game (no auth). The body is JSON even when sent with
 * `navigator.sendBeacon` (which may use `Content-Type: text/plain`): the server must not rely on the
 * content type. Limits: `MAX_EVENTS_PER_BATCH`, `MAX_PAYLOAD_BYTES`, `MAX_BATCH_BYTES`.
 */
export interface EventBatchRequest {
  events: IncomingEvent[];
}

/**
 * Response of `POST /api/events`: 200 with the valid events stored, invalid ones listed in
 * `rejected` (one bad event never drops the batch). 400 only if the body itself is malformed,
 * 413 if it exceeds the batch limits.
 */
export interface EventBatchResponse {
  accepted: number;
  rejected: { index: number; error: string }[];
}

/**
 * Query string of `GET /api/events` (`Authorization: Bearer <API_READ_TOKEN>`), for analysis agents.
 * Numbers are passed as decimal strings. Paginate by passing `next_cursor` as `after`.
 */
export interface EventListQuery {
  slop?: string;
  type?: EventType;
  build?: string;
  player?: PlayerId;
  /** Received at or after (ms since epoch). */
  since?: string;
  /** Received strictly before (ms since epoch). */
  until?: string;
  /** Cursor: an event id, exclusive. */
  after?: string;
  /** 1-1000, default 100. */
  limit?: string;
}

/** Response of `GET /api/events`. */
export interface EventListResponse {
  events: SlopEvent[];
  /** Id of the last event if the page is full (pass it as `after`), otherwise null. */
  next_cursor: string | null;
}

// ---------------------------------------------------------------------------
// Player history (meta bar)
// ---------------------------------------------------------------------------

/**
 * Query of `GET /api/slops/:slug/me/activity`. A connected visitor gets their own history (with the
 * anonymous ids they claimed); otherwise `anon_id`, the SDK's anonymous id, is required (400).
 */
export interface PlayerActivityQueryString {
  anon_id?: PlayerId;
}

/** One build in {@link PlayerActivityResponse}. */
export interface PlayerActivityBuild {
  hash: string;
  /** Null for a build the backend never deployed (a dev build, `0000000`). */
  deployed_at: string | null;
  notes: string | null;
  /** `/play/:slug/b/:hash/`, or null for a build the backend never deployed. */
  url: string | null;
  /** True for the slop's current build. */
  current: boolean;
  /** Visible play time in this build, from the `heartbeat` events. */
  played_s: number;
  sessions: number;
  /** Server time of the first and last event (ms since epoch). */
  first_at: number;
  last_at: number;
  /**
   * Events per type, most frequent first, `heartbeat` and `session_start` left out (they are
   * `played_s` and `sessions`). `description` comes from the build's manifest for custom events.
   */
  counts: { type: EventType; count: number; description: string | null }[];
  /** The latest `milestone`, `score` and `game_completed`, newest first (50 at most). */
  highlights: { type: EventType; ts: number; received_at: number; payload: JsonObject }[];
}

/** `GET /api/slops/:slug/me/activity`: the visitor's history in a slop. 404 if the slop is unknown. */
export interface PlayerActivityResponse {
  slop: string;
  player: { id: PlayerId; name: string | null; connected: boolean };
  current_build: string | null;
  /** Newest deployment first; builds the backend never deployed come last. */
  builds: PlayerActivityBuild[];
}

// ---------------------------------------------------------------------------
// Leaderboards and community goals
// ---------------------------------------------------------------------------

/** One line of a leaderboard, with display data. */
export interface LeaderboardEntry {
  rank: number;
  /** Discord user id (anonymous players are excluded from leaderboards). */
  player: PlayerId;
  /** Member username, or the raw id if the member is unknown. */
  name: string;
  avatar_url: string | null;
  value: number;
}

/**
 * `GET /api/slops/:slug/leaderboards/:id?build=&limit=`. The definition is read from the manifest of
 * `build` if given, otherwise of the current build. Without `build`, all builds are ranked together.
 * 404 if the slop, the build or the leaderboard id is unknown.
 */
export interface LeaderboardResponse {
  slop: string;
  leaderboard: LeaderboardDefinition;
  /** The build the ranking is restricted to, or null for all builds. */
  build: string | null;
  entries: LeaderboardEntry[];
}

/** Progress of one community goal. */
export interface GoalProgress extends CommunityGoalDefinition {
  /** Current aggregated value, over all builds and all players (anonymous included). */
  value: number;
  /** `value / target`, clamped to [0, 1]. */
  progress: number;
  reached: boolean;
}

/** `GET /api/slops/:slug/goals`: goals declared by the current build's manifest. 404 if the slop is unknown. */
export interface GoalsResponse {
  slop: string;
  /** Build whose manifest declared the goals, or null before the first deploy (then `goals` is empty). */
  build: string | null;
  goals: GoalProgress[];
}

// ---------------------------------------------------------------------------
// Credits and served manifest
// ---------------------------------------------------------------------------

/** `GET /api/slops/:slug/credits`. 404 if the slop is unknown; empty list while not computed yet. */
export interface CreditsResponse {
  slop: string;
  credits: CreditEntry[];
}

/** `GET /play/:slug/b/:hash/slop.json`: the build's manifest enriched with credits. */
export type ServedManifestResponse = ServedManifest;

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

/**
 * Query string of `GET /auth/discord`, which redirects to Discord's OAuth consent screen.
 * After the callback, the browser is redirected to `return_to`.
 */
export interface AuthStartQuery {
  /** Path to come back to after login (e.g. `/play/put-out-the-sun/b/abc1234/`). Must be a local path starting with `/`; anything else falls back to `/`. */
  return_to?: string;
  /** The SDK's anonymous player id, to link to the account once logged in. */
  anon_id?: PlayerId;
}

/** `GET /api/me`: the current visitor, used by the SDK and the landing page. */
export type MeResponse =
  | {
      connected: true;
      player: { id: PlayerId; name: string; avatar_url: string | null };
    }
  | {
      connected: false;
      player: null;
    };

// ---------------------------------------------------------------------------
// Agent API (#27), Bearer `AGENT_TOKEN`
// ---------------------------------------------------------------------------

/** Query of `GET /api/slops/:slug/discussions`. */
export interface DiscussionsQuery {
  /** A channel kind (`gameplay`, `lore`…). Default: every channel. */
  channel?: string;
  /** ISO 8601 timestamp: only messages created at or after it. */
  since?: string;
  /** 1 to 200, default 50. */
  limit?: string;
  /** `next_cursor` of the previous page. */
  cursor?: string;
}

/** `GET /api/slops/:slug/discussions`: messages and reactions, chronological, paginated. */
export type DiscussionsResponse = MessagePage;

/** Body of `POST /api/slops/:slug/polls`. `duration_hours` defaults to 24, `allow_multiselect` to false. */
export type CreatePollRequest = Pick<NewPoll, 'question' | 'answers'> &
  Partial<Pick<NewPoll, 'duration_hours' | 'allow_multiselect'>>;

/** `POST /api/slops/:slug/polls` (201) and `POST /api/slops/:slug/polls/:id/end` (200). */
export interface PollResponse {
  poll: Poll;
}

/** `GET /api/slops/:slug/polls`: open and closed polls, newest first. */
export interface PollListResponse {
  polls: Poll[];
}

/** `GET /api/slops/:slug/decisions`: newest first. */
export interface DecisionListResponse {
  decisions: Decision[];
}

// ---------------------------------------------------------------------------
// Route index
// ---------------------------------------------------------------------------

/**
 * Index of every route: request and response shapes, and the lot that implements it.
 * Documentation only; `query` and `body` are what the handler must accept.
 */
export interface ApiRoutes {
  /** L0. */
  'GET /health': { response: HealthResponse };
  /** L7. HTML landing page. */
  'GET /': { response: string };
  /** L3. 302 to `/play/:slug/b/:hash/` (current build), 404 if none. */
  'GET /play/:slug': { response: never };
  /** L3. Static build files, immutable (long cache headers). */
  'GET /play/:slug/b/:hash/*': { response: Blob };
  /** L3 serves, L4 enriches. */
  'GET /play/:slug/b/:hash/slop.json': { response: ServedManifestResponse };
  /** L2. The client SDK, minified JavaScript. */
  'GET /sdk.js': { response: string };
  /** L1. */
  'POST /api/events': { body: EventBatchRequest; response: EventBatchResponse };
  /** L1. Bearer `API_READ_TOKEN`. */
  'GET /api/events': { query: EventListQuery; response: EventListResponse };
  /** L3. */
  'GET /api/slops': { response: SlopListResponse };
  /** L3. */
  'GET /api/slops/:slug': { response: SlopDetailResponse };
  /** L3. Bearer `DEPLOY_TOKEN`. */
  'POST /api/slops/:slug/builds': { body: DeployBuildForm; response: DeployBuildResponse };
  /** L1. */
  'GET /api/slops/:slug/leaderboards/:id': {
    query: { build?: string; limit?: string };
    response: LeaderboardResponse;
  };
  /** L1. */
  'GET /api/slops/:slug/goals': { response: GoalsResponse };
  /** L1. The meta bar's history. */
  'GET /api/slops/:slug/me/activity': {
    query: PlayerActivityQueryString;
    response: PlayerActivityResponse;
  };
  /** L4. */
  'GET /api/slops/:slug/credits': { response: CreditsResponse };
  /** L6. 302 to Discord. */
  'GET /auth/discord': { query: AuthStartQuery; response: never };
  /** L6. 302 to `return_to`, sets the session cookie. */
  'GET /auth/discord/callback': { query: { code?: string; state?: string }; response: never };
  /** L6. Clears the session cookie, 204. */
  'POST /auth/logout': { response: null };
  /** L6. */
  'GET /api/me': { response: MeResponse };
  /** #27. Bearer `AGENT_TOKEN`. */
  'GET /api/slops/:slug/discussions': { query: DiscussionsQuery; response: DiscussionsResponse };
  /** #27. Bearer `AGENT_TOKEN`. */
  'GET /api/slops/:slug/polls': { response: PollListResponse };
  /** #27. Bearer `AGENT_TOKEN`. 201. 409 if the slop is archived or has no `votes` channel. */
  'POST /api/slops/:slug/polls': { body: CreatePollRequest; response: PollResponse };
  /** #27. Bearer `AGENT_TOKEN`. Ends the poll early; 409 if already closed. */
  'POST /api/slops/:slug/polls/:id/end': { response: PollResponse };
  /** #27. Bearer `AGENT_TOKEN`. */
  'GET /api/slops/:slug/decisions': { response: DecisionListResponse };
  /**
   * Bearer `AGENT_TOKEN`. The bytes of an attachment, read from Discord at request time. 404 if
   * the message or the attachment is unknown or gone, 503 if the bot or Discord is unavailable.
   */
  'GET /api/slops/:slug/attachments/:message/:attachment': { response: Uint8Array };
}
