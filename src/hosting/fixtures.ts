/**
 * Test fixtures: builds archives in memory, byte by byte, so tests can also craft archives that a
 * normal tar program refuses to write (`../` paths, absolute paths, links).
 * @module
 */

import { gzipSync } from 'node:zlib';
import type { Manifest } from '../contracts/manifest.js';

/** One entry of a fixture archive. */
export interface FixtureEntry {
  path: string;
  /** Defaults to `file`. */
  type?: 'file' | 'directory' | 'symlink' | 'hardlink';
  /** File content. */
  content?: string | Uint8Array;
  /** Target of a link. */
  linkpath?: string;
}

const TYPE_FLAGS = { file: '0', hardlink: '1', symlink: '2', directory: '5' } as const;

/** A ustar archive of `entries`, gzipped unless `gzip` is false. */
export function makeArchive(entries: FixtureEntry[], { gzip = true } = {}): Uint8Array {
  const blocks: Uint8Array[] = [];
  for (const entry of entries) {
    const type = entry.type ?? 'file';
    const body =
      typeof entry.content === 'string'
        ? new TextEncoder().encode(entry.content)
        : (entry.content ?? new Uint8Array());
    const size = type === 'file' ? body.length : 0;
    blocks.push(header(entry.path, type, size, entry.linkpath ?? ''));
    if (size > 0) {
      const padded = new Uint8Array(Math.ceil(size / 512) * 512);
      padded.set(body);
      blocks.push(padded);
    }
  }
  blocks.push(new Uint8Array(1024)); // end of archive: two null blocks
  const tar = Buffer.concat(blocks);
  return gzip ? new Uint8Array(gzipSync(tar)) : new Uint8Array(tar);
}

function header(path: string, type: keyof typeof TYPE_FLAGS, size: number, linkpath: string) {
  const block = Buffer.alloc(512);
  const write = (value: string, offset: number, length: number) => {
    if (Buffer.byteLength(value) > length) throw new Error(`Fixture field too long: ${value}`);
    block.write(value, offset, length, 'utf8');
  };
  const octal = (value: number, offset: number, length: number) =>
    write(`${value.toString(8).padStart(length - 1, '0')}\0`, offset, length);

  write(path, 0, 100);
  octal(type === 'directory' ? 0o755 : 0o644, 100, 8);
  octal(0, 108, 8); // uid
  octal(0, 116, 8); // gid
  octal(size, 124, 12);
  octal(1_700_000_000, 136, 12); // mtime
  block.fill(' ', 148, 156); // checksum placeholder
  write(TYPE_FLAGS[type], 156, 1);
  write(linkpath, 157, 100);
  write('ustar\0', 257, 6);
  write('00', 263, 2);
  let checksum = 0;
  for (const byte of block) checksum += byte;
  write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8);
  return block;
}

/** A minimal valid manifest for `slug`. */
export function fixtureManifest(slug: string): Manifest {
  return {
    slop: slug,
    events: {
      'x.sun_extinguished': {
        description: 'Le soleil est éteint',
        payload: { liters: 'number' },
      },
    },
    leaderboards: [
      {
        id: 'fastest',
        title: 'Plus rapide',
        event: 'game_completed',
        field: 'duration_s',
        order: 'asc',
      },
    ],
    community_goals: [
      {
        id: 'total-liters',
        title: 'Litres versés',
        event: 'x.sun_extinguished',
        field: 'liters',
        aggregate: 'sum',
        target: 1e12,
      },
    ],
  };
}

export const INDEX_HTML =
  '<!doctype html><title>Sun</title><script src="/sdk.js"></script><script src="game.js"></script>';
export const GAME_JS = 'Slop.init();\n';

/** A valid build archive for `slug`, as a CI would send it (`tar -czf build.tgz -C dist .`). */
export function buildArchive(slug: string, extra: FixtureEntry[] = []): Uint8Array {
  return makeArchive([
    { path: './', type: 'directory' },
    { path: './index.html', content: INDEX_HTML },
    { path: './slop.json', content: JSON.stringify(fixtureManifest(slug)) },
    { path: './assets/', type: 'directory' },
    { path: './assets/game.js', content: GAME_JS },
    ...extra,
  ]);
}
