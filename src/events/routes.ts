/**
 * HTTP routes of the events module:
 * - `POST /api/events`: a batch of events from a game;
 * - `GET /api/events`: raw reading for analysis agents (Bearer `API_READ_TOKEN`);
 * - `GET /api/slops/:slug/leaderboards/:id` and `GET /api/slops/:slug/goals`.
 * @module
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import type {
  EventBatchResponse,
  EventListResponse,
  GoalsResponse,
  LeaderboardResponse,
} from '../contracts/api.js';
import { PayloadTooLargeError, UnauthorizedError, ValidationError } from '../contracts/errors.js';
import {
  type EventQuery,
  type EventStore,
  type IncomingEvent,
  isCoreEventType,
  isCustomEventType,
  MAX_BATCH_BYTES,
  MAX_EVENTS_PER_BATCH,
  type SlopEvent,
} from '../contracts/events.js';
import type { AppEnv } from '../contracts/identity.js';
import type { AppRouter } from '../contracts/modules.js';
import { DEFAULT_LEADERBOARD_ENTRIES, MAX_LEADERBOARD_ENTRIES, type StrictStats } from './stats.js';
import { MAX_QUERY_LIMIT } from './store.js';
import { isPlainObject, validateEvent } from './validation.js';

/** Default page size of `GET /api/events`. */
export const DEFAULT_EVENT_PAGE = 100;

export interface EventsRoutesDeps {
  events: EventStore;
  stats: StrictStats;
  /** `API_READ_TOKEN`. */
  apiReadToken: string;
  /** Called with the stored events of each batch, once appended. Must not throw nor block. */
  onAppended?: (stored: SlopEvent[]) => void;
}

export function createEventsRouter({
  events,
  stats,
  apiReadToken,
  onAppended,
}: EventsRoutesDeps): AppRouter {
  const router = new Hono<AppEnv>();

  router.post(
    '/api/events',
    bodyLimit({
      maxSize: MAX_BATCH_BYTES,
      onError: () => {
        throw new PayloadTooLargeError(`Batch body larger than ${MAX_BATCH_BYTES} bytes`);
      },
    }),
    async (c) => {
      // sendBeacon may post JSON as text/plain: parse the raw text whatever the content type.
      let body: unknown;
      try {
        body = JSON.parse(await c.req.text());
      } catch {
        throw new ValidationError('Body must be JSON: { "events": [...] }');
      }
      if (!isPlainObject(body) || !Array.isArray(body.events)) {
        throw new ValidationError('Body must be an object with an "events" array');
      }
      if (body.events.length > MAX_EVENTS_PER_BATCH) {
        throw new PayloadTooLargeError(
          `Batch has ${body.events.length} events, more than ${MAX_EVENTS_PER_BATCH}`,
        );
      }

      const valid: IncomingEvent[] = [];
      const rejected: EventBatchResponse['rejected'] = [];
      body.events.forEach((raw, index) => {
        const result = validateEvent(raw);
        if (result.ok) valid.push(result.event);
        else rejected.push({ index, error: result.error });
      });
      const stored = await events.append(valid);
      if (stored.length > 0) onAppended?.(stored);
      return c.json<EventBatchResponse>({ accepted: valid.length, rejected });
    },
  );

  router.get('/api/events', requireToken(apiReadToken), async (c) => {
    const q = c.req.query();
    const filter: EventQuery = {};
    for (const key of ['slop', 'build', 'player', 'after'] as const) {
      if (q[key]) filter[key] = q[key];
    }
    if (q.type) {
      if (!isCoreEventType(q.type) && !isCustomEventType(q.type)) {
        throw new ValidationError(`Invalid event type "${q.type}"`);
      }
      filter.type = q.type;
    }
    if (q.since) filter.since = parseInteger('since', q.since, 0);
    if (q.until) filter.until = parseInteger('until', q.until, 0);
    const limit = q.limit ? parseInteger('limit', q.limit, 1, MAX_QUERY_LIMIT) : DEFAULT_EVENT_PAGE;
    filter.limit = limit;

    const page = await events.query(filter);
    const last = page.at(-1);
    return c.json<EventListResponse>({
      events: page,
      next_cursor: page.length === limit && last ? last.id : null,
    });
  });

  router.get('/api/slops/:slug/leaderboards/:id', async (c) => {
    const build = c.req.query('build') || undefined;
    const rawLimit = c.req.query('limit');
    const limit = rawLimit
      ? parseInteger('limit', rawLimit, 1, MAX_LEADERBOARD_ENTRIES)
      : DEFAULT_LEADERBOARD_ENTRIES;
    return c.json<LeaderboardResponse>(
      await stats.leaderboard(c.req.param('slug'), c.req.param('id'), { build, limit }),
    );
  });

  router.get('/api/slops/:slug/goals', async (c) =>
    c.json<GoalsResponse>(await stats.goals(c.req.param('slug'))),
  );

  return router;
}

/** Rejects the request with 401 unless it carries `Authorization: Bearer <token>`. */
function requireToken(token: string) {
  const expected = digest(token);
  return createMiddleware<AppEnv>(async (c, next) => {
    const match = /^Bearer\s+(.+)$/i.exec(c.req.header('authorization') ?? '');
    if (!match || !timingSafeEqual(digest(match[1] as string), expected)) {
      throw new UnauthorizedError('A valid API_READ_TOKEN bearer token is required');
    }
    await next();
  });
}

/** SHA-256, so that tokens of different lengths can be compared in constant time. */
function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/** Parses a decimal integer query parameter within bounds, or throws a {@link ValidationError}. */
function parseInteger(name: string, raw: string, min: number, max = Number.MAX_SAFE_INTEGER) {
  const value = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new ValidationError(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}
