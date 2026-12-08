/**
 * SDK module (L2): serves the client SDK at `GET /sdk.js`.
 *
 * - `client.ts`: the SDK itself, as it runs in the browser (`window.Slop`);
 * - `entry.ts`: the bundle's entry point;
 * - `build.ts`: bundles it with esbuild into `bundle.generated.ts` (committed);
 * - this file: the route.
 * @module
 */

import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import type { AppEnv } from '../contracts/identity.js';
import type { SdkModule, Services } from '../contracts/modules.js';
import { SDK_BUNDLE } from './bundle.generated.js';

/**
 * Short cache: games always load `/sdk.js` without a version, so fixes must reach players quickly.
 * The ETag makes revalidation cheap.
 */
const CACHE_CONTROL = 'public, max-age=300';

export function createSdkModule(_services: Services): SdkModule {
  const router = new Hono<AppEnv>();
  const etag = `"${createHash('sha256').update(SDK_BUNDLE).digest('base64url').slice(0, 16)}"`;

  router.get('/sdk.js', (c) => {
    c.header('ETag', etag);
    c.header('Cache-Control', CACHE_CONTROL);
    if (c.req.header('if-none-match') === etag) return c.body(null, 304);
    c.header('Content-Type', 'text/javascript; charset=utf-8');
    return c.body(SDK_BUNDLE);
  });

  return { router };
}
