/**
 * The parts around the bot core: message formatting, schedule, command definitions, permissions,
 * and the discord.js glue (with hand-made doubles of the few discord.js objects it touches).
 */

import {
  ApplicationCommandOptionType,
  type ChatInputCommandInteraction,
  type Client,
  DiscordAPIError,
  type Interaction,
  MessageFlags,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
} from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import { createTestServices } from '../testing/index.js';
import { MissingChannelError } from './adapter.js';
import type { CommandReply, SlopBot } from './bot.js';
import { createInteractionHandler, DiscordJsAdapter, invokerOf, parseCommand } from './client.js';
import { BOT_PERMISSIONS, COMMANDS, inviteUrl } from './commands.js';
import { startDiscord } from './index.js';
import {
  categoryName,
  formatNumber,
  formatPercent,
  goalsMessage,
  LIMITS,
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

  function fakeClient(channels: Record<string, ReturnType<typeof fakeChannel>>) {
    const guild = {
      roles: { everyone: { id: 'everyone' } },
      channels: {
        fetch: vi.fn(async (id?: string) => {
          if (id === undefined) return new Map(Object.entries(channels));
          const channel = channels[id];
          if (!channel) throw unknownChannel();
          return channel;
        }),
      },
    };
    const client = {
      isReady: () => true,
      user: { id: 'bot' },
      guilds: { fetch: vi.fn(async () => guild) },
    };
    return client as unknown as Client;
  }

  function fakeChannel(type: number, parentId: string | null) {
    return {
      type,
      parentId,
      permissionOverwrites: { edit: vi.fn(async () => {}) },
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
      expect(channel.permissionOverwrites.edit).toHaveBeenCalledWith('bot', {
        ViewChannel: true,
        SendMessages: true,
      });
    }
    expect(outsider.permissionOverwrites.edit).not.toHaveBeenCalled();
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
