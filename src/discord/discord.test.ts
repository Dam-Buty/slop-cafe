/**
 * The parts around the bot core: message formatting, schedule, command definitions, permissions,
 * and the discord.js glue (with hand-made doubles of the few discord.js objects it touches).
 */

import { readFileSync } from 'node:fs';
import {
  ApplicationCommandOptionType,
  ChannelType,
  type ChatInputCommandInteraction,
  type Client,
  DiscordAPIError,
  GatewayIntentBits,
  type Interaction,
  type Message,
  MessageFlags,
  MessageType,
  OverwriteType,
  PermissionFlagsBits,
  PermissionsBitField,
  RESTJSONErrorCodes,
} from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import { createTestServices } from '../testing/index.js';
import { ChannelAccessError, MissingChannelError } from './adapter.js';
import type { CommandReply, SlopBot } from './bot.js';
import {
  compareSnowflakes,
  createInteractionHandler,
  DiscordJsAdapter,
  invokerOf,
  parseCommand,
  toIncomingMessage,
} from './client.js';
import {
  ARCHIVE_DENIED,
  BOT_CHANNEL_ACCESS,
  BOT_INTENT_REASONS,
  BOT_INTENTS,
  BOT_PERMISSION_REASONS,
  BOT_PERMISSIONS,
  COMMANDS,
  inviteUrl,
  withBotAccess,
  withReadOnly,
} from './commands.js';
import { startDiscord } from './index.js';
import {
  categoryName,
  formatDuration,
  formatNumber,
  formatPercent,
  goalsMessage,
  LIMITS,
  logbookMessage,
  progressBar,
} from './messages.js';
import { msUntilNextHour } from './schedule.js';

describe('messages', () => {
  it('formats numbers the French way, compact from a million', () => {
    expect(formatNumber(1234.567)).toBe('1 234,57');
    expect(formatNumber(3.2e9)).toMatch(/^3,2\s?Md$/);
    expect(formatNumber(Number.POSITIVE_INFINITY)).toBe('Infinity');
  });

  it('never shows 100 % or a full bar before the goal is reached', () => {
    expect(formatPercent(0.999)).toBe('99 %');
    expect(formatPercent(1)).toBe('100 %');
    expect(formatPercent(-1)).toBe('0 %');
    expect(progressBar(0.999)).toBe('▰▰▰▰▰▰▰▰▰▱');
    expect(progressBar(1)).toBe('▰▰▰▰▰▰▰▰▰▰');
    expect(progressBar(0)).toBe('▱▱▱▱▱▱▱▱▱▱');
  });

  it('formats durations for humans', () => {
    expect(formatDuration(42.4)).toBe('42 s');
    expect(formatDuration(725)).toBe('12 min 05 s');
    expect(formatDuration(3720)).toBe('1 h 02 min');
    expect(formatDuration(93_600)).toBe('1 j 2 h');
    expect(formatDuration(-5)).toBe('0 s');
  });

  it('writes logbook lines short, escaped, within limits, dated when replayed', () => {
    const issue = {
      number: 1,
      title: `**${'a'.repeat(3000)}`,
      url: 'https://github.com/Slop-Cafe/x/issues/1',
      author: 'mallory_',
    };
    const content = logbookMessage({ kind: 'issue', issue }).content ?? '';
    expect(content.length).toBeLessThan(LIMITS.content);
    expect(content).toContain('**mallory\\_**');
    expect(content).toContain('« \\*\\*aaa');
    expect(content).toContain('<https://github.com/Slop-Cafe/x/issues/1>');
    const dated = logbookMessage({ kind: 'issue', issue }, { at: '2026-12-08T10:00:00.000Z' });
    expect(dated.content).toMatch(/ · <t:1796724000:f>$/);
  });

  it('keeps category names within Discord limits', () => {
    expect(categoryName('2026-50', 'Sun')).toBe('Slop of the week 2026-50 · Sun');
    expect(categoryName('2026-50', 'x'.repeat(200))).toHaveLength(LIMITS.channelName);
  });

  it('turns green when every goal is reached', () => {
    const slop = { title: 'Sun' } as Parameters<typeof goalsMessage>[0];
    const goal = { id: 'g', title: 'G', event: 'score', aggregate: 'count', target: 1 } as const;
    const message = goalsMessage(slop, {
      slop: 'sun',
      build: 'abcdef1234',
      goals: [{ ...goal, value: 3, progress: 1, reached: true }],
    });
    expect(message.embeds?.[0]?.fields?.[0]?.name).toBe('✅ G');
    expect(message.embeds?.[0]?.footer?.text).toBe('1/1 atteint(s) · build abcdef1');
    expect(message.embeds?.[0]?.color).toBe(0x3ba55c);
  });
});

