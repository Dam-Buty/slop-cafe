/**
 * Composition root: builds the shared services and mounts every module's router.
 *
 * Lots implement their factory in their own folder (see `contracts/modules.ts`) and do not touch
 * this file. Owned by L0, frozen after merge.
 * @module
 */

import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { createAuthModule } from './auth/index.js';
import { createBus } from './bus.js';
import { createCommunityRepo } from './community/index.js';
import type { Config } from './config.js';
import type { HealthResponse } from './contracts/api.js';
import { type ApiErrorBody, AppError } from './contracts/errors.js';
import type { AppEnv } from './contracts/identity.js';
import type { Logger } from './contracts/logger.js';
import type {
  AchievementLog,
  Databases,
  DiscussionsModule,
  Services,
  StatsService,
} from './contracts/modules.js';
import { createCreditsModule } from './credits/index.js';
import { openDatabases, runMigrations } from './db.js';
import { createDiscussionStore, createDiscussionsModule } from './discussions/index.js';
import { createEventStore, createEventsModule } from './events/index.js';
import { createGitHubModule } from './github/index.js';
import { createHostingModule } from './hosting/index.js';
import { createLandingModule } from './landing/index.js';
import { createSdkModule } from './sdk/index.js';

/**
 * Opens the databases (unless given), applies migrations and builds the shared services.
 * Pass `databases` in tests, e.g. `openDatabases(':memory:')`.
 */
export function createServices(
  config: Config,
  logger: Logger,
  databases: Databases = openDatabases(config.dataDir),
): Services {
  runMigrations(databases, { logger: logger.child('migrations') });
  return {
    config,
    logger,
    bus: createBus(logger.child('bus')),
    db: databases,
    community: createCommunityRepo(databases.community),
    events: createEventStore(databases.events),
    discussions: createDiscussionStore(databases.community),
  };
}

/**
 * The HTTP app, plus services other entry points need: the Discord bot uses `stats` and
 * `achievements`, and plugs itself into `discussions` to publish the agent's polls.
 */
export interface CreatedApp {
  app: Hono<AppEnv>;
  stats: StatsService;
  achievements: AchievementLog;
  discussions: DiscussionsModule;
}

/** Builds the Hono app: identity middleware, `/health`, every module router, error handling. */
export function createApp(services: Services): CreatedApp {
  const { config } = services;
  const logger = services.logger.child('http');
  const app = new Hono<AppEnv>();

  const auth = createAuthModule(services);
  app.use('*', auth.identify);

  app.get('/health', (c) =>
    c.json<HealthResponse>({
      status: 'ok',
      uptime_s: Math.round(process.uptime()),
      integrations: {
        discord_bot: config.discordBot !== null,
        discord_oauth: config.discordOAuth !== null,
        deepseek: config.deepseek.apiKey !== null,
      },
    }),
  );

  const events = createEventsModule(services);
  const credits = createCreditsModule(services);
  const hosting = createHostingModule(services, { enrichManifest: credits.enrichManifest });
  const landing = createLandingModule(services, { stats: events.stats });
  const sdk = createSdkModule(services);
  const discussions = createDiscussionsModule(services);
  const github = createGitHubModule(services);

  for (const router of [
    auth.router,
    events.router,
    credits.router,
    hosting.router,
    sdk.router,
    discussions.router,
    github.router,
    landing.router,
  ]) {
    app.route('/', router);
  }

  app.notFound((c) =>
    c.json<ApiErrorBody>({ error: { code: 'not_found', message: 'Not found' } }, 404),
  );

  app.onError((error, c) => {
    if (error instanceof AppError) {
      return c.json<ApiErrorBody>(
        { error: { code: error.code, message: error.message } },
        error.status,
      );
    }
    if (error instanceof HTTPException) return error.getResponse();
    logger.error('Unhandled error', { method: c.req.method, path: c.req.path, error });
    return c.json<ApiErrorBody>(
      { error: { code: 'internal', message: 'Internal server error' } },
      500,
    );
  });

  return { app, stats: events.stats, achievements: events.achievements, discussions };
}
