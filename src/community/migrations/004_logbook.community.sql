-- #38: a fourth channel per slop, `logbook`. SQLite cannot change a CHECK constraint in place, so
-- the table is rebuilt; unlike 003, existing channels are kept: new table, rows copied, old table
-- dropped, new one renamed. Existing slops get their `logbook` channel from the bot at startup.

CREATE TABLE slop_channels_new (
  slop_id INTEGER NOT NULL REFERENCES slops (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('game-design', 'last-build', 'votes', 'logbook')),
  discord_channel_id TEXT NOT NULL UNIQUE,
  PRIMARY KEY (slop_id, kind)
) STRICT;

INSERT INTO slop_channels_new (slop_id, kind, discord_channel_id)
SELECT slop_id, kind, discord_channel_id FROM slop_channels;

DROP TABLE slop_channels;
ALTER TABLE slop_channels_new RENAME TO slop_channels;
