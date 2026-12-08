/**
 * SQL on the credits tables of `community.db` (see `./migrations/`). The only place where they are
 * queried.
 * @module
 */

import type Database from 'better-sqlite3';
import type { CommitPerson, CommitRecord, CreditEntry } from '../contracts/credits.js';

/** A cached job title for one contributor of one slop. */
export interface CachedTitle {
  email: string;
  fingerprint: string;
  job_title: string;
  blurb: string;
}

interface CommitRow {
  sha: string;
  author_name: string;
  author_email: string;
  date: string;
  message: string;
  co_authors: string | null;
}

export class CreditsStore {
  private readonly insertCommit;
  private readonly selectCommits;
  private readonly selectTitles;
  private readonly upsertTitle;
  private readonly upsertList;
  private readonly selectList;

  constructor(private readonly db: Database.Database) {
    this.insertCommit = db.prepare(
      `INSERT OR IGNORE INTO credit_commits
         (slop_id, sha, author_name, author_email, date, message, co_authors)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    this.selectCommits = db.prepare<[number], CommitRow>(
      `SELECT sha, author_name, author_email, date, message, co_authors
       FROM credit_commits WHERE slop_id = ?`,
    );
    this.selectTitles = db.prepare<[number], CachedTitle>(
      'SELECT email, fingerprint, job_title, blurb FROM credit_titles WHERE slop_id = ?',
    );
    this.upsertTitle = db.prepare(
      `INSERT INTO credit_titles (slop_id, email, fingerprint, job_title, blurb, generated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (slop_id, email) DO UPDATE SET
         fingerprint = excluded.fingerprint, job_title = excluded.job_title,
         blurb = excluded.blurb, generated_at = excluded.generated_at`,
    );
    this.upsertList = db.prepare(
      `INSERT INTO credit_lists (slop_id, credits, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (slop_id) DO UPDATE SET credits = excluded.credits, updated_at = excluded.updated_at`,
    );
    this.selectList = db.prepare<[number], { credits: string }>(
      'SELECT credits FROM credit_lists WHERE slop_id = ?',
    );
  }

  /** Records commits for a slop; SHAs already known are ignored. */
  addCommits(slopId: number, commits: readonly CommitRecord[]): void {
    this.db.transaction(() => {
      for (const c of commits) {
        this.insertCommit.run(
          slopId,
          c.sha,
          c.author_name,
          c.author_email,
          c.date,
          c.message,
          c.co_authors ? JSON.stringify(c.co_authors) : null,
        );
      }
    })();
  }

  /** Every commit recorded for a slop. */
  listCommits(slopId: number): CommitRecord[] {
    return this.selectCommits.all(slopId).map((row) => {
      const commit: CommitRecord = {
        sha: row.sha,
        author_name: row.author_name,
        author_email: row.author_email,
        date: row.date,
        message: row.message,
      };
      if (row.co_authors !== null) commit.co_authors = JSON.parse(row.co_authors) as CommitPerson[];
      return commit;
    });
  }

  /** Cached job titles of a slop, by normalised e-mail. */
  titles(slopId: number): Map<string, CachedTitle> {
    return new Map(this.selectTitles.all(slopId).map((row) => [row.email, row]));
  }

  saveTitle(slopId: number, title: CachedTitle, generatedAt: string): void {
    this.upsertTitle.run(
      slopId,
      title.email,
      title.fingerprint,
      title.job_title,
      title.blurb,
      generatedAt,
    );
  }

  saveCredits(slopId: number, credits: readonly CreditEntry[], updatedAt: string): void {
    this.upsertList.run(slopId, JSON.stringify(credits), updatedAt);
  }

  /** The public credits of a slop, or an empty list if not computed yet. */
  credits(slopId: number): CreditEntry[] {
    const row = this.selectList.get(slopId);
    return row ? (JSON.parse(row.credits) as CreditEntry[]) : [];
  }
}
