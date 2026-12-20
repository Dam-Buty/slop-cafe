/**
 * In-memory doubles of the shared interfaces, for tests and for the module stubs until the real
 * implementations land (L1: `EventStore`, L3: `CommunityRepo`).
 *
 * They follow the contracts' documented behaviour closely enough to test against, but keep
 * everything in memory: nothing is persisted.
 * @module
 */

import { ulid } from 'ulid';
import type {
  Build,
  ChannelKind,
  CommunityRepo,
  Member,
  MemberInput,
  NewBuild,
  NewSlop,
  Slop,
  SlopChannel,
  SlopPatch,
  SlopStatus,
} from '../contracts/community.js';
import { CHANNEL_KINDS, isoWeek } from '../contracts/community.js';
import { ConflictError, NotFoundError } from '../contracts/errors.js';
import type {
  AggregateQuery,
  EventQuery,
  EventStore,
  IncomingEvent,
  LeaderboardQuery,
  LeaderboardRow,
  PlayerActivityQuery,
  PlayerBuildActivity,
  PlayerId,
  SlopEvent,
} from '../contracts/events.js';
import { HIGHLIGHT_EVENT_TYPES, isAnonymousPlayer } from '../contracts/events.js';

/** In-memory {@link CommunityRepo}. */
export class InMemoryCommunityRepo implements CommunityRepo {
  private slops: Slop[] = [];
  private channels: SlopChannel[] = [];
  private builds: Build[] = [];
  private members = new Map<string, Member>();
  private nextId = 1;