describe('schedule', () => {
  it('waits until the next occurrence of the hour, strictly in the future', () => {
    const at = (iso: string) => new Date(iso);
    expect(msUntilNextHour(17, at('2026-12-08T16:00:00Z'))).toBe(3_600_000);
    expect(msUntilNextHour(17, at('2026-12-08T17:00:00Z'))).toBe(86_400_000);
    expect(msUntilNextHour(17, at('2026-12-31T18:30:00Z'))).toBe(22.5 * 3_600_000);
  });
});

describe('command definitions', () => {
  it('declares /slop new|archive and /leaderboard, guild only', () => {
    const [slop, leaderboard] = COMMANDS;
    expect(slop?.name).toBe('slop');
    expect(slop?.options?.map((o) => o.name)).toEqual(['new', 'archive']);
    const create = slop?.options?.[0];
    expect(create?.type).toBe(ApplicationCommandOptionType.Subcommand);
    expect(
      create && 'options' in create
        ? create.options?.map((o) => [o.name, o.required ?? false])
        : [],
    ).toEqual([
      ['slug', true],
      ['title', true],
      ['premise', true],
      ['repo', false],
    ]);
    expect(leaderboard?.name).toBe('leaderboard');
    expect(leaderboard?.options?.map((o) => [o.name, o.required ?? false])).toEqual([
      ['slug', true],
      ['id', false],
    ]);
    for (const command of COMMANDS) expect(command.contexts).toEqual([0]); // Guild
  });

  it('asks for the minimal permissions, never Administrator', () => {
    const has = (flag: bigint) => (BOT_PERMISSIONS & flag) === flag;
    expect(has(PermissionFlagsBits.ManageChannels)).toBe(true);
    expect(has(PermissionFlagsBits.PinMessages)).toBe(true);
    expect(has(PermissionFlagsBits.Administrator)).toBe(false);
    expect(has(PermissionFlagsBits.ManageMessages)).toBe(false);
    expect(has(PermissionFlagsBits.MentionEveryone)).toBe(false);
    const url = new URL(inviteUrl('123'));
    expect(url.searchParams.get('scope')).toBe('bot applications.commands');
    expect(url.searchParams.get('permissions')).toBe(BOT_PERMISSIONS.toString());
  });
});

