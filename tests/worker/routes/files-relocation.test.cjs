const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createSqliteDb } = require("../helpers/sqlite-db.cjs");
const out =
  process.env.WORKER_TEST_OUTDIR || path.join(process.cwd(), ".test-dist");
const files = require(path.join(out, "routes/files.js"));
const factory = require(path.join(out, "services/storage/factory.js"));
const { recoverRelocations } = require(
  path.join(out, "services/fileRelocation.js"),
);
const { claimFileDeletion } = require(
  path.join(out, "services/fileDeletion.js"),
);
const oldKey = "storage/c/example.txt";
const newKey = "storage/c/after.txt";
function fixture(t) {
  const { db, sqlite } = createSqliteDb();
  t.after(() => sqlite.close());
  sqlite.exec(`INSERT INTO users VALUES('u','u','placeholder','user','active',100000,'2026-01-01','2026-01-01',NULL);
INSERT INTO r2_configs(id,name,endpoint,bucket_name,access_key_id_enc,secret_access_key_enc,created_at,updated_at) VALUES ('c','fixture','https://example.invalid','bucket','a','b','2026-01-01','2026-01-01');`);
  sqlite.exec(`INSERT INTO files(id,owner_id,filename,r2_key,size,content_type,expires_in,created_at,expires_at,upload_status,short_code,require_login,multipart_upload_id,config_id) VALUES('id','u','example.txt','storage/c/example.txt',100,'text/plain',0,'2026-01-01','9999-12-31T23:59:59.999Z','uploading','example1',1,'mp','c');
INSERT INTO upload_reservations VALUES('id','u','c',100,'active','2026-01-01','2026-01-01');`);
  sqlite.exec(
    `UPDATE files SET upload_status='completed',multipart_upload_id=NULL; UPDATE upload_reservations SET status='consumed';`,
  );

  const keys = new Set([oldKey]);
  const provider = {
    getSize: async (key) => (keys.has(key) ? 100 : null),
    checkExists: async (key) => keys.has(key),
    async move(a, b) {
      assert.ok(keys.delete(a));
      assert.ok(!keys.has(b));
      keys.add(b);
    },
    async delete(key) {
      keys.delete(key);
    },
  };
  t.mock.method(factory, "createProvider", async () => provider);
  const env = { DB: db };
  const call = (move = false) =>
    files[move ? "moveFile" : "renameFile"](
      Object.assign(
        new Request("https://example.invalid/api/files/id", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            move ? { dir: "docs" } : { new_name: "after.txt" },
          ),
        }),
        { user: { id: "u", role: "user" } },
      ),
      env,
      "id",
    );
  const state = () =>
    Object.values(
      sqlite
        .prepare(
          "SELECT r2_key, (SELECT COUNT(*) FROM audit_logs), (SELECT COUNT(*) FROM file_relocations) FROM files",
        )
        .get(),
    );
  const recover = async () => {
    sqlite.exec("UPDATE file_relocations SET updated_at='2000-01-01'");
    return recoverRelocations(env);
  };
  return { env, db, sqlite, keys, provider, call, state, recover };
}

for (const move of [false, true])
  test(
    (move ? "move" : "rename") +
      " rolls back a concurrent trash without a success audit",
    async (t) => {
      const { db, sqlite, keys, provider, call, state } = fixture(t);
      const original = provider.move;
      provider.move = async (a, b) => {
        await original(a, b);
        if (a !== oldKey) return;
        sqlite.exec(
          "UPDATE files SET upload_status='deleted',deleted_at='2026-01-01'",
        );
        assert.equal(await claimFileDeletion(db, "id", oldKey), null);
      };
      assert.equal((await call(move)).status, 409);
      assert.deepEqual([...keys], [oldKey]);
      assert.deepEqual(state(), [oldKey, 0, 0]);
    },
  );
for (const committed of [false, true])
  test(
    "D1 failure " +
      (committed ? "after" : "before") +
      " commit preserves the correct object",
    async (t) => {
      const { db, keys, call, state } = fixture(t);
      const batch = db.batch;
      db.batch = async (stmts) => {
        if (committed) await batch(stmts);
        throw new Error("simulated failure");
      };
      assert.equal((await call()).status, committed ? 200 : 503);
      const key = committed ? newKey : oldKey;
      assert.deepEqual([...keys], [key]);
      assert.deepEqual(state(), [key, committed ? 1 : 0, 0]);
    },
  );
test("copy keeps source until commit and a later job retries failed cleanup", async (t) => {
  const { keys, provider, call, state, recover } = fixture(t);
  provider.copy = async (a, b) => {
    assert.ok(keys.has(a));
    keys.add(b);
  };
  const del = provider.delete;
  provider.delete = async () => {
    assert.deepEqual(state(), [newKey, 1, 1]);
    throw Error("retry later");
  };
  assert.equal((await call()).status, 200);
  assert.deepEqual([...keys], [oldKey, newKey]);
  provider.delete = del;
  assert.equal((await recover()).succeeded, 1);
  assert.deepEqual([...keys], [newKey]);
  assert.deepEqual(state(), [newKey, 1, 0]);
});
test("a competing request cannot relocate the file during MOVE and recovery can finish an interrupted rollback", async (t) => {
  const { db, keys, provider, call, state, recover } = fixture(t);
  const original = provider.move;
  provider.move = async (a, b) => {
    if (a !== oldKey) throw Error("unavailable");
    assert.equal((await call(true)).status, 409);
    await original(a, b);
  };
  db.batch = async () => {
    throw Error("interrupted");
  };
  assert.equal((await call()).status, 503);
  assert.deepEqual(state(), [oldKey, 0, 1]);
  provider.move = original;
  assert.equal((await recover()).succeeded, 1);
  assert.deepEqual([...keys], [oldKey]);
  assert.deepEqual(state(), [oldKey, 0, 0]);
});

test("a mismatched copy keeps the source and never publishes the new key", async (t) => {
  const { provider, keys, call, state, recover } = fixture(t);
  provider.copy = async (a, b) => keys.add(b);
  provider.getSize = async (key) => (key === newKey ? 42 : 100);
  assert.equal((await call()).status, 502);
  assert.deepEqual(state(), [oldKey, 0, 1]);
  assert.equal((await recover()).succeeded, 0);
  assert.ok(keys.has(oldKey));
});
test("cleanup cannot discard the last copy if a committed destination disappears", async (t) => {
  const { provider, keys, call, state, recover } = fixture(t);
  provider.copy = async (a, b) => keys.add(b);
  provider.delete = async () => {
    throw Error("busy");
  };
  assert.equal((await call()).status, 200);
  keys.delete(newKey);
  provider.delete = async (key) => keys.delete(key);
  assert.equal((await recover()).succeeded, 0);
  assert.deepEqual(state(), [newKey, 1, 1]);
  assert.ok(keys.has(oldKey));
});
