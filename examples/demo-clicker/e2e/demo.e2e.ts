/**
 * End-to-end test of the whole chain, with the demo game:
 *
 * 1. starts the real backend (`createServices` + `createApp`, file databases in a temp dir), with
 *    DeepSeek doubled at the HTTP level (the real DeepSeek client runs against a fake answer);
 * 2. copies the game into a fresh git repository, as if created from the template: only the slug
 *    changes, the initial commit predates the slop and later commits are credited;
 * 3. deploys it exactly like `.github/workflows/deploy.yml`: `npm run build`, then
 *    `scripts/deploy.sh` (commits.json, tar, curl);
 * 4. plays to 100 drops in Chromium as a logged-in member, then checks the events in `events.db`,
 *    the leaderboard, the goals and the credits (in the API and on the end screen), and the
 *    slop-cafe bar: update check, save export/import/reset, history.
 *
 * Run it with `npm run test:e2e` (needs `npm ci --prefix examples/demo-clicker` and
 * `npx playwright install chromium`).
 */

import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { type ServerType, serve } from '@hono/node-server';
import { Hono } from 'hono';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp, createServices } from '../../../src/app.js';
import { SESSION_COOKIE, setSession } from '../../../src/auth/session.js';
import { loadConfig } from '../../../src/config.js';
import type {
  CreditsResponse,
  GoalsResponse,
  LeaderboardResponse,
  ServedManifestResponse,
  SlopDetailResponse,
} from '../../../src/contracts/api.js';
import type { SlopEvent } from '../../../src/contracts/events.js';
import type { Services } from '../../../src/contracts/modules.js';
import { createLogger } from '../../../src/logger.js';

const run = promisify(execFile);

/**
 * Environment of the build and deploy commands: the CI's, not vitest's (`NODE_ENV=test` would make
 * `vite build` produce a development build).
 */
const ciEnv = (): NodeJS.ProcessEnv => {
  const { NODE_ENV: _nodeEnv, VITEST: _vitest, ...env } = process.env;
  return env;
};

const GAME_DIR = fileURLToPath(new URL('..', import.meta.url));
/** A slug other than the demo's: a repo created from the template only changes this. */
const SLUG = 'cafe-e2e';
const MEMBER = { discord_user_id: '123456789012345678', username: 'Testeuse' };
const DEPLOY_TOKEN = 'e2e-deploy-token-0123456789';
const API_READ_TOKEN = 'e2e-read-token-0123456789';
const DEEPSEEK_URL = 'https://api.deepseek.com/';

/** Requests received by the DeepSeek double. */
const deepseekRequests: { model: string; prompt: string }[] = [];

/** Answers like DeepSeek in JSON mode, with a title derived from the contributor's name. */
function fakeDeepSeek(body: string): Response {
  const request = JSON.parse(body) as { model: string; messages: { content: string }[] };
  const prompt = request.messages.map((message) => message.content).join('\n');
  deepseekRequests.push({ model: request.model, prompt });
  const name = /^Intervenant : (.+) \((?:agent IA|humain)\)$/m.exec(prompt)?.[1] ?? '?';
  const content = JSON.stringify({
    job_title: `Barista en chef de ${name}`,
    blurb: `A versé des gouttes pour ${name}.`,
  });
  return Response.json({
    choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
  });
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() =>
        typeof address === 'object' && address ? resolve(address.port) : reject(new Error('port')),
      );
    });
  });
}

