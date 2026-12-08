-- Initial schema of events.db (owned by L1). Only `src/events/store.ts` may query these tables.
-- Timestamps are integers, in milliseconds since the Unix epoch.

-- The append-only journal of game events.
CREATE TABLE events (
  id TEXT PRIMARY KEY,                      -- ULID, generated on reception: sorts by reception time
  slop TEXT NOT NULL,                       -- slop slug
  build TEXT NOT NULL,                      -- build hash
  player TEXT NOT NULL,                     -- Discord user id, or anonymous SDK id (anon_…)
  type TEXT NOT NULL,                       -- core type or x.custom
  ts INTEGER NOT NULL,                      -- client timestamp (not trusted)
  received_at INTEGER NOT NULL,             -- server timestamp
  payload TEXT NOT NULL CHECK (json_valid(payload))
) STRICT;

CREATE INDEX events_slop_type ON events (slop, type);
CREATE INDEX events_slop_build ON events (slop, build);
CREATE INDEX events_player ON events (player);

-- Anonymous SDK ids claimed by a Discord member at login (EventStore.linkAnonymousPlayer).
-- Leaderboards and aggregates count an anonymous id's events as its member's.
CREATE TABLE player_links (
  anonymous_id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL,
  linked_at INTEGER NOT NULL
) STRICT;

CREATE INDEX player_links_member ON player_links (member_id);
