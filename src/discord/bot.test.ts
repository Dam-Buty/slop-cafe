import { OverwriteType, PermissionFlagsBits } from 'discord.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BusEvents } from '../contracts/bus.js';
import { CHANNEL_KINDS, isoWeek, type Slop } from '../contracts/community.js';
import type { LogFields, Logger } from '../contracts/logger.js';
import type { Manifest } from '../contracts/manifest.js';
import type { AchievementLog, Services, StatsService } from '../contracts/modules.js';
import { type AchievementTracker, createEventsModule } from '../events/index.js';
import { createTestConfig, createTestServices } from '../testing/index.js';
import { MissingChannelError } from './adapter.js';
import type { Invoker, SlopBot } from './bot.js';
import type { RawOverwrite } from './commands.js';
import { FAKE_BOT_ID, FakeDiscord } from './fake-discord.js';
import { createSlopBot, startAutomations } from './index.js';
import { formatNumber } from './messages.js';

const ADMIN_ROLE = '900000000000000001';
const ADMIN: Invoker = { userId: '1', roleIds: ['42', ADMIN_ROLE] };
const PLAYER: Invoker = { userId: '2', roleIds: ['42'] };
const ALICE = '100000000000000001';
const BOB = '100000000000000002';

const MANIFEST: Manifest = {
  slop: 'put-out-the-sun',
  leaderboards: [
    {
      id: 'fastest',
      title: 'Plus rapide',
      event: 'game_completed',
      field: 'duration_s',
      order: 'asc',
    },
    { id: 'clicks', title: 'Clics', event: 'x.click', order: 'desc', aggregate: 'count' },
  ],
  community_goals: [
    {
      id: 'liters',
      title: 'Litres versés',
      event: 'x.spit',
      field: 'liters',
      aggregate: 'sum',
      target: 1000,
    },
  ],
};

interface LogLine {
  level: 'debug' | 'info' | 'warn' | 'error';
  message: string;
  fields?: LogFields;
}

function recordingLogger(lines: LogLine[]): Logger {
  const logger: Logger = {
    debug: (message, fields) => lines.push({ level: 'debug', message, fields }),
    info: (message, fields) => lines.push({ level: 'info', message, fields }),
    warn: (message, fields) => lines.push({ level: 'warn', message, fields }),
    error: (message, fields) => lines.push({ level: 'error', message, fields }),
    child: () => logger,
  };
  return logger;
}

let services: Services;
let stats: StatsService;
let achievements: AchievementLog;
let discord: FakeDiscord;
let bot: SlopBot;
let logs: LogLine[];
let emitted: { name: string; payload: unknown }[];

beforeEach(() => {
  logs = [];
  const config = createTestConfig({
    publicUrl: 'https://slop.test',
    discordBot: {
      token: 't',
      appId: 'a',
      guildId: 'g',
      adminRoleId: ADMIN_ROLE,
      templateCategoryId: null,
    },
  });
  services = createTestServices({ config, logger: recordingLogger(logs) });
  ({ stats, achievements } = createEventsModule(services));
  discord = new FakeDiscord({ guildId: 'g' });
  bot = createSlopBot(services, { stats, achievements }, discord);
  emitted = [];
  for (const name of ['slop.created', 'slop.archived', 'build.deployed'] as const) {
    services.bus.on(name, (payload) => {
      emitted.push({ name, payload });
    });
  }
});

