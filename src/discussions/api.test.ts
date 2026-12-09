import { beforeEach, describe, expect, it } from 'vitest';
import type {
  DecisionListResponse,
  DiscussionsResponse,
  PollListResponse,
  PollResponse,
} from '../contracts/api.js';
import type { Slop } from '../contracts/community.js';
import type { ApiErrorBody } from '../contracts/errors.js';
import type { Services } from '../contracts/modules.js';
import { FakeDiscord } from '../discord/fake-discord.js';
import { createSlopBot, createSlopTracker } from '../discord/index.js';
import { createTestApp, createTestConfig } from '../testing/index.js';

const TOKEN = 'agent-token-0123456789';
const ADMIN_ROLE = '900000000000000001';
const SLUG = 'empty-a-black-hole';
const ALICE = { id: '100000000000000001', name: 'Alice' };

let app: ReturnType<typeof createTestApp>['app'];
let services: Services;
let discord: FakeDiscord;
let setPublisher: ReturnType<typeof createTestApp>['discussions']['setPollPublisher'];
let tracker: ReturnType<typeof createSlopTracker>;

beforeEach(async () => {
  const config = createTestConfig({
    agentToken: TOKEN,
    discordBot: {
      token: 't',
      appId: 'a',
      guildId: 'g1',
      adminRoleId: ADMIN_ROLE,
      templateCategoryId: null,
    },
  });
  const created = createTestApp({ config });
  app = created.app;
  services = created.services;
  discord = new FakeDiscord();
  tracker = createSlopTracker(services, discord);
  discord.connect(tracker);
  setPublisher = created.discussions.setPollPublisher;
  setPublisher(tracker);
  const bot = createSlopBot(
    services,
    {
      stats: { leaderboard: async () => null, goals: async () => null },
      achievements: { history: async () => [] },
    },
    discord,
  );
  await bot.handle(
    {
      name: 'slop new',
      slug: SLUG,
      title: 'Trou noir',
      premise: 'Vider un trou noir.',
      repo: null,
    },
    { userId: '1', roleIds: [ADMIN_ROLE] },
  );
});

const auth = { Authorization: `Bearer ${TOKEN}` };

function get(path: string, headers: Record<string, string> = auth) {
  return app.request(path, { headers });
}

