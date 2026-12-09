/**
 * Cookies of the auth module, both signed with `SESSION_SECRET` (HMAC-SHA256, Hono's signed cookies):
 *
 * - `slop_session`: the logged-in member, `<discord_user_id>:<expiry in s>`. Stateless: nothing is
 *   stored server-side, logging out deletes the cookie.
 * - `slop_oauth`: the pending login (OAuth `state`, PKCE verifier, where to go back, anonymous id),
 *   scoped to `/auth/discord` and valid 10 minutes.
 *
 * Both are `HttpOnly`, `SameSite=Lax` (sent on the top-level redirect back from Discord) and
 * `Secure` in production.
 * @module
 */

import type { Context } from 'hono';
import { deleteCookie, getCookie, getSignedCookie, setSignedCookie } from 'hono/cookie';
import type { CookieOptions } from 'hono/utils/cookie';
import { ANONYMOUS_PLAYER_PREFIX, MAX_PLAYER_ID_LENGTH } from '../contracts/events.js';

export const SESSION_COOKIE = 'slop_session';
export const OAUTH_COOKIE = 'slop_oauth';

/** How long a login lasts. */
export const SESSION_TTL_S = 30 * 24 * 3600;
/** How long the user has to go through Discord's consent screen. */
export const OAUTH_TTL_S = 10 * 60;
/** Longest `return_to` kept; longer ones fall back to `/`. */
export const MAX_RETURN_TO_LENGTH = 1024;

const SNOWFLAKE = /^\d{1,20}$/;
const ANON_ID = new RegExp(
  `^${ANONYMOUS_PLAYER_PREFIX}[A-Za-z0-9_-]{1,${MAX_PLAYER_ID_LENGTH - ANONYMOUS_PLAYER_PREFIX.length}}$`,
);

/** A login in progress, kept in the `slop_oauth` cookie between `/auth/discord` and the callback. */
export interface PendingLogin {
  state: string;
  codeVerifier: string;
  returnTo: string;
  anonId: string | null;
}

export interface CookieSettings {
  secret: string;
  secure: boolean;
}

function options(settings: CookieSettings, path: string, maxAge: number): CookieOptions {
  return { path, maxAge, httpOnly: true, sameSite: 'Lax', secure: settings.secure };
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

export async function setSession(
  c: Context,
  settings: CookieSettings,
  memberId: string,
  nowMs: number,
): Promise<void> {
  const expiresAt = Math.floor(nowMs / 1000) + SESSION_TTL_S;
  await setSignedCookie(
    c,
    SESSION_COOKIE,
    `${memberId}:${expiresAt}`,
    settings.secret,
    options(settings, '/', SESSION_TTL_S),
  );
}

/** The member id of a valid, unexpired session cookie, or null. Never throws. */
export async function readSession(
  c: Context,
  settings: CookieSettings,
  nowMs: number,
): Promise<string | null> {
  try {
    // Cheap check first: most requests (build files, anonymous players) carry no session.
    if (getCookie(c, SESSION_COOKIE) === undefined) return null;
    const value = await getSignedCookie(c, settings.secret, SESSION_COOKIE);
    if (typeof value !== 'string') return null;
    const [memberId, expiresAt, ...rest] = value.split(':');
    if (rest.length > 0 || !memberId || !SNOWFLAKE.test(memberId)) return null;
    if (!(Number(expiresAt) * 1000 > nowMs)) return null;
    return memberId;
  } catch {
    return null;
  }
}

export function clearSession(c: Context, settings: CookieSettings): void {
  deleteCookie(c, SESSION_COOKIE, options(settings, '/', 0));
}

// ---------------------------------------------------------------------------
// Pending OAuth login
// ---------------------------------------------------------------------------

export async function setPendingLogin(
  c: Context,
  settings: CookieSettings,
  pending: PendingLogin,
): Promise<void> {
  await setSignedCookie(
    c,
    OAUTH_COOKIE,
    JSON.stringify(pending),
    settings.secret,
    options(settings, '/auth/discord', OAUTH_TTL_S),
  );
}

/** Reads and deletes the pending login: each one can be used once. Null if missing or tampered with. */
export async function takePendingLogin(
  c: Context,
  settings: CookieSettings,
): Promise<PendingLogin | null> {
  let value: string | false | undefined;
  try {
    value = await getSignedCookie(c, settings.secret, OAUTH_COOKIE);
  } catch {
    value = undefined;
  }
  if (value !== undefined) deleteCookie(c, OAUTH_COOKIE, options(settings, '/auth/discord', 0));
  if (typeof value !== 'string') return null;
  try {
    const parsed = JSON.parse(value) as Partial<PendingLogin>;
    if (
      typeof parsed.state !== 'string' ||
      typeof parsed.codeVerifier !== 'string' ||
      typeof parsed.returnTo !== 'string'
    ) {
      return null;
    }
    return {
      state: parsed.state,
      codeVerifier: parsed.codeVerifier,
      returnTo: parsed.returnTo,
      anonId: typeof parsed.anonId === 'string' ? parsed.anonId : null,
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Input sanitising
// ---------------------------------------------------------------------------

/**
 * A local path to redirect to after login or logout. Anything that could leave the site (absolute
 * URL, `//host`, `/\host`, control characters…) falls back to `/`.
 */
export function safeReturnPath(raw: string | undefined, publicUrl: string): string {
  if (!raw || raw.length > MAX_RETURN_TO_LENGTH || !raw.startsWith('/')) return '/';
  try {
    const base = new URL(publicUrl);
    const url = new URL(raw, base);
    if (url.origin !== base.origin) return '/';
    const path = url.pathname + url.search + url.hash;
    // `new URL` normalises `/./` and backslashes: check again what the browser would see.
    if (!path.startsWith('/') || path.startsWith('//') || path.startsWith('/\\')) return '/';
    return path;
  } catch {
    return '/';
  }
}

/** The SDK's anonymous id if `raw` looks like one, otherwise null. */
export function parseAnonId(raw: string | undefined): string | null {
  return raw && ANON_ID.test(raw) ? raw : null;
}
