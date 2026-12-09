/**
 * In-memory {@link DiscordAdapter} for tests: records what the bot does and can be told to fail.
 * @module
 */

import { type DiscordAdapter, MissingChannelError, type OutgoingMessage } from './adapter.js';

export interface FakeChannel {
  id: string;
  name: string;
  type: 'category' | 'text';
  parentId: string | null;
  topic: string | null;
  locked: boolean;
}

export interface FakeMessage {
  id: string;
  channelId: string;
  message: OutgoingMessage;
  pinned: boolean;
}

type Operation = keyof DiscordAdapter;

export class FakeDiscord implements DiscordAdapter {
  readonly channels = new Map<string, FakeChannel>();
  readonly messages: FakeMessage[] = [];
  /** Channels created then deleted (rollback). */
  readonly deleted: string[] = [];
  private nextId = 1000;
  private failures = new Map<Operation, { after: number; error: Error }>();

  /** Makes `operation` reject with `error`, after `after` successful calls. */
  failOn(operation: Operation, error: Error = new Error(`${operation} failed`), after = 0): void {
    this.failures.set(operation, { after, error });
  }

  /** Simulates a channel deleted by hand in Discord. */
  deleteByHand(channelId: string): void {
    this.channels.delete(channelId);
  }

  /** Messages posted in a channel. */
  messagesIn(channelId: string): FakeMessage[] {
    return this.messages.filter((m) => m.channelId === channelId);
  }

  async createCategory(name: string): Promise<string> {
    this.maybeFail('createCategory');
    return this.add({ name, type: 'category', parentId: null, topic: null });
  }

  async createTextChannel(input: {
    name: string;
    parentId: string;
    topic?: string;
  }): Promise<string> {
    this.maybeFail('createTextChannel');
    return this.add({
      name: input.name,
      type: 'text',
      parentId: input.parentId,
      topic: input.topic ?? null,
    });
  }

  async deleteChannel(channelId: string): Promise<void> {
    this.maybeFail('deleteChannel');
    if (this.channels.delete(channelId)) this.deleted.push(channelId);
  }

  async sendMessage(channelId: string, message: OutgoingMessage): Promise<string> {
    this.maybeFail('sendMessage');
    const channel = this.channels.get(channelId);
    if (channel?.type !== 'text') throw new MissingChannelError(channelId);
    const id = String(this.nextId++);
    this.messages.push({ id, channelId, message, pinned: false });
    return id;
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
