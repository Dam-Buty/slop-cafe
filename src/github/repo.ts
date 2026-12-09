/**
 * Creates a slop's game repository from the template, over the GitHub REST API (native `fetch`).
 *
 * Endpoints (https://docs.github.com/en/rest/repos/repos and .../repos/contents):
 * - `GET /repos/{owner}/{repo}`: does the repo exist?
 * - `POST /repos/{template_owner}/{template_repo}/generate`: create it from the template;
 * - `GET /repos/{owner}/{repo}/contents/{path}`: read `public/slop.json` (base64, with its `sha`);
 * - `PUT /repos/{owner}/{repo}/contents/{path}`: commit the manifest with the slop's slug.
 *
 * Every failure ends in one `error` log line with the slug and the HTTP status; nothing is thrown.
 * The token is only ever sent in the `Authorization` header, never logged.
 * @module
 */

import type { GitHubConfig } from '../config.js';
import type { Slop } from '../contracts/community.js';
import type { Logger } from '../contracts/logger.js';

export const GITHUB_API_URL = 'https://api.github.com';
/** https://docs.github.com/en/rest/about-the-rest-api/api-versions */
export const GITHUB_API_VERSION = '2026-03-10';
/** The manifest of the template, holding the `<slug>` placeholder. */
export const MANIFEST_PATH = 'public/slop.json';
export const SLUG_PLACEHOLDER = '<slug>';
/** Repository descriptions are cut to this length (GitHub rejects very long ones). */
export const MAX_DESCRIPTION_LENGTH = 300;

/** What happened to a slop's repository. */
export type GameRepoOutcome =
  | 'disabled'
  | 'custom-repo'
  | 'exists'
  | 'created'
  | 'created-unchanged'
  | 'failed';

export interface GameRepoOptions {
  config: GitHubConfig;
  logger: Logger;
  /** Overridable for tests. */
  fetch?: typeof fetch;
  /** Overridable for tests (no real waiting). */
  sleep?: (ms: number) => Promise<void>;
  /** Reads of the manifest while the template is being copied. Default 10. */
  pollAttempts?: number;
  /** Delay between two reads, in ms. Default 3000: the wait is bounded by about 30 s. */
  pollDelayMs?: number;
  /** Per-request timeout, in ms. Default 15 000. */
  timeoutMs?: number;
}

/** A GitHub call that did not go as planned. `status` is null for network errors and timeouts. */
class GitHubError extends Error {
  constructor(
    readonly step: string,
    readonly status: number | null,
    detail: string,
  ) {
    super(`${step}: ${detail}`);
    this.name = 'GitHubError';
  }
}

interface ManifestFile {
  sha: string;
  text: string;
}

/** The repo URL `/slop new` records by default for `slug`. */
export function defaultRepoUrl(org: string, slug: string): string {
  return `https://github.com/${org}/${slug}`;
}

/** The premise on one line, cut to {@link MAX_DESCRIPTION_LENGTH}. */
export function repoDescription(premise: string): string {
  const flat = premise.replace(/\s+/g, ' ').trim();
  return flat.length <= MAX_DESCRIPTION_LENGTH
    ? flat
    : `${flat.slice(0, MAX_DESCRIPTION_LENGTH - 1).trimEnd()}…`;
}

/** French commit message of the manifest fix. */
export function manifestCommitMessage(slug: string): string {
  return `Slop ${slug} : le manifeste prend son nom`;
}

/**
 * Makes sure `org/<slug>` exists, created from the template, with the slug in its manifest.
 * Never rejects: every failure is logged and reported as `'failed'`.
 */
