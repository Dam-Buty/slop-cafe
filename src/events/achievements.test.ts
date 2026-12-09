import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createBus } from '../bus.js';
import type { BusEvents } from '../contracts/bus.js';
import type { EventStore, IncomingEvent } from '../contracts/events.js';
import type { CommunityGoalDefinition } from '../contracts/manifest.js';
import { openDatabases, runMigrations } from '../db.js';
import { createLogger } from '../logger.js';
import { createTestApp, InMemoryCommunityRepo } from '../testing/index.js';
import { AchievementTracker } from './achievements.js';
import {
  ALICE,
  ANON_1,
  BOB,
  BUILD_A,
  BUILD_B,
  CAROL,
  completed,
  MANIFEST,
  poured,
  SLUG,
} from './fixtures.js';
import { createEventStore } from './index.js';

type Unlocked = BusEvents['achievement.unlocked'];

let community: InMemoryCommunityRepo;
let events: EventStore;
let tracker: AchievementTracker;
let unlocked: Unlocked[];
let now: Date;

beforeEach(async () => {
  const db = openDatabases(':memory:');
  runMigrations(db);
  const logger = createLogger('error');
  const bus = createBus(logger);
  community = new InMemoryCommunityRepo();
  events = createEventStore(db.events);
  now = new Date('2026-12-09T12:00:00.000Z');
  tracker = new AchievementTracker({
    db: db.community,
    community,
    events,
    bus,
    logger,
    now: () => now,
  });
  unlocked = [];
  bus.on('achievement.unlocked', (payload) => {
    unlocked.push(payload);
  });
  await community.createSlop({ slug: SLUG, title: 'Éteindre le soleil', premise: 'Cracher' });
  await community.addBuild(SLUG, { hash: BUILD_A, manifest: MANIFEST });
  await community.setCurrentBuild(SLUG, BUILD_A);
  await community.upsertMember({ discord_user_id: ALICE, username: 'alice' });
});

