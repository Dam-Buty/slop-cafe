/**
 * SQLite implementation of {@link DiscussionStore} over `community.db`. The only place where SQL on
 * the discussions tables lives. Schema: `./migrations/`.
 * @module
 */

import type Database from 'better-sqlite3';
import type { ChannelKind } from '../contracts/community.js';
import type {
  Decision,
  DecisionOutcome,
  DiscussionStore,
  FinalPollResults,
  MessageAttachment,
  MessageInput,
  MessageQuery,
  MessageReaction,
  Poll,
  PollInput,
  StoredMessage,
  StoredMessagePage,
} from '../contracts/discussions.js';
import { ValidationError } from '../contracts/errors.js';

interface MessageRow {
  id: string;
  slop_id: number;
  channel_kind: string;
  channel_id: string;
  thread_id: string | null;
  author_id: string;
  author_name: string;
  author_bot: number;
  content: string;
  created_at: string;
  edited_at: string | null;
  deleted_at: string | null;
  reply_to: string | null;
  attachments: string;
}

interface PollRow {
  id: string;
  slop_id: number;
  channel_id: string;
  url: string;
  question: string;
  answers: string;
  allow_multiselect: number;
  duration_hours: number;
  created_at: string;
  expires_at: string;
  end_requested_at: string | null;
  closed_at: string | null;
  final_counts: string | null;
}

interface DecisionRow {
  poll_id: string;
  outcome: DecisionOutcome;
  winners: string;
  total_votes: number;
  decided_at: string;
}

type StoredPoll = Poll & { slop_id: number; channel_id: string };

/**
 * The decision of a poll from its final counts: the answers with the top count win; a single one
 * is `adopted`, several (or no vote at all) is `no_majority`.
 */
export function decide(counts: { id: number; votes: number }[]): {
  outcome: DecisionOutcome;
  winners: number[];
} {
  const top = Math.max(0, ...counts.map((c) => c.votes));
  const winners = top === 0 ? [] : counts.filter((c) => c.votes === top).map((c) => c.id);
  return { outcome: winners.length === 1 ? 'adopted' : 'no_majority', winners };
}

export class SqliteDiscussionStore implements DiscussionStore {
  constructor(private readonly db: Database.Database) {}

  // -------------------------------------------------------------------------
  // Messages and reactions
  // -------------------------------------------------------------------------

