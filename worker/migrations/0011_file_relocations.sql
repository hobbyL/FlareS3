-- Moving and renaming reserve both keys until the remote operation is reconciled.
CREATE TABLE IF NOT EXISTS file_relocations (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL UNIQUE,
  old_key TEXT NOT NULL UNIQUE,
  new_key TEXT NOT NULL UNIQUE,
  config_id TEXT,
  size INTEGER NOT NULL,
  uses_copy INTEGER NOT NULL,
  phase TEXT NOT NULL CHECK (phase IN ('moving', 'rollback', 'committed')),
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_file_relocations_updated ON file_relocations(updated_at);

CREATE TRIGGER IF NOT EXISTS trg_files_relocation_insert
BEFORE INSERT ON files
WHEN EXISTS (SELECT 1 FROM file_relocations WHERE NEW.r2_key IN (old_key, new_key))
BEGIN
  SELECT RAISE(ABORT, 'file key reserved for relocation');
END;

CREATE TRIGGER IF NOT EXISTS trg_files_relocation_update
BEFORE UPDATE OF r2_key ON files
WHEN EXISTS (SELECT 1 FROM file_relocations
             WHERE file_id <> NEW.id AND NEW.r2_key IN (old_key, new_key))
BEGIN
  SELECT RAISE(ABORT, 'file key reserved for relocation');
END;