/** Lets the bus handlers fired without `await` (slop.created…) settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function newSlop(
  overrides: Partial<{ slug: string; title: string; premise: string; repo: string | null }> = {},
) {
  return bot.handle(
    {
      name: 'slop new',
      slug: 'put-out-the-sun',
      title: 'Put Out The Sun',
      premise: 'Éteindre le soleil\nen commençant par cracher dessus.',
      repo: null,
      ...overrides,
    },
    ADMIN,
  );
}

async function channelId(slug: string, kind: string): Promise<string> {
  const channel = (await services.community.listChannels(slug)).find((c) => c.kind === kind);
  if (!channel) throw new Error(`no ${kind} channel`);
  return channel.discord_channel_id;
}

async function deploy(
  slug: string,
  hash: string,
  notes: string | null = null,
): Promise<BusEvents['build.deployed']> {
  const build = await services.community.addBuild(slug, {
    hash,
    manifest: { ...MANIFEST, slop: slug },
    notes,
  });
  const slop = await services.community.setCurrentBuild(slug, hash);
  return { slop, build, commits: [], play_url: `https://slop.test/play/${slug}/b/${hash}/` };
}

describe('/slop new', () => {
  it('creates the category, the channels, the record, the pinned premise, and emits slop.created', async () => {
    const reply = await newSlop();

    expect(reply.ephemeral).toBe(true);
    const slop = (await services.community.getSlop('put-out-the-sun')) as Slop;
    expect(slop).toMatchObject({
      title: 'Put Out The Sun',
      status: 'active',
      week: isoWeek(),
      repo_url: 'https://github.com/Slop-Cafe/put-out-the-sun',
    });

    const category = discord.channels.get(slop.discord_category_id as string);
    expect(category).toMatchObject({
      type: 'category',
      name: `Slop of the week ${isoWeek()} · Put Out The Sun`,
    });
    const children = [...discord.channels.values()].filter((c) => c.parentId === category?.id);
    expect(children.map((c) => c.name)).toEqual(['game-design', 'last-build', 'votes', 'logbook']);
    expect(children.every((c) => c.type === 'text' && c.topic)).toBe(true);

    const recorded = await services.community.listChannels('put-out-the-sun');
    expect(recorded.map((c) => [c.kind, c.discord_channel_id])).toEqual(
      children.map((c) => [c.name, c.id]),
    );

    const [premise] = discord.messagesIn(await channelId('put-out-the-sun', 'game-design'));
    expect(premise?.pinned).toBe(true);
    expect(premise?.message.content).toContain(
      '> Éteindre le soleil\n> en commençant par cracher dessus.',
    );
    expect(premise?.message.content).toContain('https://slop.test/play/put-out-the-sun');

    expect(reply.content).toContain(`<#${await channelId('put-out-the-sun', 'game-design')}>`);
    expect(reply.content).toContain('adresse par défaut');
    expect(emitted).toEqual([{ name: 'slop.created', payload: { slop, channels: recorded } }]);
  });

  it('posts the goals state on creation, through slop.created', async () => {
    const automations = startAutomations(services, bot);
    await newSlop();
    await settle();
    const [goals] = discord.messagesIn(await channelId('put-out-the-sun', 'last-build'));
    expect(goals?.message.embeds?.[0]?.description).toContain('premier build');
    automations.stop();
  });

  it('records the repo given as option', async () => {
    const reply = await newSlop({ repo: 'https://github.com/someone/sun' });
    expect((await services.community.getSlop('put-out-the-sun'))?.repo_url).toBe(
      'https://github.com/someone/sun',
    );
    expect(reply.content).not.toContain('adresse par défaut');
  });

  it('is reserved to the admin role', async () => {
    const reply = await bot.handle(
      { name: 'slop new', slug: 'x', title: 'X', premise: 'p', repo: null },
      PLAYER,
    );
    expect(reply).toEqual({ content: expect.stringContaining('réservée'), ephemeral: true });
    expect(discord.channels.size).toBe(0);
    expect(await services.community.listSlops()).toEqual([]);
  });

  it.each([
    ['an invalid slug', { slug: 'Put Out' }, 'Slug invalide'],
    ['a too long title', { title: 'x'.repeat(71) }, 'titre'],
    ['an empty premise', { premise: '   ' }, 'prémisse'],
    ['a repo that is not a URL', { repo: 'github.com/x' }, 'URL'],
  ])('rejects %s without touching Discord', async (_label, overrides, expected) => {
    const reply = await newSlop(overrides);
    expect(reply.ephemeral).toBe(true);
    expect(reply.content).toContain(expected);
    expect(discord.channels.size).toBe(0);
  });

  it('rejects a taken slug before creating anything', async () => {
    await newSlop();
    const before = discord.channels.size;
    const reply = await newSlop({ title: 'Again' });
    expect(reply.content).toContain('déjà pris');
    expect(discord.channels.size).toBe(before);
  });

  it('refuses a second concurrent creation of the same slug', async () => {
    const [a, b] = await Promise.all([newSlop(), newSlop()]);
    expect([a.content, b.content].filter((c) => c?.includes('déjà pris'))).toHaveLength(1);
    expect(discord.channels.size).toBe(1 + CHANNEL_KINDS.length);
  });

  it('rolls back the Discord channels when a creation fails half-way', async () => {
    discord.failOn('createTextChannel', new Error('Missing Permissions'), 2);
    const reply = await newSlop();
    expect(reply.content).toContain('Rien n’a été enregistré');
    expect(discord.channels.size).toBe(0);
    expect(discord.deleted).toHaveLength(3); // category + 2 channels
    expect(await services.community.getSlop('put-out-the-sun')).toBeNull();
    expect(emitted).toEqual([]);
  });

  it('still creates the slop when the premise cannot be pinned', async () => {
    discord.failOn('pinMessage', new Error('Missing Permissions'));
    const reply = await newSlop();
    expect(reply.content).toContain('créé');
    expect(logs).toContainEqual(
      expect.objectContaining({ level: 'warn', message: 'Could not pin the premise' }),
    );
  });
});

describe('/slop new with a template category (DISCORD_TEMPLATE_CATEGORY_ID)', () => {
  const EVERYONE = 'g';
  const PLAYERS = '700000000000000001';
  const VIEW = PermissionFlagsBits.ViewChannel;
  const SEND = PermissionFlagsBits.SendMessages;
  const TEMPLATE: RawOverwrite[] = [
    { id: EVERYONE, type: OverwriteType.Role, allow: 0n, deny: VIEW | SEND },
    { id: PLAYERS, type: OverwriteType.Role, allow: VIEW | SEND, deny: 0n },
    { id: ALICE, type: OverwriteType.Member, allow: 0n, deny: SEND },
    // A careless admin who locked the bot out of the template too.
    { id: FAKE_BOT_ID, type: OverwriteType.Member, allow: 0n, deny: VIEW | SEND },
  ];

  function botWithTemplate(templateCategoryId: string): SlopBot {
    const config = { ...services.config };
    config.discordBot = { ...(config.discordBot as NonNullable<typeof config.discordBot>) };
    config.discordBot.templateCategoryId = templateCategoryId;
    return createSlopBot({ ...services, config }, { stats, achievements }, discord);
  }

  async function slopChannels() {
    const slop = (await services.community.getSlop('put-out-the-sun')) as Slop;
    const category = discord.channels.get(slop.discord_category_id as string);
    const children = [...discord.channels.values()].filter((c) => c.parentId === category?.id);
    return { category, children };
  }

  it('copies the template overwrites to the category and its channels, bot access on top', async () => {
    const template = discord.addCategory('Modèle', TEMPLATE);
    bot = botWithTemplate(template);
    expect((await newSlop()).content).toContain('créé');

    const { category, children } = await slopChannels();
    expect(children.map((c) => c.name)).toEqual(['game-design', 'last-build', 'votes', 'logbook']);
    const others = (category?.overwrites ?? []).filter((o) => o.id !== FAKE_BOT_ID);
    expect(others).toEqual(TEMPLATE.filter((o) => o.id !== FAKE_BOT_ID));
    const own = category?.overwrites.find((o) => o.id === FAKE_BOT_ID);
    expect(own).toMatchObject({ type: OverwriteType.Member, deny: 0n });
    expect((own?.allow ?? 0n) & (VIEW | SEND)).toBe(VIEW | SEND);
    // Synced: every channel but the read-only logbook has exactly the category's overwrites.
    for (const child of children.filter((c) => c.name !== 'logbook')) {
      expect(child.overwrites).toEqual(category?.overwrites);
    }
    // The template itself is untouched.
    expect(discord.channels.get(template)?.overwrites).toEqual(TEMPLATE);
    // The premise is still pinned, the bot can post there.
    const [premise] = discord.messagesIn(await channelId('put-out-the-sun', 'game-design'));
    expect(premise?.pinned).toBe(true);
  });

  it.each([
    ['deleted', () => '123456789012345678'],
    ['not a category', () => discord.createThread('nowhere')],
  ])(
    'falls back to the default permissions, with a warning, when the template is %s',
    async (_label, makeTemplate) => {
      const templateId = makeTemplate();
      bot = botWithTemplate(templateId);
      expect((await newSlop()).content).toContain('créé');

      const { category, children } = await slopChannels();
      expect(category?.overwrites).toEqual([]);
      expect(children).toHaveLength(4);
      expect(logs).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          message: expect.stringContaining('DISCORD_TEMPLATE_CATEGORY_ID'),
          fields: expect.objectContaining({ template_category_id: templateId }),
        }),
      );
    },
  );

  it('falls back to the default permissions, with a warning naming the fix, when the bot cannot see the template', async () => {
    const template = discord.addCategory('Modèle', TEMPLATE);
    discord.hideFromBot(template);
    bot = botWithTemplate(template);
    expect((await newSlop()).content).toContain('créé');

    const { category, children } = await slopChannels();
    expect(category?.overwrites).toEqual([]);
    expect(children).toHaveLength(4);
    expect(logs).toContainEqual(
      expect.objectContaining({
        level: 'warn',
        message: expect.stringMatching(
          new RegExp(`cannot see the template category ${template}.*View Channels`),
        ),
        fields: expect.objectContaining({ template_category_id: template }),
      }),
    );
  });

  it('still rolls back on any other Discord failure', async () => {
    bot = botWithTemplate(discord.addCategory('Modèle', TEMPLATE));
    discord.failOn('createCategory', new Error('Missing Permissions'));
    expect((await newSlop()).content).toContain('Rien n’a été enregistré');
    expect(await services.community.getSlop('put-out-the-sun')).toBeNull();
  });

  it('keeps the default permissions without a template', async () => {
    await newSlop();
    const { category, children } = await slopChannels();
    const synced = children.filter((c) => c.name !== 'logbook');
    expect([category, ...synced].every((c) => c?.overwrites.length === 0)).toBe(true);
  });

  it('archives a templated slop read-only like any other', async () => {
    bot = botWithTemplate(discord.addCategory('Modèle', TEMPLATE));
    await newSlop();
    await bot.handle({ name: 'slop archive', slug: 'put-out-the-sun' }, ADMIN);
    const { category, children } = await slopChannels();
    expect([category, ...children].every((c) => c?.locked)).toBe(true);
  });
});

describe('/slop archive', () => {
  it('archives the slop, locks its category and emits slop.archived', async () => {
    await newSlop();
    emitted.length = 0;
    const reply = await bot.handle({ name: 'slop archive', slug: 'put-out-the-sun' }, ADMIN);

    const slop = (await services.community.getSlop('put-out-the-sun')) as Slop;
    expect(slop.status).toBe('archived');
    expect(reply).toEqual({ content: expect.stringContaining('lecture seule'), ephemeral: true });
    expect([...discord.channels.values()].every((c) => c.locked)).toBe(true);
    expect(emitted).toEqual([{ name: 'slop.archived', payload: { slop } }]);
  });

  it('is idempotent', async () => {
    await newSlop();
    await bot.handle({ name: 'slop archive', slug: 'put-out-the-sun' }, ADMIN);
    emitted.length = 0;
    const reply = await bot.handle({ name: 'slop archive', slug: 'put-out-the-sun' }, ADMIN);
    expect(reply.content).toContain('déjà archivé');
    expect(emitted).toEqual([]);
  });

  it('archives even when the category was deleted by hand', async () => {
    await newSlop();
    const slop = (await services.community.getSlop('put-out-the-sun')) as Slop;
    discord.deleteByHand(slop.discord_category_id as string);
    const reply = await bot.handle({ name: 'slop archive', slug: 'put-out-the-sun' }, ADMIN);
    expect(reply.content).toContain('n’existe plus');
    expect((await services.community.getSlop('put-out-the-sun'))?.status).toBe('archived');
  });

  it('reports a lock failure without undoing the archive', async () => {
    await newSlop();
    discord.failOn('lockCategory', new Error('Missing Permissions'));
    const reply = await bot.handle({ name: 'slop archive', slug: 'put-out-the-sun' }, ADMIN);
    expect(reply.content).toContain('relancez');
    expect((await services.community.getSlop('put-out-the-sun'))?.status).toBe('archived');
  });

  it('is reserved to the admin role and checks the slug', async () => {
    await newSlop();
    expect(
      (await bot.handle({ name: 'slop archive', slug: 'put-out-the-sun' }, PLAYER)).content,
    ).toContain('réservée');
    expect((await bot.handle({ name: 'slop archive', slug: 'nope' }, ADMIN)).content).toContain(
      'Aucun slop',
    );
    expect((await services.community.getSlop('put-out-the-sun'))?.status).toBe('active');
  });
});

describe('/leaderboard', () => {
  beforeEach(async () => {
    await newSlop();
    await deploy('put-out-the-sun', 'abcdef1234567');
    await services.community.upsertMember({ discord_user_id: ALICE, username: 'alice_*' });
    await services.community.upsertMember({ discord_user_id: BOB, username: 'bob' });
    const base = { slop: 'put-out-the-sun', build: 'abcdef1234567', ts: Date.now() };
    await services.events.append([
      { ...base, player: ALICE, type: 'game_completed', payload: { duration_s: 120 } },
      { ...base, player: BOB, type: 'game_completed', payload: { duration_s: 90 } },
      {
        ...base,
        player: 'anon_0123456789abcdef0123456789abcdef',
        type: 'game_completed',
        payload: { duration_s: 1 },
      },
      { ...base, player: ALICE, type: 'x.click', payload: {} },
    ]);
  });

  it('shows the first leaderboard of the current build by default, publicly', async () => {
    const reply = await bot.handle(
      { name: 'leaderboard', slug: 'put-out-the-sun', id: null },
      PLAYER,
    );
    expect(reply.ephemeral).toBe(false);
    const embed = reply.embeds?.[0];
    expect(embed?.title).toBe('Plus rapide · Put Out The Sun');
    expect(embed?.description?.split('\n')).toEqual([
      '🥇 bob · **90**',
      '🥈 alice\\_\\* · **120**',
    ]);
    expect(embed?.footer?.text).toContain('autres : clicks');
  });

  it('shows the requested leaderboard', async () => {
    const reply = await bot.handle(
      { name: 'leaderboard', slug: 'put-out-the-sun', id: 'clicks' },
      PLAYER,
    );
    expect(reply.embeds?.[0]?.title).toBe('Clics · Put Out The Sun');
    expect(reply.embeds?.[0]?.description).toContain('alice');
  });

  it('lists the known ids when the id is unknown', async () => {
    const reply = await bot.handle(
      { name: 'leaderboard', slug: 'put-out-the-sun', id: 'nope' },
      PLAYER,
    );
    expect(reply).toEqual({
      content: expect.stringContaining('`fastest`, `clicks`'),
      ephemeral: true,
    });
  });

  it('explains when there is no build yet, or no such slop', async () => {
    await newSlop({ slug: 'fresh', title: 'Fresh' });
    expect(
      (await bot.handle({ name: 'leaderboard', slug: 'fresh', id: null }, PLAYER)).content,
    ).toContain('pas encore de build');
    expect(
      (await bot.handle({ name: 'leaderboard', slug: 'ghost', id: null }, PLAYER)).content,
    ).toContain('Aucun slop');
  });
});

describe('logbook (#38)', () => {
  const SLUG = 'put-out-the-sun';
  const logbookLines = async (slug = SLUG) =>
    discord.messagesIn(await channelId(slug, 'logbook')).map((m) => m.message.content ?? '');

  it('is created read-only by /slop new, over the template permissions', async () => {
    const PLAYERS = '700000000000000001';
    const VIEW = PermissionFlagsBits.ViewChannel;
    const SEND = PermissionFlagsBits.SendMessages;
    const template = discord.addCategory('Modèle', [
      { id: 'g', type: OverwriteType.Role, allow: 0n, deny: VIEW },
      { id: PLAYERS, type: OverwriteType.Role, allow: VIEW | SEND, deny: 0n },
    ]);
    const config = { ...services.config };
    config.discordBot = {
      ...(config.discordBot as NonNullable<typeof config.discordBot>),
      templateCategoryId: template,
    };
    bot = createSlopBot({ ...services, config }, { stats, achievements }, discord);
    await newSlop();

    const logbook = await channelId(SLUG, 'logbook');
    const gameDesign = await channelId(SLUG, 'game-design');
    const player = { id: ALICE, roleIds: [PLAYERS] };
    expect(discord.canPost(gameDesign, player)).toBe(true);
    expect(discord.canPost(logbook, player)).toBe(false);
    expect(discord.canPost(logbook, { id: BOB })).toBe(false);
    expect(discord.canPost(logbook, { id: FAKE_BOT_ID })).toBe(true);
    // Players still see it: only posting is denied.
    const overwrites = discord.channels.get(logbook)?.overwrites ?? [];
    expect(overwrites.find((o) => o.id === PLAYERS)?.allow).toBe(VIEW);
    expect(discord.channels.get(logbook)?.topic).toContain('Lecture seule');

    const [opening] = await logbookLines();
    expect(opening).toContain('Journal de bord de **Put Out The Sun**');
  });

  it('is read-only without a template too', async () => {
    await newSlop();
    expect(discord.canPost(await channelId(SLUG, 'logbook'), { id: BOB })).toBe(false);
    expect(discord.canPost(await channelId(SLUG, 'votes'), { id: BOB })).toBe(true);
  });

  it('gets one line per build, achievement, issue and merged pull request', async () => {
    const automations = startAutomations(services, bot);
    await newSlop();
    await settle();
    const slop = (await services.community.getSlop(SLUG)) as Slop;

    await services.bus.emit(
      'build.deployed',
      await deploy(SLUG, 'abcdef1234567', 'Le soleil fume.\nDétails sans intérêt.'),
    );
    await services.bus.emit('achievement.unlocked', {
      slop,
      achievement: {
        kind: 'goal',
        goal: MANIFEST.community_goals?.[0] as NonNullable<Manifest['community_goals']>[number],
        value: 1200,
        build: 'abcdef1234567',
        unlocked_at: '2026-12-09T12:00:00.000Z',
      },
    });
    await services.bus.emit('achievement.unlocked', {
      slop,
      achievement: {
        kind: 'game_completed',
        player: ALICE,
        player_name: 'alice_*',
        duration_s: 725,
        build: 'abcdef1234567',
        unlocked_at: '2026-12-09T12:00:00.000Z',
      },
    });
    await services.bus.emit('achievement.unlocked', {
      slop,
      achievement: {
        kind: 'game_completed',
        player: BOB,
        player_name: null,
        duration_s: 42,
        build: 'abcdef1234567',
        unlocked_at: '2026-12-09T12:00:00.000Z',
      },
    });
    const item = (kind: string, n: number) => ({
      number: n,
      title: `Un titre **gras** de ${kind}`,
      url: `https://github.com/Slop-Cafe/${SLUG}/${kind}/${n}`,
      author: 'octocat',
    });
    await services.bus.emit('issue.opened', { slop, issue: item('issues', 12) });
    await services.bus.emit('pull_request.merged', { slop, pull_request: item('pull', 34) });

    const [, ...lines] = await logbookLines();
    expect(lines).toHaveLength(6);
    expect(lines[0]).toMatch(
      /^🚀 Build `abcdef1`.*« Le soleil fume\. ».*<https:\/\/slop\.test\/play\/put-out-the-sun\/b\/abcdef1234567\/>$/,
    );
    expect(lines[1]).toContain(
      `🏆 Objectif communautaire atteint : **Litres versés** (${formatNumber(1200)} / ${formatNumber(1000)})`,
    );
    expect(lines[2]).toContain('🎉 **alice\\_\\*** a terminé le jeu en 12 min 05 s');
    expect(lines[3]).toContain(`🎉 <@${BOB}> a terminé le jeu en 42 s`);
    expect(lines[4]).toBe(
      '📮 Issue #12 ouverte par **octocat** : « Un titre \\*\\*gras\\*\\* de issues ». Le jeu a reçu du courrier. <https://github.com/Slop-Cafe/put-out-the-sun/issues/12>',
    );
    expect(lines[5]).toContain('🔀 PR #34 de **octocat** mergée');
    expect(lines[5]).toContain('<https://github.com/Slop-Cafe/put-out-the-sun/pull/34>');
    // The build announcement in last-build is still there.
    expect(discord.messagesIn(await channelId(SLUG, 'last-build')).length).toBeGreaterThan(0);
    automations.stop();
  });

  describe('for a slop created before the logbook', () => {
    /** The slop in production: a category and the three channels of #30, builds, events. */
    async function existingSlop(slug = SLUG, status: Slop['status'] = 'active') {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-07T10:00:00.000Z'));
      const categoryId = discord.addCategory(`Slop of the week 2026-50 · ${slug}`);
      await services.community.createSlop({
        slug,
        title: 'Put Out The Sun',
        premise: 'Cracher sur le soleil.',
        status,
        discord_category_id: categoryId,
        repo_url: `https://github.com/Slop-Cafe/${slug}`,
      });
      for (const kind of ['game-design', 'last-build', 'votes'] as const) {
        const id = await discord.createTextChannel({ name: kind, parentId: categoryId });
        await services.community.setChannel(slug, kind, id);
      }
      vi.setSystemTime(new Date('2026-12-08T10:00:00.000Z'));
      await deploy(slug, 'aaaaaaa', 'Premier jet.');
      vi.setSystemTime(new Date('2026-12-09T10:00:00.000Z'));
      await deploy(slug, 'bbbbbbb', null);
      // The community already poured more than the goal's target.
      await services.events.append([
        {
          slop: slug,
          build: 'bbbbbbb',
          player: ALICE,
          type: 'x.spit',
          ts: Date.now(),
          payload: { liters: 1500 },
        },
      ]);
      vi.setSystemTime(new Date('2026-12-10T10:00:00.000Z'));
      vi.useRealTimers();
      return categoryId;
    }

    it('gets it at startup, in its category, with its history; a second start changes nothing', async () => {
      const categoryId = await existingSlop();

      await bot.ensureLogbooks();

      const kinds = (await services.community.listChannels(SLUG)).map((c) => c.kind);
      expect(kinds).toEqual(['game-design', 'last-build', 'votes', 'logbook']);
      const logbook = await channelId(SLUG, 'logbook');
      expect(discord.channels.get(logbook)).toMatchObject({
        name: 'logbook',
        parentId: categoryId,
        type: 'text',
      });
      expect(discord.canPost(logbook, { id: BOB })).toBe(false);

      const lines = await logbookLines();
      expect(lines).toHaveLength(4);
      expect(lines[0]).toContain('reconstitué');
      expect(lines[1]).toContain('Build `aaaaaaa`');
      expect(lines[1]).toContain('« Premier jet. »');
      expect(lines[1]).toContain(`<t:${Date.parse('2026-12-08T10:00:00.000Z') / 1000}:f>`);
      expect(lines[2]).toContain('Build `bbbbbbb`');
      expect(lines[2]).toContain('/play/put-out-the-sun/b/bbbbbbb/');
      expect(lines[3]).toContain('Objectif communautaire atteint : **Litres versés**');

      const channelsBefore = discord.channels.size;
      await bot.ensureLogbooks();
      expect(discord.channels.size).toBe(channelsBefore);
      expect(await logbookLines()).toEqual(lines);
    });

    it('does not announce again a goal reposted with the history', async () => {
      await existingSlop();
      const automations = startAutomations(services, bot);
      await bot.ensureLogbooks();
      const before = (await logbookLines()).length;
      // The next batch of events: the goal is already recorded, nothing new.
      const tracker = achievements as AchievementTracker;
      await tracker.check(
        await services.events.append([
          {
            slop: SLUG,
            build: 'bbbbbbb',
            player: BOB,
            type: 'x.spit',
            ts: 0,
            payload: { liters: 1 },
          },
        ]),
      );
      await settle();
      expect(await logbookLines()).toHaveLength(before);
      expect((await achievements.history(SLUG)).filter((a) => a.kind === 'goal')).toHaveLength(1);
      automations.stop();
    });

    it('runs once at a time', async () => {
      await existingSlop();
      await Promise.all([bot.ensureLogbooks(), bot.ensureLogbooks()]);
      expect([...discord.channels.values()].filter((c) => c.name === 'logbook')).toHaveLength(1);
    });

    it('leaves archived slops and slops without a category alone, and never rejects', async () => {
      await existingSlop('archived-slop', 'archived');
      await existingSlop('lost-slop');
      await services.community.updateSlop('lost-slop', { discord_category_id: null });
      await existingSlop('broken-slop');
      discord.failOn('createTextChannel', new Error('Missing Permissions'), 0);

      await expect(bot.ensureLogbooks()).resolves.toBeUndefined();

      for (const slug of ['archived-slop', 'lost-slop', 'broken-slop']) {
        const kinds = (await services.community.listChannels(slug)).map((c) => c.kind);
        expect(kinds).not.toContain('logbook');
      }
      expect(logs).toContainEqual(
        expect.objectContaining({ level: 'warn', message: expect.stringContaining('no logbook') }),
      );
      expect(logs).toContainEqual(
        expect.objectContaining({
          level: 'error',
          message: 'Could not create the logbook of a slop',
          fields: expect.objectContaining({ slug: 'broken-slop' }),
        }),
      );
    });
  });
});

