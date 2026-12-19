/**
 * The agent API (#27), every route behind `Authorization: Bearer <AGENT_TOKEN>`:
 * - `GET /api/slops/:slug/discussions`: messages and reactions, chronological, paginated;
 * - `GET /api/slops/:slug/polls`, `POST /api/slops/:slug/polls`, `POST …/polls/:id/end`;
 * - `GET /api/slops/:slug/decisions`;
 * - `GET /api/slops/:slug/attachments/:message/:attachment`: a file attached to a message,
 *   downloaded from Discord at request time (its CDN links expire after about a day).
 *
 * No route posts anything but a poll: that is how "the agent only runs polls" is enforced.
 * @module
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import type {
  DecisionListResponse,
  DiscussionsResponse,
  PollListResponse,
  PollResponse,
} from '../contracts/api.js';
import {
  type ChannelKind,
  type CommunityRepo,
  DISCUSSION_CHANNEL_KINDS,
  type Slop,
} from '../contracts/community.js';
import {
  type AttachmentSource,
  type DiscussionStore,
  type MessageQuery,
  type NewPoll,
  POLL_LIMITS,
  type PollPublisher,
} from '../contracts/discussions.js';
import {
  NotFoundError,
  PayloadTooLargeError,
  ServiceUnavailableError,
  UnauthorizedError,
  ValidationError,
} from '../contracts/errors.js';
import type { AppEnv } from '../contracts/identity.js';
import type { AppRouter } from '../contracts/modules.js';

/** Default and maximum page size of `GET /api/slops/:slug/discussions`. */
export const DEFAULT_MESSAGE_PAGE = 50;
export const MAX_MESSAGE_PAGE = 200;

/** Default duration of a poll, in hours. */
export const DEFAULT_POLL_HOURS = 24;

const MAX_POLL_BODY_BYTES = 16 * 1024;

export interface DiscussionsRoutesDeps {
  community: CommunityRepo;
  discussions: DiscussionStore;
  /** `AGENT_TOKEN`. */
  agentToken: string;
  /** `PUBLIC_URL`, for the attachments' download links. */
  publicUrl: string;
  /** The bot, once connected; null while disabled or not started. */
  publisher: () => PollPublisher | null;
  /** Same, for downloading attachments. */
  attachments: () => AttachmentSource | null;
}

