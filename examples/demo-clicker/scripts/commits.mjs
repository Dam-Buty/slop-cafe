#!/usr/bin/env node
/**
 * Prints `commits.json` for the slop-cafe credits, from `git log`:
 *
 *   node scripts/commits.mjs > commits.json
 *
 * One entry per commit (merges excluded): `sha`, `author_name`, `author_email`, `date` (author
 * date, ISO 8601), `message`, and `co_authors` read from the `Co-Authored-By` trailers. AI agents
 * are credited through those trailers (e.g. `Co-Authored-By: Claude <noreply@anthropic.com>`).
 *
 * Send the whole history: the backend keeps only the commits made since the slop was created. In
 * GitHub Actions, check out with `fetch-depth: 0`, otherwise only the last commit is visible.
 *
 * No dependencies: Node 24 and git.
 */

import { execFileSync } from 'node:child_process';

const FIELD = '\x1f';
const RECORD = '\x1e';
const CO_AUTHOR = '\x1d';

/** `git log` format: fields separated by FIELD, commits by RECORD, co-authors by CO_AUTHOR. */
export const GIT_LOG_FORMAT = [
  '%H',
  '%an',
  '%ae',
  '%aI',
  '%B',
  '%(trailers:key=Co-authored-by,valueonly,unfold,separator=%x1d)',
]
  .join('%x1f')
  .concat('%x1e');

/** Parses `Name <email>`. Returns null if there is no e-mail. */
export function parsePerson(text) {
  const match = /^\s*(.*?)\s*<([^<>\s]+@[^<>\s]+)>\s*$/.exec(text);
  if (!match) return null;
  return { name: match[1] ?? '', email: match[2] ?? '' };
}

/** Parses the output of `git log --format=GIT_LOG_FORMAT` into commit records. */
export function parseGitLog(output) {
  const commits = [];
  for (const record of output.split(RECORD)) {
    if (!record.trim()) continue;
    const [sha, author_name, author_email, date, message, trailers] = record
      .replace(/^\n/, '')
      .split(FIELD);
    if (!sha || author_email === undefined || !date) continue;

    const seen = new Set([author_email.toLowerCase()]);
    const co_authors = [];
    for (const value of (trailers ?? '').split(CO_AUTHOR)) {
      const person = parsePerson(value);
      if (!person || seen.has(person.email.toLowerCase())) continue;
      seen.add(person.email.toLowerCase());
      co_authors.push(person);
    }
    commits.push({
      sha: sha.trim(),
      author_name: author_name ?? '',
      author_email,
      date,
      message: (message ?? '').trim(),
      co_authors,
    });
  }
  return commits;
}

/** Reads the commits of the repository at `cwd` (default: the current directory). */
export function readCommits(cwd = process.cwd()) {
  const git = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (git('rev-parse', '--is-shallow-repository').trim() === 'true') {
    console.warn(
      'commits.mjs: shallow clone, the credits will miss older commits (use fetch-depth: 0).',
    );
  }
  return parseGitLog(git('log', '--no-merges', `--format=${GIT_LOG_FORMAT}`));
}

if (import.meta.main) {
  process.stdout.write(`${JSON.stringify(readCommits(), null, 2)}\n`);
}
