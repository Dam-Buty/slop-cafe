import { Hono } from 'hono';
import { generateSignedCookie } from 'hono/cookie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCommunityRepo } from '../community/index.js';
import type { MeResponse } from '../contracts/api.js';
import type { AppEnv } from '../contracts/identity.js';
import type { Services } from '../contracts/modules.js';
import { openDatabases, runMigrations } from '../db.js';
import { createEventStore } from '../events/index.js';
import { createTestApp, createTestConfig } from '../testing/index.js';
import { avatarUrl, DISCORD_API_URL, pkceChallenge } from './discord.js';
import { createAuthModule } from './index.js';
import { parseAnonId, SESSION_COOKIE, SESSION_TTL_S, safeReturnPath } from './session.js';

const PUBLIC_URL = 'http://localhost:3000';
const CLIENT_ID = '1111111111';
const CLIENT_SECRET = 'client-secret';
const REDIRECT_URI = `${PUBLIC_URL}/auth/discord/callback`;
const ALICE_ID = '80351110224678912';
const ANON = `anon_${'a1'.repeat(16)}`;
const GAME_PATH = '/play/put-out-the-sun/b/abc1234/?level=2#top';

/**
 * A double of Discord's OAuth endpoints. It checks what a real Discord would check: client
 * credentials, redirect URI, single-use code, and the PKCE verifier against the challenge sent to
 * the authorize URL.
 */
class FakeDiscord {
  user: Record<string, unknown> = {
    id: ALICE_ID,
    username: 'alice',
    global_name: 'Alice',
    avatar: 'abcdef0123',
    discriminator: '0',
  };
  /** Code issued by the consent screen, with the PKCE challenge it was issued for. */
  codes = new Map<string, string>();
  tokenStatus = 200;
  calls: string[] = [];

  /** What the consent screen does: returns the callback query for an authorize URL. */
  consent(authorizeUrl: string, code = 'the-code'): URLSearchParams {
    const url = new URL(authorizeUrl);
    this.codes.set(code, url.searchParams.get('code_challenge') ?? '');
    return new URLSearchParams({ code, state: url.searchParams.get('state') ?? '' });
  }

  fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    this.calls.push(url);
    const headers = new Headers(init?.headers);
    if (url === `${DISCORD_API_URL}/oauth2/token` && init?.method === 'POST') {
      const basic = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');
      if (headers.get('authorization') !== `Basic ${basic}`) {
        return Response.json({ error: 'invalid_client' }, { status: 401 });
      }
      const form = new URLSearchParams(String(init.body));
      const challenge = this.codes.get(form.get('code') ?? '');
      if (
        this.tokenStatus !== 200 ||
        form.get('grant_type') !== 'authorization_code' ||
        form.get('redirect_uri') !== REDIRECT_URI ||
        challenge === undefined ||
        pkceChallenge(form.get('code_verifier') ?? '') !== challenge
      ) {
        return Response.json({ error: 'invalid_grant' }, { status: this.tokenStatus });
      }
      this.codes.delete(form.get('code') ?? '');
      return Response.json({
        access_token: 'access-token',
        token_type: 'Bearer',
        expires_in: 604800,
        scope: 'identify',
      });
    }
    if (url === `${DISCORD_API_URL}/users/@me`) {
      if (headers.get('authorization') !== 'Bearer access-token') {
        return Response.json({ message: '401: Unauthorized' }, { status: 401 });
      }
      return Response.json(this.user);
    }
    return new Response('not found', { status: 404 });
  });
}

/** Minimal cookie jar: keeps `name=value` pairs from `Set-Cookie`, drops deleted ones. */
class Jar {
  private cookies = new Map<string, string>();
  store(res: Response): void {
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split(';');
      const [name, value] = (pair ?? '').split(/=(.*)/s);
      if (!name) continue;
      if (attrs.some((a) => a.trim().toLowerCase() === 'max-age=0') || !value) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }
  }
  has(name: string): boolean {
    return this.cookies.has(name);
  }
  header(): Record<string, string> {
    const cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    return cookie ? { Cookie: cookie } : {};
  }
}

