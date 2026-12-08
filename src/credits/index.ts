/**
 * Credits module (L4): commits + DeepSeek job titles, `GET /api/slops/:slug/credits`.
 * @module
 */

import { Hono } from 'hono';
import type { AppEnv } from '../contracts/identity.js';
import type { CreditsModule, Services } from '../contracts/modules.js';

/** TODO(L4): subscribe to `build.deployed`, serve credits, enrich the served manifest. */
export function createCreditsModule(_services: Services): CreditsModule {
  const router = new Hono<AppEnv>();
  return {
    router,
    enrichManifest: async (manifest) => ({ ...manifest, credits: [] }),
  };
}
