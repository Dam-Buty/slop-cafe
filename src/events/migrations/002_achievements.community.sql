-- #38: achievements of the slops, recorded once each so that the logbook announces them once.
-- Keyed by slug (not slops.id): the events module reaches slops through CommunityRepo only.
--   key = 'goal:<goal id>:<target>'   a community goal crossed its target
--   key = 'game_completed:<player>'   a connected player finished the game
-- `achievement` holds the Achievement object of src/contracts/bus.ts, as JSON.

CREATE TABLE achievements (
  slop TEXT NOT NULL,
  key TEXT NOT NULL,
  unlocked_at TEXT NOT NULL,
  achievement TEXT NOT NULL CHECK (json_valid(achievement)),
  PRIMARY KEY (slop, key)
) STRICT;

CREATE INDEX achievements_unlocked_at ON achievements (slop, unlocked_at);