function setup(overrides: Partial<Services> = {}) {
  const discord = new FakeDiscord();
  vi.stubGlobal('fetch', discord.fetch);
  const db = openDatabases(':memory:');
  runMigrations(db);
  const config = createTestConfig({
    publicUrl: PUBLIC_URL,
    discordOAuth: { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, redirectUri: REDIRECT_URI },
    ...overrides.config,
  });
  const { app, services } = createTestApp({
    db,
    community: createCommunityRepo(db.community),
    events: createEventStore(db.events),
    ...overrides,
    config,
  });
  const jar = new Jar();
  const request = async (path: string, init: RequestInit = {}) => {
    const res = await app.request(path, {
      ...init,
      headers: { ...jar.header(), ...(init.headers as Record<string, string>) },
    });
    jar.store(res);
    return res;
  };
  /** Starts a login and goes through Discord's consent screen; returns the callback query. */
  const startLogin = async (query = '') => {
    const res = await request(`/auth/discord${query}`);
    expect(res.status).toBe(302);
    return discord.consent(res.headers.get('location') ?? '');
  };
  const me = async () => (await (await request('/api/me')).json()) as MeResponse;
  return { app, services, discord, jar, request, startLogin, me };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GET /auth/discord', () => {
  it('redirects to Discord with scope identify, a state and a PKCE challenge', async () => {
    const { request, jar } = setup();
    const res = await request('/auth/discord');
    expect(res.status).toBe(302);
    const url = new URL(res.headers.get('location') ?? '');
    expect(`${url.origin}${url.pathname}`).toBe('https://discord.com/oauth2/authorize');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: 'code',
      client_id: CLIENT_ID,
      scope: 'identify',
      redirect_uri: REDIRECT_URI,
      code_challenge_method: 'S256',
    });
    expect(url.searchParams.get('state')).toMatch(/^[\w-]{43}$/);
    expect(url.searchParams.get('code_challenge')).toMatch(/^[\w-]{43}$/);

    const cookie = res.headers.getSetCookie().find((c) => c.startsWith('slop_oauth='));
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/auth/discord');
    expect(cookie).toContain('Max-Age=600');
    expect(cookie).not.toContain('Secure');
    expect(jar.has('slop_oauth')).toBe(true);
  });

  it('uses a fresh state for every attempt', async () => {
    const { startLogin } = setup();
    const first = await startLogin();
    const second = await startLogin();
    expect(first.get('state')).not.toBe(second.get('state'));
  });

  it('answers 503 when Discord login is not configured', async () => {
    const { request } = setup({ config: createTestConfig({ discordOAuth: null }) });
    expect((await request('/auth/discord')).status).toBe(503);
    expect((await request('/auth/discord/callback?code=x&state=y')).status).toBe(503);
    expect(await (await request('/api/me')).json()).toEqual({ connected: false, player: null });
  });
});

