/**
 * Validation of what games send to `POST /api/events`: the common fields of every event and the
 * payload of the core types ("tronc commun"). Custom `x.` payloads are free JSON, only size-bounded.
 * @module
 */

import { BUILD_HASH_PATTERN, SLUG_PATTERN } from '../contracts/community.js';
import {
  CUSTOM_EVENT_PREFIX,
  type EventType,
  type IncomingEvent,
  isCoreEventType,
  isCustomEventType,
  type JsonObject,
  MAX_PAYLOAD_BYTES,
  MAX_PLAYER_ID_LENGTH,
} from '../contracts/events.js';

/** Result of {@link validateEvent}: the cleaned event, or a human-readable reason. */
export type EventValidation = { ok: true; event: IncomingEvent } | { ok: false; error: string };

const encoder = new TextEncoder();

/** Byte length of a string once encoded in UTF-8. */
export function byteLength(text: string): number {
  return encoder.encode(text).byteLength;
}

/** True for a non-null, non-array object. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

/** Checks the keys documented for each core payload; extra keys are allowed. */
const CORE_PAYLOAD_CHECKS: Record<string, (payload: Record<string, unknown>) => string | null> = {
  session_start: () => null,
  heartbeat: (p) =>
    isFiniteNumber(p.played_s) && p.played_s >= 0
      ? null
      : 'payload.played_s must be a non-negative number',
  milestone: (p) => {
    if (!isNonEmptyString(p.name)) return 'payload.name must be a non-empty string';
    if (p.value !== undefined && !isFiniteNumber(p.value)) return 'payload.value must be a number';
    return null;
  },
  game_completed: (p) =>
    isFiniteNumber(p.duration_s) && p.duration_s >= 0
      ? null
      : 'payload.duration_s must be a non-negative number',
  score: (p) => {
    if (!isNonEmptyString(p.name)) return 'payload.name must be a non-empty string';
    if (!isFiniteNumber(p.value)) return 'payload.value must be a number';
    return null;
  },
};

/**
 * Validates one event of a batch. Unknown top-level keys are dropped; `id` and `received_at`, if
 * sent, are ignored (the server generates them).
 */
export function validateEvent(raw: unknown): EventValidation {
  const fail = (error: string): EventValidation => ({ ok: false, error });
  if (!isPlainObject(raw)) return fail('event must be an object');

  const { slop, build, player, type, ts } = raw;
  if (typeof slop !== 'string' || !SLUG_PATTERN.test(slop)) return fail('slop must be a slug');
  if (typeof build !== 'string' || !BUILD_HASH_PATTERN.test(build)) {
    return fail('build must be a build hash (7-64 lowercase hex chars)');
  }
  if (typeof player !== 'string' || player.trim() === '' || player.length > MAX_PLAYER_ID_LENGTH) {
    return fail(`player must be a non-empty string of at most ${MAX_PLAYER_ID_LENGTH} chars`);
  }
  if (typeof type !== 'string' || !(isCoreEventType(type) || isCustomEventType(type))) {
    return fail(
      `type must be a core event type or a custom type "${CUSTOM_EVENT_PREFIX}<name>" ([a-z0-9_.-], 1-64 chars)`,
    );
  }
  if (!Number.isSafeInteger(ts) || (ts as number) < 0) {
    return fail('ts must be a timestamp in milliseconds since the epoch');
  }

  const payload = raw.payload === undefined ? {} : raw.payload;
  if (!isPlainObject(payload)) return fail('payload must be an object');
  const payloadBytes = byteLength(JSON.stringify(payload));
  if (payloadBytes > MAX_PAYLOAD_BYTES) {
    return fail(`payload is ${payloadBytes} bytes, more than ${MAX_PAYLOAD_BYTES}`);
  }
  const coreError = CORE_PAYLOAD_CHECKS[type]?.(payload);
  if (coreError) return fail(coreError);

  return {
    ok: true,
    event: {
      slop,
      build,
      player,
      type: type as EventType,
      ts: ts as number,
      payload: payload as JsonObject,
    } as IncomingEvent,
  };
}