/** Polls `check` until it returns a value (not undefined), or fails after `timeoutMs`. */
async function eventually<T>(
  check: () => Promise<T | undefined>,
  what: string,
  timeoutMs = 15_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** The signed session cookie of a member, made by the auth module's own code. */
async function sessionCookie(secret: string, memberId: string): Promise<string> {
  const app = new Hono();
  app.get('/', async (c) => {
    await setSession(c, { secret, secure: false }, memberId, Date.now());
    return c.body(null, 204);
  });
  const header = (await app.request('/')).headers.get('set-cookie') ?? '';
  const value = new RegExp(`^${SESSION_COOKIE}=([^;]+)`).exec(header)?.[1];
  if (!value) throw new Error(`No session cookie in "${header}"`);
  return value;
}

/** Runs git in `cwd` as `author`, at `date`, ignoring the user's hooks and signing config. */
async function git(cwd: string, args: string[], author?: [string, string], date?: Date) {
  const env = ciEnv();
  if (author && date) {
    Object.assign(env, {
      GIT_AUTHOR_NAME: author[0],
      GIT_AUTHOR_EMAIL: author[1],
      GIT_AUTHOR_DATE: date.toISOString(),
      GIT_COMMITTER_NAME: author[0],
      GIT_COMMITTER_EMAIL: author[1],
      GIT_COMMITTER_DATE: date.toISOString(),
    });
  }
  const { stdout } = await run('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, env });
  return stdout.trim();
}

describe('demo-clicker, from deploy to end credits', () => {
  let tmp: string;
  let repo: string;
  let baseUrl: string;
  let services: Services;
  let server: ServerType;
  let browser: Browser;
  let page: Page;
  let hash: string;
  let deployOutput: string;

  const api = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const response = await fetch(`${baseUrl}${path}`, init);
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status} ${await response.text()}`);
    return (await response.json()) as T;
  };

  const deploy = async () =>
    run(join(repo, 'scripts/deploy.sh'), [], {
      cwd: repo,
      env: { ...ciEnv(), SLOP_CAFE_URL: baseUrl, DEPLOY_TOKEN, SLUG },
    });

  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'slop-e2e-'));
    const port = await freePort();
    baseUrl = `http://127.0.0.1:${port}`;

    // --- Backend, with DeepSeek doubled. The DeepSeek client captures `fetch` when the app is
    // created, so the stub goes first.
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.startsWith(DEEPSEEK_URL)) return fakeDeepSeek(String(init?.body));
      return realFetch(input, init);
    });
    const { config } = loadConfig({
      NODE_ENV: 'test',
      LOG_LEVEL: 'warn',
      PORT: String(port),
      PUBLIC_URL: baseUrl,
      DATA_DIR: join(tmp, 'data'),
      DEPLOY_TOKEN,
      API_READ_TOKEN,
      SESSION_SECRET: 'e2e-session-secret-0123456789abcdef',
      DEEPSEEK_API_KEY: 'sk-e2e-fake',
    });
    services = createServices(config, createLogger(config.logLevel));
    const { app } = createApp(services);
    server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });

    // --- The slop, as `/slop new` would create it, and a member who logged in once.
    const slop = await services.community.createSlop({
      slug: SLUG,
      title: 'Café e2e',
      premise: 'Remplir une tasse de café, une goutte à la fois.',
      status: 'active',
    });
    await services.community.upsertMember(MEMBER);
    const slopStart = Date.parse(slop.created_at);

    // --- The game's repository: a copy of the demo, as if created from the template.
    repo = join(tmp, SLUG);
    const skipped = new Set(['node_modules', 'dist', 'e2e', 'commits.json', 'build.tgz']);
    await cp(GAME_DIR, repo, {
      recursive: true,
      filter: (source) => !skipped.has(basename(source)),
    });
    const manifestPath = join(repo, 'public/slop.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { slop: string };
    await writeFile(manifestPath, `${JSON.stringify({ ...manifest, slop: SLUG }, null, 2)}\n`);

    await git(repo, ['init', '--quiet', '-b', 'main']);
    await git(repo, ['add', '.']);
    // Before the slop started: not credited.
    await git(
      repo,
      ['commit', '--quiet', '--no-verify', '-m', 'Initial commit'],
      ['Ancien Gabarit', 'template@example.com'],
      new Date('2020-01-01T00:00:00Z'),
    );
    await git(
      repo,
      [
        'commit',
        '--quiet',
        '--no-verify',
        '--allow-empty',
        '-m',
        'Ajoute la tasse et le compteur de gouttes\n\nCo-Authored-By: Claude <noreply@anthropic.com>',
      ],
      ['Alice', 'alice@example.com'],
      new Date(slopStart + 2_000),
    );
    await git(
      repo,
      ['commit', '--quiet', '--no-verify', '--allow-empty', '-m', 'Écran de fin avec le générique'],
      ['Bob', 'bob@example.com'],
      new Date(slopStart + 3_000),
    );
    hash = await git(repo, ['rev-parse', 'HEAD']);
    // Stands for `npm ci`, after the commits so that git never sees it.
    await symlink(join(GAME_DIR, 'node_modules'), join(repo, 'node_modules'), 'dir');

    // --- Deploy, like the workflow.
    await run('npm', ['run', 'build'], { cwd: repo, env: ciEnv() });
    deployOutput = (await deploy()).stdout;

    browser = await chromium.launch();
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await browser?.close();
    await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
    services?.db.community.close();
    services?.db.events.close();
    if (tmp) await rm(tmp, { recursive: true, force: true });
  });

  it('deploys the build as the current one, with its notes', async () => {
    expect(deployOutput).toContain(`playable at ${baseUrl}/play/${SLUG}/b/${hash}/`);
    const detail = await api<SlopDetailResponse>(`/api/slops/${SLUG}`);
    expect(detail.slop.current_build_hash).toBe(hash);
    expect(detail.builds).toEqual([
      expect.objectContaining({ hash, notes: 'Écran de fin avec le générique' }),
    ]);
    expect(detail.manifest?.slop).toBe(SLUG);

    // Running the workflow again for the same commit is not an error.
    expect((await deploy()).stdout).toContain('already deployed');
  });

  it('computes the credits with DeepSeek, without leaking e-mails', async () => {
    const { credits } = await eventually(async () => {
      const body = await api<CreditsResponse>(`/api/slops/${SLUG}/credits`);
      return body.credits.length === 3 ? body : undefined;
    }, 'the credits');

    expect(credits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Alice', kind: 'human', commits: 1 }),
        expect.objectContaining({ name: 'Bob', kind: 'human', commits: 1 }),
        expect.objectContaining({ name: 'Claude', kind: 'agent', commits: 1 }),
      ]),
    );
    for (const credit of credits) {
      expect(credit.job_title).toBe(`Barista en chef de ${credit.name}`);
    }
    expect(JSON.stringify(credits)).not.toContain('@');

    // One call per contributor, with the premise and the commit messages but no address.
    expect(deepseekRequests).toHaveLength(3);
    for (const request of deepseekRequests) {
      expect(request.model).toBe('deepseek-flash');
      expect(request.prompt).toContain('Remplir une tasse de café');
      expect(request.prompt).not.toMatch(/example\.com|anthropic\.com/);
    }

    // The served manifest carries the same credits.
    const served = await api<ServedManifestResponse>(`/play/${SLUG}/b/${hash}/slop.json`);
    expect(served.credits).toEqual(credits);
  });

  it('plays to 100 drops in the browser, logged in, and shows the end screen', async () => {
    const context = await browser.newContext({ baseURL: baseUrl, acceptDownloads: true });
    await context.addCookies([
      {
        name: SESSION_COOKIE,
        value: await sessionCookie(services.config.sessionSecret, MEMBER.discord_user_id),
        url: baseUrl,
        httpOnly: true,
      },
    ]);
    page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));

    await page.goto(`/play/${SLUG}`);
    expect(page.url()).toBe(`${baseUrl}/play/${SLUG}/b/${hash}/`);
    await page.locator('#player', { hasText: `Joueur : ${MEMBER.username}` }).waitFor();

    for (let i = 0; i < 100; i++) await page.click('#pour');
    expect(await page.textContent('#drops')).toBe('100');
    expect(await page.isDisabled('#pour')).toBe(true);
    await page.locator('#end').waitFor({ state: 'visible' });

    // Leaderboard: the player, first.
    await page.locator('#leaderboard li', { hasText: MEMBER.username }).waitFor();
    expect(await page.textContent('#leaderboard-title')).toBe('Plus rapides');

    // Credits, from Slop.credits().
    await page.locator('#credits li').nth(2).waitFor();
    const credits = await page.locator('#credits li').allTextContents();
    expect(credits).toHaveLength(3);
    expect(credits.join('\n')).toContain('Barista en chef de Alice');
    const agent = await page.locator('#credits li.agent').textContent();
    expect(agent).toContain('Claude');
    expect(agent).toContain('agent');

    expect(errors).toEqual([]);
  });

  it('records the events in events.db, under the member and the build', async () => {
    const events = await eventually(async () => {
      const found = await services.events.query({ slop: SLUG, limit: 1000 });
      return found.some((event) => event.type === 'game_completed') ? found : undefined;
    }, 'game_completed in events.db');

    const ofType = (type: string): SlopEvent[] => events.filter((event) => event.type === type);
    expect(ofType('session_start').length).toBeGreaterThanOrEqual(1);
    expect(ofType('milestone').map((event) => event.payload)).toEqual([
      { name: 'drops-10', value: 10 },
      { name: 'drops-50', value: 50 },
    ]);
    expect(ofType('game_completed')).toHaveLength(1);
    expect(ofType('x.cup_filled')).toHaveLength(1);
    expect(ofType('x.cup_filled')[0]?.payload).toMatchObject({ drops: 100 });
    for (const event of events) {
      expect(event.build).toBe(hash);
      expect(event.player).toBe(MEMBER.discord_user_id);
    }

    // The leaderboard and the community goal, computed from the manifest and the journal.
    const duration = ofType('game_completed')[0]?.payload.duration_s;
    expect(typeof duration).toBe('number');
    const board = await api<LeaderboardResponse>(`/api/slops/${SLUG}/leaderboards/fastest`);
    expect(board.entries).toEqual([
      expect.objectContaining({
        rank: 1,
        player: MEMBER.discord_user_id,
        name: MEMBER.username,
        value: duration,
      }),
    ]);
    const { goals } = await api<GoalsResponse>(`/api/slops/${SLUG}/goals`);
    expect(goals).toEqual([expect.objectContaining({ id: 'cups', value: 1, reached: false })]);

    // The raw read API (for analysis agents) sees the same journal.
    const raw = await api<{ events: SlopEvent[] }>(`/api/events?slop=${SLUG}&type=x.cup_filled`, {
      headers: { Authorization: `Bearer ${API_READ_TOKEN}` },
    });
    expect(raw.events).toHaveLength(1);
  });

  it('shows the meta bar above the game: update check, save, history', async () => {
    // Playwright's CSS locators go through the bar's open shadow root.
    const bar = page.locator('#slop-cafe-bar .bar');
    await bar.waitFor();
    await bar.locator('.update', { hasText: 'à jour' }).waitFor();
    expect(await page.evaluate(() => document.documentElement.style.paddingTop)).toBe('34px');

    // The export button uses the game's own format, through Slop.registerSave().
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      bar.getByRole('button', { name: 'Exporter' }).click(),
    ]);
    expect(download.suggestedFilename()).toBe(`${SLUG}-${hash.slice(0, 7)}.save.json`);
    const savePath = await download.path();
    const save = JSON.parse(await readFile(savePath, 'utf8'));
    expect(save).toMatchObject({ version: 1, drops: 100, cups: 1 });

    await bar.getByRole('button', { name: 'Historique' }).click();
    const dialog = page.locator('#slop-cafe-bar [role="dialog"]');
    await dialog.locator('.build li', { hasText: 'Partie terminée' }).waitFor();
    expect(await dialog.locator('.who').textContent()).toContain(MEMBER.username);
    await dialog.getByRole('button', { name: 'Fermer' }).click();

    page.once('dialog', (confirm) => void confirm.accept());
    await bar.getByRole('button', { name: 'Réinitialiser' }).click();
    await page.locator('#drops', { hasText: /^0$/ }).waitFor();
    expect(await page.isHidden('#end')).toBe(true);

    // Import, through the game's importSave(): back to the full cup.
    await bar.locator('input[type="file"]').setInputFiles(savePath);
    await bar.locator('.status', { hasText: 'Sauvegarde importée' }).waitFor();
    expect(await page.textContent('#drops')).toBe('100');

    // The save survives a reload (localStorage).
    await page.reload();
    await page.locator('#end').waitFor({ state: 'visible' });
    expect(await page.textContent('#drops')).toBe('100');
  });
});
