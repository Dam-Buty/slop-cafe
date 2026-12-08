/**
 * SQLite implementation of {@link CommunityRepo} over `community.db`.
 *
 * The only place where SQL on the core community tables (`slops`, `slop_channels`, `builds`,
 * `members`) lives. Schema: `./migrations/`.
 * @module
 */

import type Database from 'better-sqlite3';
import {
  type Build,
  CHANNEL_KINDS,
  type ChannelKind,
  type CommunityRepo,
  isoWeek,
  type Member,
  type MemberInput,
  type NewBuild,
  type NewSlop,
  type Slop,
  type SlopChannel,
  type SlopPatch,
  type SlopStatus,
} from '../contracts/community.js';
import { ConflictError, NotFoundError } from '../contracts/errors.js';
import type { Manifest } from '../contracts/manifest.js';

interface BuildRow {
  slop_id: number;
  hash: string;
  deployed_at: string;
  manifest: string;
  notes: string | null;
}

/** Columns of `slops` that {@link CommunityRepo.updateSlop} may change. */
const PATCHABLE_COLUMNS = [
  'title',
  'premise',
  'status',
  'discord_category_id',
  'repo_url',
] as const satisfies readonly (keyof SlopPatch)[];

/** `ORDER BY` expression that sorts channels in {@link CHANNEL_KINDS} order. */
const CHANNEL_ORDER = `CASE kind ${CHANNEL_KINDS.map((kind, i) => `WHEN '${kind}' THEN ${i}`).join(' ')} END`;

export class SqliteCommunityRepo implements CommunityRepo {
  constructor(private readonly db: Database.Database) {}

  // -------------------------------------------------------------------------
  // Slops
  // -------------------------------------------------------------------------

  async listSlops(filter: { status?: SlopStatus | SlopStatus[] } = {}): Promise<Slop[]> {
    if (filter.status === undefined) {
      return this.db
        .prepare<[], Slop>('SELECT * FROM slops ORDER BY created_at DESC, id DESC')
        .all();
    }
    const statuses = [filter.status].flat();
    return this.db
      .prepare<[string], Slop>(
        `SELECT * FROM slops WHERE status IN (SELECT value FROM json_each(?))
         ORDER BY created_at DESC, id DESC`,
      )
      .all(JSON.stringify(statuses));
  }

  async getSlop(slug: string): Promise<Slop | null> {
    return this.findSlop(slug);
  }

