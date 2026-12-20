/**
 * SDK module (L2): serves the client SDK at `GET /sdk.js`, and the meta bar it loads at
 * `GET /sdk-bar.js`.
 *
 * - `client.ts`: the SDK itself, as it runs in the browser (`window.Slop`);
 * - `entry.ts`: the bundle's entry point;
 * - `bar.ts`, `bar-entry.ts`, `bar-contract.ts`: the meta bar, its entry point, and what the SDK
 *   hands it;
 * - `build.ts`: bundles both with esbuild into `bundle.generated.ts` (committed);
 * - this file: the route.
 * @module
 */

import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import type { AppEnv } from '../contracts/identity.js';
import type { SdkModule, Services } from '../contracts/modules.js';
import { BAR_BUNDLE, SDK_BUNDLE } from './bundle.generated.js';

/**
 * Short cache: games always load `/sdk.js` without a version, so fixes must reach players quickly.
 * The ETag makes revalidation cheap.
 */
const CACHE_CONTROL = 'public, max-age=300';

export function createSdkModule(_services: Services): SdkModule {
  const router = new Hono<AppEnv>();
  const serve = (path: string, code: string) => {
    const etag = `"${createHash('sha256').update(code).digest('base64url').slice(0, 16)}"`;
    router.get(path, (c) => {
      c.header('ETag', etag);
      c.header('Cache-Control', CACHE_CONTROL);
      if (c.req.header('if-none-match') === etag) return c.body(null, 304);
      c.header('Content-Type', 'text/javascript; charset=utf-8');
      return c.body(code);
    });
  };
  serve('/sdk.js', SDK_BUNDLE);
  serve('/sdk-bar.js', BAR_BUNDLE);

  return { router };
}
