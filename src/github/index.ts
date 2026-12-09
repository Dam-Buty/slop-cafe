/**
 * GitHub module (#31): on `slop.created`, creates the game repository `<org>/<slug>` from the
 * template repository and writes the slug into its `public/slop.json`. That commit on `main` runs
 * the game's deploy workflow, so the first build lands on its own.
 *
 * Fully in the background: `/slop new` does not await the bus, and failures are only logged.
 * Without `GITHUB_TOKEN`, it logs and does nothing (the admin creates the repo by hand).
 * @module
 */

import type { Services } from '../contracts/modules.js';
import { ensureGameRepo, type GameRepoOptions } from './repo.js';

export type { GameRepoOptions, GameRepoOutcome } from './repo.js';
export { ensureGameRepo } from './repo.js';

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