  async createSlop(input: NewSlop): Promise<Slop> {
    try {
      const slop = this.db
        .prepare<unknown[], Slop>(
          `INSERT INTO slops (slug, title, premise, week, status, discord_category_id, repo_url, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        )
        .get(
          input.slug,
          input.title,
          input.premise,
          input.week ?? isoWeek(),
          input.status ?? 'draft',
          input.discord_category_id ?? null,
          input.repo_url ?? null,
          new Date().toISOString(),
        );
      return slop as Slop;
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictError(`Slop "${input.slug}" already exists`);
      throw error;
    }
  }

  async updateSlop(slug: string, patch: SlopPatch): Promise<Slop> {
    const columns = PATCHABLE_COLUMNS.filter((column) => patch[column] !== undefined);
    if (columns.length === 0) return this.requireSlop(slug);
    const slop = this.db
      .prepare<unknown[], Slop>(
        `UPDATE slops SET ${columns.map((column) => `${column} = ?`).join(', ')}
         WHERE slug = ? RETURNING *`,
      )
      .get(...columns.map((column) => patch[column]), slug);
    if (!slop) throw new NotFoundError(`Slop "${slug}" not found`);
    return slop;
  }

  // -------------------------------------------------------------------------
  // Channels
  // -------------------------------------------------------------------------

  async listChannels(slug: string): Promise<SlopChannel[]> {
    const slop = this.requireSlop(slug);
    return this.db
      .prepare<[number], SlopChannel>(
        `SELECT slop_id, kind, discord_channel_id FROM slop_channels WHERE slop_id = ?
         ORDER BY ${CHANNEL_ORDER}`,
      )
      .all(slop.id);
  }

  async setChannel(
    slug: string,
    kind: ChannelKind,
    discordChannelId: string,
  ): Promise<SlopChannel> {
    const slop = this.requireSlop(slug);
    try {
      return this.db
        .prepare<[number, string, string], SlopChannel>(
          `INSERT INTO slop_channels (slop_id, kind, discord_channel_id) VALUES (?, ?, ?)
           ON CONFLICT (slop_id, kind) DO UPDATE SET discord_channel_id = excluded.discord_channel_id
           RETURNING slop_id, kind, discord_channel_id`,
        )
        .get(slop.id, kind, discordChannelId) as SlopChannel;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictError(`Discord channel ${discordChannelId} already belongs to a slop`);
      }
      throw error;
    }
  }

  async removeChannel(slug: string, kind: ChannelKind): Promise<void> {
    const slop = this.requireSlop(slug);
    this.db.prepare('DELETE FROM slop_channels WHERE slop_id = ? AND kind = ?').run(slop.id, kind);
  }

  async findChannel(
    discordChannelId: string,
  ): Promise<{ slop: Slop; channel: SlopChannel } | null> {
    const channel = this.db
      .prepare<[string], SlopChannel>(
        'SELECT slop_id, kind, discord_channel_id FROM slop_channels WHERE discord_channel_id = ?',
      )
      .get(discordChannelId);
    if (!channel) return null;
    const slop = this.db
      .prepare<[number], Slop>('SELECT * FROM slops WHERE id = ?')
      .get(channel.slop_id);
    return slop ? { slop, channel } : null;
  }

  // -------------------------------------------------------------------------
  // Builds
  // -------------------------------------------------------------------------

  async listBuilds(slug: string): Promise<Build[]> {
    const slop = this.requireSlop(slug);
    return this.db
      .prepare<[number], BuildRow>(
        'SELECT * FROM builds WHERE slop_id = ? ORDER BY deployed_at DESC, rowid DESC',
      )
      .all(slop.id)
      .map(toBuild);
  }

  async getBuild(slug: string, hash: string): Promise<Build | null> {
    const row = this.db
      .prepare<[string, string], BuildRow>(
        `SELECT builds.* FROM builds JOIN slops ON slops.id = builds.slop_id
         WHERE slops.slug = ? AND builds.hash = ?`,
      )
      .get(slug, hash);
    return row ? toBuild(row) : null;
  }

  async getCurrentBuild(slug: string): Promise<Build | null> {
    const row = this.db
      .prepare<[string], BuildRow>(
        `SELECT builds.* FROM builds JOIN slops
           ON slops.id = builds.slop_id AND slops.current_build_hash = builds.hash
         WHERE slops.slug = ?`,
      )
      .get(slug);
    return row ? toBuild(row) : null;
  }

  async addBuild(slug: string, input: NewBuild): Promise<Build> {
    const slop = this.requireSlop(slug);
    try {
      const row = this.db
        .prepare<[number, string, string, string, string | null], BuildRow>(
          `INSERT INTO builds (slop_id, hash, deployed_at, manifest, notes) VALUES (?, ?, ?, ?, ?)
           RETURNING *`,
        )
        .get(
          slop.id,
          input.hash,
          new Date().toISOString(),
          JSON.stringify(input.manifest),
          input.notes ?? null,
        );
      return toBuild(row as BuildRow);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictError(`Build "${input.hash}" already deployed for "${slug}"`);
      }
      throw error;
    }
  }

  async setCurrentBuild(slug: string, hash: string): Promise<Slop> {
    const slop = this.requireSlop(slug);
    const exists = this.db
      .prepare('SELECT 1 FROM builds WHERE slop_id = ? AND hash = ?')
      .get(slop.id, hash);
    if (!exists) throw new NotFoundError(`Build "${hash}" not found for "${slug}"`);
    return this.db
      .prepare<[string, number], Slop>(
        'UPDATE slops SET current_build_hash = ? WHERE id = ? RETURNING *',
      )
      .get(hash, slop.id) as Slop;
  }

  // -------------------------------------------------------------------------
  // Members
  // -------------------------------------------------------------------------

  async upsertMember(input: MemberInput): Promise<Member> {
    return this.db
      .prepare<[string, string, string | null, string], Member>(
        `INSERT INTO members (discord_user_id, username, avatar_url, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (discord_user_id) DO UPDATE
           SET username = excluded.username, avatar_url = excluded.avatar_url
         RETURNING *`,
      )
      .get(
        input.discord_user_id,
        input.username,
        input.avatar_url ?? null,
        new Date().toISOString(),
      ) as Member;
  }

  async getMember(discordUserId: string): Promise<Member | null> {
    return (
      this.db
        .prepare<[string], Member>('SELECT * FROM members WHERE discord_user_id = ?')
        .get(discordUserId) ?? null
    );
  }

  async getMembers(discordUserIds: readonly string[]): Promise<Member[]> {
    if (discordUserIds.length === 0) return [];
    return this.db
      .prepare<[string], Member>(
        'SELECT * FROM members WHERE discord_user_id IN (SELECT value FROM json_each(?))',
      )
      .all(JSON.stringify(discordUserIds));
  }

  // -------------------------------------------------------------------------

  private findSlop(slug: string): Slop | null {
    return this.db.prepare<[string], Slop>('SELECT * FROM slops WHERE slug = ?').get(slug) ?? null;
  }

  private requireSlop(slug: string): Slop {
    const slop = this.findSlop(slug);
    if (!slop) throw new NotFoundError(`Slop "${slug}" not found`);
    return slop;
  }
}

function toBuild(row: BuildRow): Build {
  return {
    slop_id: row.slop_id,
    hash: row.hash,
    deployed_at: row.deployed_at,
    manifest: JSON.parse(row.manifest) as Manifest,
    notes: row.notes,
  };
}

/** True for a `UNIQUE` or `PRIMARY KEY` constraint violation raised by better-sqlite3. */
function isUniqueViolation(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 'SQLITE_CONSTRAINT_UNIQUE' || code === 'SQLITE_CONSTRAINT_PRIMARYKEY';
}