describe('startDiscord', () => {
  it('resolves and stops cleanly when the bot is not configured', async () => {
    const services = createTestServices();
    const module = await startDiscord(services, {
      stats: { leaderboard: async () => null, goals: async () => null },
      achievements: { history: async () => [] },
    });
    await expect(module.stop()).resolves.toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// discord.js glue
// ---------------------------------------------------------------------------

interface FakeOptions {
  sub?: string;
  strings?: Record<string, string | null>;
  focused?: { name: string; value: string };
}

function fakeInteraction(
  commandName: string,
  opts: FakeOptions,
  extra: Record<string, unknown> = {},
) {
  const strings = opts.strings ?? {};
  return {
    guildId: 'guild',
    commandName,
    user: { id: 'u1' },
    member: { roles: ['r1', 'admin'] },
    isAutocomplete: () => false,
    isChatInputCommand: () => true,
    options: {
      getSubcommand: () => opts.sub ?? null,
      getString: (name: string, required?: boolean) => {
        const value = strings[name] ?? null;
        if (required && value === null) throw new Error(`missing ${name}`);
        return value;
      },
      getFocused: () => opts.focused,
    },
    deferReply: vi.fn(async () => {}),
    editReply: vi.fn(async () => {}),
    deleteReply: vi.fn(async () => {}),
    followUp: vi.fn(async () => {}),
    respond: vi.fn(async () => {}),
    ...extra,
  };
}

const asChat = (i: unknown) => i as ChatInputCommandInteraction;

describe('interactions', () => {
  it('parses the commands and their options', () => {
    const create = fakeInteraction('slop', {
      sub: 'new',
      strings: { slug: 's', title: 'T', premise: 'P' },
    });
    expect(parseCommand(asChat(create))).toEqual({
      name: 'slop new',
      slug: 's',
      title: 'T',
      premise: 'P',
      repo: null,
    });
    expect(
      parseCommand(asChat(fakeInteraction('slop', { sub: 'archive', strings: { slug: 's' } }))),
    ).toEqual({ name: 'slop archive', slug: 's' });
    expect(
      parseCommand(asChat(fakeInteraction('leaderboard', { strings: { slug: 's', id: 'x' } }))),
    ).toEqual({ name: 'leaderboard', slug: 's', id: 'x' });
    expect(parseCommand(asChat(fakeInteraction('other', {})))).toBeNull();
  });

  it('reads the roles from raw member data and from a cached GuildMember', () => {
    expect(invokerOf(asChat(fakeInteraction('slop', {})))).toEqual({
      userId: 'u1',
      roleIds: ['r1', 'admin'],
    });
    const cached = fakeInteraction(
      'slop',
      {},
      { member: { roles: { cache: new Map([['admin', {}]]) } } },
    );
    expect(invokerOf(asChat(cached)).roleIds).toEqual(['admin']);
    expect(invokerOf(asChat(fakeInteraction('slop', {}, { member: null }))).roleIds).toEqual([]);
  });

  function handlerWith(reply: CommandReply) {
    const bot = {
      handle: vi.fn(async () => reply),
      autocomplete: vi.fn(async () => [{ name: 'Sun', value: 'sun' }]),
    };
    const logger = createTestServices().logger;
    const handle = createInteractionHandler({
      bot: bot as unknown as SlopBot,
      guildId: 'guild',
      logger,
    });
    return { bot, handle: (i: unknown) => handle(i as Interaction) };
  }

  it('defers admin commands privately, with mentions disabled', async () => {
    const { bot, handle } = handlerWith({ content: 'ok', ephemeral: true });
    const i = fakeInteraction('slop', { sub: 'archive', strings: { slug: 's' } });
    await handle(i);
    expect(i.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(bot.handle).toHaveBeenCalledWith(
      { name: 'slop archive', slug: 's' },
      { userId: 'u1', roleIds: ['r1', 'admin'] },
    );
    expect(i.editReply).toHaveBeenCalledWith({
      content: 'ok',
      embeds: [],
      allowedMentions: { parse: [] },
    });
  });

  it('answers /leaderboard publicly, but turns an error private', async () => {
    const ok = handlerWith({ embeds: [{ title: 'Board' }], ephemeral: false });
    const i = fakeInteraction('leaderboard', { strings: { slug: 's' } });
    await ok.handle(i);
    expect(i.deferReply).toHaveBeenCalledWith({});
    expect(i.editReply).toHaveBeenCalled();

    const ko = handlerWith({ content: 'Aucun slop', ephemeral: true });
    const j = fakeInteraction('leaderboard', { strings: { slug: 's' } });
    await ko.handle(j);
    expect(j.deleteReply).toHaveBeenCalled();
    expect(j.followUp).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'Aucun slop', flags: MessageFlags.Ephemeral }),
    );
  });

  it('ignores other guilds and answers autocomplete', async () => {
    const { bot, handle } = handlerWith({ ephemeral: true });
    const elsewhere = fakeInteraction('leaderboard', {}, { guildId: 'other' });
    await handle(elsewhere);
    expect(elsewhere.deferReply).not.toHaveBeenCalled();

    const auto = fakeInteraction(
      'leaderboard',
      { strings: { slug: null }, focused: { name: 'slug', value: 'su' } },
      { isAutocomplete: () => true, isChatInputCommand: () => false },
    );
    await handle(auto);
    expect(bot.autocomplete).toHaveBeenCalledWith('leaderboard', 'slug', 'su', { slug: null });
    expect(auto.respond).toHaveBeenCalledWith([{ name: 'Sun', value: 'sun' }]);
  });

  it('never throws, even when Discord refuses the reply', async () => {
    const { handle } = handlerWith({ content: 'ok', ephemeral: true });
    const i = fakeInteraction(
      'slop',
      { sub: 'archive', strings: { slug: 's' } },
      { deferReply: vi.fn(async () => Promise.reject(new Error('Unknown interaction'))) },
    );
    await expect(handle(i)).resolves.toBeUndefined();
  });
});

const VIEW = PermissionFlagsBits.ViewChannel;
const SEND = PermissionFlagsBits.SendMessages;

describe('withBotAccess', () => {
  const access = PermissionsBitField.resolve(
    Object.keys(BOT_CHANNEL_ACCESS) as (keyof typeof BOT_CHANNEL_ACCESS)[],
  );

  it('only grants permissions the bot is invited with (Discord refuses more)', () => {
    expect(access & ~BOT_PERMISSIONS).toBe(0n);
  });

  it('adds a member overwrite for the bot, or fixes its own, last', () => {
    const everyone = { id: 'g', type: OverwriteType.Role, allow: 0n, deny: VIEW | SEND };
    expect(withBotAccess([everyone], 'bot')).toEqual([
      everyone,
      { id: 'bot', type: OverwriteType.Member, allow: access, deny: 0n },
    ]);
    const manage = PermissionFlagsBits.ManageMessages;
    const react = PermissionFlagsBits.AddReactions;
    const own = { id: 'bot', type: OverwriteType.Member, allow: manage, deny: VIEW | react };
    expect(withBotAccess([own, everyone], 'bot')).toEqual([
      everyone,
      { id: 'bot', type: OverwriteType.Member, allow: manage | access, deny: react },
    ]);
  });
});

describe('withReadOnly', () => {
  const denied = PermissionsBitField.resolve(
    Object.keys(ARCHIVE_DENIED) as (keyof typeof ARCHIVE_DENIED)[],
  );

  it('denies posting to @everyone, even without overwrites, and keeps the bot access', () => {
    const [everyone, bot] = withReadOnly([], 'g', 'bot');
    expect(everyone).toEqual({ id: 'g', type: OverwriteType.Role, allow: 0n, deny: denied });
    expect(bot).toMatchObject({ id: 'bot', type: OverwriteType.Member, deny: 0n });
    expect((bot?.allow ?? 0n) & SEND).toBe(SEND);
  });

  it('denies posting to every role or member allowed by the category, viewing untouched', () => {
    const players = { id: 'players', type: OverwriteType.Role, allow: VIEW | SEND, deny: 0n };
    const everyone = { id: 'g', type: OverwriteType.Role, allow: 0n, deny: VIEW };
    const own = { id: 'bot', type: OverwriteType.Member, allow: 0n, deny: SEND };
    const result = withReadOnly([everyone, players, own], 'g', 'bot');
    expect(result.find((o) => o.id === 'g')).toEqual({ ...everyone, deny: VIEW | denied });
    expect(result.find((o) => o.id === 'players')).toEqual({
      ...players,
      allow: VIEW,
      deny: denied,
    });
    expect(result.at(-1)?.id).toBe('bot');
    expect((result.at(-1)?.allow ?? 0n) & SEND).toBe(SEND);
  });
});

describe('DiscordJsAdapter', () => {
  const unknownChannel = () =>
    new DiscordAPIError(
      { code: RESTJSONErrorCodes.UnknownChannel, message: 'Unknown Channel' },
      RESTJSONErrorCodes.UnknownChannel,
      404,
      'GET',
      '/channels/x',
      {},
    );

  const missingAccess = () =>
    new DiscordAPIError(
      { code: RESTJSONErrorCodes.MissingAccess, message: 'Missing Access' },
      RESTJSONErrorCodes.MissingAccess,
      403,
      'GET',
      '/channels/x',
      {},
    );

  /**
   * `channels` is what Discord's API answers; `cached` is discord.js's cache, read instead unless
   * `force` is set (stale when Discord sent no update, e.g. for a channel the bot cannot see).
   * `hidden` channels answer 403 Missing Access from the API.
   */
  function fakeClient(
    channels: Record<string, ReturnType<typeof fakeChannel>>,
    {
      cached = {},
      hidden = [],
    }: {
      cached?: Record<string, ReturnType<typeof fakeChannel>>;
      hidden?: string[];
    } = {},
  ) {
    let next = 0;
    const guild = {
      roles: { everyone: { id: 'everyone' } },
      channels: {
        fetch: vi.fn(async (id?: string, options?: { force?: boolean }) => {
          if (id === undefined) return new Map(Object.entries(channels));
          const inCache = cached[id];
          if (inCache && !options?.force) return inCache;
          if (hidden.includes(id)) throw missingAccess();
          const channel = channels[id];
          if (!channel) throw unknownChannel();
          return channel;
        }),
        create: vi.fn(async (_options: unknown) => ({ id: `new-${next++}` })),
      },
    };
    const client = {
      isReady: () => true,
      user: { id: 'bot' },
      guilds: { fetch: vi.fn(async () => guild) },
    };
    return client as unknown as Client;
  }

  type Overwrite = { id: string; type: OverwriteType; allow: bigint; deny: bigint };

  function fakeChannel(type: number, parentId: string | null, overwrites: Overwrite[] = []) {
    return {
      type,
      parentId,
      permissionOverwrites: {
        edit: vi.fn(async () => {}),
        cache: new Map(
          overwrites.map((o) => [
            o.id,
            { id: o.id, type: o.type, allow: { bitfield: o.allow }, deny: { bitfield: o.deny } },
          ]),
        ),
      },
      isSendable: () => type === 0,
      send: vi.fn(async () => ({ id: 'm1' })),
    };
  }

  it('locks the category and its channels, and keeps the bot able to post', async () => {
    const category = fakeChannel(4, null);
    const child = fakeChannel(0, 'cat');
    const outsider = fakeChannel(0, 'other');
    const adapter = new DiscordJsAdapter(fakeClient({ cat: category, child, outsider }), 'guild');
    await adapter.lockCategory('cat');
    for (const channel of [category, child]) {
      expect(channel.permissionOverwrites.edit).toHaveBeenCalledWith(
        { id: 'everyone' },
        expect.objectContaining({ SendMessages: false, SendMessagesInThreads: false }),
      );
      expect(channel.permissionOverwrites.edit).toHaveBeenCalledWith(
        'bot',
        expect.objectContaining({ ViewChannel: true, SendMessages: true }),
      );
    }
    expect(outsider.permissionOverwrites.edit).not.toHaveBeenCalled();
  });

  it('locks out the roles and members the template let post, but not the bot', async () => {
    const overwrites: Overwrite[] = [
      { id: 'everyone', type: OverwriteType.Role, allow: 0n, deny: VIEW },
      { id: 'players', type: OverwriteType.Role, allow: VIEW | SEND, deny: 0n },
      { id: 'alice', type: OverwriteType.Member, allow: SEND, deny: 0n },
      { id: 'bot', type: OverwriteType.Member, allow: VIEW | SEND, deny: 0n },
    ];
    const category = fakeChannel(4, null, overwrites);
    const adapter = new DiscordJsAdapter(fakeClient({ cat: category }), 'guild');
    await adapter.lockCategory('cat');
    const edit = category.permissionOverwrites.edit;
    expect(edit).toHaveBeenCalledWith('players', ARCHIVE_DENIED, { type: OverwriteType.Role });
    expect(edit).toHaveBeenCalledWith('alice', ARCHIVE_DENIED, { type: OverwriteType.Member });
    expect(edit).not.toHaveBeenCalledWith('bot', ARCHIVE_DENIED, expect.anything());
    expect(edit).not.toHaveBeenCalledWith('everyone', ARCHIVE_DENIED, expect.anything());
    expect(edit).toHaveBeenLastCalledWith('bot', BOT_CHANNEL_ACCESS);
  });

  it('creates a category with the template overwrites plus the bot, and syncs its channels', async () => {
    const template = fakeChannel(4, null, [
      { id: 'everyone', type: OverwriteType.Role, allow: 0n, deny: VIEW },
      { id: 'players', type: OverwriteType.Role, allow: VIEW, deny: 0n },
    ]);
    const client = fakeClient({ tpl: template });
    const adapter = new DiscordJsAdapter(client, 'guild');
    const guild = await client.guilds.fetch('guild');
    const create = vi.mocked(guild.channels.create);

    expect(await adapter.createCategory('Slop', { templateId: 'tpl' })).toBe('new-0');
    const sent = create.mock.calls[0]?.[0] as unknown as { permissionOverwrites: Overwrite[] };
    expect(sent).toMatchObject({ name: 'Slop', type: ChannelType.GuildCategory });
    expect(sent.permissionOverwrites).toEqual(
      withBotAccess(
        [
          { id: 'everyone', type: OverwriteType.Role, allow: 0n, deny: VIEW },
          { id: 'players', type: OverwriteType.Role, allow: VIEW, deny: 0n },
        ],
        'bot',
      ),
    );

    // The channel gets the overwrites of its parent, read from Discord.
    await adapter.createTextChannel({ name: 'votes', parentId: 'tpl', topic: 't' });
    expect(create.mock.calls[1]?.[0]).toMatchObject({
      name: 'votes',
      type: ChannelType.GuildText,
      parent: 'tpl',
      permissionOverwrites: [
        { id: 'everyone', type: OverwriteType.Role, allow: 0n, deny: VIEW },
        { id: 'players', type: OverwriteType.Role, allow: VIEW, deny: 0n },
      ],
    });
  });

  it('reads the template from the API, not from a stale cache (#34)', async () => {
    const players = { id: 'players', type: OverwriteType.Role, allow: VIEW, deny: 0n };
    const core = { id: 'core', type: OverwriteType.Role, allow: VIEW, deny: 0n };
    // Core Team was added to the template after the bot started: only the API knows.
    const client = fakeClient(
      { tpl: fakeChannel(4, null, [players, core]), cat: fakeChannel(4, null, [players, core]) },
      { cached: { tpl: fakeChannel(4, null, [players]), cat: fakeChannel(4, null, [players]) } },
    );
    const adapter = new DiscordJsAdapter(client, 'guild');
    const guild = await client.guilds.fetch('guild');
    const create = vi.mocked(guild.channels.create);

    await adapter.createCategory('Slop', { templateId: 'tpl' });
    const sent = create.mock.calls[0]?.[0] as unknown as { permissionOverwrites: Overwrite[] };
    expect(sent.permissionOverwrites).toEqual(withBotAccess([players, core], 'bot'));

    // The parent of a channel too.
    await adapter.createTextChannel({ name: 'votes', parentId: 'cat' });
    expect(create.mock.calls[1]?.[0]).toMatchObject({ permissionOverwrites: [players, core] });
  });

  it('refuses a template the bot cannot see (403) before creating anything', async () => {
    const client = fakeClient(
      { tpl: fakeChannel(4, null) },
      { cached: { tpl: fakeChannel(4, null) }, hidden: ['tpl'] },
    );
    const adapter = new DiscordJsAdapter(client, 'guild');
    await expect(adapter.createCategory('Slop', { templateId: 'tpl' })).rejects.toEqual(
      new ChannelAccessError('tpl'),
    );
    const guild = await client.guilds.fetch('guild');
    expect(guild.channels.create).not.toHaveBeenCalled();
  });

  it('refuses a missing or non-category template before creating anything', async () => {
    const client = fakeClient({ text: fakeChannel(0, null) });
    const adapter = new DiscordJsAdapter(client, 'guild');
    for (const templateId of ['gone', 'text']) {
      await expect(adapter.createCategory('Slop', { templateId })).rejects.toEqual(
        new MissingChannelError(templateId),
      );
    }
    const guild = await client.guilds.fetch('guild');
    expect(guild.channels.create).not.toHaveBeenCalled();
    // Without a template: Discord's defaults.
    await adapter.createCategory('Slop');
    expect(guild.channels.create).toHaveBeenCalledWith({
      name: 'Slop',
      type: ChannelType.GuildCategory,
      permissionOverwrites: undefined,
    });
  });

  it('maps unknown channels to MissingChannelError', async () => {
    const adapter = new DiscordJsAdapter(fakeClient({ text: fakeChannel(0, null) }), 'guild');
    await expect(adapter.sendMessage('gone', { content: 'x' })).rejects.toBeInstanceOf(
      MissingChannelError,
    );
    await expect(adapter.lockCategory('text')).rejects.toBeInstanceOf(MissingChannelError);
    await expect(adapter.deleteChannel('gone')).resolves.toBeUndefined();
    await expect(adapter.sendMessage('text', { content: 'x' })).resolves.toBe('m1');
  });

  it('refuses to work before the client is connected', async () => {
    const client = { isReady: () => false } as unknown as Client;
    await expect(new DiscordJsAdapter(client, 'g').createCategory('x')).rejects.toThrow(
      'not connected',
    );
  });
});

// ---------------------------------------------------------------------------
// docs/SETUP.md is the reference for what the bot asks Discord (#27)
// ---------------------------------------------------------------------------

describe('intents and permissions match docs/SETUP.md', () => {
  const setup = readFileSync(new URL('../../docs/SETUP.md', import.meta.url), 'utf8');

  /** First column of the table that follows `heading`. */
  function tableColumn(heading: string): string[] {
    const start = setup.indexOf(heading);
    expect(start).toBeGreaterThanOrEqual(0);
    const rows: string[] = [];
    let inTable = false;
    for (const line of setup.slice(start).split('\n').slice(1)) {
      if (line.startsWith('|')) {
        inTable = true;
        const cell = line.split('|')[1]?.trim() ?? '';
        if (!/^-+$/.test(cell)) rows.push(cell.replace(/`/g, ''));
      } else if (inTable) {
        break;
      }
    }
    return rows.slice(1); // header
  }

  it('asks for the permission integer of the invite URL in SETUP.md', () => {
    expect(BOT_PERMISSIONS).toBe(2815127992749072n);
    expect(setup).toContain(`permissions=${BOT_PERMISSIONS}`);
    expect(new URL(inviteUrl('1')).searchParams.get('permissions')).toBe('2815127992749072');
  });

  it('lists in discord:register the permissions of the SETUP.md table, in the same order', () => {
    expect(BOT_PERMISSION_REASONS.map(([, name]) => name)).toEqual(
      tableColumn('### Les permissions, et pourquoi chacune'),
    );
  });

  it('requests the intents of the SETUP.md table, MessageContent being the only privileged one', () => {
    expect(BOT_INTENT_REASONS.map(([, name]) => name)).toEqual(
      tableColumn('### Intents : pourquoi un seul intent privilégié'),
    );
    expect(BOT_INTENTS).toEqual([
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.GuildMessageReactions,
      GatewayIntentBits.GuildMessagePolls,
    ]);
  });
});

describe('toIncomingMessage', () => {
  const base = {
    id: '1300000000000000002',
    channelId: '55',
    author: { id: '7', displayName: 'alice', bot: false },
    member: { displayName: 'Alice la cuillère' },
    content: 'Une cuillère plus grande',
    createdAt: new Date('2026-12-09T12:00:00Z'),
    editedAt: null,
    attachments: new Map([
      [
        '900',
        {
          id: '900',
          name: 'schema.png',
          contentType: 'image/png',
          size: 2048,
          width: 640,
          height: 480,
          url: 'https://cdn.discordapp.com/attachments/55/900/schema.png?ex=1',
        },
      ],
    ]),
    poll: null,
  };

  it('keeps the reply target, the attachments and the thread parent', () => {
    const thread = { isThread: () => true, parentId: '44' };
    const message = {
      ...base,
      type: MessageType.Reply,
      reference: { messageId: '1300000000000000001' },
      channel: thread,
    } as unknown as Message;
    expect(toIncomingMessage(message)).toEqual({
      id: '1300000000000000002',
      channelId: '55',
      threadParentId: '44',
      author: { id: '7', name: 'Alice la cuillère', bot: false },
      content: 'Une cuillère plus grande',
      createdAt: '2026-12-09T12:00:00.000Z',
      editedAt: null,
      replyToId: '1300000000000000001',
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
      pollQuestion: null,
      pollResultOf: null,
    });
  });

  it('points a poll result message at its poll, and survives an uncached channel', () => {
    const message = {
      ...base,
      member: null,
      type: MessageType.PollResult,
      reference: { messageId: '1300000000000000001' },
      channel: null,
    } as unknown as Message;
    expect(toIncomingMessage(message)).toMatchObject({
      threadParentId: null,
      author: { name: 'alice' },
      replyToId: null,
      pollResultOf: '1300000000000000001',
    });
  });

  it('sorts snowflakes numerically', () => {
    expect(['10', '9', '100'].sort(compareSnowflakes)).toEqual(['9', '10', '100']);
  });
});
