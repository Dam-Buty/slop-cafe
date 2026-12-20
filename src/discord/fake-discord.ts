/**
 * In-memory double of Discord for tests: a {@link DiscordAdapter} that records what the bot does
 * and can be told to fail, plus a little guild where members post, edit, react and vote. Their
 * actions are dispatched to the {@link DiscordEventHandler} given to {@link FakeDiscord.connect},
 * unless the bot is "offline" (to test the catch-up at startup).
 * @module
 */

import { PermissionFlagsBits } from 'discord.js';
import type { MessageAttachment } from '../contracts/discussions.js';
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
import { type RawOverwrite, withBotAccess, withReadOnly } from './commands.js';

export interface FakeChannel {
  id: string;
  name: string;
  type: 'category' | 'text' | 'thread';
  parentId: string | null;
  topic: string | null;
  /** Permission overwrites, as Discord stores them. */
  overwrites: RawOverwrite[];
  locked: boolean;
}

/** A message posted by the bot through {@link DiscordAdapter.sendMessage}. */
export interface FakeMessage {
  id: string;
  channelId: string;
  message: OutgoingMessage;
  pinned: boolean;
}

/** A poll published by the bot, with its votes. */
export interface FakePoll {
  id: string;
  channelId: string;
  poll: OutgoingPoll;
  ended: boolean;
  finalized: boolean;
  /** answer id → voter ids. */
  votes: Map<number, Set<string>>;
}

/** Who posts in {@link FakeDiscord.post}. */
export interface FakeAuthor {
  id: string;
  name?: string;
  bot?: boolean;
}

/** The bot's user id in the fake guild. */
export const FAKE_BOT_ID = '999';
/** Default id of the fake guild, which is also the id of its `@everyone` role. */
export const FAKE_GUILD_ID = '800000000000000000';
const BOT_AUTHOR = { id: FAKE_BOT_ID, name: 'slop-cafe', bot: true };
/** Every message is one second after the previous one, from this date. */
const EPOCH = Date.UTC(2026, 11, 9, 12, 0, 0);

type Operation = keyof DiscordAdapter;

export class FakeDiscord implements DiscordAdapter {
  readonly channels = new Map<string, FakeChannel>();
  /** Messages posted by the bot (announcements, premise, poll results). */
  readonly messages: FakeMessage[] = [];
  /** Every message of the guild, bot ones included, as the history API returns them. */
  readonly history: IncomingMessage[] = [];
  readonly polls = new Map<string, FakePoll>();
  /** Channels created then deleted (rollback). */
  readonly deleted: string[] = [];
  private nextId = 1000;
  private ticks = 0;
  private failures = new Map<Operation, { after: number; error: Error }>();
  /** Channels the bot's role cannot see (Discord answers 403 Missing Access). */
  private hidden = new Set<string>();
  private handler: DiscordEventHandler | null = null;
  /** While false, member actions are recorded but not dispatched (the backend is down). */
  online = true;
  /** The guild id, also the `@everyone` role id. */
  readonly guildId: string;

  constructor(options: { guildId?: string } = {}) {
    this.guildId = options.guildId ?? FAKE_GUILD_ID;
  }

  /** Dispatches gateway events to `handler` from now on. */
  connect(handler: DiscordEventHandler): void {
    this.handler = handler;
  }

  /** Makes `operation` reject with `error`, after `after` successful calls. */
  failOn(operation: Operation, error: Error = new Error(`${operation} failed`), after = 0): void {
    this.failures.set(operation, { after, error });
  }

  /** An admin creates a category by hand (e.g. the template category), with its overwrites. */
  addCategory(name: string, overwrites: RawOverwrite[] = []): string {
    return this.add({ name, type: 'category', parentId: null, topic: null, overwrites });
  }

  /** An admin takes "View Channels" away from the bot's role on a channel. */
  hideFromBot(channelId: string): void {
    this.hidden.add(channelId);
  }

  /** Simulates a channel deleted by hand in Discord. */
  deleteByHand(channelId: string): void {
    this.channels.delete(channelId);
  }

  /** Messages posted by the bot in a channel. */
  messagesIn(channelId: string): FakeMessage[] {
    return this.messages.filter((m) => m.channelId === channelId);
  }

  // -------------------------------------------------------------------------
  // Member actions
  // -------------------------------------------------------------------------

