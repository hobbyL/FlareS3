const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createSqliteDb } = require("../helpers/sqlite-db.cjs");
const out =
  process.env.WORKER_TEST_OUTDIR || path.join(process.cwd(), ".test-dist");
const { listShares } = require(path.join(out, "routes/shares.js"));
const { globalSearch } = require(path.join(out, "routes/search.js"));

function fixture(t) {
  const { db, sqlite } = createSqliteDb();
  t.after(() => sqlite.close());
  sqlite.exec(`
 INSERT INTO users VALUES ('u','alice','dummy','user','active',10000,'2026-01-01','2026-01-01',NULL);
 INSERT INTO files(id,owner_id,filename,r2_key,size,content_type,expires_in,created_at,expires_at,upload_status) VALUES('f','u','Sample文档','example',1,'text/plain',0,'2026-01-01','9999-12-31T23:59:59.999Z','completed');
 INSERT INTO texts VALUES('t','u','Sample文档%_','body','2026-01-01','2026-01-01',NULL);
 INSERT INTO file_shares(id,file_id,owner_id,share_code,expires_at,created_at,updated_at) VALUES('s','f','u','file01','9999-12-31T23:59:59.999Z','2026-01-01','2026-01-01');
 INSERT INTO text_shares(id,text_id,owner_id,share_code,expires_at,created_at,updated_at) VALUES('s','t','u','text01','2027-01-01T08:00:00+08:00','2026-01-01','2026-01-01');
 INSERT INTO text_one_time_shares VALUES('one','t','u','once01','2027-01-02T00:00:00Z',NULL,'2026-01-01','2026-01-01');
 INSERT INTO folder_shares(id,config_id,prefix,owner_id,share_code,created_at,updated_at) VALUES('d','c','Sample文档/','u','folder01','2026-01-01','2026-01-01');
 `);
  async function query(
    params,
    handler = listShares,
    user = { id: "u", role: "user" },
  ) {
    const req = Object.assign(
      new Request(
        "https://example.invalid/api/shares?" + new URLSearchParams(params),
      ),
      { user },
    );
    const response = await handler(req, { DB: db });
    assert.equal(response.status, 200);
    return response.json();
  }
  return { db, sqlite, query };
}

test("shared resource names, codes, owners and literal wildcards work on the migrated schema", async (t) => {
  const { query } = fixture(t);
  const result = await query({ q: "sample文档" });
  assert.deepEqual(result.items.map((i) => i.type).sort(), [
    "file",
    "folder",
    "text",
    "text_one_time",
  ]);
  assert.equal((await query({ q: "%_" })).total, 2);
  assert.equal((await query({ q: "once01" })).total, 1);
  assert.equal((await query({ q: "alice" })).total, 0);
  assert.equal(
    (await query({ q: "alice" }, listShares, { id: "admin", role: "admin" }))
      .total,
    4,
  );
  assert.equal(
    (await query({ q: "sample" }, listShares, { id: "other", role: "user" }))
      .total,
    0,
  );
});
test("global search returns matching files, texts and shares together", async (t) => {
  const { query } = fixture(t);
  const { files, texts, shares } = await query({ q: "sample" }, globalSearch);
  assert.deepEqual([files.length, texts.length, shares.length], [1, 1, 4]);
});
test("share expiry range is timezone aware and half-open, excluding unset or permanent expiry", async (t) => {
  const { query } = fixture(t);
  const expires_from = "2027-01-01T00:00:00.000Z",
    expires_to = "2027-01-02T00:00:00.000Z";
  assert.equal((await query({ expires_from })).total, 2);
  assert.equal((await query({ expires_to })).total, 1);
  const result = await query({ expires_from, expires_to, q: "文档" });
  assert.deepEqual(
    result.items.map((i) => i.type),
    ["text"],
  );
});

test("pagination includes all matches past 2000 and preserves totals for out-of-range pages", async (t) => {
  const { sqlite, query } = fixture(t);
  sqlite.exec(`WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i < 2002)
 INSERT INTO folder_shares(id,config_id,prefix,owner_id,share_code,created_at,updated_at)
 SELECT printf('d%04d',i),'c','docs/'||i,'u','dir'||i,'2026-01-01','2026-01-01' FROM seq;`);
  const all = await query({ limit: 100, page: 21 });
  assert.equal(all.total, 2006);
  assert.deepEqual(
    all.items.map((i) => i.resource_id),
    ["d1999", "d2000", "d2001", "d2002", "t", "t"],
  );
  const folders = await query({ type: "folder", limit: 100, page: 21 });
  assert.equal(folders.total, 2003);
  assert.deepEqual(
    folders.items.map((i) => i.resource_id),
    ["d2000", "d2001", "d2002"],
  );
  const empty = await query({ limit: 100, page: 22 });
  assert.equal(empty.total, 2006);
  assert.deepEqual(empty.items, []);
  sqlite.exec("UPDATE folder_shares SET max_views=1, views=1 WHERE id='d2002'");
  const exhausted = await query({ status: "exhausted", limit: 1 });
  assert.equal(exhausted.total, 1);
  assert.equal(exhausted.items[0].resource_id, "d2002");
});

test("dashboard counts match share filters across all four types and inactive owners", async (t) => {
  const { getAdminOverviewData } = require(
    path.join(out, "services/adminOverview.js"),
  );
  const { db, sqlite, query } = fixture(t);
  sqlite.exec(`UPDATE text_shares SET expires_at='2000-01-01';
 UPDATE text_one_time_shares SET consumed_at='2026-01-01';
 UPDATE file_shares SET max_views=1,views=1;`);
  for (const expected of [1, 0]) {
    const { metrics } = await getAdminOverviewData({ DB: db });
    for (const status of ["active", "expired", "consumed", "exhausted"]) {
      assert.equal(metrics[status + "Shares"], expected);
      assert.equal((await query({ status })).total, expected);
    }
    sqlite.exec("UPDATE users SET status='disabled'");
  }
});
