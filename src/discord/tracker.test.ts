import { beforeEach, describe, expect, it } from 'vitest';
import { CHANNEL_KINDS, type ChannelKind, type Slop } from '../contracts/community.js';
import type { StoredMessage } from '../contracts/discussions.js';
import { ConflictError, NotFoundError } from '../contracts/errors.js';
import type { Services } from '../contracts/modules.js';
import { createTestConfig, createTestServices } from '../testing/index.js';
import type { SlopBot } from './bot.js';
import { FakeDiscord } from './fake-discord.js';
import { createSlopBot, createSlopTracker } from './index.js';
import type { SlopTracker } from './tracker.js';

const ADMIN_ROLE = '900000000000000001';
const ALICE = { id: '100000000000000001', name: 'Alice' };
const BOB = { id: '100000000000000002', name: 'Bob' };
const CAROL = { id: '100000000000000003', name: 'Carol' };
const SLUG = 'empty-a-black-hole';
const POLL = {
  question: 'Que trouve-t-on au fond du trou noir ?',
  answers: ['Une cuillère plus grande', 'Un autre trou noir', 'Le service client'],
  duration_hours: 24,
  allow_multiselect: false,
};

let services: Services;
let discord: FakeDiscord;
let bot: SlopBot;
let tracker: SlopTracker;
let now: Date;

beforeEach(async () => {
  const config = createTestConfig({
    publicUrl: 'https://slop.test',
    discordBot: {
      token: 't',
      appId: 'a',
      guildId: 'g1',
      adminRoleId: ADMIN_ROLE,
      templateCategoryId: null,
    },
  });
  services = createTestServices({ config });
  discord = new FakeDiscord();
  const stats = { leaderboard: async () => null, goals: async () => null };
  bot = createSlopBot(services, { stats, achievements: { history: async () => [] } }, discord);
  now = new Date('2026-12-09T12:00:00.000Z');
  tracker = createSlopTracker(services, discord, { now: () => now });
  discord.connect(tracker);
  await newSlop(SLUG);
});

async function newSlop(slug: string): Promise<Slop> {
  const reply = await bot.handle(
    {
      name: 'slop new',
      slug,
      title: 'Trou noir',
      premise: 'Vider un trou noir à la petite cuillère.',
      repo: null,
    },
    { userId: '1', roleIds: [ADMIN_ROLE] },
  );
  expect(reply.content).toContain('créé');
  return (await services.community.getSlop(slug)) as Slop;
}

async function channelId(kind: ChannelKind, slug = SLUG): Promise<string> {
  const channel = (await services.community.listChannels(slug)).find((c) => c.kind === kind);
  if (!channel) throw new Error(`no ${kind} channel`);
  return channel.discord_channel_id;
}

const SCHEMA = {
  id: '900',
  filename: 'schema.png',
  content_type: 'image/png',
  size: 2048,
  width: 640,
  height: 480,
};

async function messages(slug = SLUG): Promise<StoredMessage[]> {
  const slop = (await services.community.getSlop(slug)) as Slop;
  return (await services.discussions.listMessages(slop.id, { limit: 200 })).messages;
}

async function userMessages(slug = SLUG): Promise<StoredMessage[]> {
  return (await messages(slug)).filter((m) => !m.author.bot);
}

describe('slop channels', () => {
  it('creates the channels of #30 and #38, premise pinned in game-design', async () => {
    expect((await services.community.listChannels(SLUG)).map((c) => c.kind)).toEqual([
      'game-design',
      'last-build',
      'votes',
      'logbook',
    ]);
    expect(CHANNEL_KINDS).toHaveLength(4);
    const [premise] = discord.messagesIn(await channelId('game-design'));
    expect(premise?.pinned).toBe(true);
    // The bot's own premise is part of the discussion too.
    expect((await messages())[0]).toMatchObject({
      channel: 'game-design',
      author: { bot: true },
      content: expect.stringContaining('petite cuillère'),
    });
  });
});

describe('logbook (#38)', () => {
  it('is never read: neither live nor at catch-up', async () => {
    const logbook = await channelId('logbook');
    // The bot's opening line went through the gateway too.
    expect(discord.messagesIn(logbook)).toHaveLength(1);
    await discord.post(logbook, { id: '1' }, 'un admin écrit quand même');
    discord.online = false;
    await discord.post(logbook, { id: '1' }, 'pendant la sieste du backend');
    discord.online = true;
    await tracker.catchUp();
    expect((await messages()).some((m) => (m.channel as string) === 'logbook')).toBe(false);
  });
});

