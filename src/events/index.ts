/**
 * Events module (L1): `EventStore` on `events.db`, `POST/GET /api/events`, leaderboards and goals.
 * @module
 */

import type Database from 'better-sqlite3';
import { Hono } from 'hono';
import type { EventStore } from '../contracts/events.js';
import type { AppEnv } from '../contracts/identity.js';
import type { EventsModule, Services } from '../contracts/modules.js';
import { InMemoryEventStore } from '../testing/fakes.js';

/**
 * Creates the event store over `events.db` (schema: `./migrations/NNN_*.events.sql`).
 *
 * TODO(L1): replace this in-memory stub with the SQLite implementation.
 */
export function createEventStore(_db: Database.Database): EventStore {
  return new InMemoryEventStore();
}

/** TODO(L1): routes `POST /api/events`, `GET /api/events`, leaderboards and goals; `stats`. */
export function createEventsModule(_services: Services): EventsModule {
  const router = new Hono<AppEnv>();
  return {
    router,
    stats: {
      leaderboard: async () => null,
      goals: async () => null,
    },
  };
}