function post(path: string, body?: unknown, headers: Record<string, string> = auth) {
  return app.request(path, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function channelId(kind: string): Promise<string> {
  const channel = (await services.community.listChannels(SLUG)).find((c) => c.kind === kind);
  return channel?.discord_channel_id as string;
}

describe('authentication', () => {
  it.each([
    ['GET', `/api/slops/${SLUG}/discussions`],
    ['GET', `/api/slops/${SLUG}/polls`],
    ['POST', `/api/slops/${SLUG}/polls`],
    ['POST', `/api/slops/${SLUG}/polls/123/end`],
    ['GET', `/api/slops/${SLUG}/decisions`],
  ])('%s %s answers 401 without the AGENT_TOKEN', async (method, path) => {
    const attempts: Record<string, string>[] = [
      {},
      { Authorization: 'Bearer wrong' },
      { Authorization: TOKEN },
    ];
    for (const headers of attempts) {
      const res =
        method === 'GET' ? await get(path, headers) : await post(path, { question: 'x' }, headers);
      expect(res.status).toBe(401);
      expect(((await res.json()) as ApiErrorBody).error.code).toBe('unauthorized');
    }
    expect(discord.polls.size).toBe(0);
  });

  it('does not accept the read token of the events API', async () => {
    const res = await get(`/api/slops/${SLUG}/discussions`, {
      Authorization: `Bearer ${services.config.apiReadToken}`,
    });
    expect(res.status).toBe(401);
  });
});

describe('GET /api/slops/:slug/discussions', () => {
  it('pages through messages and reactions in chronological order', async () => {
    const gameDesign = await channelId('game-design');
    const lastBuild = await channelId('last-build');
    for (let i = 0; i < 5; i++) await discord.post(gameDesign, ALICE, `idée ${i}`);
    const feedback = await discord.post(lastBuild, ALICE, 'Gérard le trou noir a mangé ma save');
    await discord.react(feedback.id, '🕳️', '2');

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const query = new URLSearchParams({ limit: '2', ...(cursor ? { cursor } : {}) });
      const res = await get(`/api/slops/${SLUG}/discussions?${query}`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as DiscussionsResponse;
      seen.push(...body.messages.map((m) => m.content));
      cursor = body.next_cursor;
      pages++;
    } while (cursor);
    // The pinned premise first, then the five ideas, then the feedback on the build.
    expect(seen.slice(1)).toEqual([
      ...[0, 1, 2, 3, 4].map((i) => `idée ${i}`),
      'Gérard le trou noir a mangé ma save',
    ]);
    expect(pages).toBe(4);

    const res = await get(`/api/slops/${SLUG}/discussions?channel=last-build`);
    const body = (await res.json()) as DiscussionsResponse;
    expect(body.messages).toEqual([
      expect.objectContaining({
        channel: 'last-build',
        reactions: [{ emoji: '🕳️', count: 1, users: ['2'] }],
      }),
    ]);
    expect(body.next_cursor).toBeNull();

    const since = await get(
      `/api/slops/${SLUG}/discussions?since=${encodeURIComponent(feedback.createdAt)}`,
    );
    expect(((await since.json()) as DiscussionsResponse).messages.map((m) => m.id)).toEqual([
      feedback.id,
    ]);
  });

  it('validates the query and the slug', async () => {
    for (const query of [
      'channel=mechanics',
      'channel=gameplay',
      'channel=lore',
      'channel=feedback',
      // The bot's own history, never served as a discussion (#38).
      'channel=logbook',
      'limit=0',
      'limit=201',
      'since=hier',
      'cursor=nope',
    ]) {
      expect((await get(`/api/slops/${SLUG}/discussions?${query}`)).status).toBe(400);
    }
    expect((await get('/api/slops/nope/discussions')).status).toBe(404);
  });
});

describe('polls and decisions', () => {
  const body = { question: 'Gérard mérite-t-il un chapeau ?', answers: ['Oui', 'Non'] };

  it('creates a poll in votes (201), lists it, ends it and exposes the decision', async () => {
    const res = await post(`/api/slops/${SLUG}/polls`, { ...body, duration_hours: 2 });
    expect(res.status).toBe(201);
    const { poll } = (await res.json()) as PollResponse;
    expect(poll).toMatchObject({
      question: body.question,
      answers: [
        { id: 1, text: 'Oui', votes: 0, voters: [] },
        { id: 2, text: 'Non', votes: 0, voters: [] },
      ],
      duration_hours: 2,
      allow_multiselect: false,
      status: 'open',
      url: `https://discord.com/channels/g1/${await channelId('votes')}/${poll.id}`,
    });
    expect(discord.polls.get(poll.id)?.channelId).toBe(await channelId('votes'));

    await discord.vote(poll.id, 1, ALICE.id);
    const list = (await (await get(`/api/slops/${SLUG}/polls`)).json()) as PollListResponse;
    expect(list.polls[0]?.answers[0]).toMatchObject({ votes: 1, voters: [ALICE.id] });

    const ended = await post(`/api/slops/${SLUG}/polls/${poll.id}/end`);
    expect(ended.status).toBe(200);
    expect(((await ended.json()) as PollResponse).poll.end_requested_at).not.toBeNull();
    await discord.finalizePoll(poll.id);

    const decisions = (await (
      await get(`/api/slops/${SLUG}/decisions`)
    ).json()) as DecisionListResponse;
    expect(decisions.decisions).toEqual([
      expect.objectContaining({
        poll_id: poll.id,
        outcome: 'adopted',
        winners: [{ id: 1, text: 'Oui', votes: 1 }],
      }),
    ]);
    expect((await post(`/api/slops/${SLUG}/polls/${poll.id}/end`)).status).toBe(409);
    expect((await post(`/api/slops/${SLUG}/polls/999/end`)).status).toBe(404);
  });

  it('validates the poll against Discord limits', async () => {
    for (const bad of [
      {},
      { question: '', answers: ['a', 'b'] },
      { question: 'q'.repeat(301), answers: ['a', 'b'] },
      { question: 'q', answers: ['a'] },
      { question: 'q', answers: Array.from({ length: 11 }, (_, i) => `a${i}`) },
      { question: 'q', answers: ['a', 'x'.repeat(56)] },
      { question: 'q', answers: ['a', 'A'] },
      { question: 'q', answers: ['a', 'b'], duration_hours: 0 },
      { question: 'q', answers: ['a', 'b'], duration_hours: 769 },
      { question: 'q', answers: ['a', 'b'], duration_hours: 1.5 },
      { question: 'q', answers: ['a', 'b'], allow_multiselect: 'yes' },
    ]) {
      expect((await post(`/api/slops/${SLUG}/polls`, bad)).status).toBe(400);
    }
    const ok = await post(`/api/slops/${SLUG}/polls`, {
      ...body,
      duration_hours: 768,
      allow_multiselect: true,
    });
    expect(ok.status).toBe(201);
    expect(discord.polls.size).toBe(1);
  });

  it('refuses a poll for an archived slop (409), and answers 503 without the bot', async () => {
    await services.community.updateSlop(SLUG, { status: 'archived' });
    const archived = await post(`/api/slops/${SLUG}/polls`, body);
    expect(archived.status).toBe(409);
    expect(((await archived.json()) as ApiErrorBody).error.message).toMatch(/archived/);

    await services.community.updateSlop(SLUG, { status: 'active' });
    setPublisher(null);
    const down = await post(`/api/slops/${SLUG}/polls`, body);
    expect(down.status).toBe(503);
    expect(((await down.json()) as ApiErrorBody).error.code).toBe('unavailable');
    // Reading still works.
    expect((await get(`/api/slops/${SLUG}/polls`)).status).toBe(200);
    expect((await post('/api/slops/nope/polls', body)).status).toBe(404);
    expect(discord.polls.size).toBe(0);
  });

  it('keeps archived slops readable', async () => {
    await discord.post(await channelId('last-build'), ALICE, 'Trop bien');
    await services.community.updateSlop(SLUG, { status: 'archived' });
    const slop = (await services.community.getSlop(SLUG)) as Slop;
    expect(slop.status).toBe('archived');
    const res = await get(`/api/slops/${SLUG}/discussions?channel=last-build`);
    expect(((await res.json()) as DiscussionsResponse).messages).toHaveLength(1);
  });
});