describe('ingestion', () => {
  it('stores messages with author, reply, attachments, and follows threads', async () => {
    const gameDesign = await channelId('game-design');
    const first = await discord.post(
      gameDesign,
      ALICE,
      'Et si la cuillère pouvait être améliorée ?',
      { attachments: [SCHEMA] },
    );
    await discord.post(gameDesign, BOB, 'Cuillère en titane, palier 3.', { replyTo: first.id });
    const thread = discord.createThread(await channelId('last-build'));
    await discord.post(thread, CAROL, 'Le trou noir a un prénom : Gérard.');

    expect(await userMessages()).toEqual([
      expect.objectContaining({
        id: first.id,
        channel: 'game-design',
        thread_id: null,
        author: { id: ALICE.id, name: 'Alice', bot: false },
        content: 'Et si la cuillère pouvait être améliorée ?',
        attachments: [SCHEMA],
        reply_to: null,
        edited_at: null,
        deleted_at: null,
        reactions: [],
      }),
      expect.objectContaining({
        author: expect.objectContaining({ name: 'Bob' }),
        reply_to: first.id,
      }),
      expect.objectContaining({
        channel: 'last-build',
        thread_id: thread,
        content: expect.stringContaining('Gérard'),
      }),
    ]);
  });

  it('records edits, and keeps a trace of deleted messages without their content', async () => {
    const gameDesign = await channelId('game-design');
    const message = await discord.post(gameDesign, ALICE, 'Une cuillère');
    await discord.edit(message.id, 'Une cuillère à soupe');
    let [stored] = await userMessages();
    expect(stored).toMatchObject({
      content: 'Une cuillère à soupe',
      edited_at: expect.any(String),
    });

    await discord.remove(message.id);
    [stored] = await userMessages();
    expect(stored).toMatchObject({ id: message.id, content: '', attachments: [] });
    expect(stored?.deleted_at).toEqual(expect.any(String));
  });

  it('records reactions added and removed, per member', async () => {
    const message = await discord.post(
      await channelId('last-build'),
      ALICE,
      'Le palier 4 est trop long',
    );
    await discord.react(message.id, '👍', BOB.id);
    await discord.react(message.id, '👍', CAROL.id);
    await discord.react(message.id, '<:spoon:123>', BOB.id);
    await discord.unreact(message.id, '👍', CAROL.id);
    expect((await userMessages())[0]?.reactions).toEqual([
      { emoji: '👍', count: 1, users: [BOB.id] },
      { emoji: '<:spoon:123>', count: 1, users: [BOB.id] },
    ]);
    await tracker.reactionsCleared({ messageId: message.id, channelId: '', emoji: '👍' });
    expect((await userMessages())[0]?.reactions).toEqual([
      { emoji: '<:spoon:123>', count: 1, users: [BOB.id] },
    ]);
  });

  it('ignores channels that are not a slop channel', async () => {
    const general = await discord.createTextChannel({ name: 'général', parentId: 'x' });
    const message = await discord.post(general, ALICE, 'Bonjour');
    await discord.react(message.id, '👋', BOB.id);
    expect(await services.discussions.hasMessage(message.id)).toBe(false);
  });

  it('stops following archived slops, whose history stays readable', async () => {
    const gameDesign = await channelId('game-design');
    await discord.post(gameDesign, ALICE, 'Avant');
    await bot.handle({ name: 'slop archive', slug: SLUG }, { userId: '1', roleIds: [ADMIN_ROLE] });
    await discord.post(gameDesign, ALICE, 'Après');
    expect((await userMessages()).map((m) => m.content)).toEqual(['Avant']);
  });
});

