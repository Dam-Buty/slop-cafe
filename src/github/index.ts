/**
 * GitHub module.
 *
 * - `repo.ts` (#31): on `slop.created`, creates the game repository `<org>/<slug>` from the
 *   template repository and writes the slug into its `public/slop.json`. That commit on `main` runs
 *   the game's deploy workflow, so the first build lands on its own. Fully in the background:
 *   `/slop new` does not await the bus, and failures are only logged. Without `GITHUB_TOKEN`, it
 *   logs and does nothing (the admin creates the repo by hand).
 * - `webhook.ts` (#38): `POST /api/github/webhook`, the organization webhook. Issues opened and
 *   pull requests merged on a slop's repo go on the bus, for its `logbook` channel.
 * @module
 */

import type { GitHubModule, Services } from '../contracts/modules.js';
import { ensureGameRepo, type GameRepoOptions } from './repo.js';
import { createWebhookRouter } from './webhook.js';

export type { GameRepoOptions, GameRepoOutcome } from './repo.js';
export { ensureGameRepo } from './repo.js';
export { repoKey, signWebhook, verifyWebhookSignature, WEBHOOK_PATH } from './webhook.js';

/** The webhook route. Mounted by `app.ts`. */
export function createGitHubModule(services: Services): GitHubModule {
  return {
    router: createWebhookRouter({
      community: services.community,
      bus: services.bus,
      logger: services.logger.child('github'),
      secret: services.config.github.webhookSecret,
    }),
  };
}

/** Subscribes to `slop.created`. Returns a function that unsubscribes. */
export function startGitHub(
  services: Services,
  options: Omit<GameRepoOptions, 'config' | 'logger'> = {},
): () => void {
  const logger = services.logger.child('github');
  return services.bus.on('slop.created', async ({ slop }) => {
    await ensureGameRepo(slop, { ...options, config: services.config.github, logger });
  });
}
