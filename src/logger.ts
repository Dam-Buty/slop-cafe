/**
 * Console logger implementing the `Logger` contract: one line per entry,
 * `2026-12-08T17:11:04.123Z INFO  [scope] message {"key":"value"}`.
 *
 * Owned by L0.
 * @module
 */

import type { LogLevel } from './config.js';
import type { LogFields, Logger } from './contracts/logger.js';

const LEVEL_RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/** Creates a logger that drops entries below `level`. */
export function createLogger(level: LogLevel = 'info', scope?: string): Logger {
  const write = (entryLevel: LogLevel, message: string, fields?: LogFields) => {
    if (LEVEL_RANK[entryLevel] < LEVEL_RANK[level]) return;
    const prefix = `${new Date().toISOString()} ${entryLevel.toUpperCase().padEnd(5)}${scope ? ` [${scope}]` : ''}`;
    const suffix = fields && Object.keys(fields).length > 0 ? ` ${safeJson(fields)}` : '';
    const line = `${prefix} ${message}${suffix}`;
    if (entryLevel === 'error' || entryLevel === 'warn') console.error(line);
    else console.log(line);
  };
  return {
    debug: (message, fields) => write('debug', message, fields),
    info: (message, fields) => write('info', message, fields),
    warn: (message, fields) => write('warn', message, fields),
    error: (message, fields) => write('error', message, fields),
    child: (childScope) => createLogger(level, scope ? `${scope}:${childScope}` : childScope),
  };
}

function safeJson(fields: LogFields): string {
  try {
    return JSON.stringify(fields, (_key, value: unknown) =>
      value instanceof Error
        ? { name: value.name, message: value.message, stack: value.stack }
        : value,
    );
  } catch {
    return '[unserializable fields]';
  }
}