  /** A member opens a thread under a text channel. */
  createThread(parentId: string, name = 'fil'): string {
    return this.add({ name, type: 'thread', parentId, topic: null, overwrites: [] });
  }

  /** A member posts a message (in a text channel or a thread). */
  async post(
    channelId: string,
    author: FakeAuthor,
    content: string,
    extra: { replyTo?: string; attachments?: MessageAttachment[] } = {},
  ): Promise<IncomingMessage> {
    const message = this.record(channelId, {
      author: { id: author.id, name: author.name ?? `user-${author.id}`, bot: author.bot ?? false },
      content,
      replyToId: extra.replyTo ?? null,
      attachments: extra.attachments ?? [],
    });
    await this.emitCreated(message);
    return message;
  }

  /** A member edits a message. */
  async edit(messageId: string, content: string): Promise<void> {
    const message = this.find(messageId);
    message.content = content;
    message.editedAt = this.tick();
    if (this.online) await this.handler?.messageUpdated(this.copy(message));
  }

  /** A member (or a moderator) deletes a message. */
  async remove(messageId: string): Promise<void> {
    const message = this.find(messageId);
    this.history.splice(this.history.indexOf(message), 1);
    if (this.online)
      await this.handler?.messageDeleted({ id: messageId, channelId: message.channelId });
  }

  async react(messageId: string, emoji: string, userId: string): Promise<void> {
    const message = this.find(messageId);
    message.reactions ??= [];
    let reaction = message.reactions.find((r) => r.emoji === emoji);
    if (!reaction) {
      reaction = { emoji, users: [] };
      message.reactions.push(reaction);
    }
    if (!reaction.users.includes(userId)) reaction.users.push(userId);
    if (this.online) {
      await this.handler?.reactionAdded({ messageId, channelId: message.channelId, emoji, userId });
    }
  }

  async unreact(messageId: string, emoji: string, userId: string): Promise<void> {
    const message = this.find(messageId);
    const reaction = message.reactions?.find((r) => r.emoji === emoji);
    if (reaction) reaction.users = reaction.users.filter((u) => u !== userId);
    if (this.online) {
      await this.handler?.reactionRemoved({
        messageId,
        channelId: message.channelId,
        emoji,
        userId,
      });
    }
  }

  /** A member votes for answer `answerId` (1-based). */
  async vote(pollId: string, answerId: number, userId: string): Promise<void> {
    const poll = this.requirePoll(pollId);
    if (poll.ended) throw new Error('Poll is over');
    if (!poll.poll.allowMultiselect) {
      for (const [id, voters] of poll.votes) {
        if (id !== answerId && voters.delete(userId) && this.online) {
          await this.handler?.pollVoteRemoved({
            messageId: pollId,
            channelId: poll.channelId,
            answerId: id,
            userId,
          });
        }
      }
    }
    poll.votes.get(answerId)?.add(userId);
    if (this.online) {
      await this.handler?.pollVoteAdded({
        messageId: pollId,
        channelId: poll.channelId,
        answerId,
        userId,
      });
    }
  }

  async unvote(pollId: string, answerId: number, userId: string): Promise<void> {
    const poll = this.requirePoll(pollId);
    poll.votes.get(answerId)?.delete(userId);
    if (this.online) {
      await this.handler?.pollVoteRemoved({
        messageId: pollId,
        channelId: poll.channelId,
        answerId,
        userId,
      });
    }
  }

  /**
   * Discord ends the poll (expiry or early end) and finalizes the count: the poll message is
   * edited, then a poll results message is posted, both dispatched.
   */
  async finalizePoll(pollId: string): Promise<void> {
    const poll = this.requirePoll(pollId);
    poll.ended = true;
    poll.finalized = true;
    const message = this.find(pollId);
    if (this.online)
      await this.handler?.messageUpdated({ ...this.copy(message), pollFinalized: true });
    const result = this.record(poll.channelId, {
      author: BOT_AUTHOR,
      content: '',
      pollResultOf: pollId,
    });
    await this.emitCreated(result);
  }

  // -------------------------------------------------------------------------
  // DiscordAdapter
  // -------------------------------------------------------------------------

