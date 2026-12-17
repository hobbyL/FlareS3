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

test("public chat migration enforces message content and active-user integrity", () => {
  const { sqlite } = createSqliteDb({ throughMigration: "0013" });
  insertUser(sqlite, "active-user", "alice");
  insertUser(sqlite, "disabled-user", "inactive", "disabled");

  sqlite
    .prepare(
      `INSERT INTO chat_messages (message_id, user_id, username, content, created_at)
       VALUES ('message-1', 'active-user', 'alice', 'hello', '2026-12-17T00:00:00.000Z')`,
    )
    .run();

  assert.equal(
    sqlite.prepare("SELECT COUNT(*) AS n FROM chat_messages").get().n,
    1,
  );
  assert.throws(() => {
    sqlite
      .prepare(
        `INSERT INTO chat_messages (message_id, user_id, username, content, created_at)
         VALUES ('disabled-message', 'disabled-user', 'inactive', 'hello', '2026-12-17')`,
      )
      .run();
  }, /active user/);
  assert.throws(() => {
    sqlite
      .prepare(
        `INSERT INTO chat_messages (message_id, user_id, username, content, created_at)
         VALUES ('missing-user-message', 'missing-user', 'ghost', 'hello', '2026-12-17')`,
      )
      .run();
  }, /active user/);
  assert.throws(() => {
    sqlite
      .prepare(
        `INSERT INTO chat_messages (message_id, user_id, username, content, created_at)
         VALUES ('empty-message', 'active-user', 'alice', '  ', '2026-12-17')`,
      )
      .run();
  }, /CHECK constraint failed/);
  assert.throws(() => {
    sqlite
      .prepare(
        `INSERT INTO chat_messages (message_id, user_id, username, content, created_at)
         VALUES ('long-message', 'active-user', 'alice', ?, '2026-12-17')`,
      )
      .run("x".repeat(2001));
  }, /CHECK constraint failed/);

  const indexes = sqlite
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'chat_messages'",
    )
    .all()
    .map((row) => row.name);
  assert.ok(indexes.includes("idx_chat_messages_created_at_id"));
  assert.ok(indexes.includes("idx_chat_messages_user_id_id"));
  sqlite.close();
});
