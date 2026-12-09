import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { CommunityRepo } from '../contracts/community.js';
import { ConflictError, NotFoundError } from '../contracts/errors.js';
import type { Manifest } from '../contracts/manifest.js';
import { openDatabases, runMigrations } from '../db.js';
import { InMemoryCommunityRepo } from '../testing/fakes.js';
import { createCommunityRepo } from './index.js';

const MANIFEST: Manifest = {
  slop: 'sun',
  leaderboards: [
    {
      id: 'fastest',
      title: 'Plus rapide',
      event: 'game_completed',
      field: 'duration_s',
      order: 'asc',
    },
  ],
};

function sqliteRepo(): CommunityRepo {
  const db = openDatabases(':memory:');
  runMigrations(db);
  return createCommunityRepo(db.community);
}

// The same contract suite runs against the SQLite repo and the in-memory double, so they stay in sync.
describe.each([
  ['SqliteCommunityRepo', sqliteRepo],
  ['InMemoryCommunityRepo', () => new InMemoryCommunityRepo()],
])('%s', (_name, makeRepo: () => CommunityRepo) => {
  describe('slops', () => {
    it('creates a slop with defaults', async () => {
      const repo = makeRepo();
      const slop = await repo.createSlop({ slug: 'sun', title: 'Soleil', premise: 'Cracher' });
      expect(slop).toMatchObject({
        slug: 'sun',
        title: 'Soleil',
        premise: 'Cracher',
        status: 'draft',
        discord_category_id: null,
        repo_url: null,
        current_build_hash: null,
      });
      expect(slop.id).toBeTypeOf('number');
      expect(slop.week).toMatch(/^\d{4}-\d{2}$/);
      expect(new Date(slop.created_at).toISOString()).toBe(slop.created_at);
      expect(await repo.getSlop('sun')).toEqual(slop);
      expect(await repo.getSlop('moon')).toBeNull();
    });

    it('rejects a duplicate slug with ConflictError', async () => {
      const repo = makeRepo();
      await repo.createSlop({ slug: 'sun', title: 'a', premise: 'b' });
      await expect(repo.createSlop({ slug: 'sun', title: 'c', premise: 'd' })).rejects.toThrow(
        ConflictError,
      );
    });

    it('lists newest first, filtered by status', async () => {
      const repo = makeRepo();
      await repo.createSlop({ slug: 'one', title: '1', premise: '', status: 'archived' });
      await repo.createSlop({ slug: 'two', title: '2', premise: '', status: 'active' });
      await repo.createSlop({ slug: 'three', title: '3', premise: '' });
      const slugs = async (status?: Parameters<CommunityRepo['listSlops']>[0]) =>
        (await repo.listSlops(status)).map((s) => s.slug);
      expect(await slugs()).toEqual(['three', 'two', 'one']);
      expect(await slugs({ status: 'draft' })).toEqual(['three']);
      expect(await slugs({ status: ['active', 'archived'] })).toEqual(['two', 'one']);
      expect(await slugs({ status: [] })).toEqual([]);
    });

    it('updates allowed fields only', async () => {
      const repo = makeRepo();
      await repo.createSlop({ slug: 'sun', title: 'a', premise: 'b', week: '2026-50' });
      const updated = await repo.updateSlop('sun', {
        status: 'active',
        discord_category_id: '123',
        repo_url: 'https://github.com/Slop-Cafe/sun',
      });
      expect(updated).toMatchObject({
        status: 'active',
        discord_category_id: '123',
        repo_url: 'https://github.com/Slop-Cafe/sun',
        title: 'a',
        week: '2026-50',
      });
      expect(await repo.updateSlop('sun', {})).toEqual(updated);
      expect(await repo.updateSlop('sun', { discord_category_id: null })).toMatchObject({
        discord_category_id: null,
      });
      await expect(repo.updateSlop('moon', { title: 'x' })).rejects.toThrow(NotFoundError);
    });
  });

  describe('channels', () => {
    it('sets, replaces, orders, finds and removes channels', async () => {
      const repo = makeRepo();
      const sun = await repo.createSlop({ slug: 'sun', title: 'a', premise: 'b' });
      await repo.setChannel('sun', 'votes', 'c-votes');
      await repo.setChannel('sun', 'game-design', 'c-gd-old');
      await repo.setChannel('sun', 'game-design', 'c-gd');
      expect(await repo.listChannels('sun')).toEqual([
        { slop_id: sun.id, kind: 'game-design', discord_channel_id: 'c-gd' },
        { slop_id: sun.id, kind: 'votes', discord_channel_id: 'c-votes' },
      ]);
      expect(await repo.findChannel('c-gd')).toEqual({
        slop: sun,
        channel: { slop_id: sun.id, kind: 'game-design', discord_channel_id: 'c-gd' },
      });
      expect(await repo.findChannel('c-gd-old')).toBeNull();
      await repo.removeChannel('sun', 'game-design');
      await repo.removeChannel('sun', 'last-build');
      expect((await repo.listChannels('sun')).map((c) => c.kind)).toEqual(['votes']);
    });

    it('rejects unknown slops with NotFoundError', async () => {
      const repo = makeRepo();
      await expect(repo.listChannels('moon')).rejects.toThrow(NotFoundError);
      await expect(repo.setChannel('moon', 'votes', 'x')).rejects.toThrow(NotFoundError);
      await expect(repo.removeChannel('moon', 'votes')).rejects.toThrow(NotFoundError);
    });
  });

  describe('builds', () => {
    it('adds builds, lists newest first and switches the current build', async () => {
      const repo = makeRepo();
      await repo.createSlop({ slug: 'sun', title: 'a', premise: 'b' });
      const first = await repo.addBuild('sun', { hash: 'aaaaaaa', manifest: MANIFEST });
      expect(first).toMatchObject({ hash: 'aaaaaaa', manifest: MANIFEST, notes: null });
      const second = await repo.addBuild('sun', {
        hash: 'bbbbbbb',
        manifest: { slop: 'sun' },
        notes: 'v2',
      });
      expect((await repo.listBuilds('sun')).map((b) => b.hash)).toEqual(['bbbbbbb', 'aaaaaaa']);
      expect(await repo.getBuild('sun', 'aaaaaaa')).toEqual(first);
      expect(await repo.getBuild('sun', 'ccccccc')).toBeNull();
      expect(await repo.getBuild('moon', 'aaaaaaa')).toBeNull();

      // addBuild does not change the current build.
      expect(await repo.getCurrentBuild('sun')).toBeNull();
      const slop = await repo.setCurrentBuild('sun', 'bbbbbbb');
      expect(slop.current_build_hash).toBe('bbbbbbb');
      expect(await repo.getCurrentBuild('sun')).toEqual(second);
      expect(await repo.getCurrentBuild('moon')).toBeNull();
    });

    it('rejects a duplicate hash and an unknown current build', async () => {
      const repo = makeRepo();
      await repo.createSlop({ slug: 'sun', title: 'a', premise: 'b' });
      await repo.createSlop({ slug: 'moon', title: 'a', premise: 'b' });
      await repo.addBuild('sun', { hash: 'aaaaaaa', manifest: MANIFEST });
      await expect(repo.addBuild('sun', { hash: 'aaaaaaa', manifest: MANIFEST })).rejects.toThrow(
        ConflictError,
      );
      // The same hash may exist for another slop.
      await repo.addBuild('moon', { hash: 'aaaaaaa', manifest: { slop: 'moon' } });
      await expect(repo.setCurrentBuild('sun', 'fffffff')).rejects.toThrow(NotFoundError);
      await expect(repo.addBuild('pluto', { hash: 'aaaaaaa', manifest: MANIFEST })).rejects.toThrow(
        NotFoundError,
      );
      await expect(repo.listBuilds('pluto')).rejects.toThrow(NotFoundError);
    });
  });

  describe('members', () => {
    it('upserts members and keeps created_at', async () => {
      const repo = makeRepo();
      const created = await repo.upsertMember({ discord_user_id: '1', username: 'alice' });
      expect(created).toMatchObject({ discord_user_id: '1', username: 'alice', avatar_url: null });
      const updated = await repo.upsertMember({
        discord_user_id: '1',
        username: 'alice2',
        avatar_url: 'a.png',
      });
      expect(updated).toEqual({ ...created, username: 'alice2', avatar_url: 'a.png' });
      expect(await repo.getMember('1')).toEqual(updated);
      expect(await repo.getMember('2')).toBeNull();
    });

    it('gets several members, skipping unknown ids', async () => {
      const repo = makeRepo();
      await repo.upsertMember({ discord_user_id: '1', username: 'alice' });
      await repo.upsertMember({ discord_user_id: '2', username: 'bob' });
      const members = await repo.getMembers(['2', '3', '1']);
      expect(members.map((m) => m.username).sort()).toEqual(['alice', 'bob']);
      expect(await repo.getMembers([])).toEqual([]);
    });
  });
});

