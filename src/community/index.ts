/**
 * Community module (L3): `CommunityRepo` on `community.db`.
 * @module
 */

import type Database from 'better-sqlite3';
import type { CommunityRepo } from '../contracts/community.js';
import { SqliteCommunityRepo } from './repo.js';

export { SqliteCommunityRepo } from './repo.js';

/** Creates the repository over `community.db` (schema: `./migrations/`). */
export function createCommunityRepo(db: Database.Database): CommunityRepo {
  return new SqliteCommunityRepo(db);
}
