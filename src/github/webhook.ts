/**
 * `POST /api/github/webhook` (#38): the organization webhook of the game repositories. Issues
 * opened and pull requests merged are put on the bus (`issue.opened`, `pull_request.merged`), and
 * the Discord bot writes them in the slop's `logbook`, off the request path.
 *
 * GitHub docs (https://docs.github.com/en/webhooks):
 * - every delivery carries `X-GitHub-Event` (`issues`, `pull_request`, `ping`…) and, when the hook
 *   has a secret, `X-Hub-Signature-256: sha256=<HMAC-SHA256 hex digest of the raw body>`;
 * - `issues` with `action: "opened"`: `issue.{number,title,html_url,user.login}`;
 * - `pull_request` with `action: "closed"`: merged when `pull_request.merged` is true, closed
 *   without merge otherwise;
 * - `repository.full_name` (`Slop-Cafe/put-out-the-sun`) and `repository.html_url` identify the repo.
 *
 * Answers: 503 without `GITHUB_WEBHOOK_SECRET`, 401 for a missing or wrong signature, 400 for a body
 * that is not a JSON object, 202 when something is announced, 204 otherwise (ping, other events or
 * actions, unknown repo, archived slop).
 * @module
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Bus, GitHubItem } from '../contracts/bus.js';
import type { CommunityRepo, Slop } from '../contracts/community.js';
import {
  PayloadTooLargeError,
  ServiceUnavailableError,
  UnauthorizedError,
  ValidationError,
} from '../contracts/errors.js';
import type { AppEnv } from '../contracts/identity.js';
import type { Logger } from '../contracts/logger.js';
import type { AppRouter } from '../contracts/modules.js';

export const WEBHOOK_PATH = '/api/github/webhook';
/** Largest delivery accepted. GitHub caps payloads at 25 MB; issues and PRs weigh a few dozen KB. */
export const MAX_WEBHOOK_BYTES = 5 * 1024 * 1024;

export interface WebhookDeps {
  community: CommunityRepo;
  bus: Bus;
  logger: Logger;
  /** `GITHUB_WEBHOOK_SECRET`. Null: the route answers 503. */
  secret: string | null;
}

/** `sha256=<hex>` of `body` with `secret`, as GitHub computes `X-Hub-Signature-256`. */
export function signWebhook(secret: string, body: string | Uint8Array): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

/** Constant-time check of an `X-Hub-Signature-256` header against the raw body. */
export function verifyWebhookSignature(
  secret: string,
  body: Uint8Array,
  header: string | undefined,
): boolean {
  if (!header) return false;
  const expected = Buffer.from(signWebhook(secret, body));
  const received = Buffer.from(header.trim());
  return received.length === expected.length && timingSafeEqual(received, expected);
}

/**
 * `owner/name` in lowercase from a repository URL or full name (`https://github.com/Owner/Name.git`,
 * `Owner/Name`…), or null when it is not one.
 */
export function repoKey(value: string): string | null {
  const path = value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(www\.)?github\.com\//, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/, '');
  return /^[a-z0-9._-]+\/[a-z0-9._-]+$/.test(path) ? path : null;
}

export function createWebhookRouter({ community, bus, logger, secret }: WebhookDeps): AppRouter {
  const router = new Hono<AppEnv>();

  router.post(
    WEBHOOK_PATH,
    bodyLimit({
      maxSize: MAX_WEBHOOK_BYTES,
      onError: () => {
        throw new PayloadTooLargeError(`Webhook body larger than ${MAX_WEBHOOK_BYTES} bytes`);
      },
    }),
    async (c) => {
      if (!secret) {
        throw new ServiceUnavailableError('GITHUB_WEBHOOK_SECRET is not set: webhook disabled');
      }
      const raw = new Uint8Array(await c.req.arrayBuffer());
      if (!verifyWebhookSignature(secret, raw, c.req.header('x-hub-signature-256'))) {
        logger.warn('Rejected a GitHub webhook delivery with a bad signature', {
          delivery: c.req.header('x-github-delivery'),
        });
        throw new UnauthorizedError('Invalid X-Hub-Signature-256');
      }

      const payload = parsePayload(raw, c.req.header('content-type'));
      const event = c.req.header('x-github-event');
      const announcement = toAnnouncement(event, payload);
      if (!announcement) return c.body(null, 204);

      const slop = await findSlop(community, announcement.repo);
      if (!slop) return c.body(null, 204);

      if (announcement.kind === 'issue') {
        void bus.emit('issue.opened', { slop, issue: announcement.item });
      } else {
        void bus.emit('pull_request.merged', { slop, pull_request: announcement.item });
      }
      logger.info('GitHub activity announced', {
        slug: slop.slug,
        event,
        number: announcement.item.number,
      });
      return c.body(null, 202);
    },
  );

  return router;
}

type Payload = Record<string, unknown>;

/**
 * The delivery as an object. The hook should use `application/json`; with
 * `application/x-www-form-urlencoded`, GitHub sends the JSON in a `payload` field.
 */
function parsePayload(raw: Uint8Array, contentType: string | undefined): Payload {
  let text = Buffer.from(raw).toString('utf8');
  if (contentType?.includes('application/x-www-form-urlencoded')) {
    text = new URLSearchParams(text).get('payload') ?? '';
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ValidationError('Webhook body must be JSON');
  }
  if (!isObject(parsed)) throw new ValidationError('Webhook body must be a JSON object');
  return parsed;
}

interface Announcement {
  kind: 'issue' | 'pull_request';
  /** `repository.full_name`, or its `html_url`. */
  repo: string;
  item: GitHubItem;
}

/** What to announce for a delivery, or null (other event, other action, closed without merge). */
function toAnnouncement(event: string | undefined, payload: Payload): Announcement | null {
  const repository = payload.repository;
  if (!isObject(repository)) return null;
  const repo = str(repository.full_name) ?? str(repository.html_url);
  if (!repo) return null;

  if (event === 'issues' && payload.action === 'opened') {
    const item = toItem(payload.issue);
    return item && { kind: 'issue', repo, item };
  }
  if (event === 'pull_request' && payload.action === 'closed') {
    const pr = payload.pull_request;
    if (!isObject(pr) || pr.merged !== true) return null;
    const item = toItem(pr);
    return item && { kind: 'pull_request', repo, item };
  }
  return null;
}

function toItem(value: unknown): GitHubItem | null {
  if (!isObject(value)) return null;
  const number = value.number;
  const title = str(value.title);
  const url = str(value.html_url);
  const author = isObject(value.user) ? str(value.user.login) : null;
  if (typeof number !== 'number' || !title || !url) return null;
  return { number, title, url, author: author ?? 'quelqu’un' };
}

/** The slop whose recorded repo is `repo`, unless archived. The most recent one wins. */
async function findSlop(community: CommunityRepo, repo: string): Promise<Slop | null> {
  const key = repoKey(repo);
  if (!key) return null;
  const slops = await community.listSlops();
  return (
    slops.find((s) => s.status !== 'archived' && s.repo_url && repoKey(s.repo_url) === key) ?? null
  );
}

function isObject(value: unknown): value is Payload {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}
