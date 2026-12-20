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
  type Collection,
  DiscordAPIError,
  Events,
  type Guild,
  type GuildBasedChannel,
  type GuildMember,
  type Interaction,
  type Message,
  MessageFlags,
  type MessageReaction,
  MessageType,
  type PartialMessage,
  type PartialMessageReaction,
  type PartialPollAnswer,
  Partials,
  type PollAnswer,
  RESTJSONErrorCodes,
  type SendableChannels,
  type User,
} from 'discord.js';
import type { Logger } from '../contracts/logger.js';
import {
  ChannelAccessError,
  type DiscordAdapter,
  type DiscordEventHandler,
  type IncomingMessage,
  MissingChannelError,
  type OutgoingMessage,
  type OutgoingPoll,
  type PollState,
} from './adapter.js';
import type { CommandReply, Invoker, SlashCommand, SlopBot } from './bot.js';
import {
  ARCHIVE_DENIED,
  BOT_CHANNEL_ACCESS,
  BOT_INTENTS,
  type RawOverwrite,
  withBotAccess,
  withReadOnly,
} from './commands.js';

/** Never ping anyone, whatever a title, a player name or build notes contain. */
const NO_MENTIONS = { parse: [] };

/**
 * A client with the minimal intents and mentions disabled by default. The partials make discord.js
 * emit edits, deletions, reactions and poll votes on messages it has not cached (posted before the
 * bot started, or evicted).
 */
export function createClient(): Client {
  return new Client({
    intents: [...BOT_INTENTS],
    allowedMentions: NO_MENTIONS,
    partials: [
      Partials.Message,
      Partials.Channel,
      Partials.Reaction,
      Partials.User,
      Partials.Poll,
      Partials.PollAnswer,
    ],
  });
}

/** Page size of Discord's message and member lists. */
const DISCORD_PAGE = 100;

/** Discord error codes meaning "this channel or message is gone". */
const GONE_CODES = new Set<number | string>([
  RESTJSONErrorCodes.UnknownChannel,
  RESTJSONErrorCodes.UnknownMessage,
]);

function isGone(error: unknown): boolean {
  return error instanceof DiscordAPIError && GONE_CODES.has(error.code);
}

/** Discord's answer when the bot's role cannot see a channel (403). */
function isHidden(error: unknown): boolean {
  return error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.MissingAccess;
}

/** The permission overwrites of a channel, as raw data (none for a channel without any). */
function overwritesOf(channel: GuildBasedChannel): RawOverwrite[] {
  if (!('permissionOverwrites' in channel)) return [];
  return [...channel.permissionOverwrites.cache.values()].map((o) => ({
    id: o.id,
    type: o.type,
    allow: o.allow.bitfield,
    deny: o.deny.bitfield,
  }));
}

/** {@link DiscordAdapter} over discord.js, scoped to one guild. */
export class DiscordJsAdapter implements DiscordAdapter {
  constructor(
    private readonly client: Client,
    private readonly guildId: string,
  ) {}

  async createCategory(name: string, options: { templateId?: string } = {}): Promise<string> {
    const guild = await this.guild();
    let permissionOverwrites: RawOverwrite[] | undefined;
    if (options.templateId) {
      // From the API, not the cache: Discord sends no update of a channel the bot cannot see, and a
      // stale copy would hand every slop outdated permissions without a word (#34).
      const template = await this.guildChannel(options.templateId, { force: true });
      if (template.type !== ChannelType.GuildCategory) {
        throw new MissingChannelError(options.templateId);
      }
      const botId = this.client.user?.id;
      const copied = overwritesOf(template);
      permissionOverwrites = botId ? withBotAccess(copied, botId) : copied;
    }
    const category = await guild.channels.create({
      name,
      type: ChannelType.GuildCategory,
      permissionOverwrites,
    });
    return category.id;
  }

