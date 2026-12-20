/**
 * The narrow slice of Discord the bot needs, behind interfaces so that the command, automation and
 * tracking logic (`bot.ts`, `tracker.ts`) runs and is tested without Discord:
 * - {@link DiscordAdapter}: what the bot does to Discord (`client.ts` over discord.js);
 * - {@link DiscordEventHandler}: what Discord tells the bot (gateway events, translated by
 *   `client.ts` into the plain objects below).
 *
 * Tests use an in-memory double of both (`fake-discord.ts`).
 * @module
 */

import type { MessageAttachment } from '../contracts/discussions.js';

/** One embed field. */
export interface EmbedField {
  name: string;
  value: string;
  inline?: boolean;
}

/** An embed, in the shape Discord expects (a subset of discord.js `APIEmbed`). */
export interface Embed {
  title?: string;
  description?: string;
  url?: string;
  color?: number;
  fields?: EmbedField[];
  footer?: { text: string };
}

/** A message the bot posts. Mentions are never resolved (no pings), whatever the text says. */
export interface OutgoingMessage {
  content?: string;
  embeds?: Embed[];
}

/** A native Discord poll to publish. */
export interface OutgoingPoll {
  question: string;
  /** 2 to 10 answers; Discord numbers them 1..n in this order. */
  answers: string[];
  durationHours: number;
  allowMultiselect: boolean;
}

/** State of a poll message read back from Discord. */
export interface PollState {
  /** True once Discord has counted the final results (the poll is over). */
  finalized: boolean;
  /** Per answer: count reported by Discord and the voters' ids. */
  answers: { id: number; votes: number; voters: string[] }[];
}

/** A message seen in a guild text channel or thread. */
export interface IncomingMessage {
  id: string;
  /** The channel it was posted in: a text channel, or a thread. */
  channelId: string;
  /** The parent channel when `channelId` is a thread, else null. */
  threadParentId: string | null;
  author: { id: string; name: string; bot: boolean };
  content: string;
  /** ISO 8601. */
  createdAt: string;
  editedAt: string | null;
  replyToId: string | null;
  attachments: MessageAttachment[];
  /** Question of a native poll carried by the message, or null. */
  pollQuestion: string | null;
  /** For a poll results message (sent by Discord when a poll ends): the poll message id. */
  pollResultOf: string | null;
  /** Reactions with their members. Only filled when reading the history (catch-up). */
  reactions?: { emoji: string; users: string[] }[];
}

/** A reaction added or removed by a member. */
export interface IncomingReaction {
  messageId: string;
  channelId: string;
  /** Unicode emoji, or `<:name:id>` for a custom one. */
  emoji: string;
  userId: string;
}

/** A vote added or removed on a poll answer. */
export interface IncomingPollVote {
  messageId: string;
  channelId: string;
  answerId: number;
  userId: string;
}

/** Gateway events the bot listens to, as plain objects. Implementations never reject. */
export interface DiscordEventHandler {
  messageCreated(message: IncomingMessage): Promise<void>;
  /** An edit. `pollFinalized`: the message carries a poll whose results are now final. */
  messageUpdated(message: IncomingMessage & { pollFinalized?: boolean }): Promise<void>;
  messageDeleted(message: { id: string; channelId: string }): Promise<void>;
  reactionAdded(reaction: IncomingReaction): Promise<void>;
  reactionRemoved(reaction: IncomingReaction): Promise<void>;
  /** A moderator removed every reaction of a message, or every reaction with one emoji. */
  reactionsCleared(input: { messageId: string; channelId: string; emoji?: string }): Promise<void>;
  pollVoteAdded(vote: IncomingPollVote): Promise<void>;
  pollVoteRemoved(vote: IncomingPollVote): Promise<void>;
}

/**
 * The channel no longer exists, or is no longer a text channel of the guild (deleted or replaced by
 * hand in Discord). Callers log it and forget the channel; it is never fatal.
 */
export class MissingChannelError extends Error {
  constructor(readonly channelId: string) {
    super(`Discord channel ${channelId} is missing`);
    this.name = 'MissingChannelError';
  }
}

/**
 * Discord refuses the bot access to the channel (403 Missing Access): it exists, but the bot's role
 * cannot see it. Raised where a channel is read for its permissions (the template category).
 */
export class ChannelAccessError extends Error {
  constructor(readonly channelId: string) {
    super(`The bot cannot see Discord channel ${channelId}`);
    this.name = 'ChannelAccessError';
  }
}

/**
 * Guild operations, all scoped to `DISCORD_GUILD_ID`. Methods reject when Discord is unreachable or
 * refuses the call; they reject with {@link MissingChannelError} when the target channel is gone.
 */
export interface DiscordAdapter {
  /**
   * Creates a category and returns its id. With `templateId`, the category gets the permission
   * overwrites of that template category (roles and members), plus a member overwrite that keeps
   * the bot's access (`BOT_CHANNEL_ACCESS`) whatever the template denies. Without, Discord's
   * defaults. The template is read from Discord's API on every call, never from a cache: a change
   * made to it after the bot started is taken into account. Rejects for `templateId`, before
   * creating anything, with {@link MissingChannelError} if the template is gone or is not a
   * category, and with {@link ChannelAccessError} if the bot cannot see it.
   */
  createCategory(name: string, options?: { templateId?: string }): Promise<string>;
  /**
   * Creates a text channel inside a category, with the category's permission overwrites (so it is
   * synced with it), and returns its id. With `readOnly`, players can read but not write: the
   * category's overwrites go through `withReadOnly` (`@everyone` and every overwritten role or
   * member denied posting, the bot's access on top).
   */
  createTextChannel(input: {
    name: string;
    parentId: string;
    topic?: string;
    readOnly?: boolean;
  }): Promise<string>;
  /** Deletes a channel or category. Resolves if it is already gone. */
  deleteChannel(channelId: string): Promise<void>;
  /** Posts a message and returns its id. */
  sendMessage(channelId: string, message: OutgoingMessage): Promise<string>;
  /** Pins a message posted by the bot. */
  pinMessage(channelId: string, messageId: string): Promise<void>;
  /**
   * Makes a category and every channel in it read-only for `@everyone` and for every role or member
   * with an overwrite there, such as those copied from the template (the bot keeps posting).
   * Rejects with {@link MissingChannelError} if the category is gone.
   */
  lockCategory(categoryId: string): Promise<void>;
  /** Publishes a native poll and returns its message id. */
  sendPoll(channelId: string, poll: OutgoingPoll): Promise<string>;
  /** Ends a poll early. Discord then finalizes its results (shortly after, not at once). */
  endPoll(channelId: string, messageId: string): Promise<void>;
  /** Reads a poll's current state and voters. */
  fetchPoll(channelId: string, messageId: string): Promise<PollState>;
  /**
   * Messages of a channel or thread posted after `after` (a message id; null: from the start),
   * oldest first, at most `limit` (1 to 100), with their reactions and reacting members.
   */
  fetchMessagesAfter(
    channelId: string,
    after: string | null,
    limit: number,
  ): Promise<IncomingMessage[]>;
  /**
   * A fresh signed CDN URL of a message's attachment (Discord's links expire after about a day:
   * reading the message again signs them anew). Null if the message or the attachment is gone.
   */
  attachmentUrl(channelId: string, messageId: string, attachmentId: string): Promise<string | null>;
  /** Ids of the threads of a channel, active and archived (public ones). */
  listThreads(channelId: string): Promise<string[]>;
}
