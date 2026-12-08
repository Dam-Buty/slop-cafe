import { describe, expect, it } from 'vitest';
import type { CommitRecord } from '../contracts/credits.js';
import {
  ANONYMOUS_NAME,
  cleanCommitMessage,
  commitsFingerprint,
  commitsSince,
  creditedPeople,
  groupContributors,
  isAgent,
  parseCoAuthors,
} from './contributors.js';

function commit(overrides: Partial<CommitRecord> & { sha: string }): CommitRecord {
  return {
    author_name: 'Dam',
    author_email: 'dam@example.com',
    date: '2026-12-08T12:00:00Z',
    message: 'Commit',
    ...overrides,
  };
}

describe('parseCoAuthors', () => {
  it('reads every Co-Authored-By trailer, whatever the case', () => {
    const message = [
      'Add the spit cannon',
      '',
      'Co-Authored-By: Claude Opus <noreply@anthropic.com>',
      'co-authored-by:Alice Martin   <Alice@Example.com>  ',
      'Signed-off-by: Dam <dam@example.com>',
    ].join('\n');
    expect(parseCoAuthors(message)).toEqual([
      { name: 'Claude Opus', email: 'noreply@anthropic.com' },
      { name: 'Alice Martin', email: 'Alice@Example.com' },
    ]);
  });

  it('ignores malformed trailers and mentions in the body', () => {
    expect(parseCoAuthors('Thanks to Co-Authored-By: nobody\nCo-Authored-By: Bob')).toEqual([]);
  });
});

describe('creditedPeople', () => {
  it('credits the author and the co-authors from the trailers', () => {
    const people = creditedPeople(
      commit({ sha: 'a', message: 'x\n\nCo-Authored-By: Claude <noreply@anthropic.com>' }),
    );
    expect(people.map((p) => p.email)).toEqual(['dam@example.com', 'noreply@anthropic.com']);
  });

  it('prefers co_authors sent by the CI over the trailers', () => {
    const people = creditedPeople(
      commit({
        sha: 'a',
        message: 'x\n\nCo-Authored-By: Claude <noreply@anthropic.com>',
        co_authors: [{ name: 'Alice', email: 'alice@example.com' }],
      }),
    );
    expect(people.map((p) => p.name)).toEqual(['Dam', 'Alice']);
  });

  it('does not credit the same e-mail twice on one commit', () => {
    const people = creditedPeople(
      commit({ sha: 'a', message: 'x\n\nCo-Authored-By: Dam B <DAM@example.com>' }),
    );
    expect(people).toEqual([{ name: 'Dam', email: 'dam@example.com' }]);
  });
});

describe('isAgent', () => {
  it.each([
    ['Claude', 'noreply@anthropic.com'],
    ['Claude', ' NoReply@Anthropic.com '],
    ['Copilot', '198982749+Copilot@users.noreply.github.com'],
    ['devin-ai-integration[bot]', '158243242+devin-ai-integration[bot]@users.noreply.github.com'],
    ['github-actions[bot]', '41898282+github-actions[bot]@users.noreply.github.com'],
    ['Cursor Agent', 'cursoragent@cursor.com'],
    ['Renovate[bot]', 'bot@renovateapp.com'],
  ])('%s <%s> is an agent', (name, email) => {
    expect(isAgent({ name, email })).toBe(true);
  });

  it.each([
    ['Dam', 'dam@example.com'],
    ['Alice', '12345+alice@users.noreply.github.com'],
    ['Claude Monet', 'claude@example.com'],
  ])('%s <%s> is a human', (name, email) => {
    expect(isAgent({ name, email })).toBe(false);
  });
});

describe('commitsSince', () => {
  it('keeps commits made since the slop was created, each SHA once', () => {
    const kept = commitsSince(
      [
        commit({ sha: 'old', date: '2026-12-07T23:59:59Z' }),
        commit({ sha: 'tz', date: '2026-12-08T09:30:00+01:00' }), // 08:30Z
        commit({ sha: 'new', date: '2026-12-09T10:00:00Z' }),
        commit({ sha: 'new', date: '2026-12-09T10:00:00Z' }),
        commit({ sha: 'bad', date: 'yesterday' }),
      ],
      '2026-12-08T08:00:00.000Z',
    );
    expect(kept.map((c) => c.sha)).toEqual(['tz', 'new']);
  });
});

describe('groupContributors', () => {
  const commits = [
    commit({
      sha: 's2',
      date: '2026-12-09T10:00:00Z',
      author_name: 'Damien Buty',
      author_email: 'DAM@example.com',
      message: 'Pump\n\nCo-Authored-By: Claude <noreply@anthropic.com>',
    }),
    commit({ sha: 's1', date: '2026-12-08T10:00:00Z', author_name: 'Dam' }),
    commit({
      sha: 's3',
      date: '2026-12-10T10:00:00Z',
      author_name: 'Alice',
      author_email: 'alice@example.com',
      message: 'Sun\n\nCo-Authored-By: Claude Opus <noreply@anthropic.com>',
    }),
  ];

  it('groups by e-mail, credits co-authors and marks agents', () => {
    const contributors = groupContributors(commits);
    const summary = contributors.map((c) => ({
      name: c.name,
      kind: c.kind,
      shas: c.commits.map((x) => x.sha),
    }));
    expect(summary).toEqual([
      // Most recent name of the e-mail, commits oldest first.
      { name: 'Damien Buty', kind: 'human', shas: ['s1', 's2'] },
      { name: 'Claude Opus', kind: 'agent', shas: ['s2', 's3'] },
      { name: 'Alice', kind: 'human', shas: ['s3'] },
    ]);
  });

  it('never derives a display name from the e-mail', () => {
    const [contributor] = groupContributors([
      commit({ sha: 'a', author_name: '  ', author_email: 'secret.person@example.com' }),
    ]);
    expect(contributor?.name).toBe(ANONYMOUS_NAME);
    const [emailAsName] = groupContributors([
      commit({
        sha: 'b',
        author_name: 'zoe@example.com',
        author_email: 'zoe@example.com',
      }),
    ]);
    expect(emailAsName?.name).toBe(ANONYMOUS_NAME);
  });
});

describe('commitsFingerprint', () => {
  it('depends on the set of SHAs only', () => {
    const a = commit({ sha: 'a' });
    const b = commit({ sha: 'b' });
    expect(commitsFingerprint([a, b])).toBe(commitsFingerprint([b, a, a]));
    expect(commitsFingerprint([a, b])).not.toBe(commitsFingerprint([a]));
  });
});

describe('cleanCommitMessage', () => {
  it('drops trailers and e-mail addresses, and bounds the length', () => {
    const message = [
      'Fix the pump',
      '',
      'Reported by bob@example.com, see the thread.',
      'Co-Authored-By: Claude <noreply@anthropic.com>',
      'Signed-off-by: Dam <dam@example.com>',
    ].join('\n');
    expect(cleanCommitMessage(message)).toBe('Fix the pump Reported by [e-mail], see the thread.');
    expect(cleanCommitMessage('x'.repeat(500), 50)).toHaveLength(50);
  });
});
