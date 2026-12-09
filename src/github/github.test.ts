import { describe, expect, it, vi } from 'vitest';
import type { GitHubConfig } from '../config.js';
import type { Slop } from '../contracts/community.js';
import type { LogFields, Logger } from '../contracts/logger.js';
import { createTestConfig, createTestServices } from '../testing/index.js';
import { startGitHub } from './index.js';
import {
  ensureGameRepo,
  GITHUB_API_URL,
  GITHUB_API_VERSION,
  MAX_DESCRIPTION_LENGTH,
  manifestCommitMessage,
  repoDescription,
} from './repo.js';

const TOKEN = 'github_pat_SECRET_do_not_log';
const CONFIG: GitHubConfig = {
  token: TOKEN,
  org: 'Slop-Cafe',
  templateRepo: 'slop-template',
  webhookSecret: null,
};
const TEMPLATE_MANIFEST = `{\n  "slop": "<slug>",\n  "events": {}\n}\n`;

function slopFixture(overrides: Partial<Slop> = {}): Slop {
  return {
    id: 1,
    slug: 'put-out-the-sun',
    title: 'Éteindre le soleil',
    premise: 'éteindre le soleil en commençant par cracher dessus',
    week: '2026-50',
    status: 'draft',
    discord_category_id: '123456789012345678',
    repo_url: 'https://github.com/Slop-Cafe/put-out-the-sun',
    current_build_hash: null,
    created_at: '2026-12-09T10:00:00.000Z',
    ...overrides,
  };
}

interface LogLine {
  level: string;
  message: string;
  fields?: LogFields;
}

function recordingLogger(lines: LogLine[] = []): Logger & { lines: LogLine[] } {
  const at = (level: string) => (message: string, fields?: LogFields) => {
    lines.push({ level, message, fields });
  };
  return {
    lines,
    debug: at('debug'),
    info: at('info'),
    warn: at('warn'),
    error: at('error'),
    child: () => recordingLogger(lines),
  };
}

interface Call {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}

type Route = (call: Call) => Response | Promise<Response>;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
const notFound = () => json(404, { message: 'Not Found' });
const manifestFile = (text = TEMPLATE_MANIFEST) =>
  json(200, {
    type: 'file',
    encoding: 'base64',
    path: 'public/slop.json',
    sha: 'sha-template',
    content: Buffer.from(text).toString('base64'),
  });

/** A fake GitHub: routes keyed by `METHOD /path`, every call recorded. */
function fakeGitHub(routes: Record<string, Route>) {
  const calls: Call[] = [];
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    expect(url.startsWith(GITHUB_API_URL)).toBe(true);
    const call: Call = {
      method: init?.method ?? 'GET',
      path: url.slice(GITHUB_API_URL.length),
      headers: init?.headers as Record<string, string>,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
    };
    calls.push(call);
    const route = routes[`${call.method} ${call.path}`];
    return route ? route(call) : notFound();
  });
  return { fetch: fetchMock, calls };
}

/** The repo does not exist until generated; the manifest appears after `readyAfter` reads. */
function happyGitHub(readyAfter = 0) {
  let reads = 0;
  return fakeGitHub({
    'GET /repos/Slop-Cafe/put-out-the-sun': () => notFound(),
    'POST /repos/Slop-Cafe/slop-template/generate': () =>
      json(201, { full_name: 'Slop-Cafe/put-out-the-sun' }),
    'GET /repos/Slop-Cafe/put-out-the-sun/contents/public/slop.json': () =>
      reads++ < readyAfter ? notFound() : manifestFile(),
    'PUT /repos/Slop-Cafe/put-out-the-sun/contents/public/slop.json': () =>
      json(200, { commit: { sha: 'c0ffee' } }),
  });
}

const writes = (calls: Call[]) => calls.filter((c) => c.method !== 'GET');
const noSleep = async () => {};