describe('catch-up at startup', () => {
  it('reads what was posted while the backend was down, after the last known message', async () => {
    const gameDesign = await channelId('game-design');
    await discord.post(gameDesign, ALICE, 'En ligne');
    discord.online = false;
    const offline = await discord.post(gameDesign, BOB, 'Hors ligne 1');
    await discord.react(offline.id, '🥄', CAROL.id);
    const thread = discord.createThread(await channelId('last-build'));
    await discord.post(thread, CAROL, 'Hors ligne, dans un fil');
    for (let i = 0; i < 120; i++) await discord.post(await channelId('votes'), ALICE, `vote ${i}`);
    discord.online = true;

    await tracker.catchUp();
    const stored = await userMessages();
    expect(stored).toHaveLength(1 + 1 + 1 + 120);
    expect(stored.find((m) => m.id === offline.id)?.reactions).toEqual([
      { emoji: '🥄', count: 1, users: [CAROL.id] },
    ]);
    expect(stored.find((m) => m.thread_id === thread)?.channel).toBe('last-build');

    // Running it again reads nothing new and duplicates nothing.
    await tracker.catchUp();
    expect(await userMessages()).toHaveLength(stored.length);
  });

  it('skips archived slops', async () => {
    discord.online = false;
    await discord.post(await channelId('game-design'), ALICE, 'Pendant la panne');
    discord.online = true;
    await bot.handle({ name: 'slop archive', slug: SLUG }, { userId: '1', roleIds: [ADMIN_ROLE] });
    await tracker.catchUp();
    expect(await userMessages()).toEqual([]);
  });
});

