/**
 * Credits module (L4): each game's end credits, from the commits sent at deploy time, with a job
 * title invented by DeepSeek for each contributor.
 *
 * - `contributors.ts`: filtering, grouping by e-mail, co-authors, agent detection (pure logic);
 * - `deepseek.ts`: the DeepSeek client (JSON output mode);
 * - `store.ts`: the credits tables of `community.db` (commits, title cache, public lists);
 * - `service.ts`: the computation run in the background after each `build.deployed`.
 *
 * E-mail addresses key the contributors internally and never leave this module.
 * @module
 */

import { Hono } from 'hono';
import type { CreditsResponse } from '../contracts/api.js';
import { NotFoundError } from '../contracts/errors.js';
import type { AppEnv } from '../contracts/identity.js';
import type { CreditsModule, Services } from '../contracts/modules.js';
import { createDeepSeekGenerator, type JobTitleGenerator } from './deepseek.js';
import { CreditsService } from './service.js';
import { CreditsStore } from './store.js';

export type { JobTitleGenerator, JobTitleRequest } from './deepseek.js';
export { CreditsService } from './service.js';

export interface CreditsModuleOptions {
  /**
   * Overrides the job title generator (tests). Default: DeepSeek when `DEEPSEEK_API_KEY` is set,
   * otherwise none (fallback titles).
   */
  generator?: JobTitleGenerator | null;
}

export function createCreditsModule(
  services: Services,
  options: CreditsModuleOptions = {},
): CreditsModule & { service: CreditsService } {
  const { community, bus, config } = services;
  const logger = services.logger.child('credits');
  const { apiKey, model } = config.deepseek;
  const generator =
    options.generator !== undefined
      ? options.generator
      : apiKey
        ? createDeepSeekGenerator({ apiKey, model })
        : null;
  const service = new CreditsService({
    store: new CreditsStore(services.db.community),
    logger,
    generator,
  });

  // The deploy request does not await the bus: this runs in the background.
  bus.on('build.deployed', async ({ slop, commits }) => {
    await service.update(slop, commits);
  });

  const router = new Hono<AppEnv>();
  router.get('/api/slops/:slug/credits', async (c) => {
    const slug = c.req.param('slug');
    const slop = await community.getSlop(slug);
    if (!slop) throw new NotFoundError(`Slop "${slug}" not found`);
    return c.json<CreditsResponse>({ slop: slop.slug, credits: service.credits(slop.id) });
  });

  return {
    router,
    service,
    async enrichManifest(manifest, { slug }) {
      try {
        const slop = await community.getSlop(slug);
        return { ...manifest, credits: slop ? service.credits(slop.id) : [] };
      } catch (error) {
        logger.warn('Could not read credits for the served manifest', { slug, error });
        return { ...manifest, credits: [] };
      }
    },
  };
}