export async function ensureGameRepo(
  slop: Slop,
  options: GameRepoOptions,
): Promise<GameRepoOutcome> {
  const { config, logger } = options;
  const { slug } = slop;
  const repo = `${config.org}/${slug}`;

  if (!config.token) {
    logger.info('GITHUB_TOKEN is not set: the game repository is left to the admin', { slug });
    return 'disabled';
  }
  if (!sameUrl(slop.repo_url, defaultRepoUrl(config.org, slug))) {
    logger.info('Custom repository: nothing to create', { slug, repo_url: slop.repo_url });
    return 'custom-repo';
  }

  const api = createApi(config.token, options);
  try {
    if (await api.repoExists(repo)) {
      logger.info('The game repository already exists: left untouched', { slug, repo });
      return 'exists';
    }
    await api.generate(config, slug, repoDescription(slop.premise));
    logger.info('Game repository created from the template', { slug, repo });

    const manifest = await api.waitForManifest(repo);
    if (!manifest.text.includes(SLUG_PLACEHOLDER)) {
      logger.warn(`No "${SLUG_PLACEHOLDER}" in ${MANIFEST_PATH}: left as is`, { slug, repo });
      return 'created-unchanged';
    }
    await api.commitManifest(repo, slug, manifest);
    logger.info('Manifest renamed, the first deploy is on its way', { slug, repo });
    return 'created';
  } catch (error) {
    if (error instanceof GitHubError) {
      logger.error(`Could not create the game repository (${error.message})`, {
        slug,
        repo,
        step: error.step,
        status: error.status,
      });
    } else {
      logger.error('Could not create the game repository', {
        slug,
        repo,
        status: null,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return 'failed';
  }
}

function sameUrl(a: string | null, b: string): boolean {
  if (!a) return false;
  const normalize = (url: string) => url.trim().replace(/\/+$/, '').toLowerCase();
  return normalize(a) === normalize(b);
}

function createApi(token: string, options: GameRepoOptions) {
  const fetchImpl = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const pollAttempts = options.pollAttempts ?? 10;
  const pollDelayMs = options.pollDelayMs ?? 3000;
  const timeoutMs = options.timeoutMs ?? 15_000;

  async function call(step: string, method: string, path: string, body?: unknown) {
    let response: Response;
    try {
      response = await fetchImpl(`${GITHUB_API_URL}${path}`, {
        method,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': GITHUB_API_VERSION,
          'User-Agent': 'slop-cafe',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new GitHubError(step, null, error instanceof Error ? error.message : String(error));
    }
    return response;
  }

  /** Turns an unexpected response into a {@link GitHubError} carrying GitHub's message. */
  async function fail(step: string, response: Response): Promise<never> {
    let detail = `HTTP ${response.status}`;
    try {
      const body = (await response.json()) as { message?: unknown };
      if (typeof body.message === 'string') detail += ` ${body.message}`;
    } catch {
      // Not JSON: the status says enough.
    }
    throw new GitHubError(step, response.status, detail);
  }

  return {
    async repoExists(repo: string): Promise<boolean> {
      const response = await call('check', 'GET', `/repos/${repo}`);
      if (response.status === 200) return true;
      if (response.status === 404) return false;
      return fail('check', response);
    },

    async generate(config: GitHubConfig, name: string, description: string): Promise<void> {
      const response = await call(
        'generate',
        'POST',
        `/repos/${config.org}/${config.templateRepo}/generate`,
        { owner: config.org, name, description, private: false, include_all_branches: false },
      );
      if (response.status !== 201) await fail('generate', response);
    },

    /** The copy of the template is asynchronous: 404 (or 409, empty repo) until it lands. */
    async waitForManifest(repo: string): Promise<ManifestFile> {
      let last: Response | null = null;
      for (let attempt = 1; attempt <= pollAttempts; attempt++) {
        if (attempt > 1) await sleep(pollDelayMs);
        const response = await call(
          'read manifest',
          'GET',
          `/repos/${repo}/contents/${MANIFEST_PATH}`,
        );
        if (response.status === 200) {
          const file = (await response.json()) as { sha?: unknown; content?: unknown };
          if (typeof file.sha !== 'string' || typeof file.content !== 'string') {
            throw new GitHubError('read manifest', 200, `${MANIFEST_PATH} is not a file`);
          }
          return { sha: file.sha, text: Buffer.from(file.content, 'base64').toString('utf8') };
        }
        if (![404, 409].includes(response.status) && response.status < 500) {
          return fail('read manifest', response);
        }
        last = response;
      }
      throw new GitHubError(
        'read manifest',
        last?.status ?? null,
        `${MANIFEST_PATH} still unreadable after ${pollAttempts} attempts`,
      );
    },

    async commitManifest(repo: string, slug: string, manifest: ManifestFile): Promise<void> {
      const text = manifest.text.replaceAll(SLUG_PLACEHOLDER, slug);
      const response = await call(
        'commit manifest',
        'PUT',
        `/repos/${repo}/contents/${MANIFEST_PATH}`,
        {
          message: manifestCommitMessage(slug),
          content: Buffer.from(text, 'utf8').toString('base64'),
          sha: manifest.sha,
        },
      );
      if (response.status !== 200 && response.status !== 201)
        await fail('commit manifest', response);
    },
  };
}