describe('polls', () => {
  it('publishes a native poll in votes and tracks votes live', async () => {
    const poll = await tracker.createPoll(SLUG, POLL);
    const votes = await channelId('votes');
    expect(discord.polls.get(poll.id)).toMatchObject({
      channelId: votes,
      poll: {
        question: POLL.question,
        answers: POLL.answers,
        durationHours: 24,
        allowMultiselect: false,
      },
    });
    expect(poll).toMatchObject({
      status: 'open',
      url: `https://discord.com/channels/g1/${votes}/${poll.id}`,
      created_at: '2026-12-09T12:00:00.000Z',
      expires_at: '2026-12-10T12:00:00.000Z',
    });

    await discord.vote(poll.id, 1, ALICE.id);
    await discord.vote(poll.id, 2, BOB.id);
    await discord.vote(poll.id, 1, BOB.id); // changes their mind
    const [live] = await services.discussions.listPolls(
      (await services.community.getSlop(SLUG))?.id ?? 0,
    );
    expect(live?.answers.map((a) => [a.id, a.votes, a.voters])).toEqual([
      [1, 2, [ALICE.id, BOB.id]],
      [2, 0, []],
      [3, 0, []],
    ]);
    // The poll message itself shows up in the discussion of `votes`.
    expect((await messages()).find((m) => m.id === poll.id)?.content).toBe(`📊 ${POLL.question}`);
  });

  it('records a decision with a clear winner when Discord finalizes, and posts it in votes', async () => {
    const poll = await tracker.createPoll(SLUG, POLL);
    await discord.vote(poll.id, 2, ALICE.id);
    await discord.vote(poll.id, 2, BOB.id);
    await discord.vote(poll.id, 3, CAROL.id);
    await discord.finalizePoll(poll.id);

    const slop = (await services.community.getSlop(SLUG)) as Slop;
    const [decision] = await services.discussions.listDecisions(slop.id);
    expect(decision).toMatchObject({
      poll_id: poll.id,
      outcome: 'adopted',
      winners: [{ id: 2, text: 'Un autre trou noir', votes: 2 }],
      results: [
        { id: 1, text: 'Une cuillère plus grande', votes: 0 },
        { id: 2, text: 'Un autre trou noir', votes: 2 },
        { id: 3, text: 'Le service client', votes: 1 },
      ],
      total_votes: 3,
    });
    const [closed] = await services.discussions.listPolls(slop.id);
    expect(closed?.status).toBe('closed');

    const results = discord.messagesIn(await channelId('votes'));
    expect(results).toHaveLength(1);
    expect(results[0]?.message.content).toContain('**Un autre trou noir**');
    expect(results[0]?.message.content).toContain(poll.url);

    // Late triggers (sweep, another update) record nothing twice.
    await tracker.closePoll(poll.id);
    await tracker.sweepPolls();
    expect(await services.discussions.listDecisions(slop.id)).toHaveLength(1);
    expect(discord.messagesIn(await channelId('votes'))).toHaveLength(1);
  });

  it('gives a decision without majority on a tie at the top, or without votes', async () => {
    const tie = await tracker.createPoll(SLUG, { ...POLL, allow_multiselect: true });
    await discord.vote(tie.id, 1, ALICE.id);
    await discord.vote(tie.id, 2, BOB.id);
    await discord.vote(tie.id, 1, CAROL.id);
    await discord.vote(tie.id, 2, CAROL.id);
    await discord.finalizePoll(tie.id);
    const empty = await tracker.createPoll(SLUG, POLL);
    await discord.finalizePoll(empty.id);

    const slop = (await services.community.getSlop(SLUG)) as Slop;
    const decisions = await services.discussions.listDecisions(slop.id);
    expect(
      decisions.map((d) => [d.poll_id, d.outcome, d.winners.map((w) => w.id), d.total_votes]),
    ).toEqual([
      [empty.id, 'no_majority', [], 0],
      [tie.id, 'no_majority', [1, 2], 4],
    ]);
    const posted = discord.messagesIn(await channelId('votes')).map((m) => m.message.content);
    expect(posted[0]).toContain('pas de majorité');
    expect(posted[1]).toContain('Personne n’a voté');
  });

  it('ends a poll early: closed once Discord has finalized the count', async () => {
    const poll = await tracker.createPoll(SLUG, POLL);
    await discord.vote(poll.id, 3, ALICE.id);
    const ended = await tracker.endPoll(SLUG, poll.id);
    expect(discord.polls.get(poll.id)?.ended).toBe(true);
    expect(ended).toMatchObject({ status: 'open', end_requested_at: expect.any(String) });

    // Discord finalizes later; meanwhile the backend was down and missed the result message.
    discord.online = false;
    await discord.finalizePoll(poll.id);
    discord.online = true;
    await tracker.sweepPolls();
    const slop = (await services.community.getSlop(SLUG)) as Slop;
    expect((await services.discussions.listDecisions(slop.id))[0]).toMatchObject({
      outcome: 'adopted',
      winners: [{ id: 3 }],
    });
    await expect(tracker.endPoll(SLUG, poll.id)).rejects.toBeInstanceOf(ConflictError);
  });

  it('closes expired polls on the sweep, and refreshes votes missed at startup', async () => {
    const poll = await tracker.createPoll(SLUG, { ...POLL, duration_hours: 1 });
    discord.online = false;
    await discord.vote(poll.id, 1, ALICE.id);
    discord.online = true;
    await tracker.catchUp();
    const slop = (await services.community.getSlop(SLUG)) as Slop;
    expect((await services.discussions.listPolls(slop.id))[0]?.answers[0]?.voters).toEqual([
      ALICE.id,
    ]);

    const fake = discord.polls.get(poll.id);
    if (fake) fake.finalized = true;
    await tracker.sweepPolls(); // not expired yet: nothing
    expect((await services.discussions.listPolls(slop.id))[0]?.status).toBe('open');
    now = new Date('2026-12-09T13:00:00.000Z');
    await tracker.sweepPolls();
    expect((await services.discussions.listPolls(slop.id))[0]?.status).toBe('closed');
  });

  it('refuses polls for an archived slop, a slop without votes channel, an unknown slop', async () => {
    await expect(tracker.createPoll('nope', POLL)).rejects.toBeInstanceOf(NotFoundError);
    await newSlop('no-votes');
    await services.community.removeChannel('no-votes', 'votes');
    await expect(tracker.createPoll('no-votes', POLL)).rejects.toThrow(/no "votes" channel/);
    await bot.handle({ name: 'slop archive', slug: SLUG }, { userId: '1', roleIds: [ADMIN_ROLE] });
    await expect(tracker.createPoll(SLUG, POLL)).rejects.toThrow(/archived/);
    expect(discord.polls.size).toBe(0);
  });

  it('forgets a votes channel deleted by hand', async () => {
    discord.deleteByHand(await channelId('votes'));
    await expect(tracker.createPoll(SLUG, POLL)).rejects.toBeInstanceOf(ConflictError);
    expect((await services.community.listChannels(SLUG)).map((c) => c.kind)).not.toContain('votes');
  });

  it('ignores votes on polls posted by hand', async () => {
    await tracker.pollVoteAdded({ messageId: '42', channelId: '1', answerId: 1, userId: ALICE.id });
    expect(await services.discussions.listOpenPolls()).toEqual([]);
  });
});
