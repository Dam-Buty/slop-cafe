/**
 * Identity of the current visitor, shared by every HTTP module.
 *
 * Owned by L0, frozen after merge. The auth module (L6) provides the middleware that fills
 * `c.var.viewer`; `src/app.ts` installs it before every other route.
 * @module
 */

import type { Member } from './community.js';

/** Who is making the current HTTP request. */
export interface Viewer {
  /** The logged-in member (Discord OAuth session), or null for an anonymous visitor. */
  member: Member | null;
}

/** The anonymous viewer, used when there is no valid session. */
export const ANONYMOUS_VIEWER: Viewer = Object.freeze({ member: null });

/**
 * Hono environment shared by every router of the app: `new Hono<AppEnv>()`.
 * Handlers read the current visitor with `c.var.viewer`.
 */
export interface AppEnv {
  Variables: {
    viewer: Viewer;
  };
}