describe('ensureGameRepo', () => {
  it('creates the public repo from the template, then commits the slug into slop.json', async () => {
    const github = happyGitHub();
    const logger = recordingLogger();
    const outcome = await ensureGameRepo(slopFixture(), {
      config: CONFIG,
      logger,
      fetch: github.fetch,
      sleep: noSleep,
    });

    expect(outcome).toBe('created');
    expect(github.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /repos/Slop-Cafe/put-out-the-sun',
      'POST /repos/Slop-Cafe/slop-template/generate',
      'GET /repos/Slop-Cafe/put-out-the-sun/contents/public/slop.json',
      'PUT /repos/Slop-Cafe/put-out-the-sun/contents/public/slop.json',
    ]);
    for (const call of github.calls) {
      expect(call.headers).toMatchObject({
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${TOKEN}`,
        'X-GitHub-Api-Version': GITHUB_API_VERSION,
        'User-Agent': 'slop-cafe',
      });
    }
    expect(github.calls[1]?.body).toEqual({
      owner: 'Slop-Cafe',
      name: 'put-out-the-sun',
      description: 'éteindre le soleil en commençant par cracher dessus',
      private: false,
      include_all_branches: false,
    });
    const put = github.calls[3]?.body as { message: string; content: string; sha: string };
    expect(put.message).toBe(manifestCommitMessage('put-out-the-sun'));
    expect(put.message).toBe('Slop put-out-the-sun : le manifeste prend son nom');
    expect(put.sha).toBe('sha-template');
    const committed = Buffer.from(put.content, 'base64').toString('utf8');
    expect(JSON.parse(committed).slop).toBe('put-out-the-sun');
    // Only the placeholder changes: the template's formatting is kept.
    expect(committed).toBe(TEMPLATE_MANIFEST.replace('<slug>', 'put-out-the-sun'));
    expect(logger.lines.filter((l) => l.level === 'error')).toEqual([]);
  });

  it('waits for a slow template copy, then commits', async () => {
    const github = happyGitHub(3);
    const sleep = vi.fn(noSleep);
    const outcome = await ensureGameRepo(slopFixture(), {
      config: CONFIG,
      logger: recordingLogger(),
      fetch: github.fetch,
      sleep,
      pollDelayMs: 2000,
    });

    expect(outcome).toBe('created');
    const reads = github.calls.filter((c) => c.path.endsWith('/contents/public/slop.json'));
    expect(reads.map((c) => c.method)).toEqual(['GET', 'GET', 'GET', 'GET', 'PUT']);
    expect(sleep).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledWith(2000);
  });

  it('gives up after a bounded wait when the copy never lands, with a clear error line', async () => {
    const github = happyGitHub(Number.POSITIVE_INFINITY);
    const logger = recordingLogger();
    const sleep = vi.fn(noSleep);
    const outcome = await ensureGameRepo(slopFixture(), {
      config: CONFIG,
      logger,
      fetch: github.fetch,
      sleep,
      pollAttempts: 4,
    });

    expect(outcome).toBe('failed');
    expect(sleep).toHaveBeenCalledTimes(3);
    expect(github.calls.filter((c) => c.method === 'PUT')).toEqual([]);
    const errors = logger.lines.filter((l) => l.level === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toMatch(/still unreadable after 4 attempts/);
    expect(errors[0]?.fields).toMatchObject({ slug: 'put-out-the-sun', status: 404 });
  });

  it('does nothing without a token', async () => {
    const github = happyGitHub();
    const logger = recordingLogger();
    const outcome = await ensureGameRepo(slopFixture(), {
      config: { ...CONFIG, token: null },
      logger,
      fetch: github.fetch,
    });
    expect(outcome).toBe('disabled');
    expect(github.calls).toEqual([]);
    expect(logger.lines).toEqual([expect.objectContaining({ level: 'info' })]);
  });

  it.each([
    ['another org', 'https://github.com/someone/put-out-the-sun'],
    ['another name', 'https://github.com/Slop-Cafe/sun'],
    ['no repo', null],
  ])('does nothing for a custom repo_url (%s)', async (_label, repoUrl) => {
    const github = happyGitHub();
    const outcome = await ensureGameRepo(slopFixture({ repo_url: repoUrl }), {
      config: CONFIG,
      logger: recordingLogger(),
      fetch: github.fetch,
    });
    expect(outcome).toBe('custom-repo');
    expect(github.calls).toEqual([]);
  });

  it('accepts the default URL with another case or a trailing slash', async () => {
    const github = happyGitHub();
    const outcome = await ensureGameRepo(
      slopFixture({ repo_url: 'https://github.com/slop-cafe/put-out-the-sun/' }),
      { config: CONFIG, logger: recordingLogger(), fetch: github.fetch, sleep: noSleep },
    );
    expect(outcome).toBe('created');
  });

  it('never touches an existing repo', async () => {
    const github = fakeGitHub({
      'GET /repos/Slop-Cafe/put-out-the-sun': () => json(200, { full_name: 'x' }),
    });
    const outcome = await ensureGameRepo(slopFixture(), {
      config: CONFIG,
      logger: recordingLogger(),
      fetch: github.fetch,
    });
    expect(outcome).toBe('exists');
    expect(github.calls).toHaveLength(1);
    expect(writes(github.calls)).toEqual([]);
  });

  it.each([
    [
      401,
      'check',
      { 'GET /repos/Slop-Cafe/put-out-the-sun': () => json(401, { message: 'Bad credentials' }) },
    ],
    [
      403,
      'generate',
      {
        'GET /repos/Slop-Cafe/put-out-the-sun': notFound,
        'POST /repos/Slop-Cafe/slop-template/generate': () =>
          json(403, { message: 'Resource not accessible by personal access token' }),
      },
    ],
    [
      422,
      'generate',
      {
        'GET /repos/Slop-Cafe/put-out-the-sun': notFound,
        'POST /repos/Slop-Cafe/slop-template/generate': () =>
          json(422, { message: 'Repository creation failed.' }),
      },
    ],
    [
      409,
      'commit manifest',
      {
        'GET /repos/Slop-Cafe/put-out-the-sun': notFound,
        'POST /repos/Slop-Cafe/slop-template/generate': () => json(201, {}),
        'GET /repos/Slop-Cafe/put-out-the-sun/contents/public/slop.json': () => manifestFile(),
        'PUT /repos/Slop-Cafe/put-out-the-sun/contents/public/slop.json': () =>
          json(409, { message: 'sha does not match' }),
      },
    ],
  ] as const)(
    'logs HTTP %i at step "%s" as one error line, without the token',
    async (status, step, routes) => {
      const github = fakeGitHub(routes as Record<string, Route>);
      const logger = recordingLogger();
      const outcome = await ensureGameRepo(slopFixture(), {
        config: CONFIG,
        logger,
        fetch: github.fetch,
        sleep: noSleep,
      });

      expect(outcome).toBe('failed');
      const errors = logger.lines.filter((l) => l.level === 'error');
      expect(errors).toHaveLength(1);
      expect(errors[0]?.message).toContain(`HTTP ${status}`);
      expect(errors[0]?.fields).toMatchObject({ slug: 'put-out-the-sun', status, step });
      expect(JSON.stringify(logger.lines)).not.toContain(TOKEN);
    },
  );

  it('logs a network failure without throwing', async () => {
    const logger = recordingLogger();
    const outcome = await ensureGameRepo(slopFixture(), {
      config: CONFIG,
      logger,
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });
    expect(outcome).toBe('failed');
    const errors = logger.lines.filter((l) => l.level === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain('fetch failed');
    expect(errors[0]?.fields).toMatchObject({ slug: 'put-out-the-sun', status: null });
  });

  it('leaves a manifest without placeholder alone', async () => {
    const github = fakeGitHub({
      'GET /repos/Slop-Cafe/put-out-the-sun': notFound,
      'POST /repos/Slop-Cafe/slop-template/generate': () => json(201, {}),
      'GET /repos/Slop-Cafe/put-out-the-sun/contents/public/slop.json': () =>
        manifestFile('{"slop": "put-out-the-sun"}'),
    });
    const outcome = await ensureGameRepo(slopFixture(), {
      config: CONFIG,
      logger: recordingLogger(),
      fetch: github.fetch,
      sleep: noSleep,
    });
    expect(outcome).toBe('created-unchanged');
    expect(github.calls.filter((c) => c.method === 'PUT')).toEqual([]);
  });
});

describe('repoDescription', () => {
  it('flattens and truncates the premise', () => {
    expect(repoDescription('  vider un trou noir\n à la petite cuillère ')).toBe(
      'vider un trou noir à la petite cuillère',
    );
    const long = repoDescription('cracher '.repeat(100));
    expect(long).toHaveLength(MAX_DESCRIPTION_LENGTH);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('startGitHub', () => {
  it('creates the repo on slop.created, and a GitHub outage does not reach the emitter', async () => {
    const logger = recordingLogger();
    const services = createTestServices({ config: createTestConfig({ github: CONFIG }), logger });

    const github = happyGitHub();
    const stop = startGitHub(services, { fetch: github.fetch, sleep: noSleep });
    await services.bus.emit('slop.created', { slop: slopFixture(), channels: [] });
    expect(github.calls.map((c) => c.method)).toEqual(['GET', 'POST', 'GET', 'PUT']);
    stop();

    startGitHub(services, {
      fetch: async () => new Response('oops', { status: 503 }),
      sleep: noSleep,
    });
    await expect(
      services.bus.emit('slop.created', { slop: slopFixture(), channels: [] }),
    ).resolves.toBeUndefined();
    expect(logger.lines.filter((l) => l.level === 'error')).toEqual([
      expect.objectContaining({
        message: expect.stringContaining('HTTP 503'),
        fields: expect.objectContaining({ slug: 'put-out-the-sun', status: 503 }),
      }),
    ]);
  });
});
