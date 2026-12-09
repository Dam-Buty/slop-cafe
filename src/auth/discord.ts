/**
 * Discord OAuth2 client: authorization code grant with PKCE (S256), scope `identify` only.
 *
 * API reference: https://discord.com/developers/docs/topics/oauth2 (authorization URL, token
 * exchange) and https://discord.com/developers/docs/reference#image-formatting (avatars).
 * @module
 */

import { createHash, randomBytes } from 'node:crypto';
import type { DiscordOAuthConfig } from '../config.js';

export const DISCORD_AUTHORIZE_URL = 'https://discord.com/oauth2/authorize';
export const DISCORD_API_URL = 'https://discord.com/api/v10';
export const DISCORD_CDN_URL = 'https://cdn.discordapp.com';

/** The only scope requested: the user's id, username, display name and avatar. */
export const OAUTH_SCOPE = 'identify';

/** The fields of Discord's user object that we use. */
export interface DiscordUser {
  /** Snowflake. */
  id: string;
  /** Unique username. */
  username: string;
  /** Display name, null if the user has not set one. */
  global_name: string | null;
  /** Avatar hash, null for the default avatar. */
  avatar: string | null;
  /** `"0"` for users on the new username system. */
  discriminator?: string;
}

/** Thrown when Discord rejects the code or is unreachable. */
export class DiscordOAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DiscordOAuthError';
  }
}

export interface DiscordOAuthClientOptions {
  config: DiscordOAuthConfig;
  /** Overridable for tests. Default: the global `fetch`, looked up at call time. */
  fetch?: typeof fetch;
  /** Per-request timeout. Default 10 s. */
  timeoutMs?: number;
}

export interface DiscordOAuthClient {
  /** URL of Discord's consent screen for this `state` and PKCE `codeChallenge`. */
  authorizeUrl(state: string, codeChallenge: string): string;
  /** Exchanges the code for an access token, then reads the user. Rejects with {@link DiscordOAuthError}. */
  identify(code: string, codeVerifier: string): Promise<DiscordUser>;
}

export function createDiscordOAuthClient(options: DiscordOAuthClientOptions): DiscordOAuthClient {
  const { config } = options;
  const doFetch: typeof fetch = options.fetch ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? 10_000;

  const call = async (url: string, init: RequestInit, what: string): Promise<unknown> => {
    let res: Response;
    try {
      res = await doFetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      throw new DiscordOAuthError(`${what}: ${error instanceof Error ? error.message : error}`);
    }
    if (!res.ok) {
      // Discord's OAuth errors are `{ error, error_description }`: no secret in them.
      const body = await res.text().catch(() => '');
      throw new DiscordOAuthError(`${what}: HTTP ${res.status} ${body.slice(0, 200)}`);
    }
    try {
      return await res.json();
    } catch {
      throw new DiscordOAuthError(`${what}: invalid JSON`);
    }
  };

  return {
    authorizeUrl(state, codeChallenge) {
      const params = new URLSearchParams({
        response_type: 'code',
        client_id: config.clientId,
        scope: OAUTH_SCOPE,
        state,
        redirect_uri: config.redirectUri,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      });
      return `${DISCORD_AUTHORIZE_URL}?${params}`;
    },

    async identify(code, codeVerifier) {
      const basic = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64');
      const token = await call(
        `${DISCORD_API_URL}/oauth2/token`,
        {
          method: 'POST',
          headers: {
            Authorization: `Basic ${basic}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            redirect_uri: config.redirectUri,
            code_verifier: codeVerifier,
          }),
        },
        'Token exchange',
      );
      const accessToken = (token as { access_token?: unknown } | null)?.access_token;
      if (typeof accessToken !== 'string' || !accessToken) {
        throw new DiscordOAuthError('Token exchange: no access_token in response');
      }

      const user = (await call(
        `${DISCORD_API_URL}/users/@me`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
        'User lookup',
      )) as Partial<DiscordUser> | null;
      if (
        typeof user?.id !== 'string' ||
        !/^\d{1,20}$/.test(user.id) ||
        typeof user.username !== 'string'
      ) {
        throw new DiscordOAuthError('User lookup: unexpected user object');
      }
      return {
        id: user.id,
        username: user.username,
        global_name: typeof user.global_name === 'string' ? user.global_name : null,
        avatar: typeof user.avatar === 'string' ? user.avatar : null,
        discriminator: typeof user.discriminator === 'string' ? user.discriminator : undefined,
      };
    },
  };
}

/** Name shown on the site: the display name if set, otherwise the username. */
export function displayName(user: DiscordUser): string {
  return user.global_name?.trim() || user.username;
}

/** CDN URL of the user's avatar, or of their default avatar when they have none. */
export function avatarUrl(user: DiscordUser): string {
  if (user.avatar) {
    return `${DISCORD_CDN_URL}/avatars/${user.id}/${user.avatar}.png?size=128`;
  }
  // Legacy accounts (discriminator other than "0") use `discriminator % 5`, migrated ones `(id >> 22) % 6`.
  const legacy = /^\d+$/.test(user.discriminator ?? '') && user.discriminator !== '0';
  const index = legacy ? Number(user.discriminator) % 5 : Number((BigInt(user.id) >> 22n) % 6n);
  return `${DISCORD_CDN_URL}/embed/avatars/${index}.png`;
}

/** A random URL-safe token (OAuth `state`, PKCE verifier). */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** PKCE S256 challenge of a verifier. */
export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}
