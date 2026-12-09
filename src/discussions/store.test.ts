import { describe, expect, it } from 'vitest';
import type { MessageInput } from '../contracts/discussions.js';
import { ValidationError } from '../contracts/errors.js';
import { openDatabases, runMigrations } from '../db.js';
import { createDiscussionStore, decide } from './index.js';

describe('migration 002_three_channels (#30)', () => {
  it('files the messages of the six old channels under the three new ones', async () => {
    const db = openDatabases(':memory:');
    runMigrations(db);
    // Back to the schema before #30, which has the same table, only without this migration.
    db.community
      .prepare("DELETE FROM schema_migrations WHERE module = 'discussions' AND version = 2")
      .run();
    const insert = db.community.prepare(
      `INSERT INTO discussion_messages (id, slop_id, channel_kind, channel_id, author_id, author_name,
         author_bot, content, created_at)
       VALUES (?, 1, ?, ?, 'u1', 'Alice', 0, ?, ?)`,
    );
    const old = ['gameplay', 'lore', 'progression', 'last-build', 'feedback', 'votes'];
    for (const [i, kind] of old.entries()) {
      insert.run(String(i + 1), kind, `c-${kind}`, kind, `2026-12-0${i + 1}T00:00:00.000Z`);
    }

    runMigrations(db);
    const discussions = createDiscussionStore(db.community);
    const page = await discussions.listMessages(1, { limit: 50 });
    expect(page.messages.map((m) => [m.content, m.channel])).toEqual([
      ['gameplay', 'game-design'],
      ['lore', 'game-design'],
      ['progression', 'game-design'],
      ['last-build', 'last-build'],
      ['feedback', 'last-build'],
      ['votes', 'votes'],
    ]);
    const lastBuild = await discussions.listMessages(1, { channel: 'last-build', limit: 50 });
    expect(lastBuild.messages.map((m) => m.content)).toEqual(['last-build', 'feedback']);
  });
});

function store() {
  const db = openDatabases(':memory:');
  runMigrations(db);
  return createDiscussionStore(db.community);
}

function message(id: string, created_at: string, extra: Partial<MessageInput> = {}): MessageInput {
  return {
    id,
    slop_id: 1,
    channel: 'game-design',
    channel_id: 'c1',
    thread_id: null,
    author: { id: 'u1', name: 'Alice', bot: false },
    content: `message ${id}`,
    created_at,
    edited_at: null,
    reply_to: null,
    attachments: [],
    ...extra,
  };
}

describe('decide', () => {
  it('adopts a strict winner, otherwise no majority', () => {
    expect(
      decide([
        { id: 1, votes: 3 },
        { id: 2, votes: 1 },
      ]),
    ).toEqual({
      outcome: 'adopted',
      winners: [1],
    });
    expect(
      decide([
        { id: 1, votes: 2 },
        { id: 2, votes: 2 },
        { id: 3, votes: 1 },
      ]),
    ).toEqual({
      outcome: 'no_majority',
      winners: [1, 2],
    });
    expect(
      decide([
        { id: 1, votes: 0 },
        { id: 2, votes: 0 },
      ]),
    ).toEqual({
      outcome: 'no_majority',
      winners: [],
    });
  });
});

describe('SqliteDiscussionStore', () => {
  it('orders by date then id, pages without gaps when timestamps collide', async () => {
    const s = store();
    const at = '2026-12-09T12:00:00.000Z';
    for (const id of ['13', '11', '12']) await s.upsertMessage(message(id, at));
    await s.upsertMessage(message('10', '2026-12-09T11:59:59.000Z'));
    await s.upsertMessage(message('20', at, { slop_id: 2 }));
    const first = await s.listMessages(1, { limit: 2 });
    expect(first.messages.map((m) => m.id)).toEqual(['10', '11']);
    const second = await s.listMessages(1, { limit: 2, cursor: first.next_cursor as string });
    expect(second.messages.map((m) => m.id)).toEqual(['12', '13']);
    expect(second.next_cursor).toBeNull();
    await expect(s.listMessages(1, { limit: 2, cursor: 'garbage' })).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(await s.lastMessageId('c1')).toBe('20');
  });

  it('keeps a deleted message as a trace and ignores later edits of it', async () => {
    const s = store();
    await s.upsertMessage(
      message('1', '2026-12-09T12:00:00.000Z', { attachments: ['https://x/a.png'] }),
    );
    await s.addReaction('1', '👍', 'u2');
    expect(await s.markMessageDeleted('1', '2026-12-09T13:00:00.000Z')).toBe(true);
    await s.upsertMessage(message('1', '2026-12-09T12:00:00.000Z', { content: 'revenu' }));
    const [stored] = (await s.listMessages(1, { limit: 10 })).messages;
    expect(stored).toMatchObject({
      content: '',
      attachments: [],
      deleted_at: '2026-12-09T13:00:00.000Z',
    });
    expect(await s.markMessageDeleted('unknown', '2026-12-09T13:00:00.000Z')).toBe(false);
    expect(await s.addReaction('unknown', '👍', 'u2')).toBe(false);
  });
});
