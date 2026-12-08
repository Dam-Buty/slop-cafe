/**
 * Community module (L3): `CommunityRepo` on `community.db`.
 * @module
 */

import type Database from 'better-sqlite3';
import type { CommunityRepo } from '../contracts/community.js';
import { InMemoryCommunityRepo } from '../testing/fakes.js';

/**
 * Creates the repository over `community.db` (schema: `./migrations/`).
 *
 * TODO(L3): replace this in-memory stub with the SQLite implementation.
 */
export function createCommunityRepo(_db: Database.Database): CommunityRepo {
  return new InMemoryCommunityRepo();
}
