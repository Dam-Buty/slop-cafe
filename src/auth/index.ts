/**
 * Auth module (L6): Discord OAuth, sessions, `GET /api/me`, identity middleware.
 * @module
 */

import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { ANONYMOUS_VIEWER, type AppEnv } from '../contracts/identity.js';
import type { AuthModule, Services } from '../contracts/modules.js';

/** TODO(L6): OAuth routes, session cookie, `GET /api/me`, anonymous id linking. */
export function createAuthModule(_services: Services): AuthModule {
  const router = new Hono<AppEnv>();
  const identify = createMiddleware<AppEnv>(async (c, next) => {
    c.set('viewer', ANONYMOUS_VIEWER);
    await next();
  });
  return { router, identify };
}
