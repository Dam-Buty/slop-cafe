import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { parsePerson, readCommits } from './commits.mjs';

describe('parsePerson', () => {
  it('reads "Name <email>"', () => {
    assert.deepEqual(parsePerson('Claude <noreply@anthropic.com>'), {
      name: 'Claude',
      email: 'noreply@anthropic.com',
    });
    assert.deepEqual(parsePerson('  Zoé Dupont   <zoe@example.org> '), {
      name: 'Zoé Dupont',
      email: 'zoe@example.org',
    });
  });

  it('rejects text without an e-mail', () => {
    assert.equal(parsePerson('Claude'), null);
    assert.equal(parsePerson('Claude <not an email>'), null);
  });
});

describe('readCommits', () => {
  let repo;

  /** Commits in `repo` as `author`, at `date`, without the user's git config (hooks, signing). */
  const commit = (author, date, message) => {
    const [name, email] = author;
    writeFileSync(join(repo, 'file.txt'), `${message}\n`);
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: name,
      GIT_AUTHOR_EMAIL: email,
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_NAME: name,
      GIT_COMMITTER_EMAIL: email,
      GIT_COMMITTER_DATE: date,
    };
    const git = (...args) =>
      execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: repo, env });
    git('add', '.');
    git('commit', '--quiet', '--no-verify', '-m', message);
  };

  before(() => {
    repo = mkdtempSync(join(tmpdir(), 'commits-'));
    execFileSync('git', ['init', '--quiet', '-b', 'main'], { cwd: repo });
    commit(['Alice', 'alice@example.com'], '2026-12-01T10:00:00+01:00', 'Premier commit');
    commit(
      ['Bob', 'bob@example.com'],
      '2026-12-02T11:30:00Z',
      [
        'Ajoute la tasse',
        '',
        'Une goutte par clic.',
        '',
        'Co-Authored-By: Claude <noreply@anthropic.com>',
        'co-authored-by: Alice <ALICE@example.com>',
        'Co-Authored-By: Bob <bob@example.com>',
        'Signed-off-by: Bob <bob@example.com>',
      ].join('\n'),
    );
  });

  after(() => rmSync(repo, { recursive: true, force: true }));

  it('lists every commit with its co-authors, newest first', () => {
    const commits = readCommits(repo);
    assert.equal(commits.length, 2);
    const [second, first] = commits;

    assert.match(first.sha, /^[0-9a-f]{40}$/);
    assert.equal(first.author_name, 'Alice');
    assert.equal(first.author_email, 'alice@example.com');
    assert.equal(Date.parse(first.date), Date.parse('2026-12-01T09:00:00Z'));
    assert.equal(first.message, 'Premier commit');
    assert.deepEqual(first.co_authors, []);

    assert.equal(second.author_name, 'Bob');
    assert.match(second.message, /^Ajoute la tasse\n\nUne goutte par clic\./);
    // Trailer keys are case-insensitive; the author is not listed again as a co-author.
    assert.deepEqual(second.co_authors, [
      { name: 'Claude', email: 'noreply@anthropic.com' },
      { name: 'Alice', email: 'ALICE@example.com' },
    ]);
  });
});