/** What the route does: append, then check. Awaits the bus handlers too. */
async function send(...batch: IncomingEvent[]) {
  await tracker.check(await events.append(batch));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const goalsUnlocked = () =>
  unlocked.flatMap(({ achievement }) => (achievement.kind === 'goal' ? [achievement] : []));
const completions = () =>
  unlocked.flatMap(({ achievement }) =>
    achievement.kind === 'game_completed' ? [achievement] : [],
  );

describe('community goals crossing their target', () => {
  it('are announced once, when the value reaches the target', async () => {
    await send(poured(ALICE, 60));
    expect(goalsUnlocked()).toEqual([]);

    await send(poured(BOB, 30), poured(ANON_1, 10));
    expect(goalsUnlocked()).toEqual([
      {
        kind: 'goal',
        goal: MANIFEST.community_goals?.[0],
        value: 100,
        build: BUILD_A,
        unlocked_at: '2026-12-09T12:00:00.000Z',
      },
    ]);
    expect(unlocked[0]?.slop.slug).toBe(SLUG);

    // Past the target: no news. The daily round is not involved at all.
    await send(poured(CAROL, 500));
    await send(poured(CAROL, 1));
    expect(goalsUnlocked()).toHaveLength(1);
  });

  it('are announced once even when two batches cross the target together', async () => {
    await send(poured(ALICE, 99));
    const [a, b] = await Promise.all([
      events.append([poured(BOB, 1)]),
      events.append([poured(CAROL, 1)]),
    ]);
    await Promise.all([tracker.check(a ?? []), tracker.check(b ?? [])]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(goalsUnlocked()).toHaveLength(1);
  });

  it('only computes the goals whose event is in the batch', async () => {
    const aggregate = vi.spyOn(events, 'aggregate');
    await send(completed(ANON_1, 10));
    expect(aggregate.mock.calls.map(([q]) => q.event)).toEqual(['game_completed']);
  });

  it('can be reached again when a later build raises the target', async () => {
    await send(poured(ALICE, 100));
    const raised = {
      ...MANIFEST,
      community_goals: [
        { ...(MANIFEST.community_goals?.[0] as CommunityGoalDefinition), target: 200 },
      ],
    };
    await community.addBuild(SLUG, { hash: BUILD_B, manifest: raised });
    await community.setCurrentBuild(SLUG, BUILD_B);
    await send(poured(ALICE, 50));
    expect(goalsUnlocked()).toHaveLength(1);
    await send(poured(ALICE, 50));
    expect(goalsUnlocked().map((a) => [a.goal.target, a.build])).toEqual([
      [100, BUILD_A],
      [200, BUILD_B],
    ]);
  });

  it('are not announced for an archived or unknown slop, nor without a build', async () => {
    await send({ ...poured(ALICE, 1000), slop: 'unknown-slop' });
    await community.createSlop({ slug: 'no-build', title: 'N', premise: 'P' });
    await send({ ...poured(ALICE, 1000), slop: 'no-build' });
    await community.updateSlop(SLUG, { status: 'archived' });
    await send(poured(ALICE, 1000));
    expect(unlocked).toEqual([]);
  });
});

describe('games finished', () => {
  it('are announced once per connected player, with their name when known', async () => {
    await send(completed(ALICE, 125), completed(ANON_1, 10));
    await send(completed(ALICE, 90));
    await send(completed(BOB, 300, BUILD_B));
    expect(completions()).toEqual([
      {
        kind: 'game_completed',
        player: ALICE,
        player_name: 'alice',
        duration_s: 125,
        build: BUILD_A,
        unlocked_at: '2026-12-09T12:00:00.000Z',
      },
      {
        kind: 'game_completed',
        player: BOB,
        player_name: null,
        duration_s: 300,
        build: BUILD_B,
        unlocked_at: '2026-12-09T12:00:00.000Z',
      },
    ]);
  });

  it('ignore anonymous players and malformed payloads', async () => {
    await send(completed(ANON_1, 10), {
      ...completed(CAROL, 1),
      payload: { duration_s: 'vite' },
    } as IncomingEvent);
    expect(completions()).toEqual([]);
  });
});

describe('history', () => {
  it('lists the achievements oldest first, recording already reached goals silently', async () => {
    await send(completed(ALICE, 125));
    // Reached before achievements existed: in the journal, never recorded.
    await events.append([poured(ALICE, 150)]);
    now = new Date('2026-12-10T08:00:00.000Z');

    const history = await tracker.history(SLUG);
    expect(history.map((a) => [a.kind, a.unlocked_at])).toEqual([
      ['game_completed', '2026-12-09T12:00:00.000Z'],
      ['goal', '2026-12-10T08:00:00.000Z'],
    ]);
    expect(unlocked).toHaveLength(1);

    // Already in the history: never news again.
    await send(poured(ALICE, 1));
    expect(goalsUnlocked()).toEqual([]);
    expect(await tracker.history(SLUG)).toEqual(history);
    expect(await tracker.history('unknown-slop')).toEqual([]);
  });
});

describe('POST /api/events', () => {
  it('announces achievements off the request path', async () => {
    const db = openDatabases(':memory:');
    runMigrations(db);
    const repo = new InMemoryCommunityRepo();
    await repo.createSlop({ slug: SLUG, title: 'Éteindre le soleil', premise: 'Cracher' });
    await repo.addBuild(SLUG, { hash: BUILD_A, manifest: MANIFEST });
    await repo.setCurrentBuild(SLUG, BUILD_A);
    const { app, services } = createTestApp({
      db,
      community: repo,
      events: createEventStore(db.events),
    });
    const seen: Unlocked[] = [];
    services.bus.on('achievement.unlocked', (payload) => {
      seen.push(payload);
    });

    const res = await app.request('/api/events', {
      method: 'POST',
      body: JSON.stringify({ events: [poured(ALICE, 100), completed(ALICE, 60)] }),
    });
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(seen).toHaveLength(2));
    expect(seen.map((s) => s.achievement.kind).sort()).toEqual(['game_completed', 'goal']);
  });
});
