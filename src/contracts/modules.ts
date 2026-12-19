/**
 * How modules are wired together. `src/app.ts` builds the {@link Services}, calls each module's
 * factory with the signature below, and mounts the returned routers. Each lot implements its factory
 * inside its own folder and never needs to touch `app.ts`.
 *
 * | Folder           | Factory (exported from `index.ts`)                     | Lot |
 * |------------------|--------------------------------------------------------|-----|
 * | `src/community/` | `createCommunityRepo(db): CommunityRepo`               | L3  |
 * | `src/events/`    | `createEventStore(db): EventStore`                     | L1  |
 * | `src/events/`    | `createEventsModule(services): EventsModule`           | L1  |
 * | `src/credits/`   | `createCreditsModule(services): CreditsModule`         | L4  |
 * | `src/hosting/`   | `createHostingModule(services, deps): HostingModule`   | L3  |
 * | `src/auth/`      | `createAuthModule(services): AuthModule`               | L6  |
 * | `src/landing/`   | `createLandingModule(services, deps): LandingModule`   | L7  |
 * | `src/sdk/`       | `createSdkModule(services): SdkModule`                 | L2  |
 * | `src/discussions/` | `createDiscussionStore(db): DiscussionStore`         | #27 |
 * | `src/discussions/` | `createDiscussionsModule(services): DiscussionsModule` | #27 |
 * | `src/github/`    | `createGitHubModule(services): GitHubModule`           | #38 |
 * | `src/discord/`   | `startDiscord(services, deps): Promise<DiscordModule>` | L5  |
 *
 * Every router is mounted at `/` and declares its full paths (e.g. `/api/events`).
 *
 * Owned by L0, frozen after merge.
 * @module
 */

import type Database from 'better-sqlite3';
import type { Hono, MiddlewareHandler } from 'hono';
import type { Config } from '../config.js';
import type { GoalsResponse, LeaderboardResponse } from './api.js';
import type { Achievement, Bus } from './bus.js';
import type { CommunityRepo } from './community.js';
import type { ManifestEnricher } from './credits.js';
import type { AttachmentSource, DiscussionStore, PollPublisher } from './discussions.js';
import type { EventStore } from './events.js';
import type { AppEnv } from './identity.js';
import type { Logger } from './logger.js';

/** The two SQLite databases, opened in WAL mode with migrations applied. */
export interface Databases {
  /** `data/community.db`: slops, channels, builds, members, plus tables owned by other modules (credits cache, auth links…). */
  community: Database.Database;
  /** `data/events.db`: the game event journal. Only the `EventStore` implementation may query it. */
  events: Database.Database;
}

/** Shared services, built once at startup and passed to every module factory. */
export interface Services {
  config: Config;
  logger: Logger;
  bus: Bus;
  /**
   * Raw database handles, for modules that own extra tables through their own migrations
   * (e.g. `src/credits/migrations/001_cache.community.sql`). Never query another module's tables:
   * go through {@link CommunityRepo} / {@link EventStore}.
   */
  db: Databases;
  community: CommunityRepo;
  events: EventStore;
  /** Messages, reactions, polls and decisions of the slop channels (#27). */
  discussions: DiscussionStore;
}

/** A Hono router typed with the shared {@link AppEnv}. */
export type AppRouter = Hono<AppEnv>;

/**
 * Leaderboards and community goals computed from the manifests, for in-process consumers
 * (Discord bot, landing page). Provided by the events module (L1), which also serves them over HTTP.
 */
export interface StatsService {
  /**
   * Same result as `GET /api/slops/:slug/leaderboards/:id`. Null if the slop, the build or the
   * leaderboard is unknown.
   */
  leaderboard(
    slug: string,
    leaderboardId: string,
    options?: { build?: string; limit?: number },
  ): Promise<LeaderboardResponse | null>;
  /** Same result as `GET /api/slops/:slug/goals`. Null if the slop is unknown. */
  goals(slug: string): Promise<GoalsResponse | null>;
}

/**
 * Achievements of the slops (#38): community goals reached and games finished by connected players.
 * Detected and recorded by the events module when events arrive, then announced on the bus
 * (`achievement.unlocked`).
 */
export interface AchievementLog {
  /**
   * Every achievement recorded for the slop, oldest first (empty for an unknown slop). Goals of the
   * current build that are already reached but not recorded yet (reached before achievements
   * existed) are recorded first, without being announced: the caller is about to post the whole
   * history, they must not come back later as news.
   */
  history(slug: string): Promise<Achievement[]>;
}

/** L1: `POST/GET /api/events`, leaderboards and goals routes. */
export interface EventsModule {
  router: AppRouter;
  stats: StatsService;
  achievements: AchievementLog;
}

/** L4: `GET /api/slops/:slug/credits`; subscribes to `build.deployed`. */
export interface CreditsModule {
  router: AppRouter;
  /** Plugged into the hosting module to serve `slop.json` with credits. */
  enrichManifest: ManifestEnricher;
}

/** Dependencies of the hosting module provided by other modules. */
export interface HostingDeps {
  enrichManifest: ManifestEnricher;
}

/** L3: `/play/*`, `GET /api/slops`, `GET /api/slops/:slug`, `POST /api/slops/:slug/builds`. */
export interface HostingModule {
  router: AppRouter;
}

/** L6: `/auth/*`, `GET /api/me`. */
export interface AuthModule {
  router: AppRouter;
  /**
   * Installed by `app.ts` on every route before any router: sets `c.var.viewer` from the session
   * cookie. Must never reject a request (an invalid session just means an anonymous viewer).
   */
  identify: MiddlewareHandler<AppEnv>;
}

/** Dependencies of the landing page provided by other modules. */
export interface LandingDeps {
  stats: StatsService;
}

/** L7: `GET /`. */
export interface LandingModule {
  router: AppRouter;
}

/** L2: `GET /sdk.js`. */
export interface SdkModule {
  router: AppRouter;
}

/** #27: the agent API (`/api/slops/:slug/discussions`, `/polls`, `/decisions`), Bearer `AGENT_TOKEN`. */
export interface DiscussionsModule {
  router: AppRouter;
  /**
   * Plugs the Discord bot in, once started (`src/index.ts`). Until then, or with `null` (bot
   * disabled), creating or ending a poll answers 503; reading still works.
   */
  setPollPublisher(publisher: PollPublisher | null): void;
  /** Same, for downloading attachments: 503 until then. */
  setAttachmentSource(source: AttachmentSource | null): void;
}

/** #38: `POST /api/github/webhook`, issues and pull requests of the game repositories. */
export interface GitHubModule {
  router: AppRouter;
}

/** Dependencies of the Discord bot provided by other modules. */
export interface DiscordDeps {
  stats: StatsService;
  /** Past achievements, reposted in the `logbook` of a slop that did not have one (#38). */
  achievements: AchievementLog;
}

/**
 * L5: the Discord bot, started by `src/index.ts` after the HTTP server. `startDiscord` must resolve
 * even if Discord is not configured or unreachable (the bot is then disabled, with a warning).
 */
export interface DiscordModule {
  /** Publishes the agent's polls in `votes`. Null when the bot is disabled. */
  polls: PollPublisher | null;
  /** Downloads the attachments of messages. Null when the bot is disabled. */
  attachments: AttachmentSource | null;
  /** Disconnects the bot and clears timers. */
  stop(): Promise<void>;
}
