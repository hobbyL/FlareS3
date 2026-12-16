const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createSqliteDb } = require("../../helpers/sqlite-db.cjs");

const out =
  process.env.WORKER_TEST_OUTDIR || path.join(process.cwd(), ".test-dist");
const r2 = require(path.join(out, "services/r2.js"));
const { abortMultipart, completeMultipart } = require(
  path.join(out, "routes/upload/multipart.js"),
);

function fixture(t) {
  const { db, sqlite } = createSqliteDb();
  t.after(() => sqlite.close());
  sqlite.exec(`INSERT INTO users VALUES('u','u','placeholder','user','active',100000,'2026-01-01','2026-01-01',NULL);
INSERT INTO r2_configs(id,name,endpoint,bucket_name,access_key_id_enc,secret_access_key_enc,created_at,updated_at) VALUES ('c','fixture','https://example.invalid','bucket','a','b','2026-01-01','2026-01-01');`);
  sqlite.exec(`INSERT INTO files(id,owner_id,filename,r2_key,size,content_type,expires_in,created_at,expires_at,upload_status,short_code,require_login,multipart_upload_id,config_id) VALUES('id','u','example.txt','flares3/c/example.txt',100,'text/plain',0,'2026-01-01','9999-12-31T23:59:59.999Z','uploading','example1',1,'mp','c');
INSERT INTO upload_reservations VALUES('id','u','c',100,'active','2026-01-01','2026-01-01');`);
  t.mock.method(r2, "resolveR2ConfigForKey", async () => ({
    id: "c",
    config: {},
  }));
  t.mock.method(r2, "completeMultipartUpload", async () => {});
  t.mock.method(r2, "getObjectSize", async () => 100);
  t.mock.method(r2, "abortMultipartUpload", async () => {
    throw Object.assign(new Error("NoSuchUpload"), {
      name: "NoSuchUpload",
      $metadata: { httpStatusCode: 404 },
    });
  });
  const remove = t.mock.method(r2, "deleteObject", async () => {});
  function request(action) {
    const req = new Request(
      "https://example.invalid/api/upload/multipart/" + action,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          file_id: "id",
          upload_id: "mp",
          parts: [{ part_number: 1, etag: "one" }],
        }),
      },
    );
    req.user = { id: "u", role: "user" };
    return req;
  }
  return {
    db,
    sqlite,
    remove,
    complete: () => completeMultipart(request("complete"), { DB: db }),
    abort: () => abortMultipart(request("abort"), { DB: db }),
  };
}

test("a stale abort cannot remove a completed object or record an abort", async (t) => {
  const { db, sqlite, remove, complete, abort } = fixture(t);
  const batch = db.batch;
  db.batch = async (statements) => {
    db.batch = batch;
    assert.equal((await complete()).status, 200);
    return batch(statements);
  };
  const response = await abort();
  assert.equal(remove.mock.callCount(), 0);
  assert.equal(response.status, 409);
  assert.equal(
    sqlite.prepare("SELECT upload_status FROM files").get().upload_status,
    "completed",
  );
  assert.equal(
    sqlite.prepare("SELECT status FROM upload_reservations").get().status,
    "consumed",
  );
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) n FROM delete_queue").get().n,
    0,
  );
  assert.equal(
    sqlite
      .prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='UPLOAD_ABORT'")
      .get().n,
    0,
  );
});

test("completion cannot consume a replacement multipart session", async (t) => {
  const { sqlite, complete } = fixture(t);
  r2.completeMultipartUpload.mock.mockImplementation(async () => {
    sqlite.exec("UPDATE files SET multipart_upload_id='replacement'");
  });
  assert.equal((await complete()).status, 409);
  const row = sqlite
    .prepare("SELECT upload_status, multipart_upload_id FROM files")
    .get();
  assert.equal(row.upload_status, "uploading");
  assert.equal(row.multipart_upload_id, "replacement");
  assert.equal(
    sqlite.prepare("SELECT status FROM upload_reservations").get().status,
    "active",
  );
});

test("an abort that wins during completion queues the original upload once", async (t) => {
  const { sqlite, remove, complete, abort } = fixture(t);
  let cancelStatus;
  r2.completeMultipartUpload.mock.mockImplementation(async () => {
    cancelStatus = (await abort()).status;
  });
  const result = await complete();
  assert.equal(cancelStatus, 200);
  assert.ok(result.status >= 400);
  assert.equal(remove.mock.callCount(), 0);
  assert.equal(
    sqlite.prepare("SELECT upload_status FROM files").get().upload_status,
    "deleted",
  );
  assert.equal(
    sqlite.prepare("SELECT status FROM upload_reservations").get().status,
    "released",
  );
  await abort();
  assert.deepEqual(
    sqlite
      .prepare("SELECT multipart_upload_id FROM delete_queue")
      .all()
      .map((r) => r.multipart_upload_id),
    ["mp"],
  );
  assert.equal(
    sqlite
      .prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='UPLOAD_ABORT'")
      .get().n,
    1,
  );
});