describe('Discord login: full flow', () => {
  it('logs in, upserts the member, sets the session and goes back to the game', async () => {
    const { request, startLogin, me, services, discord } = setup();
    expect(await me()).toEqual({ connected: false, player: null });

    const callback = await startLogin(`?return_to=${encodeURIComponent(GAME_PATH)}`);
    const res = await request(`/auth/discord/callback?${callback}`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(GAME_PATH);

    const setCookies = res.headers.getSetCookie();
    const session = setCookies.find((c) => c.startsWith(`${SESSION_COOKIE}=`));
    expect(session).toContain('HttpOnly');
    expect(session).toContain('SameSite=Lax');
    expect(session).toContain('Path=/');
    expect(session).toContain(`Max-Age=${SESSION_TTL_S}`);
    // The pending login is single-use.
    expect(setCookies.some((c) => c.startsWith('slop_oauth=;') && c.includes('Max-Age=0'))).toBe(
      true,
    );

    expect(await services.community.getMember(ALICE_ID)).toMatchObject({
      discord_user_id: ALICE_ID,
      username: 'Alice',
      avatar_url: `https://cdn.discordapp.com/avatars/${ALICE_ID}/abcdef0123.png?size=128`,
    });
    expect(await me()).toEqual({
      connected: true,
      player: {
        id: ALICE_ID,
        name: 'Alice',
        avatar_url: `https://cdn.discordapp.com/avatars/${ALICE_ID}/abcdef0123.png?size=128`,
      },
    });
    expect(discord.calls).toEqual([
      `${DISCORD_API_URL}/oauth2/token`,
      `${DISCORD_API_URL}/users/@me`,
    ]);
  });

  it('updates the member on the next login', async () => {
    const { request, startLogin, me, discord } = setup();
    await request(`/auth/discord/callback?${await startLogin()}`);
    discord.user = { ...discord.user, global_name: null, username: 'alice_renamed' };
    await request(`/auth/discord/callback?${await startLogin()}`);
    expect((await me()).player?.name).toBe('alice_renamed');
  });

  it('links the anonymous id: past anonymous events count for the member', async () => {
    const { request, startLogin, services } = setup();
    const t = Date.now();
    await services.events.append([
      {
        slop: 'sun',
        build: 'abc1234',
        player: ANON,
        type: 'score',
        ts: t,
        payload: { name: 'l', value: 7 },
      },
      {
        slop: 'sun',
        build: 'abc1234',
        player: ANON,
        type: 'score',
        ts: t,
        payload: { name: 'l', value: 5 },
      },
    ]);
    const board = () =>
      services.events.leaderboard({
        slop: 'sun',
        event: 'score',
        field: 'value',
        order: 'desc',
        aggregate: 'sum',
      });
    expect(await board()).toEqual([]); // anonymous players are not ranked

    const res = await request(`/auth/discord/callback?${await startLogin(`?anon_id=${ANON}`)}`);
    expect(res.status).toBe(302);
    expect(await board()).toEqual([{ rank: 1, player: ALICE_ID, value: 12 }]);
  });

  it('ignores an anon_id that is not an SDK id', async () => {
    const { request, startLogin, services } = setup();
    const link = vi.spyOn(services.events, 'linkAnonymousPlayer');
    await request(`/auth/discord/callback?${await startLogin('?anon_id=123456789012345678')}`);
    await request(`/auth/discord/callback?${await startLogin('?anon_id=anon_%3Cscript%3E')}`);
    expect(link).not.toHaveBeenCalled();
  });

  it('still logs in when linking the anonymous id fails', async () => {
    const { request, startLogin, services, me } = setup();
    vi.spyOn(services.events, 'linkAnonymousPlayer').mockRejectedValue(new Error('disk full'));
    const res = await request(`/auth/discord/callback?${await startLogin(`?anon_id=${ANON}`)}`);
    expect(res.status).toBe(302);
    expect((await me()).connected).toBe(true);
  });

  it('marks cookies Secure in production', async () => {
    const { request, startLogin } = setup({
      config: createTestConfig({
        env: 'production',
        publicUrl: PUBLIC_URL,
        discordOAuth: {
          clientId: CLIENT_ID,
          clientSecret: CLIENT_SECRET,
          redirectUri: REDIRECT_URI,
        },
      }),
    });
    const start = await request('/auth/discord');
    expect(start.headers.getSetCookie()[0]).toContain('Secure');
    const res = await request(`/auth/discord/callback?${await startLogin()}`);
    const session = res.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`));
    expect(session).toContain('Secure');
  });

  it('uses the default avatar when the user has none', () => {
    expect(
      avatarUrl({
        id: ALICE_ID,
        username: 'a',
        global_name: null,
        avatar: null,
        discriminator: '0',
      }),
    ).toBe(
      `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(ALICE_ID) >> 22n) % 6n)}.png`,
    );
    expect(
      avatarUrl({
        id: ALICE_ID,
        username: 'a',
        global_name: null,
        avatar: null,
        discriminator: '1337',
      }),
    ).toBe('https://cdn.discordapp.com/embed/avatars/2.png');
  });
});

describe('Discord login: CSRF state and failures', () => {
  it('rejects a callback whose state does not match the pending login', async () => {
    const { request, startLogin, discord, jar } = setup();
    const callback = await startLogin();
    callback.set('state', 'forged-state');
    const res = await request(`/auth/discord/callback?${callback}`);
    expect(res.status).toBe(400);
    expect(jar.has(SESSION_COOKIE)).toBe(false);
    expect(discord.fetch).not.toHaveBeenCalled();
  });

  it('rejects a callback without a pending login (CSRF: victim never started a login)', async () => {
    const attacker = setup();
    const callback = await attacker.startLogin();
    const victim = setup();
    const res = await victim.request(`/auth/discord/callback?${callback}`);
    expect(res.status).toBe(400);
    expect(victim.jar.has(SESSION_COOKIE)).toBe(false);
  });

  it('rejects a tampered pending-login cookie', async () => {
    const { app, startLogin, jar } = setup();
    const callback = await startLogin();
    const cookie = jar.header().Cookie ?? '';
    const tampered = cookie.replace(/slop_oauth=([^;]*)/, (_m, v: string) => `slop_oauth=x${v}`);
    const res = await app.request(`/auth/discord/callback?${callback}`, {
      headers: { Cookie: tampered },
    });
    expect(res.status).toBe(400);
  });

  it('rejects a callback without state', async () => {
    const { request, startLogin } = setup();
    const callback = await startLogin();
    callback.delete('state');
    expect((await request(`/auth/discord/callback?${callback}`)).status).toBe(400);
  });

  it('cannot replay a pending login once used', async () => {
    const { app, request, startLogin, jar } = setup();
    const callback = await startLogin();
    const cookie = jar.header().Cookie ?? '';
    expect((await request(`/auth/discord/callback?${callback}`)).status).toBe(302);
    // Even with the old cookie, Discord refuses the already used code.
    const res = await app.request(`/auth/discord/callback?${callback}`, {
      headers: { Cookie: cookie },
    });
    expect(res.status).toBe(502);
  });

  it('goes back to the game, still anonymous, when the user declines', async () => {
    const { request, startLogin, discord, me } = setup();
    const callback = await startLogin(`?return_to=${encodeURIComponent(GAME_PATH)}`);
    const res = await request(
      `/auth/discord/callback?error=access_denied&state=${callback.get('state')}`,
    );
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(GAME_PATH);
    expect(discord.fetch).not.toHaveBeenCalled();
    expect((await me()).connected).toBe(false);
  });

  it('answers 502 when Discord refuses the code', async () => {
    const { request, startLogin, discord, me, services } = setup();
    discord.tokenStatus = 400;
    const res = await request(`/auth/discord/callback?${await startLogin()}`);
    expect(res.status).toBe(502);
    expect(await services.community.getMember(ALICE_ID)).toBeNull();
    expect((await me()).connected).toBe(false);
  });

  it('answers 502 when Discord is unreachable', async () => {
    const { request, startLogin, discord } = setup();
    discord.fetch.mockRejectedValueOnce(new TypeError('fetch failed'));
    expect((await request(`/auth/discord/callback?${await startLogin()}`)).status).toBe(502);
  });

  it('answers 400 when the code is missing', async () => {
    const { request, startLogin } = setup();
    const callback = await startLogin();
    callback.delete('code');
    expect((await request(`/auth/discord/callback?${callback}`)).status).toBe(400);
  });
});

describe('session cookie and GET /api/me', () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(async () => {
    ctx = setup();
    await ctx.request(`/auth/discord/callback?${await ctx.startLogin()}`);
  });

  const signed = async (value: string) => {
    const cookie = await generateSignedCookie(
      SESSION_COOKIE,
      value,
      ctx.services.config.sessionSecret,
    );
    return cookie.split(';')[0] ?? '';
  };

  it('is not cached', async () => {
    const res = await ctx.request('/api/me');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('exposes the viewer to other modules through c.var.viewer', async () => {
    // What app.ts does: identify runs before every other module's routes.
    const seen: unknown[] = [];
    const app = new Hono<AppEnv>();
    app.use('*', createAuthModule(ctx.services).identify);
    app.get('/other-module', (c) => {
      seen.push(c.var.viewer.member?.discord_user_id ?? null);
      return c.body(null, 204);
    });
    await app.request('/other-module', { headers: ctx.jar.header() });
    await app.request('/other-module');
    expect(seen).toEqual([ALICE_ID, null]);
  });

  it('treats a tampered session as anonymous', async () => {
    const forged = `${SESSION_COOKIE}=${encodeURIComponent(`999:${Date.now() / 1000 + 3600}.AAAA`)}`;
    const res = await ctx.app.request('/api/me', { headers: { Cookie: forged } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ connected: false, player: null });
  });

  it('treats an expired session as anonymous', async () => {
    const cookie = await signed(`${ALICE_ID}:${Math.floor(Date.now() / 1000) - 1}`);
    const res = await ctx.app.request('/api/me', { headers: { Cookie: cookie } });
    expect((await res.json()) as MeResponse).toEqual({ connected: false, player: null });
  });

  it('accepts a valid session signed with the secret', async () => {
    const cookie = await signed(`${ALICE_ID}:${Math.floor(Date.now() / 1000) + 60}`);
    const res = await ctx.app.request('/api/me', { headers: { Cookie: cookie } });
    expect(((await res.json()) as MeResponse).connected).toBe(true);
  });

  it('treats a session of an unknown member as anonymous', async () => {
    const cookie = await signed(`123456789:${Math.floor(Date.now() / 1000) + 60}`);
    const res = await ctx.app.request('/api/me', { headers: { Cookie: cookie } });
    expect(((await res.json()) as MeResponse).connected).toBe(false);
  });

  it('never fails a request when the member lookup throws', async () => {
    vi.spyOn(ctx.services.community, 'getMember').mockRejectedValue(new Error('db locked'));
    const res = await ctx.request('/api/me');
    expect(res.status).toBe(200);
    expect(((await res.json()) as MeResponse).connected).toBe(false);
  });

  it('POST /auth/logout clears the session (204)', async () => {
    expect((await ctx.me()).connected).toBe(true);
    const res = await ctx.request('/auth/logout', { method: 'POST' });
    expect(res.status).toBe(204);
    const cleared = res.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`));
    expect(cleared).toContain('Max-Age=0');
    expect(cleared).toContain('Path=/');
    expect((await ctx.me()).connected).toBe(false);
  });

  it('POST /auth/logout?return_to= redirects (303) to a local path only', async () => {
    const res = await ctx.request(`/auth/logout?return_to=${encodeURIComponent('/play/x')}`, {
      method: 'POST',
    });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/play/x');
    const evil = await ctx.request('/auth/logout?return_to=https://evil.example', {
      method: 'POST',
    });
    expect(evil.headers.get('location')).toBe('/');
  });
});

