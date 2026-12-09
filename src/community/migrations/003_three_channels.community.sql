-- #30: three channels per slop (game-design, last-build, votes) instead of six. The channels of
-- existing slops are not carried over: we start from scratch. SQLite cannot change a CHECK
-- constraint in place, so the table is dropped and recreated, empty.

DROP TABLE slop_channels;

CREATE TABLE slop_channels (
  slop_id INTEGER NOT NULL REFERENCES slops (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('game-design', 'last-build', 'votes')),
  discord_channel_id TEXT NOT NULL UNIQUE,
  PRIMARY KEY (slop_id, kind)
) STRICT;
