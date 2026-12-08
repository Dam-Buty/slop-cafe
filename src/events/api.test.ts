import { beforeEach, describe, expect, it } from 'vitest';
import type {
  EventBatchResponse,
  EventListResponse,
  GoalsResponse,
  LeaderboardResponse,
} from '../contracts/api.js';
import {
  MAX_BATCH_BYTES,
  MAX_EVENTS_PER_BATCH,
  MAX_PAYLOAD_BYTES,
  type SlopEvent,
} from '../contracts/events.js';
import type { CommunityGoalDefinition } from '../contracts/manifest.js';
import { openDatabases, runMigrations } from '../db.js';
import { createTestApp, InMemoryCommunityRepo } from '../testing/index.js';
import {
  ALICE,
  ANON_1,
  BOB,
  BUILD_A,
  BUILD_B,
  CAROL,
  completed,
  JOURNAL,
  MANIFEST,
  poured,
  SLUG,
} from './fixtures.js';
import { createEventStore } from './index.js';

const READ_TOKEN = 'dev-read-token';
const GOALS = MANIFEST.community_goals as [CommunityGoalDefinition, CommunityGoalDefinition];

async function setup({ deploy = true } = {}) {
  const db = openDatabases(':memory:');
  runMigrations(db);
  const events = createEventStore(db.events);
  const community = new InMemoryCommunityRepo();
  await community.createSlop({ slug: SLUG, title: 'Éteindre le soleil', premise: 'Cracher' });
  if (deploy) {
    await community.addBuild(SLUG, { hash: BUILD_A, manifest: MANIFEST });
    await community.addBuild(SLUG, {
      hash: BUILD_B,
      manifest: { ...MANIFEST, leaderboards: MANIFEST.leaderboards?.slice(0, 1) },
    });
    await community.setCurrentBuild(SLUG, BUILD_A);
  }
  await community.upsertMember({ discord_user_id: ALICE, username: 'alice', avatar_url: 'a.png' });
  await community.upsertMember({ discord_user_id: BOB, username: 'bob' });
  const { app, stats, services } = createTestApp({ db, events, community });
  return { app, stats, services, events, community };
}

type App = Awaited<ReturnType<typeof setup>>['app'];

const post = (app: App, body: unknown, headers: Record<string, string> = {}) =>
  app.request('/api/events', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...headers },
  });

const read = (app: App, query = '', token: string | null = READ_TOKEN) =>
  app.request(`/api/events${query}`, {
    headers: token === null ? {} : { authorization: `Bearer ${token}` },
  });

describe('POST /api/events', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    ctx = await setup();
  });

  it('stores valid events with server-generated id and received_at', async () => {
    const before = Date.now();
    const res = await post(ctx.app, {
      events: [{ ...completed(ALICE, 42), id: 'forged', received_at: 0, extra: 'dropped' }],
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ accepted: 1, rejected: [] });
    const [stored] = await ctx.events.query({});
    expect(stored?.id).not.toBe('forged');
    expect(stored?.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(stored?.received_at).toBeGreaterThanOrEqual(before);
    expect(stored).not.toHaveProperty('extra');
    expect(stored).toMatchObject(completed(ALICE, 42));
  });

  it('keeps the valid events of a batch and lists the rejected ones', async () => {
    const res = await post(ctx.app, {
      events: [
        completed(ALICE, 1),
        { ...completed(ALICE, 1), type: 'sun_extinguished' }, // custom without x.
        { ...completed(ALICE, 1), type: 'x.' },
        completed(ALICE, -1),
        { ...completed(ALICE, 1), payload: { duration_s: '12' } },
        { ...completed(ALICE, 1), slop: 'Not A Slug' },
        { ...completed(ALICE, 1), build: 'xyz' },
        { ...completed(ALICE, 1), player: '' },
        { ...completed(ALICE, 1), player: `anon_${'x'.repeat(60)}` },
        { ...completed(ALICE, 1), ts: 'now' },
        { ...completed(ALICE, 1), payload: [1] },
        { type: 'score', slop: SLUG, build: BUILD_A, player: BOB, ts: 0, payload: { name: 'x' } },
        { type: 'milestone', slop: SLUG, build: BUILD_A, player: BOB, ts: 0, payload: {} },
        { type: 'heartbeat', slop: SLUG, build: BUILD_A, player: BOB, ts: 0, payload: {} },
        'not an event',
        poured(ANON_1, 3),
        { type: 'session_start', slop: SLUG, build: BUILD_A, player: ANON_1, ts: 0 },
        { ...poured(BOB, 1), payload: { blob: 'x'.repeat(MAX_PAYLOAD_BYTES) } },
      ],
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as EventBatchResponse;
    expect(body.accepted).toBe(3);
    expect(body.rejected.map((r) => r.index)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17,
    ]);
    expect(body.rejected.find((r) => r.index === 17)?.error).toMatch(/payload is \d+ bytes/);
    const stored = await ctx.events.query({});
    expect(stored.map((e) => e.type)).toEqual([
      'game_completed',
      'x.sun_extinguished',
      'session_start',
    ]);
    expect(stored[2]?.payload).toEqual({});
  });

  it('accepts JSON sent as text/plain (sendBeacon)', async () => {
    const res = await post(
      ctx.app,
      { events: [completed(BOB, 5)] },
      { 'content-type': 'text/plain;charset=UTF-8' },
    );
    expect(await res.json()).toEqual({ accepted: 1, rejected: [] });
  });

  it('rejects malformed bodies with 400', async () => {
    for (const body of ['{nope', '[]', '{"events": {}}', 'null']) {
      const res = await post(ctx.app, body);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('bad_request');
    }
  });

  it('rejects oversized batches with 413', async () => {
    const tooMany = await post(ctx.app, {
      events: Array.from({ length: MAX_EVENTS_PER_BATCH + 1 }, () => completed(ALICE, 1)),
    });
    expect(tooMany.status).toBe(413);
    expect(await tooMany.json()).toMatchObject({ error: { code: 'payload_too_large' } });

    const tooBig = await post(ctx.app, {
      events: [{ ...poured(ALICE, 1), payload: { pad: 'x'.repeat(MAX_BATCH_BYTES) } }],
    });
    expect(tooBig.status).toBe(413);
    expect(await ctx.events.query({})).toHaveLength(0);
  });
});

