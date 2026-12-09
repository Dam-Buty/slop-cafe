-- #30: three slop channels instead of six (see community/003_three_channels). Messages already read
-- keep their Discord channel id but are filed under the channel that now holds their topic, so the
-- API only ever returns, and filters on, current channel kinds:
--   gameplay, lore, progression -> game-design (the whole discussion of the game),
--   feedback -> last-build (where players now give their feedback), last-build and votes unchanged.

UPDATE discussion_messages
SET channel_kind = CASE channel_kind WHEN 'feedback' THEN 'last-build' ELSE 'game-design' END
WHERE channel_kind IN ('gameplay', 'lore', 'progression', 'feedback');
