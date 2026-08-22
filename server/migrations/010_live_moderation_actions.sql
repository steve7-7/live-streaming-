ALTER TABLE live_messages ADD COLUMN hidden_at TEXT;
CREATE INDEX IF NOT EXISTS live_messages_visible_stream_created_idx
  ON live_messages(stream_id, hidden_at, created_at);
CREATE TABLE IF NOT EXISTS live_moderation_actions (
  id TEXT PRIMARY KEY,
  stream_id TEXT NOT NULL REFERENCES streams(id) ON DELETE CASCADE,
  moderator_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  message_id TEXT REFERENCES live_messages(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS live_moderation_actions_stream_created_idx
  ON live_moderation_actions(stream_id, created_at);
