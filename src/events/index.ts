/**
 * Events module (L1): `EventStore` on `events.db`, `POST/GET /api/events`, leaderboards and goals.
 *
 * - `store.ts`: the SQLite `EventStore`, the only place with SQL on game events;
 * - `validation.ts`: validation of incoming events (common fields, core payloads, sizes);
 * - `stats.ts`: leaderboards and community goals computed from build manifests;
 * - `achievements.ts`: goals crossing their target and finished games, for the logbook (#38);
 * - `routes.ts`: the HTTP routes.
 * @module
 */

import type Database from 'better-sqlite3';
import type { EventStore } from '../contracts/events.js';
import type { EventsModule, Services } from '../contracts/modules.js';
import { AchievementTracker } from './achievements.js';
import { createEventsRouter } from './routes.js';
import { createStatsService, createStrictStats } from './stats.js';
import { createSqliteEventStore, type SqliteEventStoreOptions } from './store.js';

export { AchievementTracker } from './achievements.js';
export { SqliteEventStore } from './store.js';

/** Creates the event store over `events.db` (schema: `./migrations/NNN_*.events.sql`). */
export function createEventStore(
  db: Database.Database,
  options?: SqliteEventStoreOptions,
): EventStore {
  return createSqliteEventStore(db, options);
}

/**
 * Routes `POST/GET /api/events`, leaderboards and goals, plus the in-process `stats` service and the
 * achievements, detected on every batch of events.
 */
export function createEventsModule(services: Services): EventsModule {
  const deps = {
    community: services.community,
    events: services.events,
    logger: services.logger.child('events'),
  };
  const achievements = new AchievementTracker({
    ...deps,
    db: services.db.community,
    bus: services.bus,
  });
  return {
    router: createEventsRouter({
      events: services.events,
      community: services.community,
      stats: createStrictStats(deps),
      apiReadToken: services.config.apiReadToken,
      // Off the request path: the response does not wait for goals to be computed.
      onAppended: (stored) => void achievements.check(stored),
    }),
    stats: createStatsService(deps),
    achievements,
  };
}
