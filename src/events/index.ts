/**
 * Events module (L1): `EventStore` on `events.db`, `POST/GET /api/events`, leaderboards and goals.
 *
 * - `store.ts`: the SQLite `EventStore`, the only place with SQL on game events;
 * - `validation.ts`: validation of incoming events (common fields, core payloads, sizes);
 * - `stats.ts`: leaderboards and community goals computed from build manifests;
 * - `routes.ts`: the HTTP routes.
 * @module
 */

import type Database from 'better-sqlite3';
import type { EventStore } from '../contracts/events.js';
import type { EventsModule, Services } from '../contracts/modules.js';
import { createEventsRouter } from './routes.js';
import { createStatsService, createStrictStats } from './stats.js';
import { createSqliteEventStore, type SqliteEventStoreOptions } from './store.js';

export { SqliteEventStore } from './store.js';

/** Creates the event store over `events.db` (schema: `./migrations/NNN_*.events.sql`). */
export function createEventStore(
  db: Database.Database,
  options?: SqliteEventStoreOptions,
): EventStore {
  return createSqliteEventStore(db, options);
}

/** Routes `POST/GET /api/events`, leaderboards and goals, plus the in-process `stats` service. */
export function createEventsModule(services: Services): EventsModule {
  const deps = {
    community: services.community,
    events: services.events,
    logger: services.logger.child('events'),
  };
  return {
    router: createEventsRouter({
      events: services.events,
      stats: createStrictStats(deps),
      apiReadToken: services.config.apiReadToken,
    }),
    stats: createStatsService(deps),
  };
}
