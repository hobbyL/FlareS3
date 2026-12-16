const { createSqliteDb } = require("./sqlite-db.cjs");

// Run the share-list SQL against the actual schema, including ownership constraints.
function createShareDb(
  t,
  { fileShares = [], textShares = [], oneTimeShares = [] },
) {
  const { db, sqlite } = createSqliteDb();
  t.after(() => sqlite.close());
  function owner(row) {
    sqlite
      .prepare(
        "INSERT OR IGNORE INTO users VALUES(?,?, 'dummy','user',?,100,'2026-01-01','2026-01-01',NULL)",
      )
      .run(row.owner_id, row.owner_username, row.owner_status);
  }
  for (const row of fileShares) {
    owner(row);
    sqlite
      .prepare(
        `INSERT INTO files(id,owner_id,filename,r2_key,size,content_type,expires_in,created_at,expires_at,upload_status,deleted_at)
   VALUES(?,?,?,?,1,'text/plain',0,?,'9999-12-31','completed',?)`,
      )
      .run(
        row.file_id,
        row.owner_id,
        row.resource_name,
        row.file_id,
        row.created_at,
        row.resource_deleted_at,
      );
  }
  for (const row of [...textShares, ...oneTimeShares]) {
    owner(row);
    sqlite
      .prepare("INSERT OR IGNORE INTO texts VALUES(?,?,?,'body',?,?,?)")
      .run(
        row.text_id,
        row.owner_id,
        row.resource_name,
        row.created_at,
        row.updated_at,
        row.resource_deleted_at,
      );
  }
  for (const row of oneTimeShares) {
    sqlite
      .prepare("INSERT INTO text_one_time_shares VALUES(?,?,?,?,?,?,?,?)")
      .run(
        row.share_code,
        row.text_id,
        row.owner_id,
        row.share_code,
        row.expires_at ?? "",
        row.consumed_at,
        row.created_at,
        row.updated_at,
      );
  }
  for (const row of [...fileShares, ...textShares]) {
    const target = row.file_id
      ? "file_shares(id,file_id"
      : "text_shares(id,text_id";
    sqlite
      .prepare(
        `INSERT INTO ${target},owner_id,share_code,password_hash,expires_at,max_views,views,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        row.share_code,
        row.file_id ?? row.text_id,
        row.owner_id,
        row.share_code,
        row.password_hash,
        row.expires_at,
        row.max_views,
        row.views,
        row.created_at,
        row.updated_at,
      );
  }
  return { db };
}
module.exports = { createShareDb };