describe('build announcement', () => {
  it('posts link, short hash and notes in last-build on build.deployed', async () => {
    const automations = startAutomations(services, bot);
    await newSlop();
    await settle();
    const channel = await channelId('put-out-the-sun', 'last-build');
    const before = discord.messagesIn(channel).length;

    await services.bus.emit(
      'build.deployed',
      await deploy('put-out-the-sun', 'abcdef1234567', 'Le soleil fume. @everyone'),
    );

    const [message] = discord.messagesIn(channel).slice(before);
    expect(message?.message.content).toContain(
      'https://slop.test/play/put-out-the-sun/b/abcdef1234567/',
    );
    expect(message?.message.embeds?.[0]).toMatchObject({
      title: 'Put Out The Sun · build abcdef1',
      url: 'https://slop.test/play/put-out-the-sun/b/abcdef1234567/',
      description: 'Le soleil fume. @everyone',
    });
    automations.stop();
  });

  it('logs and forgets a last-build channel deleted by hand', async () => {
    await newSlop();
    const channel = await channelId('put-out-the-sun', 'last-build');
    discord.deleteByHand(channel);

    await bot.announceBuild(await deploy('put-out-the-sun', 'abcdef1'));

    expect(logs).toContainEqual(
      expect.objectContaining({
        level: 'warn',
        message: expect.stringContaining('deleted in Discord'),
      }),
    );
    const kinds = (await services.community.listChannels('put-out-the-sun')).map((c) => c.kind);
    expect(kinds).not.toContain('last-build');

    // Next time, the channel is known to be gone: a warning, no Discord call.
    await bot.announceBuild(await deploy('put-out-the-sun', 'abcdef2'));
    expect(logs).toContainEqual(
      expect.objectContaining({
        level: 'warn',
        message: expect.stringContaining('No "last-build" channel'),
      }),
    );
  });

  it('never rejects when Discord is down', async () => {
    await newSlop();
    discord.failOn('sendMessage', new Error('Discord client is not connected'));
    await expect(
      bot.announceBuild(await deploy('put-out-the-sun', 'abcdef1')),
    ).resolves.toBeUndefined();
    expect(logs).toContainEqual(
      expect.objectContaining({ level: 'error', message: 'Could not post in "last-build"' }),
    );
  });
});