  async listSlops(filter: { status?: SlopStatus | SlopStatus[] } = {}): Promise<Slop[]> {
    const statuses = filter.status === undefined ? null : [filter.status].flat();
    return this.slops
      .filter((s) => !statuses || statuses.includes(s.status))
      .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id)
      .map((s) => ({ ...s }));
  }

  async getSlop(slug: string): Promise<Slop | null> {
    const slop = this.slops.find((s) => s.slug === slug);
    return slop ? { ...slop } : null;
  }

  async createSlop(input: NewSlop): Promise<Slop> {
    if (this.slops.some((s) => s.slug === input.slug)) {
      throw new ConflictError(`Slop "${input.slug}" already exists`);
    }
    const slop: Slop = {
      id: this.nextId++,
      slug: input.slug,
      title: input.title,
      premise: input.premise,
      week: input.week ?? isoWeek(),
      status: input.status ?? 'draft',
      discord_category_id: input.discord_category_id ?? null,
      repo_url: input.repo_url ?? null,
      current_build_hash: null,
      created_at: new Date().toISOString(),
    };
    this.slops.push(slop);
    return { ...slop };
  }

  async updateSlop(slug: string, patch: SlopPatch): Promise<Slop> {
    const slop = this.requireSlop(slug);
    Object.assign(slop, patch);
    return { ...slop };
  }

  async listChannels(slug: string): Promise<SlopChannel[]> {
    const slop = this.requireSlop(slug);
    return this.channels
      .filter((c) => c.slop_id === slop.id)
      .sort((a, b) => CHANNEL_KINDS.indexOf(a.kind) - CHANNEL_KINDS.indexOf(b.kind))
      .map((c) => ({ ...c }));
  }

  async setChannel(
    slug: string,
    kind: ChannelKind,
    discordChannelId: string,
  ): Promise<SlopChannel> {
    const slop = this.requireSlop(slug);
    this.channels = this.channels.filter((c) => !(c.slop_id === slop.id && c.kind === kind));
    const channel: SlopChannel = { slop_id: slop.id, kind, discord_channel_id: discordChannelId };
    this.channels.push(channel);
    return { ...channel };
  }

  async removeChannel(slug: string, kind: ChannelKind): Promise<void> {
    const slop = this.requireSlop(slug);
    this.channels = this.channels.filter((c) => !(c.slop_id === slop.id && c.kind === kind));
  }

  async findChannel(discordChannelId: string) {
    const channel = this.channels.find((c) => c.discord_channel_id === discordChannelId);
    const slop = channel && this.slops.find((s) => s.id === channel.slop_id);
    return channel && slop ? { slop: { ...slop }, channel: { ...channel } } : null;
  }

  async listBuilds(slug: string): Promise<Build[]> {
    const slop = this.requireSlop(slug);
    return this.builds
      .filter((b) => b.slop_id === slop.id)
      .reverse()
      .map((b) => ({ ...b }));
  }

  async getBuild(slug: string, hash: string): Promise<Build | null> {
    const slop = this.slops.find((s) => s.slug === slug);
    const build = slop && this.builds.find((b) => b.slop_id === slop.id && b.hash === hash);
    return build ? { ...build } : null;
  }

  async getCurrentBuild(slug: string): Promise<Build | null> {
    const slop = this.slops.find((s) => s.slug === slug);
    return slop?.current_build_hash ? this.getBuild(slug, slop.current_build_hash) : null;
  }

  async addBuild(slug: string, input: NewBuild): Promise<Build> {
    const slop = this.requireSlop(slug);
    if (this.builds.some((b) => b.slop_id === slop.id && b.hash === input.hash)) {
      throw new ConflictError(`Build "${input.hash}" already deployed for "${slug}"`);
    }
    const build: Build = {
      slop_id: slop.id,
      hash: input.hash,
      deployed_at: new Date().toISOString(),
      manifest: input.manifest,
      notes: input.notes ?? null,
    };
    this.builds.push(build);
    return { ...build };
  }

  async setCurrentBuild(slug: string, hash: string): Promise<Slop> {
    const slop = this.requireSlop(slug);
    if (!this.builds.some((b) => b.slop_id === slop.id && b.hash === hash)) {
      throw new NotFoundError(`Build "${hash}" not found for "${slug}"`);
    }
    slop.current_build_hash = hash;
    return { ...slop };
  }

  async upsertMember(input: MemberInput): Promise<Member> {
    const existing = this.members.get(input.discord_user_id);
    const member: Member = {
      discord_user_id: input.discord_user_id,
      username: input.username,
      avatar_url: input.avatar_url ?? null,
      created_at: existing?.created_at ?? new Date().toISOString(),
    };
    this.members.set(member.discord_user_id, member);
    return { ...member };
  }

  async getMember(discordUserId: string): Promise<Member | null> {
    const member = this.members.get(discordUserId);
    return member ? { ...member } : null;
  }

  async getMembers(discordUserIds: readonly string[]): Promise<Member[]> {
    return discordUserIds.flatMap((id) => {
      const member = this.members.get(id);
      return member ? [{ ...member }] : [];
    });
  }

  private requireSlop(slug: string): Slop {
    const slop = this.slops.find((s) => s.slug === slug);
    if (!slop) throw new NotFoundError(`Slop "${slug}" not found`);
    return slop;
  }
}

