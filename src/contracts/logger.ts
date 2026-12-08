/**
 * Minimal structured logger interface. The implementation lives in `src/logger.ts`.
 *
 * Owned by L0, frozen after merge.
 * @module
 */

/** Extra structured fields attached to a log line. */
export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  /** A logger whose lines are prefixed with `scope` (e.g. `logger.child('discord')`). */
  child(scope: string): Logger;
}
