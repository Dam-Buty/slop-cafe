import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ValidationError } from '../contracts/errors.js';
import type { EventStore } from '../contracts/events.js';
import { openDatabase, openDatabases, runMigrations } from '../db.js';
import { InMemoryEventStore } from '../testing/fakes.js';
import {
  ALICE,
  ANON_1,
  ANON_2,
  BOB,
  BUILD_A,
  BUILD_B,
  CAROL,
  completed,
  event,
  JOURNAL,
  poured,
  SLUG,
} from './fixtures.js';
import { jsonPath, SqliteEventStore } from './store.js';

function sqliteStore(now?: () => number): SqliteEventStore {
  const dbs = openDatabases(':memory:');
  runMigrations(dbs);
  return new SqliteEventStore(dbs.events, { now });
}

const fastest = { slop: SLUG, event: 'game_completed', field: 'duration_s', order: 'asc' } as const;
const liters = {
  slop: SLUG,
  event: 'x.sun_extinguished',
  field: 'liters',
  order: 'desc',
  aggregate: 'sum',
} as const;

// The same behaviour is expected from the SQLite store and from the in-memory double other lots
// test against: run the shared suite on both.
describe.each([
  ['SqliteEventStore', () => sqliteStore()],
  ['InMemoryEventStore', () => new InMemoryEventStore()],
] as const)('%s', (_name, create: () => EventStore) => {
  let store: EventStore;
  beforeEach(async () => {
    store = create();
    await store.append(JOURNAL);
  });

  it('ranks asc on the best value, with shared ranks for ties, without anonymous players', async () => {
    expect(await store.leaderboard(fastest)).toEqual([
      { rank: 1, player: ALICE, value: 120 },
      { rank: 1, player: BOB, value: 120 },
      { rank: 3, player: CAROL, value: 500 },
    ]);
  });

  it('ranks desc on the best value', async () => {
    expect(await store.leaderboard({ ...fastest, order: 'desc' })).toEqual([
      { rank: 1, player: CAROL, value: 500 },
      { rank: 2, player: ALICE, value: 300 },
      { rank: 3, player: BOB, value: 120 },
    ]);
  });

  it('ranks on a per-player sum and ignores non-numeric fields', async () => {
    expect(await store.leaderboard(liters)).toEqual([
      { rank: 1, player: ALICE, value: 40 },
      { rank: 2, player: BOB, value: 25 },
      { rank: 2, player: CAROL, value: 25 },
    ]);
  });

  it('ranks on a count of events', async () => {
    expect(
      await store.leaderboard({
        slop: SLUG,
        event: 'milestone',
        order: 'desc',
        aggregate: 'count',
      }),
    ).toEqual([
      { rank: 1, player: ALICE, value: 2 },
      { rank: 2, player: CAROL, value: 1 },
    ]);
  });

  it('filters leaderboards by build', async () => {
    expect(await store.leaderboard({ ...fastest, build: BUILD_B })).toEqual([
      { rank: 1, player: BOB, value: 120 },
    ]);
    expect(await store.leaderboard({ ...liters, build: BUILD_A })).toEqual([
      { rank: 1, player: BOB, value: 25 },
      { rank: 1, player: CAROL, value: 25 },
      { rank: 3, player: ALICE, value: 15 },
    ]);
  });

  it('limits the number of rows', async () => {
    expect(await store.leaderboard({ ...fastest, limit: 1 })).toHaveLength(1);
  });

  it('aggregates community-wide, anonymous players included', async () => {
    const q = { slop: SLUG, event: 'x.sun_extinguished', field: 'liters' } as const;
    expect(await store.aggregate({ ...q, aggregate: 'sum' })).toBe(100);
    expect(await store.aggregate({ ...q, aggregate: 'max' })).toBe(25);
    expect(await store.aggregate({ ...q, aggregate: 'min' })).toBe(4);
    expect(await store.aggregate({ ...q, aggregate: 'count' })).toBe(8);
    expect(await store.aggregate({ ...q, aggregate: 'distinct_players' })).toBe(5);
    expect(await store.aggregate({ ...q, aggregate: 'sum', build: BUILD_B })).toBe(25);
    expect(await store.aggregate({ ...q, aggregate: 'sum', player: ALICE })).toBe(40);
  });

  it('returns 0 when nothing matches', async () => {
    const q = { slop: 'nothing', event: 'score', field: 'value' } as const;
    expect(await store.aggregate({ ...q, aggregate: 'sum' })).toBe(0);
    expect(await store.aggregate({ ...q, aggregate: 'max' })).toBe(0);
    expect(await store.aggregate({ ...q, aggregate: 'distinct_players' })).toBe(0);
  });

  it("counts a linked anonymous player's events as the member's", async () => {
    await store.linkAnonymousPlayer(ANON_1, CAROL);
    await store.linkAnonymousPlayer(ANON_1, CAROL); // idempotent
    expect((await store.leaderboard(fastest))[0]).toEqual({ rank: 1, player: CAROL, value: 10 });
    expect((await store.leaderboard(liters)).find((r) => r.player === CAROL)?.value).toBe(31);
    const q = { slop: SLUG, event: 'x.sun_extinguished', field: 'liters' } as const;
    expect(await store.aggregate({ ...q, aggregate: 'distinct_players' })).toBe(4);
    expect(await store.aggregate({ ...q, aggregate: 'sum', player: CAROL })).toBe(31);
    expect(await store.aggregate({ ...q, aggregate: 'sum', player: ANON_1 })).toBe(31);
    // Raw reads keep the ids as stored.
    expect((await store.query({ player: ANON_1 })).length).toBe(2);
  });

  it('queries raw events in reception order with combined filters', async () => {
    const all = await store.query({ slop: SLUG });
    expect(all).toHaveLength(JOURNAL.length - 1);
    expect(all.map((e) => e.id)).toEqual([...all.map((e) => e.id)].sort());
    expect(typeof all[0]?.received_at).toBe('number');

    const bob = await store.query({ slop: SLUG, player: BOB, type: 'x.sun_extinguished' });
    expect(bob.map((e) => e.payload)).toEqual(
      expect.arrayContaining([{ liters: 25 }, { liters: 'lots' }, {}]),
    );
    expect(await store.query({ build: BUILD_B })).toHaveLength(2);

    const page = await store.query({ slop: SLUG, limit: 5 });
    const next = await store.query({ slop: SLUG, limit: 5, after: page.at(-1)?.id });
    expect(next[0]?.id).toBe(all[5]?.id);
  });
});

