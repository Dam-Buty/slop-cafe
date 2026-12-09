-- Discussions module (#27) tables in community.db: what is said in the slop channels, and the polls
-- the agent runs in `votes`. No foreign keys to `slops` (other modules' tables are only reached
-- through CommunityRepo); slops are never deleted, and archived slops stay readable.
-- Timestamps are ISO 8601 UTC strings with milliseconds.

-- Every message of a slop channel or of one of its threads, bot messages included. A message
-- deleted in Discord keeps its row as a trace (deleted_at set), without its content.
CREATE TABLE discussion_messages (
  id TEXT PRIMARY KEY,                      -- Discord message id
  slop_id INTEGER NOT NULL,
  channel_kind TEXT NOT NULL,               -- ChannelKind of the slop channel (the thread's parent)
  channel_id TEXT NOT NULL,                 -- Discord id of the slop channel
  thread_id TEXT,                           -- Discord id of the thread, if posted in one
  author_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  author_bot INTEGER NOT NULL CHECK (author_bot IN (0, 1)),
  content TEXT NOT NULL,
  created_at TEXT NOT NULL,
  edited_at TEXT,
  deleted_at TEXT,
  reply_to TEXT,                            -- Discord id of the message it replies to
  attachments TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(attachments))  -- JSON array of URLs
) STRICT;

CREATE INDEX discussion_messages_slop ON discussion_messages (slop_id, created_at, id);
CREATE INDEX discussion_messages_channel
  ON discussion_messages (coalesce(thread_id, channel_id), created_at);

-- One row per (message, emoji, member). Rowid order is the order reactions were seen.
CREATE TABLE discussion_reactions (
  message_id TEXT NOT NULL REFERENCES discussion_messages (id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,                      -- unicode, or <:name:id> for a custom emoji
  user_id TEXT NOT NULL,
  PRIMARY KEY (message_id, emoji, user_id)
) STRICT;

-- Polls published through the agent API. Polls posted by hand in Discord are not here.
CREATE TABLE polls (
  id TEXT PRIMARY KEY,                      -- Discord message id of the poll
  slop_id INTEGER NOT NULL,
  channel_id TEXT NOT NULL,                 -- the slop's `votes` channel
  url TEXT NOT NULL,
  question TEXT NOT NULL,
  answers TEXT NOT NULL CHECK (json_valid(answers)),  -- JSON array of answer texts; Discord ids are 1..n
  allow_multiselect INTEGER NOT NULL CHECK (allow_multiselect IN (0, 1)),
  duration_hours INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  end_requested_at TEXT,
  closed_at TEXT,                           -- set once Discord has finalized the results
  final_counts TEXT CHECK (final_counts IS NULL OR json_valid(final_counts))  -- JSON { answer_id: votes }
) STRICT;

CREATE INDEX polls_slop ON polls (slop_id, created_at);
CREATE INDEX polls_open ON polls (closed_at, created_at);

-- Live votes of open polls; replaced by the final voters at closing.
CREATE TABLE poll_votes (
  poll_id TEXT NOT NULL REFERENCES polls (id) ON DELETE CASCADE,
  answer_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (poll_id, answer_id, user_id)
) STRICT;

-- One binding decision per closed poll.
CREATE TABLE decisions (
  poll_id TEXT PRIMARY KEY REFERENCES polls (id) ON DELETE CASCADE,
  slop_id INTEGER NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('adopted', 'no_majority')),
  winners TEXT NOT NULL CHECK (json_valid(winners)),  -- JSON array of answer ids
  total_votes INTEGER NOT NULL,
  decided_at TEXT NOT NULL
) STRICT;

CREATE INDEX decisions_slop ON decisions (slop_id, decided_at);