export function createDiscussionsRouter(deps: DiscussionsRoutesDeps): AppRouter {
  const { community, discussions } = deps;
  const router = new Hono<AppEnv>();
  const auth = requireToken(deps.agentToken);
  for (const path of [
    '/api/slops/:slug/discussions',
    '/api/slops/:slug/polls',
    '/api/slops/:slug/polls/*',
    '/api/slops/:slug/decisions',
    '/api/slops/:slug/attachments/*',
  ]) {
    router.use(path, auth);
  }

  const requireSlop = async (slug: string): Promise<Slop> => {
    const slop = await community.getSlop(slug);
    if (!slop) throw new NotFoundError(`Slop "${slug}" not found`);
    return slop;
  };
  const requirePublisher = (): PollPublisher => {
    const publisher = deps.publisher();
    if (!publisher) {
      throw new ServiceUnavailableError('The Discord bot is not running: polls are unavailable');
    }
    return publisher;
  };

  router.get('/api/slops/:slug/discussions', async (c) => {
    const slop = await requireSlop(c.req.param('slug'));
    const q = c.req.query();
    const query: MessageQuery = {
      limit: q.limit ? parseInteger('limit', q.limit, 1, MAX_MESSAGE_PAGE) : DEFAULT_MESSAGE_PAGE,
    };
    if (q.channel) {
      // Not `logbook`: the bot's own history, not a discussion (#38).
      if (!(DISCUSSION_CHANNEL_KINDS as readonly string[]).includes(q.channel)) {
        throw new ValidationError(`channel must be one of ${DISCUSSION_CHANNEL_KINDS.join(', ')}`);
      }
      query.channel = q.channel as ChannelKind;
    }
    if (q.since) {
      const since = Date.parse(q.since);
      if (Number.isNaN(since)) throw new ValidationError('since must be an ISO 8601 timestamp');
      query.since = new Date(since).toISOString();
    }
    if (q.cursor) query.cursor = q.cursor;
    const page = await discussions.listMessages(slop.id, query);
    const base = `${deps.publicUrl}/api/slops/${encodeURIComponent(slop.slug)}/attachments`;
    return c.json<DiscussionsResponse>({
      ...page,
      messages: page.messages.map((message) => ({
        ...message,
        attachments: message.attachments.map((attachment) => ({
          ...attachment,
          url: `${base}/${message.id}/${attachment.id}`,
        })),
      })),
    });
  });

  router.get('/api/slops/:slug/attachments/:message/:attachment', async (c) => {
    const slop = await requireSlop(c.req.param('slug'));
    const messageId = c.req.param('message');
    const attachmentId = c.req.param('attachment');
    const found = await discussions.getAttachment(slop.id, messageId, attachmentId);
    if (!found) throw new NotFoundError('Attachment not found');
    const source = deps.attachments();
    if (!source) {
      throw new ServiceUnavailableError(
        'The Discord bot is not running: attachments are unavailable',
      );
    }
    const download = await source.openAttachment(found.channel_id, messageId, attachmentId);
    if (!download) throw new NotFoundError('Attachment no longer exists in Discord');
    const { filename, content_type } = found.attachment;
    const headers = new Headers({
      'Content-Type': download.content_type ?? content_type ?? 'application/octet-stream',
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(filename)}`,
      // Files written by members: never run as a page of this origin.
      'Content-Security-Policy': 'sandbox',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    });
    if (download.size !== null) headers.set('Content-Length', String(download.size));
    return new Response(download.body, { headers });
  });

  router.get('/api/slops/:slug/polls', async (c) => {
    const slop = await requireSlop(c.req.param('slug'));
    return c.json<PollListResponse>({ polls: await discussions.listPolls(slop.id) });
  });

  router.post(
    '/api/slops/:slug/polls',
    bodyLimit({
      maxSize: MAX_POLL_BODY_BYTES,
      onError: () => {
        throw new PayloadTooLargeError(`Body larger than ${MAX_POLL_BODY_BYTES} bytes`);
      },
    }),
    async (c) => {
      const slug = c.req.param('slug');
      await requireSlop(slug);
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        throw new ValidationError('Body must be JSON');
      }
      const input = validatePoll(body);
      const poll = await requirePublisher().createPoll(slug, input);
      return c.json<PollResponse>({ poll }, 201);
    },
  );

  router.post('/api/slops/:slug/polls/:id/end', async (c) => {
    const slug = c.req.param('slug');
    await requireSlop(slug);
    const poll = await requirePublisher().endPoll(slug, c.req.param('id'));
    return c.json<PollResponse>({ poll });
  });

  router.get('/api/slops/:slug/decisions', async (c) => {
    const slop = await requireSlop(c.req.param('slug'));
    return c.json<DecisionListResponse>({ decisions: await discussions.listDecisions(slop.id) });
  });

  return router;
}

/** Validates the body of `POST /api/slops/:slug/polls` against Discord's limits. */
export function validatePoll(body: unknown): NewPoll {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ValidationError(
      'Body must be an object: { question, answers, duration_hours?, allow_multiselect? }',
    );
  }
  const raw = body as Record<string, unknown>;
  const question = typeof raw.question === 'string' ? raw.question.trim() : '';
  if (!question || question.length > POLL_LIMITS.questionLength) {
    throw new ValidationError(
      `question must be a string of 1 to ${POLL_LIMITS.questionLength} characters`,
    );
  }
  if (
    !Array.isArray(raw.answers) ||
    raw.answers.length < POLL_LIMITS.minAnswers ||
    raw.answers.length > POLL_LIMITS.maxAnswers
  ) {
    throw new ValidationError(
      `answers must be an array of ${POLL_LIMITS.minAnswers} to ${POLL_LIMITS.maxAnswers} strings`,
    );
  }
  const answers = raw.answers.map((answer, i) => {
    const text = typeof answer === 'string' ? answer.trim() : '';
    if (!text || text.length > POLL_LIMITS.answerLength) {
      throw new ValidationError(
        `answers[${i}] must be a string of 1 to ${POLL_LIMITS.answerLength} characters`,
      );
    }
    return text;
  });
  if (new Set(answers.map((a) => a.toLowerCase())).size !== answers.length) {
    throw new ValidationError('answers must be distinct');
  }
  const duration = raw.duration_hours ?? DEFAULT_POLL_HOURS;
  if (
    typeof duration !== 'number' ||
    !Number.isInteger(duration) ||
    duration < POLL_LIMITS.minDuration ||
    duration > POLL_LIMITS.maxDuration
  ) {
    throw new ValidationError(
      `duration_hours must be an integer between ${POLL_LIMITS.minDuration} and ${POLL_LIMITS.maxDuration}`,
    );
  }
  const multiselect = raw.allow_multiselect ?? false;
  if (typeof multiselect !== 'boolean') {
    throw new ValidationError('allow_multiselect must be a boolean');
  }
  return { question, answers, duration_hours: duration, allow_multiselect: multiselect };
}

/** Rejects the request with 401 unless it carries `Authorization: Bearer <token>`. */
function requireToken(token: string) {
  const expected = digest(token);
  return createMiddleware<AppEnv>(async (c, next) => {
    const match = /^Bearer\s+(.+)$/i.exec(c.req.header('authorization') ?? '');
    if (!match || !timingSafeEqual(digest(match[1] as string), expected)) {
      throw new UnauthorizedError('A valid AGENT_TOKEN bearer token is required');
    }
    await next();
  });
}

/** SHA-256, so that tokens of different lengths can be compared in constant time. */
function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function parseInteger(name: string, raw: string, min: number, max: number): number {
  const value = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new ValidationError(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}
