/**
 * Fictional event set for the events module tests: "put-out-the-sun", two builds, three Discord
 * members and two anonymous players.
 * @module
 */

import type { IncomingEvent } from '../contracts/events.js';
import type { Manifest } from '../contracts/manifest.js';

export const SLUG = 'put-out-the-sun';
export const BUILD_A = 'aaaaaaa';
export const BUILD_B = 'bbbbbbb';

export const ALICE = '100000000000000001';
export const BOB = '100000000000000002';
export const CAROL = '100000000000000003';
export const ANON_1 = 'anon_01JF3K9Q8Z7X6W5V4T3S2R1Q0P';
export const ANON_2 = 'anon_01JF3K9Q8Z7X6W5V4T3S2R1Q0Q';

/** The manifest of the brief, plus a `count` leaderboard and a few more goals. */
export const MANIFEST: Manifest = {
  slop: SLUG,
  events: {
    'x.sun_extinguished': {
      description: 'Le soleil est éteint',
      payload: { liters: 'number' },
    },
  },
  leaderboards: [
    {
      id: 'fastest',
      title: 'Plus rapide',
      event: 'game_completed',
      field: 'duration_s',
      order: 'asc',
    },
    {
      id: 'liters',
      title: 'Litres versés',
      event: 'x.sun_extinguished',
      field: 'liters',
      order: 'desc',
      aggregate: 'sum',
    },
    {
      id: 'most-milestones',
      title: 'Paliers',
      event: 'milestone',
      order: 'desc',
      aggregate: 'count',
    },
  ],
  community_goals: [
    {
      id: 'total-liters',
      title: 'Litres versés par la commu',
      event: 'x.sun_extinguished',
      field: 'liters',
      aggregate: 'sum',
      target: 100,
    },
    {
      id: 'finishers',
      title: 'Joueurs ayant fini',
      event: 'game_completed',
      aggregate: 'distinct_players',
      target: 3,
    },
  ],
};

export function event(
  player: string,
  type: IncomingEvent['type'],
  payload: Record<string, unknown>,
  build = BUILD_A,
): IncomingEvent {
  return { slop: SLUG, build, player, type, ts: 1_765_000_000_000, payload } as IncomingEvent;
}

export const completed = (player: string, duration_s: number, build = BUILD_A) =>
  event(player, 'game_completed', { duration_s }, build);

export const poured = (player: string, liters: number, build = BUILD_A) =>
  event(player, 'x.sun_extinguished', { liters }, build);

/**
 * The journal used by most tests:
 * - fastest (asc, best): Alice 120 (best of 300/120), Bob 120 (build B), Carol 500; anonymous 10;
 * - liters (desc, sum): Alice 40, Bob 25, Carol 25; anonymous 10;
 * - milestones (count): Alice 2, Carol 1.
 */
export const JOURNAL: IncomingEvent[] = [
  completed(ALICE, 300),
  completed(ALICE, 120),
  completed(BOB, 120, BUILD_B),
  completed(CAROL, 500),
  completed(ANON_1, 10),
  poured(ALICE, 15),
  poured(ALICE, 25, BUILD_B),
  poured(BOB, 25),
  poured(CAROL, 25),
  poured(ANON_1, 6),
  poured(ANON_2, 4),
  event(ALICE, 'milestone', { name: 'palier-1' }),
  event(ALICE, 'milestone', { name: 'palier-2' }),
  event(CAROL, 'milestone', { name: 'palier-1' }),
  // Ignored by numeric computations: missing or non-numeric field.
  event(BOB, 'x.sun_extinguished', { liters: 'lots' }),
  event(BOB, 'x.sun_extinguished', {}),
  event(BOB, 'game_completed', { duration_s: true }),
  // Another slop never leaks in.
  { ...completed(BOB, 1), slop: 'other-slop' },
];
