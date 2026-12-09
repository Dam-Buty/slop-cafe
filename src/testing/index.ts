/**
 * Test helpers: a test config, in-memory services and the app, ready for `app.request()`.
 *
 * @example
 * const { app, services } = createTestApp();
 * const res = await app.request('/health');
 * @module
 */

import type { Hono } from 'hono';
import { createApp } from '../app.js';
import { createBus } from '../bus.js';
import { type Config, loadConfig } from '../config.js';
import type { AppEnv } from '../contracts/identity.js';
import type {
  AchievementLog,
  DiscussionsModule,
  Services,
  StatsService,
} from '../contracts/modules.js';
import { openDatabases, runMigrations } from '../db.js';
import { createDiscussionStore } from '../discussions/index.js';
import { createLogger } from '../logger.js';
import { InMemoryCommunityRepo, InMemoryEventStore } from './fakes.js';

export * from './fakes.js';

/** A valid config for tests (`NODE_ENV=test`, in-memory data dir), with optional overrides. */
export function createTestConfig(overrides: Partial<Config> = {}): Config {
  const { config } = loadConfig({ NODE_ENV: 'test', DATA_DIR: ':memory:' });
  return { ...config, dataDir: ':memory:', ...overrides };
}

/**
 * Services for tests: in-memory SQLite databases with all migrations applied, a real bus, and the
 * in-memory {@link InMemoryCommunityRepo} / {@link InMemoryEventStore}. Override any service, e.g.
 * `createTestServices({ community: myRepo })`.
 */
export function createTestServices(overrides: Partial<Services> = {}): Services {
  const config = overrides.config ?? createTestConfig();
  const logger = overrides.logger ?? createLogger(config.logLevel);
  const db = overrides.db ?? openDatabases(':memory:');
  runMigrations(db);
  return {
    config,
    logger,
    bus: createBus(logger),
    db,
    community: new InMemoryCommunityRepo(),
    events: new InMemoryEventStore(),
    discussions: createDiscussionStore(db.community),
    ...overrides,
  };
}

/** The full app over {@link createTestServices}. */
export function createTestApp(overrides: Partial<Services> = {}): {
  app: Hono<AppEnv>;
  services: Services;
  stats: StatsService;
  achievements: AchievementLog;
  discussions: DiscussionsModule;
} {
  const services = createTestServices(overrides);
  const { app, stats, achievements, discussions } = createApp(services);
  return { app, services, stats, achievements, discussions };
}
