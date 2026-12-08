/**
 * The discord.js side: the {@link DiscordAdapter} implementation and the translation of
 * interactions into {@link SlopBot} calls. No logic of its own beyond that.
 * @module
 */

import {
  type AutocompleteInteraction,
  ChannelType,
  type ChatInputCommandInteraction,
  Client,
  DiscordAPIError,
  type Guild,
  type GuildBasedChannel,
  type GuildMember,
  type Interaction,
  MessageFlags,
  RESTJSONErrorCodes,
  type SendableChannels,
} from 'discord.js';
import type { Logger } from '../contracts/logger.js';
import { type DiscordAdapter, MissingChannelError, type OutgoingMessage } from './adapter.js';
import type { CommandReply, Invoker, SlashCommand, SlopBot } from './bot.js';
import { ARCHIVE_DENIED, BOT_INTENTS } from './commands.js';

/** Never ping anyone, whatever a title, a player name or build notes contain. */
const NO_MENTIONS = { parse: [] };

/** A client with the minimal intents and mentions disabled by default. */
export function createClient(): Client {
  return new Client({ intents: [...BOT_INTENTS], allowedMentions: NO_MENTIONS });
}

/** Discord error codes meaning "this channel or message is gone". */
const GONE_CODES = new Set<number | string>([
  RESTJSONErrorCodes.UnknownChannel,
  RESTJSONErrorCodes.UnknownMessage,
]);

function isGone(error: unknown): boolean {
  return error instanceof DiscordAPIError && GONE_CODES.has(error.code);
}

/** {@link DiscordAdapter} over discord.js, scoped to one guild. */
export class DiscordJsAdapter implements DiscordAdapter {
  constructor(
    private readonly client: Client,
    private readonly guildId: string,
  ) {}

  async createCategory(name: string): Promise<string> {
    const guild = await this.guild();
    const category = await guild.channels.create({ name, type: ChannelType.GuildCategory });
    return category.id;
  }

  async createTextChannel(input: {
    name: string;
    parentId: string;
    topic?: string;
  }): Promise<string> {
    const guild = await this.guild();
    const channel = await guild.channels.create({
      name: input.name,
      type: ChannelType.GuildText,
      parent: input.parentId,
      topic: input.topic,
    });
    return channel.id;
  }

  async deleteChannel(channelId: string): Promise<void> {
    try {
      const channel = await this.guildChannel(channelId);
      await channel.delete();
    } catch (error) {
      if (error instanceof MissingChannelError) return;
      throw error;
    }
  }

  async sendMessage(channelId: string, message: OutgoingMessage): Promise<string> {
    const channel = await this.sendable(channelId);
    try {
      const sent = await channel.send({ ...message, allowedMentions: NO_MENTIONS });
      return sent.id;
    } catch (error) {
      if (isGone(error)) throw new MissingChannelError(channelId);
      throw error;
    }
  }

  async pinMessage(channelId: string, messageId: string): Promise<void> {
    const channel = await this.sendable(channelId);
    await channel.messages.pin(messageId);
  }

  async lockCategory(categoryId: string): Promise<void> {
    const guild = await this.guild();
    const category = await this.guildChannel(categoryId);
    if (category.type !== ChannelType.GuildCategory) throw new MissingChannelError(categoryId);
    const botId = this.client.user?.id;
    // Discord does not propagate a category's overwrites to its channels (the client does when
    // "synced"), so each channel is edited too. Channels moved out by hand are left alone.
    const children = [...(await guild.channels.fetch()).values()].filter(
      (c): c is NonNullable<typeof c> => c !== null && c.parentId === categoryId,
    );
    for (const channel of [category, ...children]) {
      if (!('permissionOverwrites' in channel)) continue;
      await channel.permissionOverwrites.edit(guild.roles.everyone, ARCHIVE_DENIED);
      if (botId) {
        await channel.permissionOverwrites.edit(botId, { ViewChannel: true, SendMessages: true });
      }
    }
  }

  private async guild(): Promise<Guild> {
    if (!this.client.isReady()) throw new Error('Discord client is not connected');
    return this.client.guilds.fetch(this.guildId);
  }

