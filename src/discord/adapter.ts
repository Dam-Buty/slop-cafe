/**
 * The narrow slice of Discord the bot needs, behind an interface so that the command and automation
 * logic (`bot.ts`) runs and is tested without Discord. `client.ts` implements it with discord.js;
 * tests use an in-memory double.
 * @module
 */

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
 * Guild operations, all scoped to `DISCORD_GUILD_ID`. Methods reject when Discord is unreachable or
 * refuses the call; they reject with {@link MissingChannelError} when the target channel is gone.
 */
export interface DiscordAdapter {
  /** Creates a category and returns its id. */
  createCategory(name: string): Promise<string>;
  /** Creates a text channel inside a category and returns its id. */
  createTextChannel(input: { name: string; parentId: string; topic?: string }): Promise<string>;
  /** Deletes a channel or category. Resolves if it is already gone. */
  deleteChannel(channelId: string): Promise<void>;
  /** Posts a message and returns its id. */
  sendMessage(channelId: string, message: OutgoingMessage): Promise<string>;
  /** Pins a message posted by the bot. */
  pinMessage(channelId: string, messageId: string): Promise<void>;
  /**
   * Makes a category and every channel in it read-only for `@everyone` (the bot keeps posting).
   * Rejects with {@link MissingChannelError} if the category is gone.
   */
  lockCategory(categoryId: string): Promise<void>;
}
