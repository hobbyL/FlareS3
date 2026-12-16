const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createSqliteDb } = require("../helpers/sqlite-db.cjs");

const COMPILED_ROOT =
  process.env.WORKER_TEST_OUTDIR || path.join(process.cwd(), ".test-dist");

function loadRoutes(route = "routes/userResourceShares.js") {
  const target = path.join(COMPILED_ROOT, route);
  delete require.cache[target];
  return require(target);
}

function insertUser(sqlite, id, username, status = "active") {
  sqlite
    .prepare(
      `INSERT INTO users (id, username, password_hash, role, status, quota_bytes, created_at, updated_at)
       VALUES (?, ?, 'hash', 'user', ?, 1024, '2026-01-01', '2026-01-01')`,
    )
    .run(id, username, status);
}

function createRequest(url, { userId = "owner-1", method = "GET", body } = {}) {
  const request = new Request(url, {
    method,
    headers:
      body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  request.user = {
    id: userId,
    username: userId,
    role: "user",
    status: "active",
  };
  return request;
}

function createDb() {
  const { db, sqlite } = createSqliteDb();
  insertUser(sqlite, "owner-1", "owner");
  insertUser(sqlite, "reader-1", "reader-one");
  insertUser(sqlite, "reader-2", "reader-two");
  insertUser(sqlite, "disabled-1", "disabled-one", "disabled");
  sqlite
    .prepare(
      `INSERT INTO files (id, owner_id, filename, r2_key, size, content_type, expires_in,
        created_at, expires_at, upload_status)
       VALUES ('file-1', 'owner-1', 'note.txt', 'flares3/owner/note.txt', 10,
        'text/plain', 0, '2026-01-01', '9999-12-31T23:59:59.999Z', 'completed')`,
    )
    .run();
  sqlite
    .prepare(
      "UPDATE files SET r2_key = 'storage/cfg/team/shared/note.txt' WHERE id = 'file-1'",
    )
    .run();
  sqlite
    .prepare(
      `INSERT INTO texts (id, owner_id, title, content, created_at, updated_at)
       VALUES ('text-1', 'owner-1', 'note', 'body', '2026-01-01', '2026-01-01')`,
    )
    .run();
  return { db, sqlite };
}

test("share recipient search returns active usernames only and excludes the caller", async () => {
  const routes = loadRoutes();
  const { db, sqlite } = createDb();

  const response = await routes.searchShareRecipients(
    createRequest("https://example.com/api/share-recipients?q=reader"),
    { DB: db },
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    recipients: [
      { id: "reader-1", username: "reader-one" },
      { id: "reader-2", username: "reader-two" },
    ],
  });

  const shortQuery = await routes.searchShareRecipients(
    createRequest("https://example.com/api/share-recipients?q=r"),
    { DB: db },
  );
  assert.deepEqual(await shortQuery.json(), { recipients: [] });
  sqlite.close();
});

test("resource owner can add multiple grants idempotently, list them and revoke one", async () => {
  const routes = loadRoutes();
  const { db, sqlite } = createDb();

  const addResponse = await routes.addUserShares(
    createRequest("https://example.com/api/user-shares/files/file-1", {
      method: "POST",
      body: { recipient_ids: ["reader-1", "reader-2"] },
    }),
    { DB: db },
    "files",
    "file-1",
  );
  assert.equal(addResponse.status, 200);
  assert.equal((await addResponse.json()).recipients.length, 2);

  const duplicateResponse = await routes.addUserShares(
    createRequest("https://example.com/api/user-shares/files/file-1", {
      method: "POST",
      body: { recipient_ids: ["reader-1"] },
    }),
    { DB: db },
    "files",
    "file-1",
  );
  assert.equal(duplicateResponse.status, 200);
  assert.equal((await duplicateResponse.json()).recipients.length, 2);
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) AS n FROM file_user_shares").get().n,
    2,
  );

  const revokeResponse = await routes.revokeUserShare(
    createRequest("https://example.com/api/user-shares/files/file-1/reader-1", {
      method: "DELETE",
    }),
    { DB: db },
    "files",
    "file-1",
    "reader-1",
  );
  assert.deepEqual(await revokeResponse.json(), {
    success: true,
    revoked: true,
  });
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) AS n FROM file_user_shares").get().n,
    1,
  );
  sqlite.close();
});