  /** A channel of our guild. Rejects with {@link MissingChannelError} if it is gone. */
  private async guildChannel(channelId: string): Promise<GuildBasedChannel> {
    const guild = await this.guild();
    let channel: GuildBasedChannel | null;
    try {
      channel = await guild.channels.fetch(channelId);
    } catch (error) {
      if (isGone(error)) throw new MissingChannelError(channelId);
      throw error;
    }
    if (!channel) throw new MissingChannelError(channelId);
    return channel;
  }

  private async sendable(channelId: string): Promise<SendableChannels> {
    const channel = await this.guildChannel(channelId);
    if (!channel.isSendable()) throw new MissingChannelError(channelId);
    return channel;
  }
}

/** Routes interactions of the guild `guildId` to the bot. Never throws. */
export function createInteractionHandler(options: {
  bot: SlopBot;
  guildId: string;
  logger: Logger;
}): (interaction: Interaction) => Promise<void> {
  const { bot, guildId, logger } = options;
  return async (interaction) => {
    if (interaction.guildId !== guildId) return;
    try {
      if (interaction.isAutocomplete()) {
        await autocomplete(bot, interaction);
      } else if (interaction.isChatInputCommand()) {
        await command(bot, interaction);
      }
    } catch (error) {
      logger.error('Interaction failed', { error });
    }
  };
}

async function command(bot: SlopBot, interaction: ChatInputCommandInteraction): Promise<void> {
  const parsed = parseCommand(interaction);
  if (!parsed) return;
  // Admin commands answer privately; /leaderboard answers in the channel. The reply is deferred
  // first: creating channels takes longer than the 3 s Discord allows for a first answer.
  const privateByDefault = parsed.name !== 'leaderboard';
  await interaction.deferReply(privateByDefault ? { flags: MessageFlags.Ephemeral } : {});
  const reply = await bot.handle(parsed, invokerOf(interaction));
  await sendReply(interaction, reply, privateByDefault);
}

async function sendReply(
  interaction: ChatInputCommandInteraction,
  reply: CommandReply,
  deferredPrivately: boolean,
): Promise<void> {
  const body = {
    content: reply.content ?? '',
    embeds: reply.embeds ?? [],
    allowedMentions: NO_MENTIONS,
  };
  if (reply.ephemeral && !deferredPrivately) {
    // A public "thinking…" cannot turn private: replace it with a private follow-up.
    await interaction.deleteReply();
    await interaction.followUp({ ...body, flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.editReply(body);
}

async function autocomplete(bot: SlopBot, interaction: AutocompleteInteraction): Promise<void> {
  const name = commandName(interaction);
  if (!name) return interaction.respond([]);
  const focused = interaction.options.getFocused(true);
  const choices = await bot.autocomplete(name, focused.name, String(focused.value), {
    slug: interaction.options.getString('slug'),
  });
  await interaction.respond(choices);
}

function commandName(
  interaction: ChatInputCommandInteraction | AutocompleteInteraction,
): SlashCommand['name'] | null {
  if (interaction.commandName === 'leaderboard') return 'leaderboard';
  if (interaction.commandName === 'slop') {
    const sub = interaction.options.getSubcommand(false);
    if (sub === 'new') return 'slop new';
    if (sub === 'archive') return 'slop archive';
  }
  return null;
}

/** Reads the options of a chat command. Null for a command this bot does not know. */
export function parseCommand(interaction: ChatInputCommandInteraction): SlashCommand | null {
  const { options } = interaction;
  switch (commandName(interaction)) {
    case 'slop new':
      return {
        name: 'slop new',
        slug: options.getString('slug', true),
        title: options.getString('title', true),
        premise: options.getString('premise', true),
        repo: options.getString('repo'),
      };
    case 'slop archive':
      return { name: 'slop archive', slug: options.getString('slug', true) };
    case 'leaderboard':
      return {
        name: 'leaderboard',
        slug: options.getString('slug', true),
        id: options.getString('id'),
      };
    default:
      return null;
  }
}

/** The invoker and their role ids, from the member data Discord sends with every interaction. */
export function invokerOf(interaction: ChatInputCommandInteraction): Invoker {
  const member = interaction.member;
  let roleIds: string[] = [];
  if (member) {
    roleIds = Array.isArray(member.roles)
      ? member.roles
      : [...(member as GuildMember).roles.cache.keys()];
  }
  return { userId: interaction.user.id, roleIds };
}
