/**
 * SQLite implementation of {@link EventStore} on `events.db` (schema: `./migrations/`).
 *
 * This file is the only place where SQL on game events lives (BRIEF.md, "Décision : stockage des
 * événements"). Payloads are stored as JSON text and read with `json_extract()`.
 * @module
 */

import type Database from 'better-sqlite3';
import { monotonicFactory } from 'ulid';
import { ValidationError } from '../contracts/errors.js';
import {
  type AggregateQuery,
  ANONYMOUS_PLAYER_PREFIX,
  type EventQuery,
  type EventStore,
  HIGHLIGHT_EVENT_TYPES,
  type IncomingEvent,
  isAnonymousPlayer,
  type JsonObject,
  type LeaderboardQuery,
  type LeaderboardRow,
  type PlayerActivityQuery,
  type PlayerBuildActivity,
  type PlayerId,
  type SlopEvent,
} from '../contracts/events.js';

/** Maximum number of events returned by one {@link EventStore.query}. */
export const MAX_QUERY_LIMIT = 1000;

/** Default and maximum number of rows of one {@link EventStore.leaderboard}. */
export const DEFAULT_LEADERBOARD_LIMIT = 10;
export const MAX_LEADERBOARD_LIMIT = 1000;

/** Default and maximum number of highlights per build in {@link EventStore.playerActivity}. */
export const DEFAULT_HIGHLIGHTS_PER_BUILD = 50;
export const MAX_HIGHLIGHTS_PER_BUILD = 500;

/** Allowed payload field: keys of `[A-Za-z0-9_-]`, separated by dots (`duration_s`, `stats.liters`). */
export const FIELD_PATTERN = /^[A-Za-z0-9_-]{1,64}(?:\.[A-Za-z0-9_-]{1,64}){0,7}$/;

export interface SqliteEventStoreOptions {
  /** Clock used for `received_at` and ULIDs. Defaults to `Date.now`. */
  now?: () => number;
}

interface EventRow {
  id: string;
  slop: string;
  build: string;
  player: string;
  type: string;
  ts: number;
  received_at: number;
  payload: string;
}

interface TypeTotalRow {
  build: string;
  type: string;
  count: number;
  first_at: number;
  last_at: number;
  last_id: string;
  played_s: number;
}

/**
 * Effective player of an event: the member who claimed it if the id is a linked anonymous id.
 * Requires `events e LEFT JOIN player_links l ON l.anonymous_id = e.player`.
 */
const EFFECTIVE_PLAYER = 'COALESCE(l.member_id, e.player)';
const FROM_EVENTS = 'events e LEFT JOIN player_links l ON l.anonymous_id = e.player';

/** Keeps events whose `@path` payload field is a JSON number (not a string, boolean or null). */
const NUMERIC_FIELD = "json_type(e.payload, @path) IN ('integer', 'real')";

export class SqliteEventStore implements EventStore {
  private readonly now: () => number;
  private readonly nextId = monotonicFactory();
  private readonly insert: Database.Statement<
    [string, string, string, string, string, number, number, string]
  >;
  private readonly link: Database.Statement<[string, string, number]>;
  private readonly appendAll: (events: IncomingEvent[]) => SlopEvent[];

