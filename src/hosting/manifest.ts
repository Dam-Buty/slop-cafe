/**
 * Validation of the build manifest (`slop.json`) and of `commits.json`, on deploy.
 * @module
 */

import { z } from 'zod';
import type { CommitRecord } from '../contracts/credits.js';
import { ValidationError } from '../contracts/errors.js';
import { CUSTOM_EVENT_TYPE_PATTERN, isCoreEventType } from '../contracts/events.js';
import type { Manifest } from '../contracts/manifest.js';

/** Identifier of a leaderboard or a goal (used in URLs). */
const DEFINITION_ID = /^[a-z0-9-]{1,64}$/;

/** Payload field read by leaderboards and goals: a key or a dotted path of `[A-Za-z0-9_-]` keys. */
const FIELD_PATH = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/;

const eventType = z
  .string()
  .refine((type) => isCoreEventType(type) || CUSTOM_EVENT_TYPE_PATTERN.test(type), {
    message: 'must be a core event type or match x.[a-z0-9_.-]{1,64}',
  });

const field = z.string().max(256).regex(FIELD_PATH, 'must be a key or a dotted path');
const id = z.string().regex(DEFINITION_ID, 'must match [a-z0-9-]{1,64}');
const title = z.string().min(1).max(200);

const leaderboard = z
  .looseObject({
    id,
    title,
    event: eventType,
    field: field.optional(),
    order: z.enum(['asc', 'desc']),
    aggregate: z.enum(['best', 'sum', 'count']).optional(),
  })
  .refine((lb) => lb.aggregate === 'count' || lb.field !== undefined, {
    message: 'field is required unless aggregate is "count"',
    path: ['field'],
  });

const goal = z
  .looseObject({
    id,
    title,
    event: eventType,
    field: field.optional(),
    aggregate: z.enum(['sum', 'count', 'max', 'min', 'distinct_players']),
    target: z.number().positive().finite(),
  })
  .refine(
    (g) => g.aggregate === 'count' || g.aggregate === 'distinct_players' || g.field !== undefined,
    {
      message: 'field is required unless aggregate is "count" or "distinct_players"',
      path: ['field'],
    },
  );

const uniqueIds = (items: { id: string }[], ctx: z.RefinementCtx) => {
  const seen = new Set<string>();
  items.forEach((item, index) => {
    if (seen.has(item.id)) {
      ctx.addIssue({ code: 'custom', message: `duplicate id "${item.id}"`, path: [index, 'id'] });
    }
    seen.add(item.id);
  });
};

/** Unknown keys are kept as-is: a game may ship extra metadata in its manifest. */
const manifestSchema = z.looseObject({
  slop: z.string(),
  events: z
    .record(
      z
        .string()
        .regex(CUSTOM_EVENT_TYPE_PATTERN, 'custom event types must match x.[a-z0-9_.-]{1,64}'),
      z.looseObject({
        description: z.string().max(1000),
        payload: z.record(z.string(), z.enum(['number', 'string', 'boolean'])).optional(),
      }),
    )
    .optional(),
  leaderboards: z.array(leaderboard).max(50).superRefine(uniqueIds).optional(),
  community_goals: z.array(goal).max(50).superRefine(uniqueIds).optional(),
});

/**
 * Parses and validates the text of `slop.json` for a build deployed to `slug`.
 * Throws a {@link ValidationError} listing every problem.
 */
export function parseManifest(text: string, slug: string): Manifest {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ValidationError('slop.json is not valid JSON');
  }
  const result = manifestSchema.safeParse(raw);
  if (!result.success) {
    throw new ValidationError(`Invalid slop.json:\n${z.prettifyError(result.error)}`);
  }
  if (result.data.slop !== slug) {
    throw new ValidationError(
      `slop.json declares slop "${result.data.slop}" but the build is deployed to "${slug}"`,
    );
  }
  return result.data as Manifest;
}

const person = z.object({ name: z.string(), email: z.string() });

const commitsSchema = z.array(
  z.object({
    sha: z.string().min(1),
    author_name: z.string(),
    author_email: z.string(),
    date: z.string().refine((date) => !Number.isNaN(Date.parse(date)), 'must be an ISO 8601 date'),
    message: z.string(),
    co_authors: z.array(person).optional(),
  }),
);

/**
 * Parses `commits.json` as sent by the CI. Throws a {@link ValidationError} if it is malformed:
 * nothing is written before the request is fully validated, so the CI can fix it and retry.
 */
export function parseCommits(text: string): CommitRecord[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ValidationError('commits.json is not valid JSON');
  }
  const result = commitsSchema.safeParse(raw);
  if (!result.success) {
    throw new ValidationError(`Invalid commits.json:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
