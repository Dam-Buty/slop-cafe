import { describe, expect, it } from 'vitest';
import type { MessageInput } from '../contracts/discussions.js';
import { ValidationError } from '../contracts/errors.js';
import { openDatabases, runMigrations } from '../db.js';
import { createDiscussionStore, decide } from './index.js';
import { parseAttachments } from './store.js';

function store() {
  return storeWithDb().store;
}

function storeWithDb() {
  const db = openDatabases(':memory:');
  runMigrations(db);
  return { store: createDiscussionStore(db.community), db: db.community };
}

const SCHEMA = {
  id: '900',
  filename: 'schema.png',
  content_type: 'image/png',
  size: 2048,
  width: 640,
  height: 480,
};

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
      message('1', '2026-12-09T12:00:00.000Z', {
        attachments: [
          {
            id: '900',
            filename: 'schema.png',
            content_type: 'image/png',
            size: 2048,
            width: 640,
            height: 480,
          },
        ],
      }),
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

describe('attachments', () => {
  it('finds an attachment of a live message of the slop, with the channel to read it from', async () => {
    const s = store();
    await s.upsertMessage(message('1', '2026-12-09T12:00:00.000Z', { attachments: [SCHEMA] }));
    await s.upsertMessage(
      message('2', '2026-12-09T12:01:00.000Z', { thread_id: 't1', attachments: [SCHEMA] }),
    );
    expect(await s.getAttachment(1, '1', '900')).toEqual({ channel_id: 'c1', attachment: SCHEMA });
    expect(await s.getAttachment(1, '2', '900')).toEqual({ channel_id: 't1', attachment: SCHEMA });
    expect(await s.getAttachment(2, '1', '900')).toBeNull();
    expect(await s.getAttachment(1, '1', '901')).toBeNull();
    expect(await s.getAttachment(1, 'unknown', '900')).toBeNull();
    await s.markMessageDeleted('1', '2026-12-09T13:00:00.000Z');
    expect(await s.getAttachment(1, '1', '900')).toBeNull();
  });

  it('reads the bare URLs stored before the metadata was kept', async () => {
    const { store: s, db } = storeWithDb();
    await s.upsertMessage(message('1', '2026-12-09T12:00:00.000Z'));
    db.prepare('UPDATE discussion_messages SET attachments = ? WHERE id = ?').run(
      JSON.stringify([
        'https://cdn.discordapp.com/attachments/111/900/plan%20B.png?ex=1&is=2&hm=3',
        'https://example.com/not-discord',
      ]),
      '1',
    );
    const legacy = {
      id: '900',
      filename: 'plan B.png',
      content_type: null,
      size: null,
      width: null,
      height: null,
    };
    expect((await s.listMessages(1, { limit: 10 })).messages[0]?.attachments).toEqual([legacy]);
    expect(await s.getAttachment(1, '1', '900')).toEqual({ channel_id: 'c1', attachment: legacy });
    expect(parseAttachments('[]')).toEqual([]);
  });
});