describe('community goals', () => {
  it('posts the progress of the active slops that have goals', async () => {
    await newSlop();
    await newSlop({ slug: 'no-build', title: 'No Build' });
    await newSlop({ slug: 'old', title: 'Old' });
    await deploy('put-out-the-sun', 'abcdef1');
    await deploy('old', 'abcdef1');
    await bot.handle({ name: 'slop archive', slug: 'old' }, ADMIN);
    await services.events.append([
      {
        slop: 'put-out-the-sun',
        build: 'abcdef1',
        player: ALICE,
        type: 'x.spit',
        ts: 0,
        payload: { liters: 456.7 },
      },
    ]);

    await bot.announceAllGoals();

    expect(discord.messagesIn(await channelId('no-build', 'last-build'))).toEqual([]);
    expect(discord.messagesIn(await channelId('old', 'last-build'))).toEqual([]);
    const [message] = discord.messagesIn(await channelId('put-out-the-sun', 'last-build'));
    const embed = message?.message.embeds?.[0];
    expect(embed?.title).toBe('Objectifs communautaires · Put Out The Sun');
    expect(embed?.fields).toEqual([
      { name: 'Litres versés', value: '▰▰▰▰▱▱▱▱▱▱ 45 %\n456,7 / 1 000' },
    ]);
  });

  it('carries on with the other slops when one fails', async () => {
    await newSlop({ slug: 'a', title: 'A' });
    await newSlop({ slug: 'b', title: 'B' });
    await deploy('a', 'abcdef1');
    await deploy('b', 'abcdef1');
    const failing = {
      ...stats,
      goals: vi.fn(async (slug: string) =>
        slug === 'b' ? Promise.reject(new Error('boom')) : stats.goals(slug),
      ),
    };
    const other = createSlopBot(services, { stats: failing, achievements }, discord);
    await other.announceAllGoals();
    expect(discord.messagesIn(await channelId('a', 'last-build'))).toHaveLength(1);
    expect(logs).toContainEqual(
      expect.objectContaining({ level: 'error', message: 'Could not compute the goals' }),
    );
  });
});

