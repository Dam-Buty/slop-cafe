import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PayloadTooLargeError, ValidationError } from '../contracts/errors.js';
import { extractArchive, safeEntrySegments } from './archive.js';
import { fixtureManifest, makeArchive } from './fixtures.js';
import { parseCommits, parseManifest } from './manifest.js';
import { decodeSegments } from './routes.js';

const parse = (manifest: unknown) => parseManifest(JSON.stringify(manifest), 'sun');

describe('parseManifest', () => {
  it('accepts the manifest of the brief and keeps unknown keys', () => {
    const manifest = { ...fixtureManifest('sun'), version: '1.2', credits: 'ignored later' };
    expect(parse(manifest)).toEqual(manifest);
    expect(parse({ slop: 'sun' })).toEqual({ slop: 'sun' });
  });

  it('accepts count leaderboards and goals without field', () => {
    expect(() =>
      parse({
        slop: 'sun',
        leaderboards: [
          { id: 'clicks', title: 'Clics', event: 'x.click', order: 'desc', aggregate: 'count' },
        ],
        community_goals: [
          {
            id: 'players',
            title: 'Joueurs',
            event: 'session_start',
            aggregate: 'distinct_players',
            target: 100,
          },
        ],
      }),
    ).not.toThrow();
  });

  it.each([
    ['not an object', []],
    ['missing slop', {}],
    ['wrong slop', { slop: 'moon' }],
    ['bad custom event key', { slop: 'sun', events: { sun: { description: 'x' } } }],
    [
      'unknown event type',
      {
        slop: 'sun',
        leaderboards: [{ id: 'a', title: 'A', event: 'click', field: 'v', order: 'asc' }],
      },
    ],
    [
      'missing field',
      { slop: 'sun', leaderboards: [{ id: 'a', title: 'A', event: 'score', order: 'asc' }] },
    ],
    [
      'bad order',
      {
        slop: 'sun',
        leaderboards: [{ id: 'a', title: 'A', event: 'score', field: 'v', order: 'up' }],
      },
    ],
    [
      'bad id',
      {
        slop: 'sun',
        leaderboards: [{ id: 'A B', title: 'A', event: 'score', field: 'v', order: 'asc' }],
      },
    ],
    [
      'bad field path',
      {
        slop: 'sun',
        leaderboards: [{ id: 'a', title: 'A', event: 'score', field: 'a..b', order: 'asc' }],
      },
    ],
    [
      'duplicate ids',
      {
        slop: 'sun',
        leaderboards: [
          { id: 'a', title: 'A', event: 'score', field: 'v', order: 'asc' },
          { id: 'a', title: 'B', event: 'score', field: 'v', order: 'desc' },
        ],
      },
    ],
    [
      'goal without target',
      {
        slop: 'sun',
        community_goals: [{ id: 'g', title: 'G', event: 'score', field: 'v', aggregate: 'sum' }],
      },
    ],
    [
      'goal sum without field',
      {
        slop: 'sun',
        community_goals: [{ id: 'g', title: 'G', event: 'score', aggregate: 'sum', target: 1 }],
      },
    ],
  ])('rejects %s', (_name, manifest) => {
    expect(() => parse(manifest)).toThrow(ValidationError);
  });

  it('rejects invalid JSON', () => {
    expect(() => parseManifest('{', 'sun')).toThrow(/not valid JSON/);
  });
});

describe('parseCommits', () => {
  const commit = {
    sha: 'abc',
    author_name: 'Dam',
    author_email: 'dam@example.com',
    date: '2026-12-08T10:00:00Z',
    message: 'm',
  };

  it('accepts commits with or without co-authors', () => {
    const withCoAuthors = {
      ...commit,
      co_authors: [{ name: 'Claude', email: 'noreply@anthropic.com' }],
    };
    expect(parseCommits(JSON.stringify([commit, withCoAuthors]))).toEqual([commit, withCoAuthors]);
    expect(parseCommits('[]')).toEqual([]);
  });

  it('rejects malformed commits', () => {
    expect(() => parseCommits('{}')).toThrow(ValidationError);
    expect(() => parseCommits(JSON.stringify([{ ...commit, date: 'yesterday' }]))).toThrow(
      ValidationError,
    );
    expect(() => parseCommits(JSON.stringify([{ ...commit, sha: undefined }]))).toThrow(
      ValidationError,
    );
  });
});

describe('safeEntrySegments', () => {
  it('normalises safe paths', () => {
    expect(safeEntrySegments('./')).toEqual([]);
    expect(safeEntrySegments('./a/b.js')).toEqual(['a', 'b.js']);
    expect(safeEntrySegments('a//b/./c')).toEqual(['a', 'b', 'c']);
    expect(safeEntrySegments('..foo/bar..')).toEqual(['..foo', 'bar..']);
  });

  it.each(['../x', 'a/../../x', 'a/..', '/etc/passwd', 'C:/x', 'a\\b', 'a\0b'])(
    'rejects %j',
    (path) => {
      expect(() => safeEntrySegments(path)).toThrow(ValidationError);
    },
  );
});

describe('extractArchive limits', () => {
  const withDir = async (fn: (dir: string) => Promise<void>) => {
    const dir = await mkdtemp(join(tmpdir(), 'slop-archive-'));
    try {
      await fn(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };

  it('caps the number of entries and the extracted size', async () => {
    await withDir(async (dir) => {
      const archive = makeArchive([
        { path: 'a', content: '12345' },
        { path: 'b', content: '12345' },
      ]);
      await expect(
        extractArchive(archive, dir, { maxEntries: 1, maxTotalBytes: 100 }),
      ).rejects.toThrow(PayloadTooLargeError);
      await expect(
        extractArchive(archive, dir, { maxEntries: 10, maxTotalBytes: 8 }),
      ).rejects.toThrow(PayloadTooLargeError);
    });
  });

  it('rejects conflicting entries', async () => {
    await withDir(async (dir) => {
      const archive = makeArchive([
        { path: 'a', content: 'file' },
        { path: 'a/b', content: 'below a file' },
      ]);
      await expect(extractArchive(archive, dir)).rejects.toThrow(ValidationError);
    });
  });

  it('reads plain (not gzipped) tar archives too', async () => {
    await withDir(async (dir) => {
      const archive = makeArchive([{ path: 'a/b.txt', content: 'x' }], { gzip: false });
      expect(await extractArchive(archive, dir)).toEqual(['a/b.txt']);
    });
  });
});

describe('decodeSegments', () => {
  it('decodes request paths inside a build', () => {
    expect(decodeSegments('')).toEqual([]);
    expect(decodeSegments('a/b.js')).toEqual(['a', 'b.js']);
    expect(decodeSegments('a/')).toEqual(['a', 'index.html']);
    expect(decodeSegments('my%20file.png')).toEqual(['my file.png']);
  });

  it.each(['..', 'a/../b', '..%2fx', 'a%2Fb', 'a%5Cb', '%00', 'a//b', '%E0%A4%A', '.'])(
    'refuses %j',
    (rest) => {
      expect(decodeSegments(rest)).toBeNull();
    },
  );
});
