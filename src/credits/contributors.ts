/**
 * Pure logic of the credits: which commits count, who is credited for them, who is an agent.
 * No I/O here, so that it is easy to test.
 * @module
 */

import { createHash } from 'node:crypto';
import type { CommitPerson, CommitRecord, ContributorKind } from '../contracts/credits.js';

/**
 * E-mail addresses used by known coding agents in their commits or `Co-Authored-By` trailers.
 * Compared after {@link normalizeEmail}.
 */
export const KNOWN_AGENT_EMAILS: ReadonlySet<string> = new Set([
  'noreply@anthropic.com', // Claude Code
  'claude@anthropic.com',
  'noreply@openai.com', // Codex
  'codex@openai.com',
  'cursoragent@cursor.com', // Cursor background agents
  'noreply@aider.chat', // aider
  'aider@aider.chat',
  'jules@google.com', // Jules
  'devin@cognition.ai', // Devin
  'bot@sweep.dev', // Sweep
]);

/**
 * GitHub no-reply addresses of agents and bots: `123+copilot@users.noreply.github.com`,
 * `456+devin-ai-integration[bot]@users.noreply.github.com`, `github-actions[bot]@…`.
 * Plain user no-reply addresses (`123+alice@users.noreply.github.com`) are humans.
 */
const GITHUB_AGENT_EMAIL = /^(?:\d+\+)?(?:copilot|[^@]*\[bot\])@users\.noreply\.github\.com$/;

/** Canonical form of an e-mail address, used as the contributor key. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** True when a commit person is a known AI agent or bot rather than a human. */
export function isAgent(person: CommitPerson): boolean {
  const email = normalizeEmail(person.email);
  return (
    KNOWN_AGENT_EMAILS.has(email) ||
    GITHUB_AGENT_EMAIL.test(email) ||
    /\[bot\]$/i.test(person.name.trim())
  );
}

const CO_AUTHOR_TRAILER = /^[ \t]*co-authored-by:[ \t]*(.+?)[ \t]*<([^<>\s]+)>[ \t]*$/gim;

/** Reads the `Co-Authored-By: Name <email>` trailers of a commit message (case-insensitive key). */
export function parseCoAuthors(message: string): CommitPerson[] {
  return [...message.matchAll(CO_AUTHOR_TRAILER)].map((match) => ({
    name: (match[1] as string).trim(),
    email: (match[2] as string).trim(),
  }));
}

/** A name safe to publish: trimmed, empty when it is (or contains) an e-mail address. */
function displayName(name: string): string {
  const trimmed = name.trim();
  return trimmed.includes('@') ? '' : trimmed;
}

/** Everyone credited on a commit: its author, then its co-authors, each e-mail once. */
export function creditedPeople(commit: CommitRecord): CommitPerson[] {
  const coAuthors = commit.co_authors ?? parseCoAuthors(commit.message);
  const people = new Map<string, CommitPerson>();
  for (const person of [{ name: commit.author_name, email: commit.author_email }, ...coAuthors]) {
    const key = normalizeEmail(person.email);
    if (key && !people.has(key)) people.set(key, { name: displayName(person.name), email: key });
  }
  return [...people.values()];
}

/**
 * Commits that count for a slop: made at or after its creation, with a valid date, each SHA once.
 */
export function commitsSince(commits: readonly CommitRecord[], since: string): CommitRecord[] {
  const start = Date.parse(since);
  const seen = new Set<string>();
  return commits.filter((commit) => {
    const date = Date.parse(commit.date);
    if (Number.isNaN(date) || date < start || seen.has(commit.sha)) return false;
    seen.add(commit.sha);
    return true;
  });
}

/** Display name of a contributor whose commits carry no name. */
export const ANONYMOUS_NAME = 'Anonyme';

/** One credited contributor, before a job title is given. Holds an e-mail: internal only. */
export interface Contributor {
  /** Normalised e-mail, the contributor key. */
  email: string;
  /** Display name: the name used on the contributor's most recent commit. */
  name: string;
  kind: ContributorKind;
  /** Commits credited to the contributor (as author or co-author), oldest first. */
  commits: CommitRecord[];
}

/** Groups commits by contributor (e-mail). Co-authors are credited like the author. */
export function groupContributors(commits: readonly CommitRecord[]): Contributor[] {
  const sorted = [...commits].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  const contributors = new Map<string, Contributor>();
  for (const commit of sorted) {
    for (const person of creditedPeople(commit)) {
      const existing = contributors.get(person.email);
      if (existing) {
        existing.commits.push(commit);
        if (person.name) existing.name = person.name;
        if (isAgent(person)) existing.kind = 'agent';
      } else {
        contributors.set(person.email, {
          email: person.email,
          // Never fall back on the e-mail: it must not be exposed.
          name: person.name || ANONYMOUS_NAME,
          kind: isAgent(person) ? 'agent' : 'human',
          commits: [commit],
        });
      }
    }
  }
  return [...contributors.values()];
}

/** Fingerprint of a contributor's set of commits: changes when a commit is added or removed. */
export function commitsFingerprint(commits: readonly CommitRecord[]): string {
  const shas = [...new Set(commits.map((c) => c.sha))].sort();
  return createHash('sha256').update(shas.join('\n')).digest('hex');
}

/**
 * The part of a commit message worth showing to the LLM: no trailers (they hold e-mail addresses),
 * collapsed whitespace, bounded length.
 */
export function cleanCommitMessage(message: string, maxLength = 300): string {
  const lines = message
    .split('\n')
    .filter((line) => !/^[ \t]*[A-Za-z][A-Za-z-]*:[ \t]*.*<[^<>\s]+@[^<>\s]+>[ \t]*$/.test(line));
  const text = lines
    .join(' ')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[e-mail]')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}