  async createCategory(name: string, options: { templateId?: string } = {}): Promise<string> {
    this.maybeFail('createCategory');
    let overwrites: RawOverwrite[] = [];
    if (options.templateId) {
      if (this.hidden.has(options.templateId)) throw new ChannelAccessError(options.templateId);
      const template = this.channels.get(options.templateId);
      if (template?.type !== 'category') throw new MissingChannelError(options.templateId);
      overwrites = withBotAccess(template.overwrites, FAKE_BOT_ID);
    }
    return this.add({ name, type: 'category', parentId: null, topic: null, overwrites });
  }

  async createTextChannel(input: {
    name: string;
    parentId: string;
    topic?: string;
    readOnly?: boolean;
  }): Promise<string> {
    this.maybeFail('createTextChannel');
    // Lenient on the parent, so tests can make channels outside any slop category.
    const parent = this.channels.get(input.parentId);
    const copied = (parent?.overwrites ?? []).map((o) => ({ ...o }));
    return this.add({
      name: input.name,
      type: 'text',
      parentId: input.parentId,
      topic: input.topic ?? null,
      overwrites: input.readOnly ? withReadOnly(copied, this.guildId, FAKE_BOT_ID) : copied,
    });
  }

  /** Channels of a category, in creation order. */
  childrenOf(categoryId: string): FakeChannel[] {
    return [...this.channels.values()].filter((c) => c.parentId === categoryId);
  }

  /**
   * Whether a member with these roles may post in a text channel, per its overwrites (Discord's
   * order: `@everyone`, then roles, denials before allows, then the member). Everyone may post by
   * default: the fake guild has no base permissions.
   */
  canPost(channelId: string, member: { id: string; roleIds?: string[] }): boolean {
    const channel = this.channels.get(channelId);
    if (!channel) return false;
    const SEND = PermissionFlagsBits.SendMessages;
    let allowed = true;
    const apply = (o: RawOverwrite | undefined) => {
      if (!o) return;
      if (o.deny & SEND) allowed = false;
      if (o.allow & SEND) allowed = true;
    };
    apply(channel.overwrites.find((o) => o.id === this.guildId));
    const roles = channel.overwrites.filter((o) => member.roleIds?.includes(o.id));
    if (roles.some((o) => o.deny & SEND)) allowed = false;
    if (roles.some((o) => o.allow & SEND)) allowed = true;
    apply(channel.overwrites.find((o) => o.id === member.id));
    return allowed;
  }

  async deleteChannel(channelId: string): Promise<void> {
    this.maybeFail('deleteChannel');
    if (this.channels.delete(channelId)) this.deleted.push(channelId);
  }

  async sendMessage(channelId: string, message: OutgoingMessage): Promise<string> {
    this.maybeFail('sendMessage');
    this.requireText(channelId);
    const incoming = this.record(channelId, { author: BOT_AUTHOR, content: message.content ?? '' });
    this.messages.push({ id: incoming.id, channelId, message, pinned: false });
    await this.emitCreated(incoming);
    return incoming.id;
  }

  async pinMessage(channelId: string, messageId: string): Promise<void> {
    this.maybeFail('pinMessage');
    const message = this.messages.find((m) => m.id === messageId && m.channelId === channelId);
    if (!message) throw new MissingChannelError(channelId);
    message.pinned = true;
  }

  async lockCategory(categoryId: string): Promise<void> {
    this.maybeFail('lockCategory');
    const category = this.channels.get(categoryId);
    if (category?.type !== 'category') throw new MissingChannelError(categoryId);
    for (const channel of this.channels.values()) {
      if (channel.id === categoryId || channel.parentId === categoryId) channel.locked = true;
    }
  }

  async sendPoll(channelId: string, poll: OutgoingPoll): Promise<string> {
    this.maybeFail('sendPoll');
    this.requireText(channelId);
    const incoming = this.record(channelId, {
      author: BOT_AUTHOR,
      content: '',
      pollQuestion: poll.question,
    });
    this.polls.set(incoming.id, {
      id: incoming.id,
      channelId,
      poll,
      ended: false,
      finalized: false,
      votes: new Map(poll.answers.map((_, i) => [i + 1, new Set<string>()])),
    });
    await this.emitCreated(incoming);
    return incoming.id;
  }

  async endPoll(channelId: string, messageId: string): Promise<void> {
    this.maybeFail('endPoll');
    const poll = this.polls.get(messageId);
    if (!poll || poll.channelId !== channelId || !this.history.some((m) => m.id === messageId)) {
      throw new MissingChannelError(channelId);
    }
    poll.ended = true;
  }