/** Reads a numeric payload field (top-level key or dotted path). Undefined if missing or not a finite number. */
export function readNumericField(payload: unknown, path: string): number | undefined {
  let value: unknown = payload;
  for (const key of path.split('.')) {
    if (value === null || typeof value !== 'object') return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** In-memory {@link EventStore}. */
export class InMemoryEventStore implements EventStore {
  readonly events: SlopEvent[] = [];
  private aliases = new Map<PlayerId, PlayerId>();
  /** Clock used for `received_at`; override in tests. */
  now: () => number = () => Date.now();

  async append(events: IncomingEvent[]): Promise<SlopEvent[]> {
    const stored = events.map(
      (event) => ({ ...event, id: ulid(), received_at: this.now() }) as SlopEvent,
    );
    this.events.push(...stored);
    return stored;
  }

  async query(filter: EventQuery): Promise<SlopEvent[]> {
    const limit = Math.min(filter.limit ?? 1000, 1000);
    return this.events
      .filter(
        (e) =>
          (filter.slop === undefined || e.slop === filter.slop) &&
          (filter.type === undefined || e.type === filter.type) &&
          (filter.build === undefined || e.build === filter.build) &&
          (filter.player === undefined || e.player === filter.player) &&
          (filter.since === undefined || e.received_at >= filter.since) &&
          (filter.until === undefined || e.received_at < filter.until) &&
          (filter.after === undefined || e.id > filter.after),
      )
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .slice(0, limit);
  }

  async leaderboard(query: LeaderboardQuery): Promise<LeaderboardRow[]> {
    const aggregate = query.aggregate ?? 'best';
    const perPlayer = new Map<PlayerId, number>();
    for (const event of this.matching(query)) {
      const player = this.resolve(event.player);
      if (isAnonymousPlayer(player)) continue;
      const value = aggregate === 'count' ? 1 : readNumericField(event.payload, query.field ?? '');
      if (value === undefined) continue;
      const previous = perPlayer.get(player);
      if (previous === undefined) perPlayer.set(player, value);
      else if (aggregate === 'best') {
        perPlayer.set(
          player,
          query.order === 'asc' ? Math.min(previous, value) : Math.max(previous, value),
        );
      } else perPlayer.set(player, previous + value);
    }
    const sorted = [...perPlayer].sort(([, a], [, b]) => (query.order === 'asc' ? a - b : b - a));
    const rows: LeaderboardRow[] = [];
    sorted.forEach(([player, value], index) => {
      const previous = rows[index - 1];
      rows.push({
        rank: previous && previous.value === value ? previous.rank : index + 1,
        player,
        value,
      });
    });
    return rows.slice(0, query.limit ?? 10);
  }

  async aggregate(query: AggregateQuery): Promise<number> {
    const events = this.matching(query).filter(
      (e) => query.player === undefined || this.resolve(e.player) === this.resolve(query.player),
    );
    switch (query.aggregate) {
      case 'count':
        return events.length;
      case 'distinct_players':
        return new Set(events.map((e) => this.resolve(e.player))).size;
      default: {
        const values = events.flatMap((e) => {
          const v = readNumericField(e.payload, query.field ?? '');
          return v === undefined ? [] : [v];
        });
        if (values.length === 0) return 0;
        if (query.aggregate === 'max') return Math.max(...values);
        if (query.aggregate === 'min') return Math.min(...values);
        return values.reduce((sum, v) => sum + v, 0);
      }
    }
  }

  async playerActivity(query: PlayerActivityQuery): Promise<PlayerBuildActivity[]> {
    const player = this.resolve(query.player);
    const perBuild = query.highlightsPerBuild ?? 50;
    const builds = new Map<string, PlayerBuildActivity>();
    // Newest first, by insertion: ids generated in the same millisecond are not ordered.
    const events = this.events
      .filter((e) => e.slop === query.slop && this.resolve(e.player) === player)
      .reverse();
    for (const event of events) {
      let activity = builds.get(event.build);
      if (!activity) {
        activity = {
          build: event.build,
          played_s: 0,
          sessions: 0,
          first_at: event.received_at,
          last_at: event.received_at,
          counts: {},
          highlights: [],
        };
        builds.set(event.build, activity);
      }
      activity.counts[event.type] = (activity.counts[event.type] ?? 0) + 1;
      activity.first_at = Math.min(activity.first_at, event.received_at);
      activity.last_at = Math.max(activity.last_at, event.received_at);
      if (event.type === 'heartbeat')
        activity.played_s += readNumericField(event.payload, 'played_s') ?? 0;
      if (event.type === 'session_start') activity.sessions += 1;
      if (
        (HIGHLIGHT_EVENT_TYPES as readonly string[]).includes(event.type) &&
        activity.highlights.length < perBuild
      ) {
        activity.highlights.push(event);
      }
    }
    return [...builds.values()].sort((a, b) => b.last_at - a.last_at);
  }

  async linkAnonymousPlayer(anonymousId: PlayerId, memberId: PlayerId): Promise<void> {
    this.aliases.set(anonymousId, memberId);
  }

  private resolve(player: PlayerId): PlayerId {
    return this.aliases.get(player) ?? player;
  }

  private matching(query: { slop: string; build?: string; event: string }): SlopEvent[] {
    return this.events.filter(
      (e) =>
        e.slop === query.slop &&
        e.type === query.event &&
        (query.build === undefined || e.build === query.build),
    );
  }
}