describe('SqliteEventStore specifics', () => {
  it('stamps events with monotonic ULIDs and the server time, and filters on it', async () => {
    let clock = 1_000;
    const store = sqliteStore(() => clock);
    const first = await store.append([completed(ALICE, 1), completed(BOB, 2)]);
    clock = 2_000;
    const [late] = await store.append([completed(CAROL, 3)]);
    expect(first.map((e) => e.received_at)).toEqual([1_000, 1_000]);
    expect(first.map((e) => e.id)).toEqual(first.map((e) => e.id).sort());
    expect(new Set(first.map((e) => e.id)).size).toBe(2);
    expect(late?.received_at).toBe(2_000);
    expect(await store.query({ since: 2_000 })).toEqual([late]);
    expect(await store.query({ until: 2_000 })).toEqual(first);
    expect(await store.append([])).toEqual([]);
  });

  it('keeps the order of a batch and round-trips events', async () => {
    const store = sqliteStore();
    const stored = await store.append(JOURNAL);
    const read = await store.query({});
    expect(read).toEqual(stored);
    expect(read.map(({ id: _id, received_at: _r, ...rest }) => rest)).toEqual(JOURNAL);
  });

  it('reads dotted payload paths', async () => {
    const store = sqliteStore();
    await store.append([
      event(ALICE, 'score', { name: 'x', value: 0, stats: { liters: 7 } }),
      event(BOB, 'score', { name: 'x', value: 0, stats: { liters: 9 } }),
    ]);
    expect(
      await store.leaderboard({ slop: SLUG, event: 'score', field: 'stats.liters', order: 'desc' }),
    ).toEqual([
      { rank: 1, player: BOB, value: 9 },
      { rank: 2, player: ALICE, value: 7 },
    ]);
  });

  it('does not overflow on huge sums', async () => {
    const store = sqliteStore();
    await store.append([poured(ALICE, 2 ** 62), poured(ALICE, 2 ** 62), poured(ANON_2, 3.2e9)]);
    const q = { slop: SLUG, event: 'x.sun_extinguished', field: 'liters' } as const;
    expect(await store.aggregate({ ...q, aggregate: 'sum' })).toBeCloseTo(2 ** 63 + 3.2e9);
    expect((await store.leaderboard(liters))[0]?.value).toBeCloseTo(2 ** 63);
  });

  it('rejects missing or malformed fields', async () => {
    const store = sqliteStore();
    await expect(store.leaderboard({ ...fastest, field: undefined })).rejects.toThrow(
      ValidationError,
    );
    await expect(store.aggregate({ ...liters, aggregate: 'sum', field: '$.x' })).rejects.toThrow(
      /Invalid payload field/,
    );
    expect(jsonPath('stats.liters', 'test')).toBe('$."stats"."liters"');
  });

  it('keeps the first link of an anonymous id and only links anonymous ids to members', async () => {
    const store = sqliteStore();
    await store.append([completed(ANON_1, 10)]);
    await store.linkAnonymousPlayer(ANON_1, ALICE);
    await store.linkAnonymousPlayer(ANON_1, BOB);
    expect(await store.leaderboard(fastest)).toEqual([{ rank: 1, player: ALICE, value: 10 }]);
    await expect(store.linkAnonymousPlayer(BOB, ALICE)).rejects.toThrow(ValidationError);
    await expect(store.linkAnonymousPlayer(ANON_2, ANON_1)).rejects.toThrow(ValidationError);
  });

  describe('on disk', () => {
    let dir: string;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'slop-events-'));
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it('persists events across reopenings', async () => {
      const path = join(dir, 'events.db');
      const open = () => {
        const events = openDatabase(path);
        runMigrations({ community: openDatabase(':memory:'), events });
        return events;
      };
      const db = open();
      await new SqliteEventStore(db).append(JOURNAL);
      db.close();
      const reopened = open();
      expect(await new SqliteEventStore(reopened).query({})).toHaveLength(JOURNAL.length);
      reopened.close();
    });
  });
});
