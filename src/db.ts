/**
 * SQLite databases and the migration runner.
 *
 * **Migrations live with the module that owns them**, in `src/<module>/migrations/`, and are named
 * `NNN_description.<database>.sql`, where `<database>` is `community` or `events`:
 *
 * ```
 * src/community/migrations/001_init.community.sql
 * src/events/migrations/001_init.events.sql
 * src/credits/migrations/001_cache.community.sql
 * ```
 *
 * Versions are numbered **per module**, so parallel lots never collide. Each database has a
 * `schema_migrations (module, version)` table. At startup, pending migrations are applied in order:
 * the `community` module first (it owns the core schema), then the other modules alphabetically,
 * each by ascending version. Each file runs in its own transaction. Never edit an applied migration:
 * add a new one.
 *
 * Owned by L0, frozen after merge.
 * @module
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import type { Logger } from './contracts/logger.js';
import type { Databases } from './contracts/modules.js';

/** The databases a migration can target. */
export const DATABASE_NAMES = ['community', 'events'] as const;
export type DatabaseName = (typeof DATABASE_NAMES)[number];

/** Directory scanned for `<module>/migrations/` folders: `src/` under tsx, `dist/` once built. */
export const DEFAULT_MIGRATIONS_ROOT = dirname(fileURLToPath(import.meta.url));

/** File name pattern of a migration: `NNN_description.<database>.sql`. */
export const MIGRATION_FILENAME = /^(\d{3,})_([a-z0-9][a-z0-9_-]*)\.(community|events)\.sql$/;

/** A migration file found on disk. */
export interface Migration {
  module: string;
  version: number;
  name: string;
  database: DatabaseName;
  path: string;
}

/**
 * Opens (and creates if needed) a SQLite database with the project's pragmas: WAL journal, foreign
 * keys on, NORMAL sync, 5 s busy timeout. Pass `':memory:'` for tests.
 */
export function openDatabase(path: string): Database.Database {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  if (path !== ':memory:') db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 5000');
  return db;
}

/** Opens `community.db` and `events.db` in `dataDir` (or both in memory when `dataDir` is `':memory:'`). */
export function openDatabases(dataDir: string): Databases {
  const path = (name: DatabaseName) =>
    dataDir === ':memory:' ? ':memory:' : join(dataDir, `${name}.db`);
  return { community: openDatabase(path('community')), events: openDatabase(path('events')) };
}

/** Lists every migration under `root/<module>/migrations/`. Throws on a badly named file or a duplicate version. */
export function discoverMigrations(root: string = DEFAULT_MIGRATIONS_ROOT): Migration[] {
  const migrations: Migration[] = [];
  for (const module of readdirSync(root)) {
    const dir = join(root, module, 'migrations');
    if (!existsSync(dir) || !statSync(dir).isDirectory()) continue;
    const seen = new Map<number, string>();
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.sql')) continue;
      const match = MIGRATION_FILENAME.exec(file);
      if (!match) {
        throw new Error(
          `Invalid migration file name "${module}/migrations/${file}": expected NNN_description.<community|events>.sql`,
        );
      }
      const version = Number(match[1]);
      const previous = seen.get(version);
      if (previous) {
        throw new Error(
          `Duplicate migration version ${version} in "${module}": ${previous} and ${file}`,
        );
      }
      seen.set(version, file);
      migrations.push({
        module,
        version,
        name: match[2] as string,
        database: match[3] as DatabaseName,
        path: join(dir, file),
      });
    }
  }
  return migrations.sort(compareMigrations);
}

function compareMigrations(a: Migration, b: Migration): number {
  if (a.module !== b.module) {
    if (a.module === 'community') return -1;
    if (b.module === 'community') return 1;
    return a.module < b.module ? -1 : 1;
  }
  return a.version - b.version;
}

/**
 * Applies pending migrations to both databases. Returns the migrations applied by this call.
 * A failing migration is rolled back and rethrown (the app must not start on a half-migrated schema).
 */
export function runMigrations(
  dbs: Databases,
  options: { root?: string; logger?: Logger } = {},
): Migration[] {
  const migrations = discoverMigrations(options.root);
  const applied: Migration[] = [];

  for (const database of DATABASE_NAMES) {
    const db = dbs[database];
    db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      module TEXT NOT NULL,
      version INTEGER NOT NULL,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL,
      PRIMARY KEY (module, version)
    ) STRICT`);
    const done = new Set(
      db
        .prepare<[], { module: string; version: number }>(
          'SELECT module, version FROM schema_migrations',
        )
        .all()
        .map((row) => `${row.module}:${row.version}`),
    );
    const record = db.prepare(
      'INSERT INTO schema_migrations (module, version, name, applied_at) VALUES (?, ?, ?, ?)',
    );

    for (const migration of migrations) {
      if (migration.database !== database || done.has(`${migration.module}:${migration.version}`)) {
        continue;
      }
      const sql = readFileSync(migration.path, 'utf8');
      try {
        db.transaction(() => {
          db.exec(sql);
          record.run(migration.module, migration.version, migration.name, new Date().toISOString());
        })();
      } catch (error) {
        throw new Error(
          `Migration ${migration.module}/${migration.version}_${migration.name} on ${database}.db failed: ${(error as Error).message}`,
          { cause: error },
        );
      }
      options.logger?.info(
        `Applied migration ${migration.module}/${migration.version}_${migration.name}`,
        {
          database,
        },
      );
      applied.push(migration);
    }
  }
  return applied;
}
