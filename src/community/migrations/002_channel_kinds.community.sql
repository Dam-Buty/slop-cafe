-- #27: new set of slop channels. SQLite cannot change a CHECK constraint in place, so the table is
-- rebuilt. Nothing is in production yet, so existing rows follow a simple mapping:
--   game-design -> gameplay, scenario -> lore, playable-build -> last-build,
--   progression and feedback unchanged, mechanics dropped (its Discord channel stays, untracked).
-- Slops created before this migration have no `votes` channel: polls are refused for them (409)
-- until one is recorded.

CREATE TABLE slop_channels_new (
  slop_id INTEGER NOT NULL REFERENCES slops (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (
    kind IN ('gameplay', 'lore', 'progression', 'last-build', 'feedback', 'votes')
  ),
  discord_channel_id TEXT NOT NULL UNIQUE,
  PRIMARY KEY (slop_id, kind)
) STRICT;

INSERT INTO slop_channels_new (slop_id, kind, discord_channel_id)
SELECT
  slop_id,
  CASE kind
    WHEN 'game-design' THEN 'gameplay'
    WHEN 'scenario' THEN 'lore'
    WHEN 'playable-build' THEN 'last-build'
    ELSE kind
  END,
  discord_channel_id
FROM slop_channels
WHERE kind <> 'mechanics';

DROP TABLE slop_channels;
ALTER TABLE slop_channels_new RENAME TO slop_channels;
