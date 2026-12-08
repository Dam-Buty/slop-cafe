/**
 * Leaderboards and community goals, computed generically from the manifest of a build and the event
 * journal. No game-specific code: everything comes from the `leaderboards` and `community_goals`
 * declared in `slop.json`.
 * @module
 */

import type {
  GoalProgress,
  GoalsResponse,
  LeaderboardEntry,
  LeaderboardResponse,
} from '../contracts/api.js';
import type { Build, CommunityRepo } from '../contracts/community.js';
import { AppError, NotFoundError } from '../contracts/errors.js';
import type { EventStore } from '../contracts/events.js';
import type { Logger } from '../contracts/logger.js';
import type { StatsService } from '../contracts/modules.js';

/** Default and maximum number of entries of a leaderboard served over HTTP. */
export const DEFAULT_LEADERBOARD_ENTRIES = 10;
export const MAX_LEADERBOARD_ENTRIES = 100;

export interface StatsDeps {
  community: CommunityRepo;
  events: EventStore;
  logger: Logger;
}

/**
 * Like {@link StatsService}, but throws {@link NotFoundError} (with a precise message) instead of
 * returning null. Used by the HTTP routes; {@link createStatsService} wraps it.
 */
export interface StrictStats {
  leaderboard(
    slug: string,
    leaderboardId: string,
    options?: { build?: string; limit?: number },
  ): Promise<LeaderboardResponse>;
  goals(slug: string): Promise<GoalsResponse>;
}

export function createStrictStats({ community, events, logger }: StatsDeps): StrictStats {
  return {
    async leaderboard(slug, leaderboardId, options = {}) {
      const slop = await community.getSlop(slug);
      if (!slop) throw new NotFoundError(`Slop "${slug}" not found`);

      let build: Build | null;
      if (options.build !== undefined) {
        build = await community.getBuild(slug, options.build);
        if (!build) throw new NotFoundError(`Build "${options.build}" not found for "${slug}"`);
      } else {
        build = await community.getCurrentBuild(slug);
        if (!build) throw new NotFoundError(`Slop "${slug}" has no build yet`);
      }

      const definition = build.manifest.leaderboards?.find((lb) => lb.id === leaderboardId);
      if (!definition) {
        throw new NotFoundError(`Leaderboard "${leaderboardId}" not found for "${slug}"`);
      }

      const rows = await events.leaderboard({
        slop: slug,
        build: options.build,
        event: definition.event,
        field: definition.field,
        order: definition.order,
        aggregate: definition.aggregate,
        limit: Math.min(
          Math.max(Math.trunc(options.limit ?? DEFAULT_LEADERBOARD_ENTRIES), 1),
          MAX_LEADERBOARD_ENTRIES,
        ),
      });

      const members = new Map(
        (await community.getMembers(rows.map((row) => row.player))).map((m) => [
          m.discord_user_id,
          m,
        ]),
      );
      const entries: LeaderboardEntry[] = rows.map((row) => {
        const member = members.get(row.player);
        return {
          rank: row.rank,
          player: row.player,
          name: member?.username ?? row.player,
          avatar_url: member?.avatar_url ?? null,
          value: row.value,
        };
      });

      return {
        slop: slug,
        leaderboard: definition,
        build: options.build ?? null,
        entries,
      };
    },

    async goals(slug) {
      const slop = await community.getSlop(slug);
      if (!slop) throw new NotFoundError(`Slop "${slug}" not found`);
      const build = await community.getCurrentBuild(slug);
      if (!build) return { slop: slug, build: null, goals: [] };

      const goals: GoalProgress[] = [];
      for (const definition of build.manifest.community_goals ?? []) {
        let value: number;
        try {
          value = await events.aggregate({
            slop: slug,
            event: definition.event,
            field: definition.field,
            aggregate: definition.aggregate,
          });
        } catch (error) {
          // A malformed goal must not hide the others.
          if (!(error instanceof AppError)) throw error;
          logger.warn('Skipping invalid community goal', {
            slop: slug,
            build: build.hash,
            goal: definition.id,
            error: error.message,
          });
          continue;
        }
        goals.push({ ...definition, ...goalProgress(value, definition.target) });
      }
      return { slop: slug, build: build.hash, goals };
    },
  };
}

/** `progress` (clamped to [0, 1]) and `reached` for a goal value. */
export function goalProgress(
  value: number,
  target: number,
): Pick<GoalProgress, 'value' | 'progress' | 'reached'> {
  const reached = value >= target;
  let progress: number;
  if (target > 0) progress = Math.min(Math.max(value / target, 0), 1);
  else progress = reached ? 1 : 0;
  return { value, progress, reached };
}

/** The {@link StatsService} given to the landing page and the Discord bot: null when unknown. */
export function createStatsService(deps: StatsDeps): StatsService {
  const strict = createStrictStats(deps);
  const orNull = async <T>(run: () => Promise<T>): Promise<T | null> => {
    try {
      return await run();
    } catch (error) {
      if (error instanceof NotFoundError) return null;
      throw error;
    }
  };
  return {
    leaderboard: (slug, id, options) => orNull(() => strict.leaderboard(slug, id, options)),
    goals: (slug) => orNull(() => strict.goals(slug)),
  };
}
