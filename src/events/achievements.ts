/**
 * Achievements (#38): community goals that cross their target, and games finished by connected
 * players. Detected when events arrive (`POST /api/events`), recorded once each in the
 * `achievements` table of `community.db` (`./migrations/002_achievements.community.sql`), then
 * announced on the bus (`achievement.unlocked`) for the slop's `logbook`.
 *
 * A goal is detected at the moment its value reaches `target`, not by the daily goals round: only
 * batches carrying the goal's event type trigger a computation. Recording before announcing, with
 * the table's primary key as the arbiter, guarantees a single announcement even when two batches
 * cross the target at the same time.
 * @module
 */

import type Database from 'better-sqlite3';
import type { Achievement, Bus } from '../contracts/bus.js';
import type { CommunityRepo, Slop } from '../contracts/community.js';
import { AppError } from '../contracts/errors.js';
import { type EventStore, isAnonymousPlayer, type SlopEvent } from '../contracts/events.js';
import type { Logger } from '../contracts/logger.js';
import type { CommunityGoalDefinition } from '../contracts/manifest.js';
import type { AchievementLog } from '../contracts/modules.js';
import { goalProgress } from './stats.js';

export interface AchievementTrackerOptions {
  /** `community.db`, holding the `achievements` table. */
  db: Database.Database;
  community: CommunityRepo;
  events: EventStore;
  bus: Bus;
  logger: Logger;
  /** Clock, for tests. */
  now?: () => Date;
}

interface AchievementRow {
  achievement: string;
}

/** Unique key of an achievement within its slop. */
export function achievementKey(achievement: Achievement): string {
  return achievement.kind === 'goal'
    ? goalKey(achievement.goal)
    : `game_completed:${achievement.player}`;
}

function goalKey(goal: CommunityGoalDefinition): string {
  return `goal:${goal.id}:${goal.target}`;
}

export class AchievementTracker implements AchievementLog {
  private readonly db: Database.Database;
  private readonly community: CommunityRepo;
  private readonly events: EventStore;
  private readonly bus: Bus;
  private readonly logger: Logger;
  private readonly now: () => Date;

  constructor(options: AchievementTrackerOptions) {
    this.db = options.db;
    this.community = options.community;
    this.events = options.events;
    this.bus = options.bus;
    this.logger = options.logger;
    this.now = options.now ?? (() => new Date());
  }

  /**
   * Looks for achievements in freshly stored events and announces the new ones. Never rejects:
   * failures are logged (the events themselves are already safe in the journal).
   */
  async check(stored: readonly SlopEvent[]): Promise<void> {
    const bySlop = new Map<string, SlopEvent[]>();
    for (const event of stored) {
      const list = bySlop.get(event.slop) ?? [];
      list.push(event);
      bySlop.set(event.slop, list);
    }
    for (const [slug, events] of bySlop) {
      try {
        await this.checkSlop(slug, events);
      } catch (error) {
        this.logger.error('Could not check achievements', { slop: slug, error });
      }
    }
  }

  async history(slug: string): Promise<Achievement[]> {
    const slop = await this.community.getSlop(slug);
    if (!slop) return [];
    const build = await this.community.getCurrentBuild(slug);
    for (const goal of build?.manifest.community_goals ?? []) {
      const value = await this.goalValue(slug, build?.hash ?? '', goal);
      if (value !== null && goalProgress(value, goal.target).reached) {
        this.record(slug, {
          kind: 'goal',
          goal,
          value,
          build: build?.hash ?? '',
          unlocked_at: this.now().toISOString(),
        });
      }
    }
    return this.db
      .prepare<[string], AchievementRow>(
        'SELECT achievement FROM achievements WHERE slop = ? ORDER BY unlocked_at, rowid',
      )
      .all(slug)
      .map((row) => JSON.parse(row.achievement) as Achievement);
  }

  private async checkSlop(slug: string, events: readonly SlopEvent[]): Promise<void> {
    const slop = await this.community.getSlop(slug);
    // Unknown slops are accepted by the journal; archived ones are no longer news.
    if (!slop || slop.status === 'archived') return;

    const completions = events.filter(
      (e) =>
        e.type === 'game_completed' &&
        !isAnonymousPlayer(e.player) &&
        typeof e.payload.duration_s === 'number',
    );
    if (completions.length > 0) {
      const names = new Map(
        (await this.community.getMembers(completions.map((e) => e.player))).map((m) => [
          m.discord_user_id,
          m.username,
        ]),
      );
      for (const event of completions) {
        await this.unlock(slop, {
          kind: 'game_completed',
          player: event.player,
          player_name: names.get(event.player) ?? null,
          duration_s: event.payload.duration_s as number,
          build: event.build,
          unlocked_at: this.now().toISOString(),
        });
      }
    }

    const types = new Set<string>(events.map((e) => e.type));
    const build = await this.community.getCurrentBuild(slug);
    const goals = (build?.manifest.community_goals ?? []).filter((g) => types.has(g.event));
    for (const goal of goals) {
      if (this.isRecorded(slug, goalKey(goal))) continue;
      const value = await this.goalValue(slug, build?.hash ?? '', goal);
      if (value === null || !goalProgress(value, goal.target).reached) continue;
      await this.unlock(slop, {
        kind: 'goal',
        goal,
        value,
        build: build?.hash ?? '',
        unlocked_at: this.now().toISOString(),
      });
    }
  }

  /** The goal's current value, or null for a malformed goal (logged, like the goals route). */
  private async goalValue(
    slug: string,
    build: string,
    goal: CommunityGoalDefinition,
  ): Promise<number | null> {
    try {
      return await this.events.aggregate({
        slop: slug,
        event: goal.event,
        field: goal.field,
        aggregate: goal.aggregate,
      });
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      this.logger.warn('Skipping invalid community goal', {
        slop: slug,
        build,
        goal: goal.id,
        error: error.message,
      });
      return null;
    }
  }

  /** Records the achievement and, if it is new, announces it. */
  private async unlock(slop: Slop, achievement: Achievement): Promise<void> {
    if (!this.record(slop.slug, achievement)) return;
    this.logger.info('Achievement unlocked', {
      slop: slop.slug,
      achievement: achievementKey(achievement),
    });
    void this.bus.emit('achievement.unlocked', { slop, achievement });
  }

  /** Inserts the achievement unless already recorded. True if it was new. */
  private record(slug: string, achievement: Achievement): boolean {
    const result = this.db
      .prepare(
        `INSERT INTO achievements (slop, key, unlocked_at, achievement) VALUES (?, ?, ?, ?)
         ON CONFLICT (slop, key) DO NOTHING`,
      )
      .run(slug, achievementKey(achievement), achievement.unlocked_at, JSON.stringify(achievement));
    return result.changes === 1;
  }

  private isRecorded(slug: string, key: string): boolean {
    return (
      this.db.prepare('SELECT 1 FROM achievements WHERE slop = ? AND key = ?').get(slug, key) !==
      undefined
    );
  }
}