  async fetchPoll(channelId: string, messageId: string): Promise<PollState> {
    this.maybeFail('fetchPoll');
    const poll = this.polls.get(messageId);
    if (!poll || poll.channelId !== channelId || !this.history.some((m) => m.id === messageId)) {
      throw new MissingChannelError(channelId);
    }
    return {
      finalized: poll.finalized,
      answers: [...poll.votes].map(([id, voters]) => ({
        id,
        votes: voters.size,
        voters: [...voters],
      })),
    };
  }

  async fetchMessagesAfter(
    channelId: string,
    after: string | null,
    limit: number,
  ): Promise<IncomingMessage[]> {
    this.maybeFail('fetchMessagesAfter');
    if (!this.channels.has(channelId)) throw new MissingChannelError(channelId);
    const from = BigInt(after ?? '0');
    return this.history
      .filter((m) => m.channelId === channelId && BigInt(m.id) > from)
      .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))
      .slice(0, limit)
      .map((m) => ({
        ...this.copy(m),
        reactions: (m.reactions ?? []).map((r) => ({ ...r, users: [...r.users] })),
      }));
  }

  async attachmentUrl(
    channelId: string,
    messageId: string,
    attachmentId: string,
  ): Promise<string | null> {
    this.maybeFail('attachmentUrl');
    const message = this.history.find((m) => m.id === messageId && m.channelId === channelId);
    const attachment = message?.attachments.find((a) => a.id === attachmentId);
    if (!attachment) return null;
    // Signed anew at each read, like Discord's links.
    return `https://cdn.discordapp.com/attachments/${channelId}/${attachment.id}/${attachment.filename}?ex=${this.ticks++}`;
  }

  async listThreads(channelId: string): Promise<string[]> {
    this.maybeFail('listThreads');
    return [...this.channels.values()]
      .filter((c) => c.type === 'thread' && c.parentId === channelId)
      .map((c) => c.id);
  }

  // -------------------------------------------------------------------------

  private record(
    channelId: string,
    input: Pick<IncomingMessage, 'author' | 'content'> & Partial<IncomingMessage>,
  ): IncomingMessage {
    const channel = this.channels.get(channelId);
    if (!channel || channel.type === 'category') throw new MissingChannelError(channelId);
    const message: IncomingMessage = {
      id: String(this.nextId++),
      channelId,
      threadParentId: channel.type === 'thread' ? channel.parentId : null,
      createdAt: this.tick(),
      editedAt: null,
      replyToId: null,
      attachments: [],
      pollQuestion: null,
      pollResultOf: null,
      ...input,
    };
    this.history.push(message);
    return message;
  }

  /** Dispatches a new message as the gateway sends it (no reactions), unless offline. */
  private async emitCreated(message: IncomingMessage): Promise<void> {
    if (this.online) await this.handler?.messageCreated(this.copy(message));
  }

  private copy(message: IncomingMessage): IncomingMessage {
    const { reactions: _reactions, ...rest } = message;
    return { ...rest, author: { ...rest.author }, attachments: [...rest.attachments] };
  }

  private find(messageId: string): IncomingMessage {
    const message = this.history.find((m) => m.id === messageId);
    if (!message) throw new Error(`No message ${messageId}`);
    return message;
  }

  private requirePoll(pollId: string): FakePoll {
    const poll = this.polls.get(pollId);
    if (!poll) throw new Error(`No poll ${pollId}`);
    return poll;
  }

  private requireText(channelId: string): void {
    const channel = this.channels.get(channelId);
    if (channel?.type !== 'text' && channel?.type !== 'thread') {
      throw new MissingChannelError(channelId);
    }
  }

  private tick(): string {
    return new Date(EPOCH + this.ticks++ * 1000).toISOString();
  }

  private add(input: Omit<FakeChannel, 'id' | 'locked'>): string {
    const id = String(this.nextId++);
    this.channels.set(id, { id, locked: false, ...input });
    return id;
  }

  private maybeFail(operation: Operation): void {
    const failure = this.failures.get(operation);
    if (!failure) return;
    if (failure.after > 0) {
      failure.after--;
      return;
    }
    throw failure.error;
  }
}
