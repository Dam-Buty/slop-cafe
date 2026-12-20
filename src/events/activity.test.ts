import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { PlayerActivityResponse } from '../contracts/api.js';
import type { EventStore, IncomingEvent } from '../contracts/events.js';
import type { AppEnv } from '../contracts/identity.js';
import { openDatabases, runMigrations } from '../db.js';
import { createTestApp, InMemoryCommunityRepo, InMemoryEventStore } from '../testing/index.js';
import { ALICE, ANON_1, ANON_2, BUILD_A, BUILD_B, MANIFEST, SLUG } from './fixtures.js';
import { createEventStore } from './index.js';
import { createEventsRouter } from './routes.js';
import { createStrictStats } from './stats.js';

const DEV_BUILD = '0000000';

function event(
  player: string,
  build: string,
  type: IncomingEvent['type'],
  payload: Record<string, unknown> = {},
  slop = SLUG,
): IncomingEvent {
  return { slop, build, player, type, ts: 1, payload } as IncomingEvent;
}

/** One SQLite store and one in-memory store, so that both implementations agree. */
function stores(): [string, () => EventStore][] {
  return [
    [
      'SqliteEventStore',
      () => {
        const db = openDatabases(':memory:');
        runMigrations(db);
        return createEventStore(db.events);
      },
    ],
    ['InMemoryEventStore', () => new InMemoryEventStore()],
  ];
}

describe.each(stores())('%s.playerActivity', (_name, create) => {
  it('groups one player’s events by build, with play time, sessions and highlights', async () => {
    const events = create();
    let clock = 1_000;
    if (events instanceof InMemoryEventStore) events.now = () => clock;
    const append = async (...batch: IncomingEvent[]) => {
      clock += 1_000;
      await events.append(batch);
    };
    await append(
      event(ANON_1, BUILD_A, 'session_start'),
      event(ANON_1, BUILD_A, 'heartbeat', { played_s: 30 }),
    );
    await append(
      event(ANON_1, BUILD_A, 'heartbeat', { played_s: 12 }),
      event(ANON_1, BUILD_A, 'milestone', { name: 'palier-1' }),
      event(ANON_1, BUILD_A, 'x.sun_extinguished', { liters: 3 }),
      event(ANON_1, BUILD_A, 'x.sun_extinguished', { liters: 4 }),
    );
    await append(
      event(ANON_1, BUILD_B, 'session_start'),
      event(ANON_1, BUILD_B, 'score', { name: 'combo', value: 7 }),
    );
    // Someone else, and another slop: not in the history.
    await append(event(ANON_2, BUILD_A, 'milestone', { name: 'palier-1' }));
    await append(event(ANON_1, BUILD_A, 'milestone', { name: 'ailleurs' }, 'other-slop'));

    const activity = await events.playerActivity({ slop: SLUG, player: ANON_1 });
    expect(activity.map((a) => a.build)).toEqual([BUILD_B, BUILD_A]); // latest played first
    const [b, a] = activity;
    expect(a).toMatchObject({
      build: BUILD_A,
      played_s: 42,
      sessions: 1,
      counts: { session_start: 1, heartbeat: 2, milestone: 1, 'x.sun_extinguished': 2 },
    });
    expect(a?.highlights.map((h) => [h.type, h.payload])).toEqual([
      ['milestone', { name: 'palier-1' }],
    ]);
    expect(b).toMatchObject({
      build: BUILD_B,
      played_s: 0,
      sessions: 1,
      counts: { session_start: 1, score: 1 },
    });
    expect(b?.highlights.map((h) => h.payload)).toEqual([{ name: 'combo', value: 7 }]);
    expect(a?.first_at).toBeLessThan(a?.last_at ?? 0);
  });

  it('follows anonymous links both ways', async () => {
    const events = create();
    await events.append([
      event(ANON_1, BUILD_A, 'milestone', { name: 'avant-connexion' }),
      event(ALICE, BUILD_A, 'milestone', { name: 'apres-connexion' }),
    ]);
    await events.linkAnonymousPlayer(ANON_1, ALICE);
    for (const player of [ALICE, ANON_1]) {
      const [activity] = await events.playerActivity({ slop: SLUG, player });
      expect(activity?.highlights.map((h) => h.payload.name).sort()).toEqual([
        'apres-connexion',
        'avant-connexion',
      ]);
    }
  });

  it('keeps the latest highlights only', async () => {
    const events = create();
    for (let i = 0; i < 5; i++)
      await events.append([event(ANON_1, BUILD_A, 'milestone', { name: `m${i}` })]);
    const [activity] = await events.playerActivity({
      slop: SLUG,
      player: ANON_1,
      highlightsPerBuild: 2,
    });
    expect(activity?.highlights.map((h) => h.payload.name)).toEqual(['m4', 'm3']);
    expect(activity?.counts.milestone).toBe(5);
  });

  it('is empty for a player who never played', async () => {
    expect(await create().playerActivity({ slop: SLUG, player: ANON_2 })).toEqual([]);
  });
});

