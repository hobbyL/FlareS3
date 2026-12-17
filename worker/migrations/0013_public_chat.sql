-- Public chat messages remain available for 90 days and are pruned by cleanupRetention.
CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL,
  username TEXT NOT NULL,
  content TEXT NOT NULL CHECK (length(trim(content)) > 0 AND length(content) <= 2000),
  created_at DATETIME NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_created_at_id
  ON chat_messages(created_at, id);

CREATE INDEX IF NOT EXISTS idx_chat_messages_user_id_id
  ON chat_messages(user_id, id);

CREATE TRIGGER IF NOT EXISTS trg_chat_messages_active_user_insert
BEFORE INSERT ON chat_messages
WHEN NOT EXISTS (
  SELECT 1 FROM users WHERE id = NEW.user_id AND status = 'active'
)
BEGIN
  SELECT RAISE(ABORT, 'chat_messages.user_id must reference an active user');
END;

CREATE TRIGGER IF NOT EXISTS trg_chat_messages_active_user_update
BEFORE UPDATE OF user_id ON chat_messages
WHEN NOT EXISTS (
  SELECT 1 FROM users WHERE id = NEW.user_id AND status = 'active'
)
BEGIN
  SELECT RAISE(ABORT, 'chat_messages.user_id must reference an active user');
END;
