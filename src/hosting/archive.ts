/**
 * Safe extraction of a build archive (`.tar.gz`, or a plain `.tar`).
 *
 * Every entry is checked before it is written: the archive is **rejected as a whole** (no partial
 * extraction is kept by the caller) if any entry has an absolute path, a `..` segment, a backslash,
 * a link or a special file, or if it exceeds the limits. Files are written by this module, never by
 * `tar.extract()`, so nothing in the archive can choose where it lands.
 * @module
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { entries } from 'tar';
import { PayloadTooLargeError, ValidationError } from '../contracts/errors.js';

export interface ArchiveLimits {
  /** Maximum number of files and directories. */
  maxEntries: number;
  /** Maximum total size of the extracted files, in bytes. */
  maxTotalBytes: number;
}

export const DEFAULT_ARCHIVE_LIMITS: ArchiveLimits = {
  maxEntries: 10_000,
  maxTotalBytes: 256 * 1024 * 1024,
};

const FILE_TYPES = new Set(['File', 'OldFile', 'ContiguousFile']);

/**
 * Turns a path from the archive into safe path segments, relative to the build root.
 * Returns `[]` for the root itself (`.`, `./`). Throws a {@link ValidationError} for an unsafe path.
 */
export function safeEntrySegments(path: string): string[] {
  if (path.includes('\0') || path.includes('\\')) {
    throw new ValidationError(`Archive entry "${path}" has a forbidden character`);
  }
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) {
    throw new ValidationError(`Archive entry "${path}" has an absolute path`);
  }
  const segments = path.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (segments.includes('..')) {
    throw new ValidationError(`Archive entry "${path}" goes outside the build folder (..)`);
  }
  return segments;
}

/**
 * Extracts `archive` into `dest`, an empty directory that already exists. Returns the relative
 * paths of the extracted files. On error, `dest` may hold a partial extraction: remove it.
 *
 * Throws {@link ValidationError} (unsafe or unreadable archive) or {@link PayloadTooLargeError}.
 */
export async function extractArchive(
  archive: Uint8Array,
  dest: string,
  limits: ArchiveLimits = DEFAULT_ARCHIVE_LIMITS,
): Promise<string[]> {
  const files: string[] = [];
  let count = 0;
  let total = 0;
  try {
    for await (const entry of entries(archive, { strict: true })) {
      const segments = safeEntrySegments(entry.path);
      if (++count > limits.maxEntries) {
        throw new PayloadTooLargeError(`Archive has more than ${limits.maxEntries} entries`);
      }
      if (entry.type === 'Directory') {
        if (segments.length > 0) await mkdir(join(dest, ...segments), { recursive: true });
        continue;
      }
      if (!FILE_TYPES.has(entry.type)) {
        throw new ValidationError(
          `Archive entry "${entry.path}" is a ${entry.type}: only files and directories are allowed`,
        );
      }
      if (segments.length === 0) {
        throw new ValidationError(`Archive entry "${entry.path}" has no file name`);
      }
      total += entry.size;
      if (total > limits.maxTotalBytes) {
        throw new PayloadTooLargeError(
          `Archive content is larger than ${limits.maxTotalBytes} bytes once extracted`,
        );
      }
      const relative = segments.join('/');
      const target = join(dest, ...segments);
      await mkdir(join(dest, ...segments.slice(0, -1)), { recursive: true });
      await writeFile(target, await entry.bytes(), { mode: 0o644 });
      files.push(relative);
    }
  } catch (error) {
    if (error instanceof ValidationError || error instanceof PayloadTooLargeError) throw error;
    const code = (error as { code?: unknown } | null)?.code;
    if (code === 'EEXIST' || code === 'ENOTDIR' || code === 'EISDIR') {
      throw new ValidationError(
        'Archive has conflicting entries (a file and a folder with the same path)',
      );
    }
    const tarCode = (error as { tarCode?: unknown } | null)?.tarCode;
    if (typeof tarCode === 'string' || isDecompressionError(error)) {
      throw new ValidationError(`Archive is not a valid .tar.gz: ${(error as Error).message}`);
    }
    throw error;
  }
  if (count === 0) throw new ValidationError('Archive is empty');
  return files;
}

function isDecompressionError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code.startsWith('Z_');
}
