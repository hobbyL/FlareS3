const test = require("node:test");
const assert = require("node:assert/strict");
const { createSqliteDb } = require("../helpers/sqlite-db.cjs");

function insertUser(sqlite, id, username, status = "active") {
  sqlite
    .prepare(
      `INSERT INTO users (id, username, password_hash, role, status, quota_bytes, created_at, updated_at)
       VALUES (?, ?, 'hash', 'user', ?, 1024, '2026-01-01', '2026-01-01')`,
    )
    .run(id, username, status);
}

function insertFile(sqlite, { id = "file-1", ownerId = "owner-1" } = {}) {
  sqlite
    .prepare(
      `INSERT INTO files (id, owner_id, filename, r2_key, size, content_type, expires_in,
        created_at, expires_at, upload_status)
       VALUES (?, ?, 'note.txt', ?, 10, 'text/plain', 0, '2026-01-01',
        '9999-12-31T23:59:59.999Z', 'completed')`,
    )
    .run(id, ownerId, `flares3/${id}`);
}

function insertText(sqlite, { id = "text-1", ownerId = "owner-1" } = {}) {
  sqlite
    .prepare(
      `INSERT INTO texts (id, owner_id, title, content, created_at, updated_at)
       VALUES (?, ?, 'note', 'body', '2026-01-01', '2026-01-01')`,
    )
    .run(id, ownerId);
}

test("account share migration guards relationships and cleans records on permanent deletion", () => {
  const { sqlite } = createSqliteDb();
  insertUser(sqlite, "owner-1", "owner");
  insertUser(sqlite, "recipient-1", "reader");
  insertUser(sqlite, "disabled-1", "disabled", "disabled");
  insertFile(sqlite);
  insertText(sqlite);

  sqlite
    .prepare(
      `INSERT INTO file_user_shares (id, file_id, owner_id, recipient_id, created_at)
       VALUES ('file-share-1', 'file-1', 'owner-1', 'recipient-1', '2026-01-01')`,
    )
    .run();
  sqlite
    .prepare(
      `INSERT INTO text_user_shares (id, text_id, owner_id, recipient_id, created_at)
       VALUES ('text-share-1', 'text-1', 'owner-1', 'recipient-1', '2026-01-01')`,
    )
    .run();

  assert.throws(() => {
    sqlite
      .prepare(
        `INSERT INTO file_user_shares (id, file_id, owner_id, recipient_id, created_at)
         VALUES ('bad-owner', 'file-1', 'recipient-1', 'owner-1', '2026-01-01')`,
      )
      .run();
  }, /file_user_shares/);

  assert.throws(() => {
    sqlite
      .prepare(
        `INSERT INTO text_user_shares (id, text_id, owner_id, recipient_id, created_at)
         VALUES ('bad-self', 'text-1', 'owner-1', 'owner-1', '2026-01-01')`,
      )
      .run();
  }, /text_user_shares/);

  assert.throws(() => {
    sqlite
      .prepare(
        `INSERT INTO file_user_shares (id, file_id, owner_id, recipient_id, created_at)
         VALUES ('bad-disabled', 'file-1', 'owner-1', 'disabled-1', '2026-01-01')`,
      )
      .run();
  }, /file_user_shares/);

  assert.throws(() => {
    sqlite
      .prepare("UPDATE files SET owner_id = 'recipient-1' WHERE id = 'file-1'")
      .run();
  }, /cannot change owner/);

  sqlite.prepare("DELETE FROM files WHERE id = 'file-1'").run();
  sqlite.prepare("DELETE FROM texts WHERE id = 'text-1'").run();
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) AS n FROM file_user_shares").get().n,
    0,
  );
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) AS n FROM text_user_shares").get().n,
    0,
  );
  sqlite.close();
});

test("account share migration enforces one grant per recipient and resource", () => {
  const { sqlite } = createSqliteDb();
  insertUser(sqlite, "owner-1", "owner");
  insertUser(sqlite, "recipient-1", "reader");
  insertFile(sqlite);

  sqlite
    .prepare(
      `INSERT INTO file_user_shares (id, file_id, owner_id, recipient_id, created_at)
       VALUES ('grant-1', 'file-1', 'owner-1', 'recipient-1', '2026-01-01')`,
    )
    .run();
  assert.throws(() => {
    sqlite
      .prepare(
        `INSERT INTO file_user_shares (id, file_id, owner_id, recipient_id, created_at)
         VALUES ('grant-2', 'file-1', 'owner-1', 'recipient-1', '2026-01-02')`,
      )
      .run();
  }, /UNIQUE constraint failed/);
  sqlite.close();
});