describe('SqliteCommunityRepo persistence', () => {
  it('keeps the manifest as JSON and cascades nothing unexpected', async () => {
    const db = openDatabases(':memory:');
    runMigrations(db);
    const repo = createCommunityRepo(db.community);
    await repo.createSlop({ slug: 'sun', title: 'a', premise: 'b' });
    await repo.addBuild('sun', { hash: 'aaaaaaa', manifest: MANIFEST });
    const raw = db.community.prepare('SELECT manifest FROM builds').pluck().get() as string;
    expect(JSON.parse(raw)).toEqual(MANIFEST);
    // Another instance over the same database sees the data.
    expect(await createCommunityRepo(db.community).getBuild('sun', 'aaaaaaa')).toMatchObject({
      manifest: MANIFEST,
    });
  });
});

/** A community database with its migrations applied up to `version` (included), nothing after. */
function communityAt(version: number) {
  const db = openDatabases(':memory:');
  db.community.exec(`CREATE TABLE schema_migrations (
    module TEXT NOT NULL, version INTEGER NOT NULL, name TEXT NOT NULL, applied_at TEXT NOT NULL,
    PRIMARY KEY (module, version)) STRICT`);
  const files = ['001_init', '002_channel_kinds', '003_three_channels'].slice(0, version);
  for (const [i, name] of files.entries()) {
    db.community.exec(
      readFileSync(new URL(`./migrations/${name}.community.sql`, import.meta.url), 'utf8'),
    );
    db.community
      .prepare("INSERT INTO schema_migrations VALUES ('community', ?, ?, '2026-12-01')")
      .run(i + 1, name.slice(4));
  }
  db.community
    .prepare(
      "INSERT INTO slops (id, slug, title, premise, week) VALUES (1, 'sun', 'S', 'P', '2026-49')",
    )
    .run();
  return db;
}

