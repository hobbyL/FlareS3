-- Account-level read access for individual files and texts.

CREATE TABLE IF NOT EXISTS file_user_shares (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  recipient_id TEXT NOT NULL,
  created_at DATETIME NOT NULL,
  UNIQUE (file_id, recipient_id)
);

CREATE INDEX IF NOT EXISTS idx_file_user_shares_owner
  ON file_user_shares(owner_id, file_id);
CREATE INDEX IF NOT EXISTS idx_file_user_shares_recipient
  ON file_user_shares(recipient_id, created_at DESC);

CREATE TABLE IF NOT EXISTS text_user_shares (
  id TEXT PRIMARY KEY,
  text_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  recipient_id TEXT NOT NULL,
  created_at DATETIME NOT NULL,
  UNIQUE (text_id, recipient_id)
);

CREATE INDEX IF NOT EXISTS idx_text_user_shares_owner
  ON text_user_shares(owner_id, text_id);
CREATE INDEX IF NOT EXISTS idx_text_user_shares_recipient
  ON text_user_shares(recipient_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS trg_file_user_shares_integrity_insert
BEFORE INSERT ON file_user_shares
WHEN NEW.recipient_id = NEW.owner_id
  OR NOT EXISTS (
    SELECT 1 FROM users WHERE id = NEW.owner_id AND status = 'active'
  )
  OR NOT EXISTS (
    SELECT 1 FROM users WHERE id = NEW.recipient_id AND status = 'active'
  )
  OR NOT EXISTS (
    SELECT 1 FROM files
    WHERE id = NEW.file_id
      AND owner_id = NEW.owner_id
      AND upload_status = 'completed'
      AND deleted_at IS NULL
      AND julianday(expires_at) > julianday('now')
  )
BEGIN
  SELECT RAISE(ABORT, 'file_user_shares must reference an active recipient and a live owned file');
END;

CREATE TRIGGER IF NOT EXISTS trg_file_user_shares_integrity_update
BEFORE UPDATE OF file_id, owner_id, recipient_id ON file_user_shares
WHEN NEW.recipient_id = NEW.owner_id
  OR NOT EXISTS (
    SELECT 1 FROM users WHERE id = NEW.owner_id AND status = 'active'
  )
  OR NOT EXISTS (
    SELECT 1 FROM users WHERE id = NEW.recipient_id AND status = 'active'
  )
  OR NOT EXISTS (
    SELECT 1 FROM files
    WHERE id = NEW.file_id
      AND owner_id = NEW.owner_id
      AND upload_status = 'completed'
      AND deleted_at IS NULL
      AND julianday(expires_at) > julianday('now')
  )
BEGIN
  SELECT RAISE(ABORT, 'file_user_shares must reference an active recipient and a live owned file');
END;

CREATE TRIGGER IF NOT EXISTS trg_text_user_shares_integrity_insert
BEFORE INSERT ON text_user_shares
WHEN NEW.recipient_id = NEW.owner_id
  OR NOT EXISTS (
    SELECT 1 FROM users WHERE id = NEW.owner_id AND status = 'active'
  )
  OR NOT EXISTS (
    SELECT 1 FROM users WHERE id = NEW.recipient_id AND status = 'active'
  )
  OR NOT EXISTS (
    SELECT 1 FROM texts
    WHERE id = NEW.text_id
      AND owner_id = NEW.owner_id
      AND deleted_at IS NULL
  )
BEGIN
  SELECT RAISE(ABORT, 'text_user_shares must reference an active recipient and a live owned text');
END;

CREATE TRIGGER IF NOT EXISTS trg_text_user_shares_integrity_update
BEFORE UPDATE OF text_id, owner_id, recipient_id ON text_user_shares
WHEN NEW.recipient_id = NEW.owner_id
  OR NOT EXISTS (
    SELECT 1 FROM users WHERE id = NEW.owner_id AND status = 'active'
  )
  OR NOT EXISTS (
    SELECT 1 FROM users WHERE id = NEW.recipient_id AND status = 'active'
  )
  OR NOT EXISTS (
    SELECT 1 FROM texts
    WHERE id = NEW.text_id
      AND owner_id = NEW.owner_id
      AND deleted_at IS NULL
  )
BEGIN
  SELECT RAISE(ABORT, 'text_user_shares must reference an active recipient and a live owned text');
END;

CREATE TRIGGER IF NOT EXISTS trg_files_user_share_owner_update
BEFORE UPDATE OF owner_id ON files
WHEN NEW.owner_id <> OLD.owner_id
  AND EXISTS (SELECT 1 FROM file_user_shares WHERE file_id = OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'files with account shares cannot change owner');
END;

CREATE TRIGGER IF NOT EXISTS trg_texts_user_share_owner_update
BEFORE UPDATE OF owner_id ON texts
WHEN NEW.owner_id <> OLD.owner_id
  AND EXISTS (SELECT 1 FROM text_user_shares WHERE text_id = OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'texts with account shares cannot change owner');
END;

CREATE TRIGGER IF NOT EXISTS trg_files_delete_user_shares
AFTER DELETE ON files
BEGIN
  DELETE FROM file_user_shares WHERE file_id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_texts_delete_user_shares
AFTER DELETE ON texts
BEGIN
  DELETE FROM text_user_shares WHERE text_id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_users_delete_user_shares
AFTER DELETE ON users
BEGIN
  DELETE FROM file_user_shares WHERE owner_id = OLD.id OR recipient_id = OLD.id;
  DELETE FROM text_user_shares WHERE owner_id = OLD.id OR recipient_id = OLD.id;
END;