describe('GET /api/events', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let journal: SlopEvent[];
  beforeEach(async () => {
    ctx = await setup();
    journal = await ctx.events.append(JOURNAL);
  });

  it('requires the API_READ_TOKEN bearer token', async () => {
    for (const res of [
      await read(ctx.app, '', null),
      await read(ctx.app, '', 'wrong-token'),
      await ctx.app.request('/api/events', { headers: { authorization: READ_TOKEN } }),
    ]) {
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ error: { code: 'unauthorized' } });
    }
  });

  it('returns raw events, filtered', async () => {
    const res = await read(ctx.app, `?slop=${SLUG}&type=x.sun_extinguished&build=${BUILD_B}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as EventListResponse;
    expect(body).toEqual({ events: [journal[6]], next_cursor: null });

    const anon = (await (await read(ctx.app, `?player=${ANON_1}`)).json()) as EventListResponse;
    expect(anon.events).toHaveLength(2);
    const later = (await (
      await read(ctx.app, `?since=${Date.now() + 60_000}`)
    ).json()) as EventListResponse;
    expect(later.events).toEqual([]);
  });

  it('paginates with next_cursor', async () => {
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const query: string = `?slop=${SLUG}&limit=5${cursor ? `&after=${cursor}` : ''}`;
      const page = (await (await read(ctx.app, query)).json()) as EventListResponse;
      ids.push(...page.events.map((e) => e.id));
      cursor = page.next_cursor;
    } while (cursor);
    expect(ids).toEqual(journal.filter((e) => e.slop === SLUG).map((e) => e.id));
  });

  it('rejects invalid query parameters', async () => {
    for (const query of ['?limit=0', '?limit=1001', '?limit=ten', '?since=-1', '?type=nope']) {
      expect((await read(ctx.app, query)).status).toBe(400);
    }
  });
});

describe('GET /api/slops/:slug/leaderboards/:id', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    ctx = await setup();
    await ctx.events.append(JOURNAL);
  });

  const get = async (path: string) => {
    const res = await ctx.app.request(`/api/slops/${SLUG}/leaderboards/${path}`);
    return { status: res.status, body: (await res.json()) as LeaderboardResponse };
  };

  it('ranks asc from the current build manifest, with member names, without anonymous players', async () => {
    const { status, body } = await get('fastest');
    expect(status).toBe(200);
    expect(body).toEqual({
      slop: SLUG,
      leaderboard: MANIFEST.leaderboards?.[0],
      build: null,
      entries: [
        { rank: 1, player: ALICE, name: 'alice', avatar_url: 'a.png', value: 120 },
        { rank: 1, player: BOB, name: 'bob', avatar_url: null, value: 120 },
        { rank: 3, player: CAROL, name: CAROL, avatar_url: null, value: 500 },
      ],
    });
  });

  it('ranks desc on a sum', async () => {
    const { body } = await get('liters');
    expect(body.entries.map((e) => [e.rank, e.player, e.value])).toEqual([
      [1, ALICE, 40],
      [2, BOB, 25],
      [2, CAROL, 25],
    ]);
  });

  it('restricts to a build and reads that build manifest', async () => {
    const { body } = await get(`fastest?build=${BUILD_B}`);
    expect(body.build).toBe(BUILD_B);
    expect(body.entries.map((e) => e.player)).toEqual([BOB]);
    // Build B does not declare the liters leaderboard.
    expect((await get(`liters?build=${BUILD_B}`)).status).toBe(404);
    expect((await get(`liters?build=${BUILD_A}`)).body.entries[0]).toMatchObject({
      player: BOB,
      value: 25,
    });
  });

  it('counts linked anonymous events for the member', async () => {
    await ctx.events.linkAnonymousPlayer(ANON_1, CAROL);
    expect((await get('fastest')).body.entries[0]).toMatchObject({ player: CAROL, value: 10 });
  });

  it('honours limit', async () => {
    expect((await get('fastest?limit=1')).body.entries).toHaveLength(1);
    expect((await get('fastest?limit=0')).status).toBe(400);
    expect((await get('fastest?limit=101')).status).toBe(400);
  });

  it('answers 404 for an unknown slop, build or leaderboard', async () => {
    expect((await get('nope')).status).toBe(404);
    expect((await get('fastest?build=ccccccc')).status).toBe(404);
    const res = await ctx.app.request('/api/slops/unknown/leaderboards/fastest');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: { code: 'not_found', message: 'Slop "unknown" not found' },
    });
  });

  it('answers 404 before the first deploy', async () => {
    const fresh = await setup({ deploy: false });
    expect((await fresh.app.request(`/api/slops/${SLUG}/leaderboards/fastest`)).status).toBe(404);
  });
});

describe('GET /api/slops/:slug/goals', () => {
  it('computes community goals over all builds and all players', async () => {
    const ctx = await setup();
    await ctx.events.append(JOURNAL);
    const res = await ctx.app.request(`/api/slops/${SLUG}/goals`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      slop: SLUG,
      build: BUILD_A,
      goals: [
        { ...GOALS[0], value: 100, progress: 1, reached: true },
        // Alice, Bob, Carol and anon_1: distinct_players does not read the payload.
        { ...GOALS[1], value: 4, progress: 1, reached: true },
      ],
    } satisfies GoalsResponse);
  });

  it('reports partial progress', async () => {
    const ctx = await setup();
    await ctx.events.append([poured(ALICE, 25), completed(ANON_1, 3)]);
    const body = (await (
      await ctx.app.request(`/api/slops/${SLUG}/goals`)
    ).json()) as GoalsResponse;
    expect(body.goals.map((g) => [g.id, g.value, g.progress, g.reached])).toEqual([
      ['total-liters', 25, 0.25, false],
      ['finishers', 1, 1 / 3, false],
    ]);
  });

  it('skips a malformed goal instead of failing', async () => {
    const ctx = await setup({ deploy: false });
    await ctx.community.addBuild(SLUG, {
      hash: BUILD_A,
      manifest: {
        slop: SLUG,
        community_goals: [
          { id: 'broken', title: 'x', event: 'score', aggregate: 'sum', target: 1 },
          { id: 'sessions', title: 'y', event: 'session_start', aggregate: 'count', target: 10 },
        ],
      },
    });
    await ctx.community.setCurrentBuild(SLUG, BUILD_A);
    ctx.services.logger.warn = () => {};
    const body = (await (
      await ctx.app.request(`/api/slops/${SLUG}/goals`)
    ).json()) as GoalsResponse;
    expect(body.goals.map((g) => g.id)).toEqual(['sessions']);
  });

  it('returns no goals before the first deploy, and 404 for an unknown slop', async () => {
    const ctx = await setup({ deploy: false });
    expect(await (await ctx.app.request(`/api/slops/${SLUG}/goals`)).json()).toEqual({
      slop: SLUG,
      build: null,
      goals: [],
    });
    expect((await ctx.app.request('/api/slops/unknown/goals')).status).toBe(404);
  });
});

describe('stats service', () => {
  it('serves the same data in-process, null when unknown', async () => {
    const ctx = await setup();
    await ctx.events.append(JOURNAL);
    expect((await ctx.stats.leaderboard(SLUG, 'liters', { limit: 1 }))?.entries).toHaveLength(1);
    expect((await ctx.stats.goals(SLUG))?.goals).toHaveLength(2);
    expect(await ctx.stats.leaderboard(SLUG, 'nope')).toBeNull();
    expect(await ctx.stats.leaderboard('unknown', 'fastest')).toBeNull();
    expect(await ctx.stats.goals('unknown')).toBeNull();
  });
});