test("recipients see only explicitly shared files and texts with their sharer attribution", async () => {
  const { db, sqlite } = createDb();
  const fileListing = loadRoutes("routes/fileListing.js");
  const textRoutes = loadRoutes("routes/texts.js");

  sqlite
    .prepare(
      `INSERT INTO files (id, owner_id, filename, r2_key, size, content_type, expires_in,
        created_at, expires_at, upload_status)
       VALUES ('file-private', 'owner-1', 'private.txt', 'storage/cfg/private/hidden.txt', 10,
        'text/plain', 0, '2026-01-01', '9999-12-31T23:59:59.999Z', 'completed')`,
    )
    .run();
  sqlite
    .prepare(
      `INSERT INTO texts (id, owner_id, title, content, created_at, updated_at)
       VALUES ('text-private', 'owner-1', 'private', 'private body', '2026-01-01', '2026-01-01')`,
    )
    .run();
  sqlite
    .prepare(
      `INSERT INTO file_user_shares (id, file_id, owner_id, recipient_id, created_at)
       VALUES ('grant-file', 'file-1', 'owner-1', 'reader-1', '2026-01-01')`,
    )
    .run();
  sqlite
    .prepare(
      `INSERT INTO text_user_shares (id, text_id, owner_id, recipient_id, created_at)
       VALUES ('grant-text', 'text-1', 'owner-1', 'reader-1', '2026-01-01')`,
    )
    .run();

  const filesResponse = await fileListing.listFiles(
    createRequest("https://example.com/api/files", { userId: "reader-1" }),
    { DB: db },
  );
  const files = (await filesResponse.json()).files;
  assert.deepEqual(
    files.map((file) => file.id),
    ["file-1"],
  );
  assert.equal(files[0].shared_by, "owner");

  const textsResponse = await textRoutes.listTexts(
    createRequest("https://example.com/api/texts", { userId: "reader-1" }),
    { DB: db },
  );
  const texts = (await textsResponse.json()).texts;
  assert.deepEqual(
    texts.map((text) => text.id),
    ["text-1"],
  );
  assert.equal(texts[0].shared_by, "owner");

  const dirsResponse = await fileListing.listFileDirs(
    createRequest("https://example.com/api/files/dirs", { userId: "reader-1" }),
    { DB: db },
  );
  assert.deepEqual((await dirsResponse.json()).dirs, ["team", "team/shared"]);

  const sharedText = await textRoutes.getText(
    createRequest("https://example.com/api/texts/text-1", {
      userId: "reader-1",
    }),
    { DB: db },
    "text-1",
  );
  assert.equal(sharedText.status, 200);
  assert.equal((await sharedText.json()).text.content, "body");

  const fileDetails = await fileListing.listFiles(
    createRequest("https://example.com/api/files", { userId: "owner-1" }),
    { DB: db },
  );
  assert.equal((await fileDetails.json()).files.length, 2);
  sqlite.close();
});

test("invalid recipients and non-owners cannot manage grants", async () => {
  const routes = loadRoutes();
  const { db, sqlite } = createDb();

  const invalidRecipient = await routes.addUserShares(
    createRequest("https://example.com/api/user-shares/texts/text-1", {
      method: "POST",
      body: { recipient_ids: ["disabled-1"] },
    }),
    { DB: db },
    "texts",
    "text-1",
  );
  assert.equal(invalidRecipient.status, 400);

  const nonOwner = await routes.listUserShares(
    createRequest("https://example.com/api/user-shares/texts/text-1", {
      userId: "reader-1",
    }),
    { DB: db },
    "texts",
    "text-1",
  );
  assert.equal(nonOwner.status, 403);
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) AS n FROM text_user_shares").get().n,
    0,
  );
  sqlite.close();
});

test("owners can list and revoke grants after a resource enters trash", async () => {
  const routes = loadRoutes();
  const { db, sqlite } = createDb();
  sqlite
    .prepare(
      `INSERT INTO text_user_shares (id, text_id, owner_id, recipient_id, created_at)
       VALUES ('grant-text', 'text-1', 'owner-1', 'reader-1', '2026-01-01')`,
    )
    .run();
  sqlite
    .prepare(
      "UPDATE texts SET deleted_at = '2026-12-01T00:00:00.000Z' WHERE id = 'text-1'",
    )
    .run();

  const listResponse = await routes.listUserShares(
    createRequest("https://example.com/api/user-shares/texts/text-1"),
    { DB: db },
    "texts",
    "text-1",
  );
  assert.equal(listResponse.status, 200);
  assert.equal((await listResponse.json()).recipients.length, 1);

  const addResponse = await routes.addUserShares(
    createRequest("https://example.com/api/user-shares/texts/text-1", {
      method: "POST",
      body: { recipient_ids: ["reader-2"] },
    }),
    { DB: db },
    "texts",
    "text-1",
  );
  assert.equal(addResponse.status, 404);

  const revokeResponse = await routes.revokeUserShare(
    createRequest("https://example.com/api/user-shares/texts/text-1/reader-1", {
      method: "DELETE",
    }),
    { DB: db },
    "texts",
    "text-1",
    "reader-1",
  );
  assert.equal(revokeResponse.status, 200);
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) AS n FROM text_user_shares").get().n,
    0,
  );
  sqlite.close();
});

test("unauthenticated share management is rejected", async () => {
  const routes = loadRoutes();
  const { db, sqlite } = createDb();
  const request = new Request(
    "https://example.com/api/user-shares/texts/text-1",
  );
  request.user = undefined;
  const response = await routes.listUserShares(
    request,
    { DB: db },
    "texts",
    "text-1",
  );
  assert.equal(response.status, 401);
  sqlite.close();
});
