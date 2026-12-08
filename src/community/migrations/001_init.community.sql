-- Initial schema of community.db (owned by L0; later changes belong to L3 as new migrations).
-- Timestamps are ISO 8601 UTC strings with milliseconds, e.g. 2026-12-08T17:11:04.123Z.

CREATE TABLE slops (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  premise TEXT NOT NULL,
  week TEXT NOT NULL,                       -- ISO week, YYYY-WW
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
  discord_category_id TEXT,
  repo_url TEXT,
  current_build_hash TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE INDEX slops_status ON slops (status, created_at);

CREATE TABLE slop_channels (
  slop_id INTEGER NOT NULL REFERENCES slops (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (
    kind IN ('game-design', 'scenario', 'mechanics', 'progression', 'playable-build', 'feedback')
  ),
  discord_channel_id TEXT NOT NULL UNIQUE,
  PRIMARY KEY (slop_id, kind)
) STRICT;

CREATE TABLE builds (
  slop_id INTEGER NOT NULL REFERENCES slops (id) ON DELETE CASCADE,
  hash TEXT NOT NULL,
  deployed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  manifest TEXT NOT NULL CHECK (json_valid(manifest)),
  notes TEXT,
  PRIMARY KEY (slop_id, hash)
) STRICT;

CREATE INDEX builds_deployed_at ON builds (slop_id, deployed_at);

CREATE TABLE members (
  discord_user_id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  avatar_url TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;
