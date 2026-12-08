import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { discoverMigrations, openDatabases, runMigrations } from './db.js';

function tempRoot(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'slop-migrations-'));
  for (const [path, sql] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), sql);
  }
  return root;
}

function tables(db: ReturnType<typeof openDatabases>['community']): string[] {
  return db
    .prepare<[], { name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
}

describe('migrations', () => {
  it('creates the initial community schema from the real migrations', () => {
    const dbs = openDatabases(':memory:');
    runMigrations(dbs);
    expect(tables(dbs.community)).toEqual(
      expect.arrayContaining(['builds', 'members', 'schema_migrations', 'slop_channels', 'slops']),
    );
    expect(tables(dbs.events)).toContain('schema_migrations');
  });

  it('applies each module in order, once, community first, on the declared database', () => {
    const root = tempRoot({
      'alpha/migrations/001_a.community.sql': 'CREATE TABLE alpha_a (id INTEGER) STRICT;',
      'alpha/migrations/002_b.events.sql': 'CREATE TABLE alpha_b (id INTEGER) STRICT;',
      'community/migrations/001_init.community.sql': 'CREATE TABLE core (id INTEGER) STRICT;',
      'zeta/migrations/001_z.community.sql': 'CREATE TABLE zeta (id INTEGER) STRICT;',
    });
    const dbs = openDatabases(':memory:');
    const applied = runMigrations(dbs, { root });
    expect(applied.map((m) => `${m.module}/${m.version}`)).toEqual([
      'community/1',
      'alpha/1',
      'zeta/1',
      'alpha/2',
    ]);
    expect(tables(dbs.community)).toEqual(expect.arrayContaining(['alpha_a', 'core', 'zeta']));
    expect(tables(dbs.events)).toContain('alpha_b');
    expect(runMigrations(dbs, { root })).toEqual([]);
  });

  it('numbers versions per module: two modules may both have 001', () => {
    const root = tempRoot({
      'one/migrations/001_x.community.sql': 'CREATE TABLE one_x (id INTEGER);',
      'two/migrations/001_x.community.sql': 'CREATE TABLE two_x (id INTEGER);',
    });
    expect(discoverMigrations(root)).toHaveLength(2);
  });

  it('rolls back a failing migration and reports it', () => {
    const root = tempRoot({
      'bad/migrations/001_bad.community.sql':
        'CREATE TABLE ok (id INTEGER); SELECT nope FROM missing;',
    });
    const dbs = openDatabases(':memory:');
    expect(() => runMigrations(dbs, { root })).toThrow(/bad\/1_bad on community\.db failed/);
    expect(tables(dbs.community)).not.toContain('ok');
  });

  it('rejects badly named files and duplicate versions', () => {
    expect(() => discoverMigrations(tempRoot({ 'm/migrations/1_init.sql': 'SELECT 1;' }))).toThrow(
      /Invalid migration file name/,
    );
    expect(() =>
      discoverMigrations(
        tempRoot({
          'm/migrations/001_a.community.sql': 'SELECT 1;',
          'm/migrations/001_b.events.sql': 'SELECT 1;',
        }),
      ),
    ).toThrow(/Duplicate migration version 1/);
  });

  it('opens file databases in WAL mode', () => {
    const dir = mkdtempSync(join(tmpdir(), 'slop-data-'));
    const dbs = openDatabases(join(dir, 'nested'));
    expect(dbs.community.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(dbs.events.pragma('foreign_keys', { simple: true })).toBe(1);
  });
});