  async createTextChannel(input: {
    name: string;
    parentId: string;
    topic?: string;
    readOnly?: boolean;
  }): Promise<string> {
    const guild = await this.guild();
    // The API does not document what a channel created under a parent without overwrites gets, so
    // the parent's are passed explicitly: identical overwrites are what makes a channel "synced".
    // Read from the API like the template, so a channel never copies stale overwrites either.
    const parent = await this.guildChannel(input.parentId, { force: true });
    let permissionOverwrites = overwritesOf(parent);
    const botId = this.client.user?.id;
    if (input.readOnly && botId) {
      // The guild id doubles as the `@everyone` role id.
      permissionOverwrites = withReadOnly(permissionOverwrites, guild.roles.everyone.id, botId);
    }
    const channel = await guild.channels.create({
      name: input.name,
      type: ChannelType.GuildText,
      parent: input.parentId,
      topic: input.topic,
      permissionOverwrites,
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
      // Roles and members allowed to post by their own overwrite (e.g. copied from the template)
      // would keep posting despite the `@everyone` denial: they are denied as well. The type is
      // passed because members are not cached (no GuildMembers intent).
      for (const overwrite of [...channel.permissionOverwrites.cache.values()]) {
        if (overwrite.id === botId || overwrite.id === guild.roles.everyone.id) continue;
        await channel.permissionOverwrites.edit(overwrite.id, ARCHIVE_DENIED, {
          type: overwrite.type,
        });
      }
      if (botId) await channel.permissionOverwrites.edit(botId, BOT_CHANNEL_ACCESS);
    }
  }

  async sendPoll(channelId: string, poll: OutgoingPoll): Promise<string> {
    const channel = await this.sendable(channelId);
    try {
      const sent = await channel.send({
        poll: {
          question: { text: poll.question },
          answers: poll.answers.map((text) => ({ text })),
          duration: poll.durationHours,
          allowMultiselect: poll.allowMultiselect,
        },
        allowedMentions: NO_MENTIONS,
      });
      return sent.id;
    } catch (error) {
      if (isGone(error)) throw new MissingChannelError(channelId);
      throw error;
    }
  }

  async endPoll(channelId: string, messageId: string): Promise<void> {
    const message = await this.message(channelId, messageId);
    if (!message.poll) throw new Error(`Message ${messageId} has no poll`);
    if (message.poll.expiresTimestamp !== null && message.poll.expiresTimestamp <= Date.now()) {
      return; // already over: Discord refuses to end it again
    }
    await message.poll.end();
  }

  async fetchPoll(channelId: string, messageId: string): Promise<PollState> {
    const message = await this.message(channelId, messageId);
    const poll = message.poll;
    if (!poll) throw new Error(`Message ${messageId} has no poll`);
    const answers: PollState['answers'] = [];
    for (const answer of poll.answers.values()) {
      answers.push({
        id: answer.id,
        votes: answer.voteCount,
        voters: answer.partial ? [] : await allVoters(answer),
      });
    }
    return { finalized: poll.resultsFinalized, answers };
  }

  async fetchMessagesAfter(
    channelId: string,
    after: string | null,
    limit: number,
  ): Promise<IncomingMessage[]> {
    const channel = await this.guildChannel(channelId);
    if (!channel.isTextBased()) throw new MissingChannelError(channelId);
    let page: Collection<string, Message>;
    try {
      page = await channel.messages.fetch({ after: after ?? '0', limit, cache: false });
    } catch (error) {
      if (isGone(error)) throw new MissingChannelError(channelId);
      throw error;
    }
    // Discord returns the page newest first, even with `after`.
    const messages = [...page.values()].sort((a, b) => compareSnowflakes(a.id, b.id));
    const result: IncomingMessage[] = [];
    for (const message of messages) {
      const reactions: { emoji: string; users: string[] }[] = [];
      for (const reaction of message.reactions.cache.values()) {
        reactions.push({ emoji: reaction.emoji.toString(), users: await allReactors(reaction) });
      }
      result.push({ ...toIncomingMessage(message, channel), reactions });
    }
    return result;
  }

  async attachmentUrl(
    channelId: string,
    messageId: string,
    attachmentId: string,
  ): Promise<string | null> {
    let message: Message;
    try {
      message = await this.message(channelId, messageId);
    } catch (error) {
      if (error instanceof MissingChannelError) return null;
      throw error;
    }
    return message.attachments.get(attachmentId)?.url ?? null;
  }

  async listThreads(channelId: string): Promise<string[]> {
    const channel = await this.guildChannel(channelId);
    if (channel.type !== ChannelType.GuildText) return [];
    const active = await channel.threads.fetchActive(false);
    const archived = await channel.threads.fetchArchived(
      { type: 'public', limit: DISCORD_PAGE },
      false,
    );
    return [...new Set([...active.threads.keys(), ...archived.threads.keys()])].filter(
      (id) => (active.threads.get(id) ?? archived.threads.get(id))?.parentId === channelId,
    );
  }

  /** A message of a text channel or thread, fetched from Discord (fresh poll results). */
  private async message(channelId: string, messageId: string): Promise<Message> {
    const channel = await this.guildChannel(channelId);
    if (!channel.isTextBased()) throw new MissingChannelError(channelId);
    try {
      return await channel.messages.fetch({ message: messageId, force: true });
    } catch (error) {
      if (isGone(error)) throw new MissingChannelError(channelId);
      throw error;
    }
  }

  private async guild(): Promise<Guild> {
    if (!this.client.isReady()) throw new Error('Discord client is not connected');
    return this.client.guilds.fetch(this.guildId);
  }

  /**
   * A channel of our guild, from discord.js's cache unless `force` asks for the API. Rejects with
   * {@link MissingChannelError} if it is gone, {@link ChannelAccessError} if the bot cannot see it.
   */
  private async guildChannel(
    channelId: string,
    options: { force?: boolean } = {},
  ): Promise<GuildBasedChannel> {
    const guild = await this.guild();
    let channel: GuildBasedChannel | null;
    try {
      channel = await guild.channels.fetch(channelId, { force: options.force ?? false });
    } catch (error) {
      if (isGone(error)) throw new MissingChannelError(channelId);
      if (isHidden(error)) throw new ChannelAccessError(channelId);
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

// ---------------------------------------------------------------------------
// Gateway events
// ---------------------------------------------------------------------------

/** Compares two snowflakes numerically (they are time-ordered). */
export function compareSnowflakes(a: string, b: string): number {
  const x = BigInt(a);
  const y = BigInt(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * A discord.js message as an {@link IncomingMessage} (without reactions). `channel` is the channel
 * it was read from, when known: a message of an uncached thread has no `channel` of its own.
 */
export function toIncomingMessage(
  message: Message,
  channel: GuildBasedChannel | null = (message.channel as GuildBasedChannel | null) ?? null,
): IncomingMessage {
  const reference = message.reference?.messageId ?? null;
  return {
    id: message.id,
    channelId: message.channelId,
    threadParentId: channel?.isThread() ? channel.parentId : null,
    author: {
      id: message.author.id,
      name: message.member?.displayName ?? message.author.displayName,
      bot: message.author.bot,
    },
    content: message.content,
    createdAt: message.createdAt.toISOString(),
    editedAt: message.editedAt?.toISOString() ?? null,
    replyToId: message.type === MessageType.Reply ? reference : null,
    attachments: [...message.attachments.values()].map((a) => ({
      id: a.id,
      filename: a.name,
      content_type: a.contentType,
      size: a.size,
      width: a.width,
      height: a.height,
    })),
    pollQuestion: message.poll?.question.text ?? null,
    pollResultOf: message.type === MessageType.PollResult ? reference : null,
  };
}

/** Every member who reacted with one emoji, page by page. */
async function allReactors(reaction: MessageReaction): Promise<string[]> {
  const ids: string[] = [];
  let after: string | undefined;
  for (;;) {
    const page = await reaction.users.fetch({ limit: DISCORD_PAGE, after });
    ids.push(...page.keys());
    if (page.size < DISCORD_PAGE) return ids;
    after = page.lastKey();
  }
}

/** Every voter of a poll answer, page by page. */
async function allVoters(answer: PollAnswer): Promise<string[]> {
  const ids: string[] = [];
  let after: string | undefined;
  for (;;) {
    const page = await answer.voters.fetch({ limit: DISCORD_PAGE, after });
    ids.push(...page.keys());
    if (page.size < DISCORD_PAGE) return ids;
    after = page.lastKey();
  }
}

/**
 * Forwards the gateway events of the guild `guildId` to `handler`, as plain objects. Partial
 * messages (not in the cache) are fetched when their content is needed.
 */
export function bindMessageEvents(
  client: Client,
  options: { guildId: string; handler: DiscordEventHandler; logger: Logger },
): void {
  const { guildId, handler, logger } = options;
  const run = (name: string, task: () => Promise<void>) => {
    task().catch((error: unknown) => logger.error(`Could not process ${name}`, { error }));
  };
  const full = async (message: Message | PartialMessage): Promise<Message | null> => {
    if (!message.partial) return message;
    try {
      return await message.fetch();
    } catch {
      return null; // deleted meanwhile, or not readable
    }
  };
  const reaction = (r: MessageReaction | PartialMessageReaction, user: User | { id: string }) => ({
    messageId: r.message.id,
    channelId: r.message.channelId,
    emoji: r.emoji.toString(),
    userId: user.id,
  });
  const vote = (answer: PollAnswer | PartialPollAnswer, userId: string) => ({
    messageId: answer.poll.messageId,
    channelId: answer.poll.channelId,
    answerId: answer.id,
    userId,
  });

  client.on(Events.MessageCreate, (message) => {
    if (message.guildId !== guildId) return;
    run('a new message', () => handler.messageCreated(toIncomingMessage(message)));
  });
  client.on(Events.MessageUpdate, (_old, updated) => {
    if (updated.guildId !== guildId) return;
    run('an edited message', async () => {
      const message = await full(updated);
      if (!message) return;
      await handler.messageUpdated({
        ...toIncomingMessage(message),
        pollFinalized: message.poll?.resultsFinalized === true,
      });
    });
  });
  client.on(Events.MessageDelete, (message) => {
    if (message.guildId !== guildId) return;
    run('a deleted message', () =>
      handler.messageDeleted({ id: message.id, channelId: message.channelId }),
    );
  });
  client.on(Events.MessageBulkDelete, (messages, channel) => {
    if (channel.guildId !== guildId) return;
    run('deleted messages', async () => {
      for (const id of messages.keys()) await handler.messageDeleted({ id, channelId: channel.id });
    });
  });
  client.on(Events.MessageReactionAdd, (r, user) => {
    if (r.message.guildId !== guildId) return;
    run('a reaction', () => handler.reactionAdded(reaction(r, user)));
  });
  client.on(Events.MessageReactionRemove, (r, user) => {
    if (r.message.guildId !== guildId) return;
    run('a removed reaction', () => handler.reactionRemoved(reaction(r, user)));
  });
  client.on(Events.MessageReactionRemoveAll, (message) => {
    if (message.guildId !== guildId) return;
    run('cleared reactions', () =>
      handler.reactionsCleared({ messageId: message.id, channelId: message.channelId }),
    );
  });
  client.on(Events.MessageReactionRemoveEmoji, (r) => {
    if (r.message.guildId !== guildId) return;
    run('cleared reactions', () =>
      handler.reactionsCleared({
        messageId: r.message.id,
        channelId: r.message.channelId,
        emoji: r.emoji.toString(),
      }),
    );
  });
  // Poll votes carry no guild id in discord.js: the handler ignores polls it does not know.
  client.on(Events.MessagePollVoteAdd, (answer, userId) => {
    run('a poll vote', () => handler.pollVoteAdded(vote(answer, userId)));
  });
  client.on(Events.MessagePollVoteRemove, (answer, userId) => {
    run('a removed poll vote', () => handler.pollVoteRemoved(vote(answer, userId)));
  });
}