  constructor(
    private readonly db: Database.Database,
    options: SqliteEventStoreOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.insert = db.prepare(
      `INSERT INTO events (id, slop, build, player, type, ts, received_at, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    // First link wins: a member cannot take over an anonymous id another member already claimed.
    this.link = db.prepare(
      `INSERT INTO player_links (anonymous_id, member_id, linked_at) VALUES (?, ?, ?)
       ON CONFLICT (anonymous_id) DO NOTHING`,
    );
    this.appendAll = db.transaction((events: IncomingEvent[]) => {
      const receivedAt = this.now();
      return events.map((event) => {
        const stored = {
          ...event,
          id: this.nextId(receivedAt),
          received_at: receivedAt,
        } as SlopEvent;
        this.insert.run(
          stored.id,
          stored.slop,
          stored.build,
          stored.player,
          stored.type,
          stored.ts,
          stored.received_at,
          JSON.stringify(stored.payload),
        );
        return stored;
      });
    });
  }

  async append(events: IncomingEvent[]): Promise<SlopEvent[]> {
    if (events.length === 0) return [];
    return this.appendAll(events);
  }

  async query(filter: EventQuery): Promise<SlopEvent[]> {
    const where: string[] = [];
    const params: (string | number)[] = [];
    const eq = (column: string, value: string | undefined) => {
      if (value === undefined) return;
      where.push(`${column} = ?`);
      params.push(value);
    };
    eq('slop', filter.slop);
    eq('type', filter.type);
    eq('build', filter.build);
    eq('player', filter.player);
    if (filter.since !== undefined) {
      where.push('received_at >= ?');
      params.push(filter.since);
    }
    if (filter.until !== undefined) {
      where.push('received_at < ?');
      params.push(filter.until);
    }
    if (filter.after !== undefined) {
      where.push('id > ?');
      params.push(filter.after);
    }
    const limit = clamp(filter.limit ?? MAX_QUERY_LIMIT, 1, MAX_QUERY_LIMIT);
    const rows = this.db
      .prepare<(string | number)[], EventRow>(
        `SELECT id, slop, build, player, type, ts, received_at, payload FROM events
         ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY id LIMIT ${limit}`,
      )
      .all(...params);
    return rows.map(
      (row) => ({ ...row, payload: JSON.parse(row.payload) as JsonObject }) as SlopEvent,
    );
  }

  async leaderboard(query: LeaderboardQuery): Promise<LeaderboardRow[]> {
    const aggregate = query.aggregate ?? 'best';
    const direction = query.order === 'asc' ? 'ASC' : 'DESC';
    const params: Record<string, string | number> = {
      slop: query.slop,
      event: query.event,
      anonPrefix: ANONYMOUS_PLAYER_PREFIX,
      anonPrefixLength: ANONYMOUS_PLAYER_PREFIX.length,
    };
    const where = ['e.slop = @slop', 'e.type = @event'];
    if (query.build !== undefined) {
      where.push('e.build = @build');
      params.build = query.build;
    }

    let value = '1';
    let reduce = 'COUNT(*)';
    if (aggregate !== 'count') {
      params.path = jsonPath(query.field, `leaderboard aggregate "${aggregate}"`);
      value = 'json_extract(e.payload, @path)';
      where.push(NUMERIC_FIELD);
      // TOTAL() never overflows (SUM() raises on 64-bit integer overflow).
      if (aggregate === 'sum') reduce = 'TOTAL(value)';
      else reduce = query.order === 'asc' ? 'MIN(value)' : 'MAX(value)';
    }
    const limit = clamp(query.limit ?? DEFAULT_LEADERBOARD_LIMIT, 1, MAX_LEADERBOARD_LIMIT);

    // RANK() is computed over every player before LIMIT applies, so ties share their rank.
    const rows = this.db
      .prepare<[Record<string, string | number>], LeaderboardRow>(
        `WITH scored AS (
           SELECT ${EFFECTIVE_PLAYER} AS player, ${value} AS value
           FROM ${FROM_EVENTS}
           WHERE ${where.join(' AND ')}
         ),
         per_player AS (
           SELECT player, ${reduce} AS value FROM scored
           WHERE substr(player, 1, @anonPrefixLength) <> @anonPrefix
           GROUP BY player
         )
         SELECT RANK() OVER (ORDER BY value ${direction}) AS rank, player, value
         FROM per_player
         ORDER BY value ${direction}, player
         LIMIT ${limit}`,
      )
      .all(params);
    return rows.map((row) => ({ rank: row.rank, player: row.player, value: Number(row.value) }));
  }

  async aggregate(query: AggregateQuery): Promise<number> {
    const params: Record<string, string | number> = { slop: query.slop, event: query.event };
    const where = ['e.slop = @slop', 'e.type = @event'];
    if (query.build !== undefined) {
      where.push('e.build = @build');
      params.build = query.build;
    }
    if (query.player !== undefined) {
      where.push(
        `${EFFECTIVE_PLAYER} = COALESCE((SELECT member_id FROM player_links WHERE anonymous_id = @player), @player)`,
      );
      params.player = query.player;
    }

    let select: string;
    switch (query.aggregate) {
      case 'count':
        select = 'COUNT(*)';
        break;
      case 'distinct_players':
        select = `COUNT(DISTINCT ${EFFECTIVE_PLAYER})`;
        break;
      case 'sum':
      case 'max':
      case 'min': {
        params.path = jsonPath(query.field, `aggregate "${query.aggregate}"`);
        where.push(NUMERIC_FIELD);
        const fn = query.aggregate === 'sum' ? 'TOTAL' : query.aggregate.toUpperCase();
        select = `COALESCE(${fn}(json_extract(e.payload, @path)), 0)`;
        break;
      }
      default:
        throw new ValidationError(`Unknown aggregate "${String(query.aggregate)}"`);
    }

    const row = this.db
      .prepare<[Record<string, string | number>], { value: number }>(
        `SELECT ${select} AS value FROM ${FROM_EVENTS} WHERE ${where.join(' AND ')}`,
      )
      .get(params);
    return Number(row?.value ?? 0);
  }

  async playerActivity(query: PlayerActivityQuery): Promise<PlayerBuildActivity[]> {
    // The raw ids of the player: the member, and every anonymous id they claimed. Resolved first, so
    // that the queries below can use the `events_player` index.
    const resolved =
      this.db
        .prepare<[string], { member_id: string }>(
          'SELECT member_id FROM player_links WHERE anonymous_id = ?',
        )
        .get(query.player)?.member_id ?? query.player;
    const ids = [
      resolved,
      ...this.db
        .prepare<[string], { anonymous_id: string }>(
          'SELECT anonymous_id FROM player_links WHERE member_id = ?',
        )
        .all(resolved)
        .map((row) => row.anonymous_id),
    ];
    const players = ids.map(() => '?').join(', ');

    const totals = this.db
      .prepare<(string | number)[], TypeTotalRow>(
        `SELECT build, type, COUNT(*) AS count, MIN(received_at) AS first_at,
                MAX(received_at) AS last_at, MAX(id) AS last_id,
                TOTAL(CASE WHEN type = 'heartbeat' THEN json_extract(payload, '$.played_s') END)
                  AS played_s
         FROM events WHERE slop = ? AND player IN (${players})
         GROUP BY build, type`,
      )
      .all(query.slop, ...ids);
    if (totals.length === 0) return [];

    const perBuild = clamp(
      query.highlightsPerBuild ?? DEFAULT_HIGHLIGHTS_PER_BUILD,
      1,
      MAX_HIGHLIGHTS_PER_BUILD,
    );
    const types = HIGHLIGHT_EVENT_TYPES.map(() => '?').join(', ');
    const highlights = this.db
      .prepare<(string | number)[], EventRow>(
        `SELECT id, slop, build, player, type, ts, received_at, payload FROM (
           SELECT *, ROW_NUMBER() OVER (PARTITION BY build ORDER BY id DESC) AS position
           FROM events WHERE slop = ? AND player IN (${players}) AND type IN (${types})
         ) WHERE position <= ? ORDER BY id DESC`,
      )
      .all(query.slop, ...ids, ...HIGHLIGHT_EVENT_TYPES, perBuild);

    const builds = new Map<string, PlayerBuildActivity>();
    const lastIds = new Map<string, string>();
    for (const row of totals) {
      if (row.last_id > (lastIds.get(row.build) ?? '')) lastIds.set(row.build, row.last_id);
      let activity = builds.get(row.build);
      if (!activity) {
        activity = {
          build: row.build,
          played_s: 0,
          sessions: 0,
          first_at: row.first_at,
          last_at: row.last_at,
          counts: {},
          highlights: [],
        };
        builds.set(row.build, activity);
      }
      activity.counts[row.type as SlopEvent['type']] = row.count;
      activity.first_at = Math.min(activity.first_at, row.first_at);
      activity.last_at = Math.max(activity.last_at, row.last_at);
      if (row.type === 'heartbeat') activity.played_s = Number(row.played_s);
      if (row.type === 'session_start') activity.sessions = row.count;
    }
    for (const row of highlights) {
      builds
        .get(row.build)
        ?.highlights.push({ ...row, payload: JSON.parse(row.payload) as JsonObject } as SlopEvent);
    }
    // ULIDs sort by reception, even within one millisecond.
    const last = (activity: PlayerBuildActivity) => lastIds.get(activity.build) ?? '';
    return [...builds.values()].sort((a, b) => (last(a) < last(b) ? 1 : -1));
  }

  async linkAnonymousPlayer(anonymousId: PlayerId, memberId: PlayerId): Promise<void> {
    if (!isAnonymousPlayer(anonymousId)) {
      throw new ValidationError(`"${anonymousId}" is not an anonymous player id`);
    }
    if (isAnonymousPlayer(memberId)) {
      throw new ValidationError(`"${memberId}" is not a member id`);
    }
    this.link.run(anonymousId, memberId, this.now());
  }
}

/** Creates the SQLite event store. `db` must have the `events` migrations applied. */
export function createSqliteEventStore(
  db: Database.Database,
  options?: SqliteEventStoreOptions,
): SqliteEventStore {
  return new SqliteEventStore(db, options);
}

/** Turns a payload field (`stats.liters`) into a SQLite JSON path (`$."stats"."liters"`). */
export function jsonPath(field: string | undefined, usage: string): string {
  if (field === undefined || field === '') {
    throw new ValidationError(`A payload field is required for ${usage}`);
  }
  if (!FIELD_PATTERN.test(field)) {
    throw new ValidationError(`Invalid payload field "${field}"`);
  }
  return `$${field
    .split('.')
    .map((key) => `."${key}"`)
    .join('')}`;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return max;
  return Math.min(Math.max(Math.trunc(value), min), max);
}
