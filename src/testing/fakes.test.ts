import { describe, expect, it } from 'vitest';
import type { IncomingEvent } from '../contracts/events.js';
import { InMemoryCommunityRepo, InMemoryEventStore } from './fakes.js';

const base = { slop: 'sun', build: 'aaaaaaa', ts: 0 } as const;
const completed = (player: string, duration_s: number, build = 'aaaaaaa'): IncomingEvent => ({
  ...base,
  build,
  player,
  type: 'game_completed',
  payload: { duration_s },
});

describe('InMemoryEventStore', () => {
  it('ranks asc/desc with ties, excludes anonymous players, filters by build', async () => {
    const store = new InMemoryEventStore();
    await store.append([
      completed('1', 300),
      completed('1', 200),
      completed('2', 200),
      completed('3', 500, 'bbbbbbb'),
      completed('anon_x', 10),
    ]);
    const query = { slop: 'sun', event: 'game_completed', field: 'duration_s' } as const;
    expect(await store.leaderboard({ ...query, order: 'asc' })).toEqual([
      { rank: 1, player: '1', value: 200 },
      { rank: 1, player: '2', value: 200 },
      { rank: 3, player: '3', value: 500 },
    ]);
    expect((await store.leaderboard({ ...query, order: 'desc' }))[0]).toEqual({
      rank: 1,
      player: '3',
      value: 500,
    });
    expect(await store.leaderboard({ ...query, order: 'desc', build: 'bbbbbbb' })).toHaveLength(1);
  });

  it('counts linked anonymous events for the member', async () => {
    const store = new InMemoryEventStore();
    await store.append([completed('anon_x', 10), completed('1', 300)]);
    await store.linkAnonymousPlayer('anon_x', '1');
    expect(
      await store.leaderboard({
        slop: 'sun',
        event: 'game_completed',
        field: 'duration_s',
        order: 'asc',
      }),
    ).toEqual([{ rank: 1, player: '1', value: 10 }]);
  });

  it('aggregates community-wide', async () => {
    const store = new InMemoryEventStore();
    await store.append([completed('1', 1), completed('anon_x', 2), completed('1', 3)]);
    const q = { slop: 'sun', event: 'game_completed', field: 'duration_s' } as const;
    expect(await store.aggregate({ ...q, aggregate: 'sum' })).toBe(6);
    expect(await store.aggregate({ ...q, aggregate: 'max' })).toBe(3);
    expect(await store.aggregate({ ...q, aggregate: 'count' })).toBe(3);
    expect(await store.aggregate({ ...q, aggregate: 'distinct_players' })).toBe(2);
  });
});

describe('InMemoryCommunityRepo', () => {
  it('creates slops, rejects duplicates, tracks the current build', async () => {
    const repo = new InMemoryCommunityRepo();
    await repo.createSlop({ slug: 'sun', title: 'Sun', premise: 'Spit on it' });
    await expect(repo.createSlop({ slug: 'sun', title: 'x', premise: 'y' })).rejects.toThrow(
      /already exists/,
    );
    await repo.addBuild('sun', { hash: 'aaaaaaa', manifest: { slop: 'sun' } });
    await repo.setCurrentBuild('sun', 'aaaaaaa');
    expect((await repo.getCurrentBuild('sun'))?.hash).toBe('aaaaaaa');
    await expect(repo.setCurrentBuild('sun', 'bbbbbbb')).rejects.toThrow(/not found/);
  });
});
