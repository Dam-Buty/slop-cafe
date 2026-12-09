-- #30: three channels per slop instead of six, so the discussion stops scattering. SQLite cannot
-- change a CHECK constraint in place, so the table is rebuilt (same technique as 002). Mapping:
--   gameplay -> game-design, last-build and votes unchanged,
--   lore, progression and feedback dropped (their Discord channels stay, untracked).

CREATE TABLE slop_channels_new (
  slop_id INTEGER NOT NULL REFERENCES slops (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('game-design', 'last-build', 'votes')),
  discord_channel_id TEXT NOT NULL UNIQUE,
  PRIMARY KEY (slop_id, kind)
) STRICT;

INSERT INTO slop_channels_new (slop_id, kind, discord_channel_id)
SELECT
  slop_id,
  CASE kind WHEN 'gameplay' THEN 'game-design' ELSE kind END,
  discord_channel_id
FROM slop_channels
WHERE kind IN ('gameplay', 'last-build', 'votes');

DROP TABLE slop_channels;
ALTER TABLE slop_channels_new RENAME TO slop_channels;