describe('channels deleted by hand', () => {
  it('forgets a deleted channel, and the category of a slop', async () => {
    await newSlop();
    const votes = await channelId('put-out-the-sun', 'votes');
    await bot.channelDeleted(votes);
    expect(
      (await services.community.listChannels('put-out-the-sun')).map((c) => c.kind),
    ).not.toContain('votes');

    const categoryId = (await services.community.getSlop('put-out-the-sun'))
      ?.discord_category_id as string;
    await bot.channelDeleted(categoryId);
    expect((await services.community.getSlop('put-out-the-sun'))?.discord_category_id).toBeNull();

    await bot.channelDeleted('123'); // not ours: ignored
    expect(logs.filter((l) => l.level === 'warn')).toHaveLength(2);
  });
});

describe('autocomplete', () => {
  beforeEach(async () => {
    await newSlop();
    await newSlop({ slug: 'old-one', title: 'Old One' });
    await bot.handle({ name: 'slop archive', slug: 'old-one' }, ADMIN);
    await deploy('put-out-the-sun', 'abcdef1');
  });

  it('suggests slugs by slug or title', async () => {
    expect(await bot.autocomplete('leaderboard', 'slug', 'SUN')).toEqual([
      { name: 'Put Out The Sun (put-out-the-sun)', value: 'put-out-the-sun' },
    ]);
    expect((await bot.autocomplete('leaderboard', 'slug', '')).map((c) => c.value)).toHaveLength(2);
    // Archived slops cannot be archived again.
    expect((await bot.autocomplete('slop archive', 'slug', '')).map((c) => c.value)).toEqual([
      'put-out-the-sun',
    ]);
  });

  it('suggests the leaderboards of the chosen slop', async () => {
    expect(await bot.autocomplete('leaderboard', 'id', 'cl', { slug: 'put-out-the-sun' })).toEqual([
      { name: 'Clics', value: 'clicks' },
    ]);
    expect(await bot.autocomplete('leaderboard', 'id', '', { slug: 'ghost' })).toEqual([]);
  });
});

describe('MissingChannelError', () => {
  it('names the channel', () => {
    expect(new MissingChannelError('123').message).toContain('123');
  });
});