  async upsertMessage(input: MessageInput): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO discussion_messages (id, slop_id, channel_kind, channel_id, thread_id, author_id,
           author_name, author_bot, content, created_at, edited_at, reply_to, attachments)
         VALUES (@id, @slop_id, @channel_kind, @channel_id, @thread_id, @author_id, @author_name,
           @author_bot, @content, @created_at, @edited_at, @reply_to, @attachments)
         ON CONFLICT (id) DO UPDATE SET
           content = excluded.content,
           edited_at = coalesce(excluded.edited_at, edited_at),
           attachments = excluded.attachments,
           author_name = excluded.author_name
         WHERE deleted_at IS NULL`,
      )
      .run({
        id: input.id,
        slop_id: input.slop_id,
        channel_kind: input.channel,
        channel_id: input.channel_id,
        thread_id: input.thread_id,
        author_id: input.author.id,
        author_name: input.author.name,
        author_bot: input.author.bot ? 1 : 0,
        content: input.content,
        created_at: input.created_at,
        edited_at: input.edited_at,
        reply_to: input.reply_to,
        attachments: JSON.stringify(input.attachments),
      });
  }

  async markMessageDeleted(id: string, deletedAt: string): Promise<boolean> {
    const result = this.db
      .prepare(
        `UPDATE discussion_messages SET deleted_at = coalesce(deleted_at, ?), content = '',
           attachments = '[]'
         WHERE id = ?`,
      )
      .run(deletedAt, id);
    return result.changes > 0;
  }

  async hasMessage(id: string): Promise<boolean> {
    return this.db.prepare('SELECT 1 FROM discussion_messages WHERE id = ?').get(id) !== undefined;
  }

  async addReaction(messageId: string, emoji: string, userId: string): Promise<boolean> {
    if (!(await this.hasMessage(messageId))) return false;
    this.db
      .prepare(
        'INSERT OR IGNORE INTO discussion_reactions (message_id, emoji, user_id) VALUES (?, ?, ?)',
      )
      .run(messageId, emoji, userId);
    return true;
  }

  async removeReaction(messageId: string, emoji: string, userId: string): Promise<void> {
    this.db
      .prepare(
        'DELETE FROM discussion_reactions WHERE message_id = ? AND emoji = ? AND user_id = ?',
      )
      .run(messageId, emoji, userId);
  }

  async clearReactions(messageId: string, emoji?: string): Promise<void> {
    if (emoji === undefined) {
      this.db.prepare('DELETE FROM discussion_reactions WHERE message_id = ?').run(messageId);
    } else {
      this.db
        .prepare('DELETE FROM discussion_reactions WHERE message_id = ? AND emoji = ?')
        .run(messageId, emoji);
    }
  }

  async setReactions(
    messageId: string,
    reactions: { emoji: string; users: string[] }[],
  ): Promise<void> {
    if (!(await this.hasMessage(messageId))) return;
    const insert = this.db.prepare(
      'INSERT OR IGNORE INTO discussion_reactions (message_id, emoji, user_id) VALUES (?, ?, ?)',
    );
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM discussion_reactions WHERE message_id = ?').run(messageId);
      for (const reaction of reactions) {
        for (const user of reaction.users) insert.run(messageId, reaction.emoji, user);
      }
    })();
  }

  async lastMessageId(channelOrThreadId: string): Promise<string | null> {
    const row = this.db
      .prepare<[string], { id: string }>(
        `SELECT id FROM discussion_messages WHERE coalesce(thread_id, channel_id) = ?
         ORDER BY created_at DESC, id DESC LIMIT 1`,
      )
      .get(channelOrThreadId);
    return row?.id ?? null;
  }

  async listMessages(slopId: number, query: MessageQuery): Promise<StoredMessagePage> {
    const after = query.cursor === undefined ? null : decodeCursor(query.cursor);
    const rows = this.db
      .prepare<unknown[], MessageRow>(
        `SELECT * FROM discussion_messages
         WHERE slop_id = @slop_id
           AND (@channel IS NULL OR channel_kind = @channel)
           AND (@since IS NULL OR created_at >= @since)
           AND (@after_at IS NULL OR (created_at, id) > (@after_at, @after_id))
         ORDER BY created_at, id
         LIMIT @limit`,
      )
      .all({
        slop_id: slopId,
        channel: query.channel ?? null,
        since: query.since ?? null,
        after_at: after?.[0] ?? null,
        after_id: after?.[1] ?? null,
        limit: query.limit + 1,
      });
    const page = rows.slice(0, query.limit);
    const reactions = this.reactionsOf(page.map((row) => row.id));
    const last = page.at(-1);
    return {
      messages: page.map((row) => toMessage(row, reactions.get(row.id) ?? [])),
      next_cursor: rows.length > query.limit && last ? encodeCursor(last) : null,
    };
  }

  async getAttachment(
    slopId: number,
    messageId: string,
    attachmentId: string,
  ): Promise<{ channel_id: string; attachment: MessageAttachment } | null> {
    const row = this.db
      .prepare<[string, number], Pick<MessageRow, 'channel_id' | 'thread_id' | 'attachments'>>(
        `SELECT channel_id, thread_id, attachments FROM discussion_messages
         WHERE id = ? AND slop_id = ? AND deleted_at IS NULL`,
      )
      .get(messageId, slopId);
    if (!row) return null;
    const attachment = parseAttachments(row.attachments).find((a) => a.id === attachmentId);
    return attachment ? { channel_id: row.thread_id ?? row.channel_id, attachment } : null;
  }

  private reactionsOf(messageIds: string[]): Map<string, MessageReaction[]> {
    const byMessage = new Map<string, MessageReaction[]>();
    if (messageIds.length === 0) return byMessage;
    const rows = this.db
      .prepare<[string], { message_id: string; emoji: string; user_id: string }>(
        `SELECT message_id, emoji, user_id FROM discussion_reactions
         WHERE message_id IN (SELECT value FROM json_each(?)) ORDER BY rowid`,
      )
      .all(JSON.stringify(messageIds));
    for (const row of rows) {
      const list = byMessage.get(row.message_id) ?? [];
      byMessage.set(row.message_id, list);
      let reaction = list.find((r) => r.emoji === row.emoji);
      if (!reaction) {
        reaction = { emoji: row.emoji, count: 0, users: [] };
        list.push(reaction);
      }
      reaction.users.push(row.user_id);
      reaction.count++;
    }
    return byMessage;
  }

  // -------------------------------------------------------------------------
  // Polls
  // -------------------------------------------------------------------------

  async createPoll(input: PollInput): Promise<Poll> {
    const expires = new Date(Date.parse(input.created_at) + input.duration_hours * 3_600_000);
    this.db
      .prepare(
        `INSERT INTO polls (id, slop_id, channel_id, url, question, answers, allow_multiselect,
           duration_hours, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.slop_id,
        input.channel_id,
        input.url,
        input.question,
        JSON.stringify(input.answers),
        input.allow_multiselect ? 1 : 0,
        input.duration_hours,
        input.created_at,
        expires.toISOString(),
      );
    return publicPoll(this.requirePoll(input.id));
  }

  async getPoll(id: string): Promise<StoredPoll | null> {
    const row = this.db.prepare<[string], PollRow>('SELECT * FROM polls WHERE id = ?').get(id);
    return row ? this.toPoll(row) : null;
  }

  async listPolls(slopId: number): Promise<Poll[]> {
    return this.db
      .prepare<[number], PollRow>(
        'SELECT * FROM polls WHERE slop_id = ? ORDER BY created_at DESC, id DESC',
      )
      .all(slopId)
      .map((row) => publicPoll(this.toPoll(row)));
  }

  async listOpenPolls(): Promise<StoredPoll[]> {
    return this.db
      .prepare<[], PollRow>('SELECT * FROM polls WHERE closed_at IS NULL ORDER BY created_at, id')
      .all()
      .map((row) => this.toPoll(row));
  }

  async addVote(pollId: string, answerId: number, userId: string): Promise<boolean> {
    const poll = this.db
      .prepare<[string], PollRow>('SELECT * FROM polls WHERE id = ? AND closed_at IS NULL')
      .get(pollId);
    if (!poll) return false;
    this.db
      .prepare('INSERT OR IGNORE INTO poll_votes (poll_id, answer_id, user_id) VALUES (?, ?, ?)')
      .run(pollId, answerId, userId);
    return true;
  }

  async removeVote(pollId: string, answerId: number, userId: string): Promise<void> {
    this.db
      .prepare(
        `DELETE FROM poll_votes WHERE poll_id = ? AND answer_id = ? AND user_id = ?
           AND poll_id IN (SELECT id FROM polls WHERE closed_at IS NULL)`,
      )
      .run(pollId, answerId, userId);
  }

  async setVotes(pollId: string, answers: { id: number; voters: string[] }[]): Promise<void> {
    this.db.transaction(() => this.replaceVotes(pollId, answers))();
  }

  async markEndRequested(pollId: string, at: string): Promise<void> {
    this.db
      .prepare('UPDATE polls SET end_requested_at = coalesce(end_requested_at, ?) WHERE id = ?')
      .run(at, pollId);
  }

  async closePoll(pollId: string, results: FinalPollResults): Promise<Decision | null> {
    return this.db.transaction((): Decision | null => {
      const row = this.db
        .prepare<[string], PollRow>('SELECT * FROM polls WHERE id = ? AND closed_at IS NULL')
        .get(pollId);
      if (!row) return null;
      const texts = JSON.parse(row.answers) as string[];
      const counts = texts.map((_, i) => ({
        id: i + 1,
        votes: results.answers.find((a) => a.id === i + 1)?.votes ?? 0,
      }));
      const { outcome, winners } = decide(counts);
      this.replaceVotes(pollId, results.answers);
      this.db
        .prepare('UPDATE polls SET closed_at = ?, final_counts = ? WHERE id = ?')
        .run(
          results.closed_at,
          JSON.stringify(Object.fromEntries(counts.map((c) => [c.id, c.votes]))),
          pollId,
        );
      this.db
        .prepare(
          `INSERT INTO decisions (poll_id, slop_id, outcome, winners, total_votes, decided_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          pollId,
          row.slop_id,
          outcome,
          JSON.stringify(winners),
          counts.reduce((sum, c) => sum + c.votes, 0),
          results.closed_at,
        );
      return this.toDecision(
        this.db
          .prepare<[string], DecisionRow>('SELECT * FROM decisions WHERE poll_id = ?')
          .get(pollId) as DecisionRow,
      );
    })();
  }

  async listDecisions(slopId: number): Promise<Decision[]> {
    return this.db
      .prepare<[number], DecisionRow>(
        'SELECT * FROM decisions WHERE slop_id = ? ORDER BY decided_at DESC, poll_id DESC',
      )
      .all(slopId)
      .map((row) => this.toDecision(row));
  }

  // -------------------------------------------------------------------------

  private replaceVotes(pollId: string, answers: { id: number; voters: string[] }[]): void {
    const insert = this.db.prepare(
      'INSERT OR IGNORE INTO poll_votes (poll_id, answer_id, user_id) VALUES (?, ?, ?)',
    );
    this.db.prepare('DELETE FROM poll_votes WHERE poll_id = ?').run(pollId);
    for (const answer of answers) {
      for (const voter of answer.voters) insert.run(pollId, answer.id, voter);
    }
  }

  private requirePoll(id: string): StoredPoll {
    const row = this.db.prepare<[string], PollRow>('SELECT * FROM polls WHERE id = ?').get(id);
    if (!row) throw new Error(`Poll ${id} not found`);
    return this.toPoll(row);
  }

  private toPoll(row: PollRow): StoredPoll {
    const texts = JSON.parse(row.answers) as string[];
    const finalCounts = row.final_counts
      ? (JSON.parse(row.final_counts) as Record<string, number>)
      : null;
    const votes = this.db
      .prepare<[string], { answer_id: number; user_id: string }>(
        'SELECT answer_id, user_id FROM poll_votes WHERE poll_id = ? ORDER BY rowid',
      )
      .all(row.id);
    return {
      id: row.id,
      slop_id: row.slop_id,
      channel_id: row.channel_id,
      url: row.url,
      question: row.question,
      answers: texts.map((text, i) => {
        const voters = votes.filter((v) => v.answer_id === i + 1).map((v) => v.user_id);
        return { id: i + 1, text, votes: finalCounts?.[i + 1] ?? voters.length, voters };
      }),
      allow_multiselect: row.allow_multiselect === 1,
      duration_hours: row.duration_hours,
      status: row.closed_at ? 'closed' : 'open',
      created_at: row.created_at,
      expires_at: row.expires_at,
      end_requested_at: row.end_requested_at,
      closed_at: row.closed_at,
    };
  }

  private toDecision(row: DecisionRow): Decision {
    const poll = this.requirePoll(row.poll_id);
    const results = poll.answers.map(({ id, text, votes }) => ({ id, text, votes }));
    const winners = JSON.parse(row.winners) as number[];
    return {
      poll_id: poll.id,
      url: poll.url,
      question: poll.question,
      outcome: row.outcome,
      winners: results.filter((r) => winners.includes(r.id)),
      results,
      total_votes: row.total_votes,
      decided_at: row.decided_at,
    };
  }
}

/** A stored poll without its storage fields. */
function publicPoll({ slop_id: _slop, channel_id: _channel, ...poll }: StoredPoll): Poll {
  return poll;
}

function toMessage(row: MessageRow, reactions: MessageReaction[]): StoredMessage {
  return {
    id: row.id,
    channel: row.channel_kind as ChannelKind,
    thread_id: row.thread_id,
    author: { id: row.author_id, name: row.author_name, bot: row.author_bot === 1 },
    content: row.content,
    created_at: row.created_at,
    edited_at: row.edited_at,
    deleted_at: row.deleted_at,
    reply_to: row.reply_to,
    attachments: parseAttachments(row.attachments),
    reactions,
  };
}

/**
 * The `attachments` column: a JSON array of {@link MessageAttachment}. Rows stored before the
 * metadata was kept hold bare CDN URLs (`…/attachments/<channel>/<id>/<filename>?…`): their id
 * and filename are read from the URL, the rest is unknown. An unreadable entry is skipped.
 */
export function parseAttachments(json: string): MessageAttachment[] {
  const entries = JSON.parse(json) as (MessageAttachment | string)[];
  return entries.flatMap((entry) => {
    if (typeof entry !== 'string') return [entry];
    const match = /\/attachments\/\d+\/(\d+)\/([^/?#]+)/.exec(entry);
    if (!match) return [];
    let filename = match[2] as string;
    try {
      filename = decodeURIComponent(filename);
    } catch {
      // keep it encoded
    }
    return [
      {
        id: match[1] as string,
        filename,
        content_type: null,
        size: null,
        width: null,
        height: null,
      },
    ];
  });
}

/** Cursor: the position (created_at, id) of the last message of the page, base64url JSON. */
function encodeCursor(row: Pick<MessageRow, 'created_at' | 'id'>): string {
  return Buffer.from(JSON.stringify([row.created_at, row.id])).toString('base64url');
}

function decodeCursor(cursor: string): [string, string] {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      Array.isArray(value) &&
      value.length === 2 &&
      typeof value[0] === 'string' &&
      typeof value[1] === 'string'
    ) {
      return [value[0], value[1]];
    }
  } catch {
    // fall through
  }
  throw new ValidationError('Invalid cursor');
}
