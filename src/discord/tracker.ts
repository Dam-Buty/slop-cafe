/**
 * What the bot reads (#27): messages and reactions of the slop channels, written to the
 * {@link DiscussionStore}, and the agent's polls in `votes`, from publication to decision.
 * Independent of discord.js, like `bot.ts`: Discord is reached through the adapter only.
 *
 * - **Live**: gateway events ({@link DiscordEventHandler}). Anything outside a slop channel (or one
 *   of its threads) is ignored, as is `logbook` (#38), and archived slops are no longer followed.
 * - **Catch-up** at startup: the history of each followed channel and thread after the last stored
 *   message, then the votes of the open polls.
 * - **Polls**: published through {@link PollPublisher}; closed once Discord has finalized the
 *   results (result message, edit of the poll, or the periodic sweep), which records the decision
 *   and posts it in `votes`.
 * - **Attachments**: downloaded on demand ({@link AttachmentSource}), from a fresh CDN link.
 * @module
 */

import { type CommunityRepo, isDiscussionChannel, type Slop } from '../contracts/community.js';
import type {
  AttachmentDownload,
  AttachmentSource,
  DiscussionStore,
  NewPoll,
  Poll,
  PollPublisher,
} from '../contracts/discussions.js';
import { ConflictError, NotFoundError, ServiceUnavailableError } from '../contracts/errors.js';
import type { Logger } from '../contracts/logger.js';
import {
  type DiscordAdapter,
  type DiscordEventHandler,
  type IncomingMessage,
  type IncomingPollVote,
  type IncomingReaction,
  MissingChannelError,
} from './adapter.js';
import { pollResultMessage } from './messages.js';

/** Messages per history request (Discord's maximum). */
export const CATCH_UP_PAGE = 100;
/** History pages read per channel at startup, at most (5 000 messages). */
export const MAX_CATCH_UP_PAGES = 50;
/** How often open polls past their end are checked for final results. */
export const POLL_SWEEP_MS = 5 * 60_000;
/** Hosts of Discord's CDN: attachments are downloaded from nowhere else. */
const CDN_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);

export interface SlopTrackerOptions {
  community: CommunityRepo;
  discussions: DiscussionStore;
  adapter: DiscordAdapter;
  logger: Logger;
  /** `DISCORD_GUILD_ID`, for message links. */
  guildId: string;
  /** Clock, for tests. */
  now?: () => Date;
  /** HTTP client for the CDN, for tests. */
  fetch?: typeof fetch;
}

type StoredPoll = NonNullable<Awaited<ReturnType<DiscussionStore['getPoll']>>>;

export class SlopTracker implements DiscordEventHandler, PollPublisher, AttachmentSource {
  private readonly community: CommunityRepo;
  private readonly store: DiscussionStore;
  private readonly adapter: DiscordAdapter;
  private readonly logger: Logger;
  private readonly guildId: string;
  private readonly now: () => Date;
  private readonly fetch: typeof fetch;
  /** Polls being closed, so that two triggers do not post the result twice. */
  private readonly closing = new Set<string>();
  /** Polls whose message is gone, warned about once. */
  private readonly missingPolls = new Set<string>();

  constructor(options: SlopTrackerOptions) {
    this.community = options.community;
    this.store = options.discussions;
    this.adapter = options.adapter;
    this.logger = options.logger;
    this.guildId = options.guildId;
    this.now = options.now ?? (() => new Date());
    this.fetch = options.fetch ?? ((input, init) => fetch(input, init));
  }

  // -------------------------------------------------------------------------
  // Attachments
  // -------------------------------------------------------------------------

