-- Credits module (L4) tables in community.db.
-- No foreign keys to `slops`: other modules' tables are only reached through CommunityRepo.
-- E-mail addresses are stored here (they key contributors) but never leave the module.

-- Every commit credited to a slop, accumulated across deploys (a CI with a shallow clone or a
-- partial `git log` must not shrink the credits). Only commits made after the slop was created.
CREATE TABLE credit_commits (
  slop_id INTEGER NOT NULL,
  sha TEXT NOT NULL,
  author_name TEXT NOT NULL,
  author_email TEXT NOT NULL,
  date TEXT NOT NULL,                       -- ISO 8601, as sent by the CI
  message TEXT NOT NULL,
  co_authors TEXT,                          -- JSON array of { name, email }, or NULL to parse trailers
  PRIMARY KEY (slop_id, sha)
) STRICT;

-- DeepSeek output per (slop, contributor), valid while the contributor's commit set is unchanged.
-- Only successful generations are stored: a failure is retried at the next deploy.
CREATE TABLE credit_titles (
  slop_id INTEGER NOT NULL,
  email TEXT NOT NULL,                      -- normalised (trimmed, lowercase)
  fingerprint TEXT NOT NULL,                -- sha256 of the contributor's sorted commit SHAs
  job_title TEXT NOT NULL,
  blurb TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  PRIMARY KEY (slop_id, email)
) STRICT;

-- The public credits of each slop (no e-mails), recomputed after each deploy.
CREATE TABLE credit_lists (
  slop_id INTEGER PRIMARY KEY,
  credits TEXT NOT NULL,                    -- JSON array of CreditEntry
  updated_at TEXT NOT NULL
) STRICT;
