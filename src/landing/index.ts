/**
 * Landing module (L7): `GET /`, server-rendered with Hono JSX.
 * @module
 */

import { Hono } from 'hono';
import type { AppEnv } from '../contracts/identity.js';
import type { LandingDeps, LandingModule, Services } from '../contracts/modules.js';

/** TODO(L7): the landing page. */
export function createLandingModule(_services: Services, _deps: LandingDeps): LandingModule {
  const router = new Hono<AppEnv>();
  return { router };
}