describe('migration 003_three_channels (#30)', () => {
  it.each([
    ['#27', 2, ['gameplay', 'lore', 'progression', 'last-build', 'feedback', 'votes']],
    [
      '#27 (001 only)',
      1,
      ['game-design', 'scenario', 'mechanics', 'progression', 'playable-build', 'feedback'],
    ],
  ])('starts from scratch on a base with the channels of %s', async (_label, version, kinds) => {
    const db = communityAt(version);
    const insert = db.community.prepare(
      'INSERT INTO slop_channels (slop_id, kind, discord_channel_id) VALUES (1, ?, ?)',
    );
    for (const kind of kinds) insert.run(kind, `c-${kind}`);

    runMigrations(db);
    const repo = createCommunityRepo(db.community);
    expect(await repo.listChannels('sun')).toEqual([]);
    // The slop itself stays, and takes the new channel kinds.
    await repo.setChannel('sun', 'game-design', 'c-new');
    expect(() =>
      db.community
        .prepare(
          "INSERT INTO slop_channels (slop_id, kind, discord_channel_id) VALUES (1, 'gameplay', 'x')",
        )
        .run(),
    ).toThrow(/CHECK/);
  });
});

describe('migration 004_logbook (#38)', () => {
  it('keeps the channels of existing slops and accepts logbook', async () => {
    const db = communityAt(3);
    db.community
      .prepare(
        "INSERT INTO slops (id, slug, title, premise, week) VALUES (2, 'moon', 'M', 'P', '2026-50')",
      )
      .run();
    const insert = db.community.prepare(
      'INSERT INTO slop_channels (slop_id, kind, discord_channel_id) VALUES (?, ?, ?)',
    );
    for (const kind of ['game-design', 'last-build', 'votes']) {
      insert.run(1, kind, `sun-${kind}`);
      insert.run(2, kind, `moon-${kind}`);
    }
    expect(() => insert.run(1, 'logbook', 'sun-logbook')).toThrow(/CHECK/);

    runMigrations(db);
    const repo = createCommunityRepo(db.community);
    expect(await repo.listChannels('sun')).toEqual([
      { slop_id: 1, kind: 'game-design', discord_channel_id: 'sun-game-design' },
      { slop_id: 1, kind: 'last-build', discord_channel_id: 'sun-last-build' },
      { slop_id: 1, kind: 'votes', discord_channel_id: 'sun-votes' },
    ]);
    expect(await repo.listChannels('moon')).toHaveLength(3);

    await repo.setChannel('sun', 'logbook', 'sun-logbook');
    expect((await repo.listChannels('sun')).map((c) => c.kind)).toEqual([
      'game-design',
      'last-build',
      'votes',
      'logbook',
    ]);
    expect(await repo.findChannel('sun-logbook')).toMatchObject({ slop: { slug: 'sun' } });
    // Constraints survive the rebuild.
    expect(() => insert.run(1, 'feedback', 'x')).toThrow(/CHECK/);
    await expect(repo.setChannel('moon', 'logbook', 'sun-votes')).rejects.toThrow(/already/);
    db.community.prepare('DELETE FROM slops WHERE id = 2').run();
    expect(db.community.prepare('SELECT COUNT(*) FROM slop_channels').pluck().get()).toBe(4);
  });
});
