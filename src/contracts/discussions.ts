/**
 * What the community says in a slop's channels, and the polls that turn it into decisions (#27).
 *
 * - The Discord module (L5) feeds the {@link DiscussionStore}: messages and reactions of the slop
 *   channels (threads included), polls it publishes in `votes`, their votes and final results.
 * - The discussions module (`src/discussions/`) owns the tables and serves the agent API
 *   (`/api/slops/:slug/discussions`, `/polls`, `/decisions`, Bearer `AGENT_TOKEN`). It publishes
 *   polls through a {@link PollPublisher}, provided by the Discord module once the bot runs.
 *
 * Only polls created through the API are tracked and become {@link Decision}s; a poll posted by
 * hand in Discord is an ordinary message. Timestamps are ISO 8601 strings in UTC.
 * @module
 */

import type { ChannelKind } from './community.js';

/** Discord limits on native polls (https://discord.com/developers/docs/resources/poll). */
export const POLL_LIMITS = {
  questionLength: 300,
  answerLength: 55,
  minAnswers: 2,
  maxAnswers: 10,
  /** Hours. */
  minDuration: 1,
  /** Hours (32 days). */
  maxDuration: 768,
} as const;

/** Who wrote a message. */
export interface MessageAuthor {
  /** Discord user id. */
  id: string;
  /** Display name at the time of the message (server nickname, else global name, else username). */
  name: string;
  /** True for bots, the slop-cafe bot included (announcements, polls). */
  bot: boolean;
}

/** The members who reacted with one emoji. */
export interface MessageReaction {
  /** Unicode emoji, or `<:name:id>` / `<a:name:id>` for a custom one. */
  emoji: string;
  count: number;
  /** Discord user ids. */
  users: string[];
}

/** A file attached to a message, as Discord describes it. */
export interface MessageAttachment {
  /** Discord attachment id. */
  id: string;
  filename: string;
  /** MIME type (`image/png`…), or null when Discord did not give one. */
  content_type: string | null;
  /** Bytes, or null when unknown. */
  size: number | null;
  /** Pixels, for images and videos; null otherwise or when unknown. */
  width: number | null;
  height: number | null;
}

/**
 * An attachment as served to the agent: its metadata, and `url`, a stable link to download it
 * through the backend (`GET /api/slops/:slug/attachments/:message/:attachment`, Bearer
 * `AGENT_TOKEN`). Discord's own CDN links expire after about a day; this one does not.
 */
export interface DiscussionAttachment extends MessageAttachment {
  url: string;
}

/** A message of a slop channel, as stored and served to the agent. */
export interface DiscussionMessage {
  /** Discord message id. */
  id: string;
  channel: ChannelKind;
  /** Set when the message was posted in a thread of that channel. */
  thread_id: string | null;
  author: MessageAuthor;
  /** Text of the message. Empty once the message is deleted (see `deleted_at`). */
  content: string;
  created_at: string;
  /** Last edition, or null. */
  edited_at: string | null;
  /** The message was deleted in Discord: the row stays as a trace, without its content. */
  deleted_at: string | null;
  /** Id of the message it replies to, or null. */
  reply_to: string | null;
  /** Files attached to the message. Empty once the message is deleted. */
  attachments: DiscussionAttachment[];
  reactions: MessageReaction[];
}

/** A message seen in Discord, as written by the bot into the {@link DiscussionStore}. */
export interface MessageInput {
  id: string;
  slop_id: number;
  channel: ChannelKind;
  /** The slop channel's Discord id (the parent, for a thread message). */
  channel_id: string;
  thread_id: string | null;
  author: MessageAuthor;
  content: string;
  created_at: string;
  edited_at: string | null;
  reply_to: string | null;
  attachments: MessageAttachment[];
}

/** Query of {@link DiscussionStore.listMessages}. */
export interface MessageQuery {
  channel?: ChannelKind;
  /** Only messages created at or after this ISO timestamp. */
  since?: string;
  /** Opaque cursor returned as `next_cursor` by the previous page. */
  cursor?: string;
  limit: number;
}

/** A message as the store returns it: attachments without their download link. */
export type StoredMessage = Omit<DiscussionMessage, 'attachments'> & {
  attachments: MessageAttachment[];
};

/** One page of messages as the store returns it, in chronological order. */
export interface StoredMessagePage {
  messages: StoredMessage[];
  /** Pass it as `cursor` to get the next page; null on the last page. */
  next_cursor: string | null;
}

/** One page of messages, in chronological order. */
export interface MessagePage {
  messages: DiscussionMessage[];
  /** Pass it as `cursor` to get the next page; null on the last page. */
  next_cursor: string | null;
}

/** An answer of a poll, with its votes so far (live) or final (closed poll). */
export interface PollAnswerResult {
  /** Discord answer id, 1-based in creation order. */
  id: number;
  text: string;
  votes: number;
  /** Discord user ids of the voters. */
  voters: string[];
}

/** `open` until Discord has finalized the results, then `closed` (and a {@link Decision} exists). */
export type PollStatus = 'open' | 'closed';

/** A poll published by the bot in `votes` on behalf of the agent. */
export interface Poll {
  /** The Discord message id of the poll. */
  id: string;
  /** Link to the poll message in Discord. */
  url: string;
  question: string;
  answers: PollAnswerResult[];
  allow_multiselect: boolean;
  duration_hours: number;
  status: PollStatus;
  created_at: string;
  expires_at: string;
  /** Set when an early end was asked through the API. */
  end_requested_at: string | null;
  /** When the final results were recorded. */
  closed_at: string | null;
}

/** Input of {@link PollPublisher.createPoll}, already validated against {@link POLL_LIMITS}. */
export interface NewPoll {
  question: string;
  answers: string[];
  duration_hours: number;
  allow_multiselect: boolean;
}

