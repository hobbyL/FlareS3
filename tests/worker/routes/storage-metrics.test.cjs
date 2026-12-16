const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createSqliteDb } = require("../helpers/sqlite-db.cjs");
const out =
  process.env.WORKER_TEST_OUTDIR || path.join(process.cwd(), ".test-dist");
const { getStats } = require(path.join(out, "routes/stats.js"));
const { getStorageMetrics } = require(
  path.join(out, "services/storageMetrics.js"),
);
const { getAdminOverviewData } = require(
  path.join(out, "services/adminOverview.js"),
);
const { getTotalUserUsedSpace, getTotalConfigUsedSpace } = require(
  path.join(out, "services/uploadReservations.js"),
);

test("user and admin stats agree with quota reservations and retained objects", async (t) => {
  const { sqlite, db } = createSqliteDb();
  t.after(() => sqlite.close());
  sqlite.exec(`INSERT INTO users VALUES('u','u','placeholder','user','active',100000,'2026-01-01','2026-01-01',NULL);
INSERT INTO r2_configs(id,name,endpoint,bucket_name,access_key_id_enc,secret_access_key_enc,created_at,updated_at) VALUES ('c','fixture','https://example.invalid','bucket','a','b','2026-01-01','2026-01-01');`);
  sqlite.exec(`INSERT INTO files(id,owner_id,filename,r2_key,size,content_type,expires_in,created_at,expires_at,upload_status,short_code,require_login,multipart_upload_id,config_id) VALUES('id','u','example.txt','flares3/c/example.txt',100,'text/plain',0,'2026-01-01','9999-12-31T23:59:59.999Z','uploading','example1',1,'mp','c');
INSERT INTO upload_reservations VALUES('id','u','c',100,'active','2026-01-01','2026-01-01');`);
  const stats = async (role) => {
    const user = { id: "u", role, quota_bytes: 100000 };
    const res = await getStats(
      Object.assign(new Request("https://example.invalid/api/stats"), { user }),
      { DB: db },
    );
    return res.json();
  };
  async function verify(personal, global, files, reserved) {
    const own = await stats("user"),
      admin = await stats("admin");
    const { metrics } = await getAdminOverviewData({ DB: db });
    assert.equal(own.usedSpace, personal);
    assert.equal(own.usedSpace, await getTotalUserUsedSpace(db, "u"));
    assert.equal(own.reservedBytes, reserved);
    assert.equal(admin.usedSpace, global);
    assert.equal(admin.usedSpace, await getTotalConfigUsedSpace(db, "c"));
    assert.equal(metrics.usedSpace, admin.usedSpace);
    assert.equal(metrics.totalFiles, files);
    assert.equal(own.fileCount, files);
    assert.equal(own.expiringToday, 0);
    assert.equal(own.expiringThisWeek, 0);
    assert.equal(metrics.expiringThisWeek, 0);
  }
  await verify(100, 100, 0, 100);
  sqlite.exec(
    "UPDATE files SET upload_status='completed'; UPDATE upload_reservations SET status='consumed'",
  );
  await verify(100, 100, 1, 0);
  sqlite.exec("UPDATE files SET expires_at='2000-01-01T00:00:00.000Z'");
  await verify(0, 100, 0, 0);
  sqlite.exec(
    "UPDATE files SET upload_status='deleted',deleted_at='2026-01-01'",
  );
  await verify(0, 100, 0, 0);
});

test("expiry windows count only live completed files before the upper boundary", async (t) => {
  const { sqlite, db } = createSqliteDb();
  t.after(() => sqlite.close());
  sqlite.exec(`INSERT INTO users VALUES('u','u','placeholder','user','active',100000,'2026-01-01','2026-01-01',NULL);
INSERT INTO r2_configs(id,name,endpoint,bucket_name,access_key_id_enc,secret_access_key_enc,created_at,updated_at) VALUES ('c','fixture','https://example.invalid','bucket','a','b','2026-01-01','2026-01-01');`);
  sqlite.exec(`INSERT INTO files(id,owner_id,filename,r2_key,size,content_type,expires_in,created_at,expires_at,upload_status,short_code,require_login,multipart_upload_id,config_id) VALUES('id','u','example.txt','flares3/c/example.txt',100,'text/plain',0,'2026-01-01','9999-12-31T23:59:59.999Z','uploading','example1',1,'mp','c');
INSERT INTO upload_reservations VALUES('id','u','c',100,'active','2026-01-01','2026-01-01');`);
  const now = new Date(2026, 1, 1, 10);
  const set = sqlite.prepare("UPDATE files SET expires_at=?");
  const check = async (when, expected) => {
    set.run(when.toISOString());
    const { expiringToday, expiringThisWeek } = await getStorageMetrics(
      db,
      now,
      "u",
    );
    assert.deepEqual([expiringToday, expiringThisWeek], expected);
  };
  await check(new Date(2026, 1, 1, 11), [0, 0]);
  sqlite.exec("UPDATE files SET upload_status='completed'");
  await check(now, [0, 0]);
  await check(new Date(2026, 1, 1, 11), [1, 1]);
  await check(new Date(2026, 1, 2), [0, 1]);
  await check(new Date(now.getTime() + 7 * 86400000), [0, 0]);
});
