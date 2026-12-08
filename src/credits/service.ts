/**
 * Computes a slop's credits after each deploy: records the new commits, groups them by
 * contributor and asks DeepSeek for a job title for each contributor whose commits changed.
 * @module
 */

import type { Slop } from '../contracts/community.js';
import type { CommitRecord, CreditEntry } from '../contracts/credits.js';
import { FALLBACK_JOB_TITLE } from '../contracts/credits.js';
import type { Logger } from '../contracts/logger.js';
import {
  type Contributor,
  cleanCommitMessage,
  commitsFingerprint,
  commitsSince,
  groupContributors,
} from './contributors.js';
import type { JobTitleGenerator } from './deepseek.js';
import type { CachedTitle, CreditsStore } from './store.js';

export interface CreditsServiceDeps {
  store: CreditsStore;
  logger: Logger;
  /** Null when DeepSeek is not configured: uncached contributors get the fallback title. */
  generator: JobTitleGenerator | null;
  /** Maximum number of DeepSeek calls in flight. Default 4. */
  concurrency?: number;
  now?: () => Date;
}

export class CreditsService {
  /** Updates run one at a time, so that two quick deploys never ask DeepSeek twice. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: CreditsServiceDeps) {}

  /**
   * Records the commits of a deploy and recomputes the slop's credits. Never rejects for a DeepSeek
   * failure (the contributor gets a fallback title and is retried next time); may reject on a
   * database error, which the bus logs.
   */
  update(slop: Slop, commits: readonly CommitRecord[]): Promise<CreditEntry[]> {
    const run = this.queue.then(() => this.compute(slop, commits));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** The current credits of a slop (empty until the first deploy has been processed). */
  credits(slopId: number): CreditEntry[] {
    return this.deps.store.credits(slopId);
  }

  private async compute(slop: Slop, commits: readonly CommitRecord[]): Promise<CreditEntry[]> {
    const { store, logger } = this.deps;
    const now = () => (this.deps.now?.() ?? new Date()).toISOString();

    store.addCommits(slop.id, commitsSince(commits, slop.created_at));
    const contributors = groupContributors(store.listCommits(slop.id));
    const cache = store.titles(slop.id);

    let generated = 0;
    let failed = 0;
    const entries = await mapWithConcurrency(
      contributors,
      this.deps.concurrency ?? 4,
      async (contributor): Promise<CreditEntry> => {
        const fingerprint = commitsFingerprint(contributor.commits);
        const cached = cache.get(contributor.email);
        let title: Pick<CachedTitle, 'job_title' | 'blurb'> | undefined =
          cached?.fingerprint === fingerprint ? cached : undefined;

        if (!title && this.deps.generator) {
          try {
            title = await this.deps.generator.generate({
              slop: { title: slop.title, premise: slop.premise },
              name: contributor.name,
              kind: contributor.kind,
              messages: contributor.commits.map((c) => cleanCommitMessage(c.message)),
            });
            store.saveTitle(slop.id, { email: contributor.email, fingerprint, ...title }, now());
            generated++;
          } catch (error) {
            failed++;
            // No e-mail in logs either: the name is enough to find the contributor.
            logger.warn('Job title generation failed, will retry at the next deploy', {
              slug: slop.slug,
              contributor: contributor.name,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
        // An outdated title beats the generic one; it is regenerated at the next deploy.
        title ??= cached ?? { job_title: FALLBACK_JOB_TITLE, blurb: '' };
        return toEntry(contributor, title);
      },
    );

    entries.sort((a, b) => b.commits - a.commits || a.name.localeCompare(b.name));
    store.saveCredits(slop.id, entries, now());
    logger.info('Credits updated', {
      slug: slop.slug,
      contributors: entries.length,
      generated,
      failed,
      deepseek: this.deps.generator !== null,
    });
    return entries;
  }
}

/** The public line of a contributor: the e-mail is dropped here. */
function toEntry(
  contributor: Contributor,
  title: Pick<CachedTitle, 'job_title' | 'blurb'>,
): CreditEntry {
  return {
    name: contributor.name,
    kind: contributor.kind,
    job_title: title.job_title,
    blurb: title.blurb,
    commits: contributor.commits.length,
  };
}

/** `Promise.all(items.map(fn))` with at most `limit` calls in flight; keeps the order. */
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker));
  return results;
}