describe('return_to and anon_id sanitising', () => {
  it.each([
    [undefined, '/'],
    ['', '/'],
    ['/', '/'],
    [GAME_PATH, GAME_PATH],
    ['/play/x?a=1&b=%2F', '/play/x?a=1&b=%2F'],
    ['https://evil.example/', '/'],
    ['//evil.example/', '/'],
    ['/\\evil.example/', '/'],
    ['/\t/evil.example/', '/'],
    ['/.//evil.example/', '/'],
    ['javascript:alert(1)', '/'],
    ['play/x', '/'],
    [`/${'a'.repeat(2000)}`, '/'],
  ])('safeReturnPath(%j) = %j', (raw, expected) => {
    expect(safeReturnPath(raw, PUBLIC_URL)).toBe(expected);
  });

  it('redirects to / after login when return_to is not local', async () => {
    const { request, startLogin } = setup();
    const callback = await startLogin('?return_to=https://evil.example/');
    const res = await request(`/auth/discord/callback?${callback}`);
    expect(res.headers.get('location')).toBe('/');
  });

  it.each([
    [ANON, ANON],
    ['anon_', null],
    ['123456789012345678', null],
    [`anon_${'x'.repeat(60)}`, null],
    ['anon_a b', null],
    [undefined, null],
  ])('parseAnonId(%j) = %j', (raw, expected) => {
    expect(parseAnonId(raw)).toBe(expected);
  });
});
