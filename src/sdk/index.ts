/**
 * SDK module (L2): serves the client SDK at `GET /sdk.js`.
 * @module
 */

import { Hono } from 'hono';
import type { AppEnv } from '../contracts/identity.js';
import type { SdkModule, Services } from '../contracts/modules.js';

/** TODO(L2): build and serve the SDK bundle. */
export function createSdkModule(_services: Services): SdkModule {
  const router = new Hono<AppEnv>();
  return { router };
}