describe('GET /api/slops/:slug/me/activity', () => {
  async function setup() {
    const db = openDatabases(':memory:');
    runMigrations(db);
    const events = createEventStore(db.events);
    const community = new InMemoryCommunityRepo();
    await community.createSlop({ slug: SLUG, title: 'Éteindre le soleil', premise: 'Cracher' });
    await community.addBuild(SLUG, { hash: BUILD_A, manifest: MANIFEST, notes: 'Le seau' });
    await community.addBuild(SLUG, { hash: BUILD_B, manifest: MANIFEST });
    await community.setCurrentBuild(SLUG, BUILD_B);
    await community.upsertMember({ discord_user_id: ALICE, username: 'alice' });
    const { app } = createTestApp({ db, events, community });
    return { app, events, community };
  }

  it('returns an anonymous player’s history, grouped by build, newest deployment first', async () => {
    const { app, events } = await setup();
    await events.append([
      event(ANON_1, DEV_BUILD, 'milestone', { name: 'en-dev' }),
      event(ANON_1, BUILD_A, 'session_start'),
      event(ANON_1, BUILD_A, 'heartbeat', { played_s: 90 }),
      event(ANON_1, BUILD_A, 'x.sun_extinguished', { liters: 1 }),
      event(ANON_1, BUILD_A, 'x.undeclared'),
      event(ANON_1, BUILD_A, 'x.undeclared'),
      event(ANON_1, BUILD_B, 'game_completed', { duration_s: 600 }),
    ]);

    const res = await app.request(`/api/slops/${SLUG}/me/activity?anon_id=${ANON_1}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as PlayerActivityResponse;
    expect(body.player).toEqual({ id: ANON_1, name: null, connected: false });
    expect(body.current_build).toBe(BUILD_B);
    expect(body.builds.map((b) => [b.hash, b.current, b.url])).toEqual([
      [BUILD_B, true, `/play/${SLUG}/b/${BUILD_B}/`],
      [BUILD_A, false, `/play/${SLUG}/b/${BUILD_A}/`],
      [DEV_BUILD, false, null],
    ]);
    const a = body.builds[1];
    expect(a).toMatchObject({ notes: 'Le seau', played_s: 90, sessions: 1 });
    expect(a?.deployed_at).toEqual(expect.any(String));
    // Bookkeeping types left out; descriptions from the manifest; most frequent first.
    expect(a?.counts).toEqual([
      { type: 'x.undeclared', count: 2, description: null },
      { type: 'x.sun_extinguished', count: 1, description: 'Le soleil est éteint' },
    ]);
    expect(body.builds[0]?.highlights).toEqual([
      {
        type: 'game_completed',
        ts: 1,
        received_at: expect.any(Number),
        payload: { duration_s: 600 },
      },
    ]);
    expect(body.builds[2]?.deployed_at).toBeNull();
  });

  it('requires a well-formed anon_id from anonymous visitors', async () => {
    const { app } = await setup();
    for (const query of ['', '?anon_id=', '?anon_id=100000000000000001', '?anon_id=anon_%3Cx%3E']) {
      expect((await app.request(`/api/slops/${SLUG}/me/activity${query}`)).status).toBe(400);
    }
  });

  it('is 404 for an unknown slop', async () => {
    const { app } = await setup();
    const res = await app.request(`/api/slops/nope/me/activity?anon_id=${ANON_1}`);
    expect(res.status).toBe(404);
  });

  it('uses the logged-in member, not anon_id, with the anonymous ids they claimed', async () => {
    const { events, community } = await setup();
    await events.append([
      event(ANON_1, BUILD_A, 'milestone', { name: 'avant' }),
      event(ALICE, BUILD_A, 'milestone', { name: 'apres' }),
      event(ANON_2, BUILD_A, 'milestone', { name: 'quelqu-un-d-autre' }),
    ]);
    await events.linkAnonymousPlayer(ANON_1, ALICE);
    const member = await community.getMember(ALICE);
    const app = new Hono<AppEnv>();
    app.use(async (c, next) => {
      c.set('viewer', { member });
      await next();
    });
    app.route(
      '/',
      createEventsRouter({
        events,
        community,
        stats: createStrictStats({ community, events, logger: silentLogger() }),
        apiReadToken: 'unused',
      }),
    );

    const res = await app.request(`/api/slops/${SLUG}/me/activity?anon_id=${ANON_2}`);
    const body = (await res.json()) as PlayerActivityResponse;
    expect(body.player).toEqual({ id: ALICE, name: 'alice', connected: true });
    expect(body.builds[0]?.highlights.map((h) => h.payload.name).sort()).toEqual([
      'apres',
      'avant',
    ]);
  });
});

function silentLogger() {
  const logger = { debug() {}, info() {}, warn() {}, error() {}, child: () => logger };
  return logger;
}
