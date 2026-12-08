/**
 * Hosting module (L3): build deployment, `/play/*`, `GET /api/slops[/:slug]`.
 * @module
 */

import { Hono } from 'hono';
import type { AppEnv } from '../contracts/identity.js';
import type { HostingDeps, HostingModule, Services } from '../contracts/modules.js';

/** TODO(L3): deploy route, static build serving, slop listing. */
export function createHostingModule(_services: Services, _deps: HostingDeps): HostingModule {
  const router = new Hono<AppEnv>();
  return { router };
}
