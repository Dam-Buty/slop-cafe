/**
 * Auth module (L6): Discord OAuth login, session cookie, `GET /api/me`, identity middleware.
 *
 * - `discord.ts`: the Discord OAuth2 client (authorization code + PKCE, scope `identify`);
 * - `session.ts`: the signed session and pending-login cookies, `return_to` and `anon_id` checks.
 *
 * Login flow: `GET /auth/discord?return_to=&anon_id=` stores a pending login (random `state`, PKCE
 * verifier) in a signed cookie and redirects to Discord. `GET /auth/discord/callback` checks `state`
 * against that cookie, exchanges the code, upserts the member, links the SDK's anonymous id to them
 * (their past anonymous events then count for the member), sets the session cookie and redirects
 * back to `return_to`.
 * @module
 */

import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { MeResponse } from '../contracts/api.js';
import type { ApiErrorBody } from '../contracts/errors.js';
import { ValidationError } from '../contracts/errors.js';
import { ANONYMOUS_VIEWER, type AppEnv } from '../contracts/identity.js';
import type { AuthModule, Services } from '../contracts/modules.js';
import {
  avatarUrl,
  createDiscordOAuthClient,
  type DiscordOAuthClient,
  displayName,
  pkceChallenge,
  randomToken,
} from './discord.js';
import {
  type CookieSettings,
  clearSession,
  parseAnonId,
  readSession,
  safeReturnPath,
  setPendingLogin,
  setSession,
  takePendingLogin,
} from './session.js';

export { safeReturnPath } from './session.js';

export interface AuthModuleOptions {
  /** Overrides the HTTP client used to talk to Discord (tests). Default: the global `fetch`. */
  fetch?: typeof fetch;
  /** Clock, in ms (tests). */
  now?: () => number;
}

export function createAuthModule(services: Services, options: AuthModuleOptions = {}): AuthModule {
  const { config, community, events } = services;
  const logger = services.logger.child('auth');
  const now = options.now ?? Date.now;
  const cookies: CookieSettings = {
    secret: config.sessionSecret,
    secure: config.env === 'production',
  };
  const discord: DiscordOAuthClient | null = config.discordOAuth
    ? createDiscordOAuthClient({ config: config.discordOAuth, fetch: options.fetch })
    : null;

  const identify = createMiddleware<AppEnv>(async (c, next) => {
    let viewer = ANONYMOUS_VIEWER;
    try {
      const memberId = await readSession(c, cookies, now());
      const member = memberId ? await community.getMember(memberId) : null;
      if (member) viewer = { member };
    } catch (error) {
      // An unreadable session never blocks a request: the visitor is just anonymous.
      logger.warn('Could not resolve the session', { error });
    }
    c.set('viewer', viewer);
    await next();
  });

  const router = new Hono<AppEnv>();

  const loginDisabled = () =>
    ({
      error: { code: 'internal', message: 'Discord login is not configured on this server' },
    }) satisfies ApiErrorBody;

  router.get('/auth/discord', async (c) => {
    if (!discord) return c.json(loginDisabled(), 503);
    const state = randomToken();
    const codeVerifier = randomToken();
    await setPendingLogin(c, cookies, {
      state,
      codeVerifier,
      returnTo: safeReturnPath(c.req.query('return_to'), config.publicUrl),
      anonId: parseAnonId(c.req.query('anon_id')),
    });
    c.header('Cache-Control', 'no-store');
    return c.redirect(discord.authorizeUrl(state, pkceChallenge(codeVerifier)), 302);
  });

  router.get('/auth/discord/callback', async (c) => {
    if (!discord) return c.json(loginDisabled(), 503);
    c.header('Cache-Control', 'no-store');

    const pending = await takePendingLogin(c, cookies);
    const state = c.req.query('state');
    if (!pending || !state || !sameToken(state, pending.state)) {
      throw new ValidationError('Invalid or expired login attempt, please log in again');
    }

    // The user declined on Discord's consent screen: back to the game, still anonymous.
    if (c.req.query('error')) return c.redirect(pending.returnTo, 302);

    const code = c.req.query('code');
    if (!code) throw new ValidationError('Missing OAuth code');

    let user: Awaited<ReturnType<DiscordOAuthClient['identify']>>;
    try {
      user = await discord.identify(code, pending.codeVerifier);
    } catch (error) {
      logger.warn('Discord login failed', { error });
      return c.json<ApiErrorBody>(
        { error: { code: 'internal', message: 'Discord login failed, please try again' } },
        502,
      );
    }

    const member = await community.upsertMember({
      discord_user_id: user.id,
      username: displayName(user),
      avatar_url: avatarUrl(user),
    });

    if (pending.anonId) {
      try {
        await events.linkAnonymousPlayer(pending.anonId, member.discord_user_id);
      } catch (error) {
        // Linking is a bonus: it must never prevent the login.
        logger.warn('Could not link the anonymous player', { error });
      }
    }

    await setSession(c, cookies, member.discord_user_id, now());
    logger.info('Member logged in', { member: member.discord_user_id });
    return c.redirect(pending.returnTo, 302);
  });

  router.post('/auth/logout', (c) => {
    clearSession(c, cookies);
    c.header('Cache-Control', 'no-store');
    const returnTo = c.req.query('return_to');
    // A plain HTML form can log out and come back with `?return_to=`; `fetch` callers get a 204.
    if (returnTo !== undefined) return c.redirect(safeReturnPath(returnTo, config.publicUrl), 303);
    return c.body(null, 204);
  });

  router.get('/api/me', (c) => {
    c.header('Cache-Control', 'no-store');
    const { member } = c.var.viewer;
    if (!member) return c.json<MeResponse>({ connected: false, player: null });
    return c.json<MeResponse>({
      connected: true,
      player: {
        id: member.discord_user_id,
        name: member.username,
        avatar_url: member.avatar_url,
      },
    });
  });

  return { router, identify };
}

/** Constant-time comparison of two tokens. */
function sameToken(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}