  async openAttachment(
    channelId: string,
    messageId: string,
    attachmentId: string,
  ): Promise<AttachmentDownload | null> {
    const context = { channel_id: channelId, message_id: messageId, attachment_id: attachmentId };
    const unavailable = new ServiceUnavailableError(
      'Discord refused or did not answer: attachment not downloaded',
    );
    let url: string | null;
    try {
      url = await this.adapter.attachmentUrl(channelId, messageId, attachmentId);
    } catch (error) {
      this.logger.error('Could not read a message for its attachment', { ...context, error });
      throw unavailable;
    }
    if (!url) return null;
    let host = '';
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:') host = parsed.hostname;
    } catch {
      // not a URL
    }
    if (!CDN_HOSTS.has(host)) {
      this.logger.error('Attachment link outside Discord CDN, not followed', { ...context, url });
      throw unavailable;
    }
    let response: Response;
    try {
      response = await this.fetch(url);
    } catch (error) {
      this.logger.error('Could not reach Discord CDN', { ...context, error });
      throw unavailable;
    }
    if (response.status === 404) {
      await response.body?.cancel();
      return null;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      this.logger.error('Discord CDN refused an attachment', {
        ...context,
        status: response.status,
      });
      throw unavailable;
    }
    const length = response.headers.get('content-length');
    const size = length && /^\d+$/.test(length) ? Number(length) : null;
    return { body: response.body, content_type: response.headers.get('content-type'), size };
  }

  // -------------------------------------------------------------------------
  // Live events
  // -------------------------------------------------------------------------

  async messageCreated(message: IncomingMessage): Promise<void> {
    await this.guard('message', async () => {
      await this.ingest(message);
      if (message.pollResultOf) await this.closePoll(message.pollResultOf);
    });
  }

  async messageUpdated(message: IncomingMessage & { pollFinalized?: boolean }): Promise<void> {
    await this.guard('edited message', async () => {
      await this.ingest(message);
      if (message.pollFinalized) await this.closePoll(message.id);
    });
  }

  async messageDeleted(message: { id: string; channelId: string }): Promise<void> {
    await this.guard('deleted message', async () => {
      await this.store.markMessageDeleted(message.id, this.now().toISOString());
    });
  }

  async reactionAdded(reaction: IncomingReaction): Promise<void> {
    await this.guard('reaction', async () => {
      await this.store.addReaction(reaction.messageId, reaction.emoji, reaction.userId);
    });
  }

  async reactionRemoved(reaction: IncomingReaction): Promise<void> {
    await this.guard('removed reaction', async () => {
      await this.store.removeReaction(reaction.messageId, reaction.emoji, reaction.userId);
    });
  }

  async reactionsCleared(input: {
    messageId: string;
    channelId: string;
    emoji?: string;
  }): Promise<void> {
    await this.guard('cleared reactions', async () => {
      await this.store.clearReactions(input.messageId, input.emoji);
    });
  }

  async pollVoteAdded(vote: IncomingPollVote): Promise<void> {
    await this.guard('poll vote', async () => {
      await this.store.addVote(vote.messageId, vote.answerId, vote.userId);
    });
  }

  async pollVoteRemoved(vote: IncomingPollVote): Promise<void> {
    await this.guard('removed poll vote', async () => {
      await this.store.removeVote(vote.messageId, vote.answerId, vote.userId);
    });
  }

  /**
   * Stores a message if it belongs to a followed slop (not archived). Returns false otherwise.
   * Reactions are replaced when the message carries them (history).
   */
  private async ingest(message: IncomingMessage): Promise<boolean> {
    const found = await this.community.findChannel(message.threadParentId ?? message.channelId);
    // `logbook` is written by the bot only: nothing there for the agent (#38).
    if (!found || found.slop.status === 'archived' || !isDiscussionChannel(found.channel.kind)) {
      return false;
    }
    const content = message.content || (message.pollQuestion ? `📊 ${message.pollQuestion}` : '');
    await this.store.upsertMessage({
      id: message.id,
      slop_id: found.slop.id,
      channel: found.channel.kind,
      channel_id: found.channel.discord_channel_id,
      thread_id: message.threadParentId ? message.channelId : null,
      author: message.author,
      content,
      created_at: message.createdAt,
      edited_at: message.editedAt,
      reply_to: message.replyToId,
      attachments: message.attachments,
    });
    if (message.reactions) await this.store.setReactions(message.id, message.reactions);
    return true;
  }

  // -------------------------------------------------------------------------
  // Catch-up and sweep
  // -------------------------------------------------------------------------

  /**
   * Reads what was said while the backend was down: for each followed slop, the history of its
   * channels and their threads after the last stored message; then refreshes the votes of open
   * polls and closes those that ended. Never rejects.
   */
  async catchUp(): Promise<void> {
    let slops: Slop[];
    try {
      slops = await this.community.listSlops({ status: ['active', 'draft'] });
    } catch (error) {
      this.logger.error('Catch-up: could not list the slops', { error });
      return;
    }
    let total = 0;
    for (const slop of slops) {
      try {
        const channels = (await this.community.listChannels(slop.slug)).filter((c) =>
          isDiscussionChannel(c.kind),
        );
        for (const channel of channels) {
          total += await this.catchUpChannel(slop, channel.discord_channel_id);
          let threads: string[] = [];
          try {
            threads = await this.adapter.listThreads(channel.discord_channel_id);
          } catch (error) {
            if (!(error instanceof MissingChannelError)) throw error;
          }
          for (const thread of threads) total += await this.catchUpChannel(slop, thread);
        }
      } catch (error) {
        this.logger.error('Catch-up failed for a slop', { slug: slop.slug, error });
      }
    }
    if (total > 0) this.logger.info('Catch-up: messages read from the history', { count: total });
    await this.refreshOpenPolls();
  }

  /** Reads the history of one channel or thread after its last stored message. */
  private async catchUpChannel(slop: Slop, channelId: string): Promise<number> {
    let after = await this.store.lastMessageId(channelId);
    let count = 0;
    for (let page = 0; page < MAX_CATCH_UP_PAGES; page++) {
      let messages: IncomingMessage[];
      try {
        messages = await this.adapter.fetchMessagesAfter(channelId, after, CATCH_UP_PAGE);
      } catch (error) {
        if (error instanceof MissingChannelError) return count;
        this.logger.warn('Catch-up: could not read a channel history', {
          slug: slop.slug,
          channel_id: channelId,
          error,
        });
        return count;
      }
      for (const message of messages) {
        if (await this.ingest(message)) count++;
      }
      const last = messages.at(-1);
      if (!last || messages.length < CATCH_UP_PAGE) return count;
      after = last.id;
    }
    this.logger.warn('Catch-up: history cut after the maximum number of pages', {
      slug: slop.slug,
      channel_id: channelId,
    });
    return count;
  }

  /** Open polls: closes the finalized ones, refreshes the votes of the others. */
  private async refreshOpenPolls(): Promise<void> {
    let polls: StoredPoll[];
    try {
      polls = await this.store.listOpenPolls();
    } catch (error) {
      this.logger.error('Could not list the open polls', { error });
      return;
    }
    for (const poll of polls) {
      try {
        const state = await this.adapter.fetchPoll(poll.channel_id, poll.id);
        if (state.finalized) await this.closePoll(poll.id);
        else await this.store.setVotes(poll.id, state.answers);
      } catch (error) {
        this.warnPoll(poll, error);
      }
    }
  }

  /** Closes the open polls that should be over (expired, or ended through the API). */
  async sweepPolls(): Promise<void> {
    let polls: StoredPoll[];
    try {
      polls = await this.store.listOpenPolls();
    } catch (error) {
      this.logger.error('Could not list the open polls', { error });
      return;
    }
    const now = this.now().toISOString();
    for (const poll of polls) {
      if (poll.expires_at <= now || poll.end_requested_at) await this.closePoll(poll.id);
    }
  }

  // -------------------------------------------------------------------------
  // Polls
  // -------------------------------------------------------------------------

  async createPoll(slug: string, input: NewPoll): Promise<Poll> {
    const slop = await this.community.getSlop(slug);
    if (!slop) throw new NotFoundError(`Slop "${slug}" not found`);
    if (slop.status === 'archived') {
      throw new ConflictError(`Slop "${slug}" is archived: no more polls`);
    }
    const channel = (await this.community.listChannels(slug)).find((c) => c.kind === 'votes');
    if (!channel) throw new ConflictError(`Slop "${slug}" has no "votes" channel`);
    let messageId: string;
    try {
      messageId = await this.adapter.sendPoll(channel.discord_channel_id, {
        question: input.question,
        answers: input.answers,
        durationHours: input.duration_hours,
        allowMultiselect: input.allow_multiselect,
      });
    } catch (error) {
      if (error instanceof MissingChannelError) {
        await this.community.removeChannel(slug, 'votes');
        this.logger.warn('The "votes" channel was deleted in Discord', { slug });
        throw new ConflictError(`The "votes" channel of "${slug}" was deleted in Discord`);
      }
      this.logger.error('Could not publish a poll', { slug, error });
      throw new ServiceUnavailableError('Discord refused or did not answer: poll not published');
    }
    const poll = await this.store.createPoll({
      ...input,
      id: messageId,
      slop_id: slop.id,
      channel_id: channel.discord_channel_id,
      url: this.messageUrl(channel.discord_channel_id, messageId),
      created_at: this.now().toISOString(),
    });
    this.logger.info('Poll published', { slug, poll_id: messageId });
    return poll;
  }

  async endPoll(slug: string, pollId: string): Promise<Poll> {
    const slop = await this.community.getSlop(slug);
    if (!slop) throw new NotFoundError(`Slop "${slug}" not found`);
    const poll = await this.store.getPoll(pollId);
    if (!poll || poll.slop_id !== slop.id) {
      throw new NotFoundError(`Poll "${pollId}" not found for "${slug}"`);
    }
    if (poll.status === 'closed') throw new ConflictError(`Poll "${pollId}" is already closed`);
    try {
      await this.adapter.endPoll(poll.channel_id, poll.id);
    } catch (error) {
      if (error instanceof MissingChannelError) {
        throw new ConflictError(`Poll "${pollId}" no longer exists in Discord`);
      }
      this.logger.error('Could not end a poll', { slug, poll_id: pollId, error });
      throw new ServiceUnavailableError('Discord refused or did not answer: poll not ended');
    }
    await this.store.markEndRequested(poll.id, this.now().toISOString());
    // Discord usually finalizes a bit later; the result message or the sweep closes it then.
    await this.closePoll(poll.id);
    return publicPoll((await this.store.getPoll(poll.id)) as StoredPoll);
  }

  /**
   * Closes a poll if Discord has finalized its results: records the decision, then posts it in
   * `votes`. Does nothing for unknown, already closed or still running polls. Never rejects.
   */
  async closePoll(pollId: string): Promise<void> {
    if (this.closing.has(pollId)) return;
    this.closing.add(pollId);
    try {
      const poll = await this.store.getPoll(pollId);
      if (!poll || poll.status === 'closed') return;
      let state: Awaited<ReturnType<DiscordAdapter['fetchPoll']>>;
      try {
        state = await this.adapter.fetchPoll(poll.channel_id, poll.id);
      } catch (error) {
        this.warnPoll(poll, error);
        return;
      }
      if (!state.finalized) return;
      const decision = await this.store.closePoll(poll.id, {
        answers: state.answers,
        closed_at: this.now().toISOString(),
      });
      if (!decision) return;
      this.logger.info('Poll closed', { poll_id: poll.id, outcome: decision.outcome });
      try {
        await this.adapter.sendMessage(poll.channel_id, pollResultMessage(decision));
      } catch (error) {
        this.logger.warn('Could not post the result of a poll', { poll_id: poll.id, error });
      }
    } catch (error) {
      this.logger.error('Could not close a poll', { poll_id: pollId, error });
    } finally {
      this.closing.delete(pollId);
    }
  }

  // -------------------------------------------------------------------------

  private warnPoll(poll: StoredPoll, error: unknown): void {
    if (error instanceof MissingChannelError) {
      if (this.missingPolls.has(poll.id)) return;
      this.missingPolls.add(poll.id);
      this.logger.warn('A poll message is gone from Discord: it stays open, without decision', {
        poll_id: poll.id,
      });
      return;
    }
    this.logger.warn('Could not read a poll from Discord', { poll_id: poll.id, error });
  }

  private messageUrl(channelId: string, messageId: string): string {
    return `https://discord.com/channels/${this.guildId}/${channelId}/${messageId}`;
  }

  private async guard(what: string, task: () => Promise<void>): Promise<void> {
    try {
      await task();
    } catch (error) {
      this.logger.error(`Could not process a ${what}`, { error });
    }
  }
}

function publicPoll({ slop_id: _slop, channel_id: _channel, ...poll }: StoredPoll): Poll {
  return poll;
}