/** Input of {@link DiscussionStore.createPoll}. */
export interface PollInput extends NewPoll {
  id: string;
  slop_id: number;
  channel_id: string;
  url: string;
  created_at: string;
}

/**
 * `adopted`: one answer has strictly more votes than every other. `no_majority`: several answers
 * share the top count (or nobody voted); the agent must not settle it alone.
 */
export type DecisionOutcome = 'adopted' | 'no_majority';

/** The binding result of a closed poll. */
export interface Decision {
  poll_id: string;
  url: string;
  question: string;
  outcome: DecisionOutcome;
  /** The answers with the top count (one if adopted; empty if nobody voted). */
  winners: { id: number; text: string; votes: number }[];
  /** Every answer with its final count, in poll order. */
  results: { id: number; text: string; votes: number }[];
  /** Sum of the counts (a member counts once per answer picked in a multiselect poll). */
  total_votes: number;
  decided_at: string;
}

/** Final results of a poll, as counted by Discord. */
export interface FinalPollResults {
  /** Per answer id: final count and voters. Missing answers had no vote. */
  answers: { id: number; votes: number; voters: string[] }[];
  closed_at: string;
}

/**
 * Storage of discussions, polls and decisions in `community.db`. The only place where SQL on those
 * tables lives. Slops are referenced by id; they are never deleted, and archived slops stay readable.
 */
export interface DiscussionStore {
  /** Inserts a message, or updates content, edition and attachments of a known one. */
  upsertMessage(input: MessageInput): Promise<void>;
  /** Marks a message deleted and drops its content. False if the message is unknown. */
  markMessageDeleted(id: string, deletedAt: string): Promise<boolean>;
  /** True if the message is stored. */
  hasMessage(id: string): Promise<boolean>;
  /** Adds a reaction. False if the message is unknown (not in a slop channel). */
  addReaction(messageId: string, emoji: string, userId: string): Promise<boolean>;
  removeReaction(messageId: string, emoji: string, userId: string): Promise<void>;
  /** Removes every reaction of a message, or only those with `emoji`. */
  clearReactions(messageId: string, emoji?: string): Promise<void>;
  /** Replaces every reaction of a message (catch-up). */
  setReactions(messageId: string, reactions: { emoji: string; users: string[] }[]): Promise<void>;
  /**
   * Id of the newest stored message of a channel or thread (by `created_at`), or null. The catch-up
   * at startup reads the history after it.
   */
  lastMessageId(channelOrThreadId: string): Promise<string | null>;
  /** Messages of a slop, chronological. Rejects with `ValidationError` on a bad cursor. */
  listMessages(slopId: number, query: MessageQuery): Promise<StoredMessagePage>;
  /**
   * An attachment of a message of the slop, with the Discord channel to read the message from (the
   * thread, for a thread message). Null if the message is unknown, of another slop, deleted, or
   * has no such attachment.
   */
  getAttachment(
    slopId: number,
    messageId: string,
    attachmentId: string,
  ): Promise<{ channel_id: string; attachment: MessageAttachment } | null>;

  createPoll(input: PollInput): Promise<Poll>;
  getPoll(id: string): Promise<(Poll & { slop_id: number; channel_id: string }) | null>;
  /** Polls of a slop, newest first. */
  listPolls(slopId: number): Promise<Poll[]>;
  /** Every open poll, all slops, oldest first. */
  listOpenPolls(): Promise<(Poll & { slop_id: number; channel_id: string })[]>;
  /** Records a vote on an open poll. False if the poll is unknown or closed. */
  addVote(pollId: string, answerId: number, userId: string): Promise<boolean>;
  removeVote(pollId: string, answerId: number, userId: string): Promise<void>;
  /** Replaces the votes of an open poll (catch-up). */
  setVotes(pollId: string, answers: { id: number; voters: string[] }[]): Promise<void>;
  markEndRequested(pollId: string, at: string): Promise<void>;
  /**
   * Closes the poll with its final results and records its decision, atomically. Returns null if
   * the poll was already closed (the decision is recorded once).
   */
  closePoll(pollId: string, results: FinalPollResults): Promise<Decision | null>;
  /** Decisions of a slop, newest first. */
  listDecisions(slopId: number): Promise<Decision[]>;
}

/**
 * Publishes and ends polls in Discord. Implemented by the Discord module; absent while the bot is
 * disabled. Rejects with `NotFoundError` (unknown slop or poll), `ConflictError` (archived slop, no
 * `votes` channel, poll already closed) or `ServiceUnavailableError` (Discord unreachable).
 */
export interface PollPublisher {
  createPoll(slug: string, input: NewPoll): Promise<Poll>;
  /** Ends a poll early. Its decision is recorded once Discord has finalized the count. */
  endPoll(slug: string, pollId: string): Promise<Poll>;
}

/** The bytes of an attachment, downloaded from Discord. */
export interface AttachmentDownload {
  body: ReadableStream<Uint8Array>;
  /** As sent by Discord's CDN, or null. */
  content_type: string | null;
  /** Bytes, or null when the CDN did not say. */
  size: number | null;
}

/**
 * Downloads attachments from Discord. Implemented by the Discord module, which reads the
 * message again to get a fresh signed CDN link; absent while the bot is disabled.
 */
export interface AttachmentSource {
  /**
   * Resolves null if the message or the attachment is gone from Discord. Rejects with
   * `ServiceUnavailableError` when Discord or its CDN is unreachable.
   */
  openAttachment(
    channelId: string,
    messageId: string,
    attachmentId: string,
  ): Promise<AttachmentDownload | null>;
}
