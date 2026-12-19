/**
 * Discussions module (#27): storage of what is said in the slop channels (messages, reactions),
 * of the agent's polls and of their decisions, and the agent API that serves them.
 *
 * - `store.ts`: {@link DiscussionStore} on `community.db` (schema: `./migrations/`);
 * - `routes.ts`: the agent API, Bearer `AGENT_TOKEN`.
 *
 * The Discord module writes to the store and provides the {@link PollPublisher} and the
 * {@link AttachmentSource}.
 * @module
 */

import type Database from 'better-sqlite3';
import type { AttachmentSource, DiscussionStore, PollPublisher } from '../contracts/discussions.js';
import type { DiscussionsModule, Services } from '../contracts/modules.js';
import { createDiscussionsRouter } from './routes.js';
import { SqliteDiscussionStore } from './store.js';

export { decide, SqliteDiscussionStore } from './store.js';

/** The store over `community.db`. */
export function createDiscussionStore(db: Database.Database): DiscussionStore {
  return new SqliteDiscussionStore(db);
}

export function createDiscussionsModule(services: Services): DiscussionsModule {
  let publisher: PollPublisher | null = null;
  let attachments: AttachmentSource | null = null;
  return {
    router: createDiscussionsRouter({
      community: services.community,
      discussions: services.discussions,
      agentToken: services.config.agentToken,
      publicUrl: services.config.publicUrl,
      publisher: () => publisher,
      attachments: () => attachments,
    }),
    setPollPublisher(next) {
      publisher = next;
    },
    setAttachmentSource(next) {
      attachments = next;
    },
  };
}
