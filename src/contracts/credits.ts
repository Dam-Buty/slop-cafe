/**
 * Credits: each game's end credits, compiled from the commits made since the slop started, with a
 * job title invented by an LLM for each contributor (humans and agents alike).
 *
 * Owned by L0, frozen after merge. Implemented by L4 (`src/credits/`).
 * @module
 */

import type { Manifest, ServedManifest } from './manifest.js';

/** A person credited on a commit, as found in its author fields or `Co-Authored-By` trailers. */
export interface CommitPerson {
  name: string;
  email: string;
}

/**
 * One commit, as sent by the game's CI in `commits.json` (produced from `git log`).
 *
 * `co_authors` is optional: when the CI does not provide it, the backend parses the
 * `Co-Authored-By: Name <email>` trailers from `message`.
 */
export interface CommitRecord {
  /** Full commit SHA. */
  sha: string;
  author_name: string;
  author_email: string;
  /** Commit date, ISO 8601 (`git log --format=%aI`). */
  date: string;
  /** Full commit message (subject + body + trailers). */
  message: string;
  /** Co-authors read from the `Co-Authored-By` trailers. */
  co_authors?: CommitPerson[];
}

/** Content of `commits.json`: commits in any order. */
export type CommitsFile = CommitRecord[];

/** Whether a contributor is a human or an AI agent (e.g. `Claude <noreply@anthropic.com>`). */
export type ContributorKind = 'human' | 'agent';

/** Job title given to a contributor when DeepSeek is unreachable or not configured. */
export const FALLBACK_JOB_TITLE = 'Contributeur·ice';

/**
 * One line of the credits. **Never contains an e-mail address**: only names are public.
 */
export interface CreditEntry {
  /** Display name (the most recent name used with the contributor's e-mail). */
  name: string;
  kind: ContributorKind;
  /** Invented job title, e.g. "Lead Spit Physicist", or {@link FALLBACK_JOB_TITLE}. */
  job_title: string;
  /** One sentence about the contribution. Empty string when not generated. */
  blurb: string;
  /** Number of commits credited (as author or co-author) since the slop started. */
  commits: number;
}

/** Output expected from the LLM for one contributor (DeepSeek, JSON output mode). */
export interface JobTitleSuggestion {
  job_title: string;
  blurb: string;
}

/** Context passed to a {@link ManifestEnricher}. */
export interface ManifestEnrichContext {
  /** Slug of the slop being served. */
  slug: string;
  /** Hash of the build being served. */
  build: string;
}

/**
 * Turns the manifest shipped by a build into the manifest served to games.
 *
 * Extension point between hosting (L3) and credits (L4): L3 calls the enricher it receives when
 * serving `GET /play/:slug/b/:hash/slop.json`; L4 provides the implementation that adds `credits`.
 * The two modules never import each other; `src/app.ts` wires them.
 *
 * Must not throw for missing credits: return `credits: []` instead.
 */
export type ManifestEnricher = (
  manifest: Manifest,
  context: ManifestEnrichContext,
) => Promise<ServedManifest>;
