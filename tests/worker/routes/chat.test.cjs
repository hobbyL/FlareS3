const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createSqliteDb } = require("../helpers/sqlite-db.cjs");

const COMPILED_ROOT =
  process.env.WORKER_TEST_OUTDIR || path.join(process.cwd(), ".test-dist");

function loadRoutes() {
  const target = path.join(COMPILED_ROOT, "routes/chat.js");
  delete require.cache[target];
  return require(target);
}

function createRequest(
  url,
  {
    user = true,
    userStatus = "active",
    authKind = "session",
    sessionId = "session-1",
    headers = {},
  } = {},
) {
  const request = new Request(url, { headers });
  if (user) {
    request.user = {
      id: "user-1",
      username: "alice",
      role: "user",
      status: userStatus,
      quota_bytes: 1024,
    };
    request.authKind = authKind;
    request.sessionId = sessionId;
  }
  return request;
}

function createDb() {
  const { db, sqlite } = createSqliteDb({ throughMigration: "0013" });
  sqlite
    .prepare(
      `INSERT INTO users (id, username, password_hash, role, status, quota_bytes, created_at, updated_at)
       VALUES ('user-1', 'alice', 'hash', 'user', 'active', 1024, '2026-01-01', '2026-01-01')`,
    )
    .run();
  const insert = sqlite.prepare(
    `INSERT INTO chat_messages (message_id, user_id, username, content, created_at)
     VALUES (?, 'user-1', 'alice', ?, ?)`,
  );
  insert.run("message-1", "first", "2026-12-17T00:00:00.000Z");
  insert.run("message-2", "second", "2026-12-17T00:01:00.000Z");
  insert.run("message-3", "third", "2026-12-17T00:02:00.000Z");
  return { db, sqlite };
}

test("chat history is login-session only and uses before/after cursors", async () => {
  const routes = loadRoutes();
  const { db, sqlite } = createDb();

  const latest = await routes.listMessages(
    createRequest("https://example.com/api/chat/messages?limit=2"),
    { DB: db },
  );
  assert.equal(latest.status, 200);
  assert.deepEqual(await latest.json(), {
    messages: [
      {
        id: "2",
        message_id: "message-2",
        user_id: "user-1",
        username: "alice",
        content: "second",
        created_at: "2026-12-17T00:01:00.000Z",
      },
      {
        id: "3",
        message_id: "message-3",
        user_id: "user-1",
        username: "alice",
        content: "third",
        created_at: "2026-12-17T00:02:00.000Z",
      },
    ],
    next_cursor: "2",
    has_more: true,
  });

  const before = await routes.listMessages(
    createRequest("https://example.com/api/chat/messages?before=2&limit=2"),
    { DB: db },
  );
  assert.deepEqual(
    (await before.json()).messages.map((message) => message.content),
    ["first"],
  );

  const after = await routes.listMessages(
    createRequest("https://example.com/api/chat/messages?after=1&limit=2"),
    { DB: db },
  );
  assert.deepEqual(
    (await after.json()).messages.map((message) => message.content),
    ["second", "third"],
  );
  sqlite.close();
});

test("chat history excludes messages past the retention window and rejects invalid cursors", async () => {
  const routes = loadRoutes();
  const { db, sqlite } = createDb();
  sqlite
    .prepare(
      `INSERT INTO chat_messages (message_id, user_id, username, content, created_at)
       VALUES ('old-message', 'user-1', 'alice', 'old', '2026-01-01T00:00:00.000Z')`,
    )
    .run();

  const invalidCursor = await routes.listMessages(
    createRequest("https://example.com/api/chat/messages?before=bad"),
    { DB: db },
  );
  assert.equal(invalidCursor.status, 400);
  const conflictingCursors = await routes.listMessages(
    createRequest("https://example.com/api/chat/messages?before=1&after=2"),
    { DB: db },
  );
  assert.equal(conflictingCursors.status, 400);

  const response = await routes.listMessages(
    createRequest("https://example.com/api/chat/messages"),
    { DB: db },
  );
  const payload = await response.json();
  assert.ok(payload.messages.every((message) => message.content !== "old"));
  sqlite.close();
});

test("chat history rejects anonymous requests and PAT authentication", async () => {
  const routes = loadRoutes();
  const { db, sqlite } = createDb();

  const anonymous = await routes.listMessages(
    createRequest("https://example.com/api/chat/messages", { user: false }),
    { DB: db },
  );
  assert.equal(anonymous.status, 401);

  const pat = await routes.listMessages(
    createRequest("https://example.com/api/chat/messages", { authKind: "pat" }),
    { DB: db },
  );
  assert.equal(pat.status, 403);
  sqlite.close();
});

test("WebSocket upgrade requires a session and same-origin browser request", async () => {
  const routes = loadRoutes();
  const { db, sqlite } = createDb();
  const forwarded = [];
  const socket = { marker: "test-websocket" };
  const upgradeResponse = { status: 101, webSocket: socket };
  const env = {
    DB: db,
    CHAT_ROOM: {
      getByName(name) {
        assert.equal(name, "global");
        return {
          async fetch(request) {
            forwarded.push(request);
            return upgradeResponse;
          },
        };
      },
    },
  };

  const crossOrigin = await routes.connectWebSocket(
    createRequest("https://example.com/api/chat/ws", {
      headers: { Origin: "https://attacker.example", Upgrade: "websocket" },
    }),
    env,
  );
  assert.equal(crossOrigin.status, 403);

  const missingOrigin = await routes.connectWebSocket(
    createRequest("https://example.com/api/chat/ws", {
      headers: { Upgrade: "websocket" },
    }),
    env,
  );
  assert.equal(missingOrigin.status, 403);

  const pat = await routes.connectWebSocket(
    createRequest("https://example.com/api/chat/ws", {
      authKind: "pat",
      headers: { Origin: "https://example.com", Upgrade: "websocket" },
    }),
    env,
  );
  assert.equal(pat.status, 403);

  const anonymous = await routes.connectWebSocket(
    createRequest("https://example.com/api/chat/ws", {
      user: false,
      headers: { Origin: "https://example.com", Upgrade: "websocket" },
    }),
    env,
  );
  assert.equal(anonymous.status, 401);

  const inactive = await routes.connectWebSocket(
    createRequest("https://example.com/api/chat/ws", {
      userStatus: "disabled",
      headers: { Origin: "https://example.com", Upgrade: "websocket" },
    }),
    env,
  );
  assert.equal(inactive.status, 403);

  const invalidUpgrade = await routes.connectWebSocket(
    createRequest("https://example.com/api/chat/ws", {
      headers: { Origin: "https://example.com" },
    }),
    env,
  );
  assert.equal(invalidUpgrade.status, 403);

  const response = await routes.connectWebSocket(
    createRequest("https://example.com/api/chat/ws", {
      headers: {
        Origin: "https://example.com",
        Upgrade: "websocket",
        "X-Flares3-Chat-User-Id": "attacker-id",
        "X-Flares3-Chat-Username": "attacker-name",
      },
    }),
    env,
  );
  assert.equal(response.status, 101);
  assert.equal(response, upgradeResponse);
  assert.equal(response.webSocket, socket);
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0].headers.get("Upgrade"), "websocket");
  assert.equal(forwarded[0].headers.get("X-Flares3-Chat-User-Id"), "user-1");
  assert.equal(forwarded[0].headers.get("X-Flares3-Chat-Username"), "alice");
  assert.equal(
    forwarded[0].headers.get("X-Flares3-Chat-Session-Id"),
    "session-1",
  );

  const localProxy = await routes.connectWebSocket(
    createRequest("http://localhost:18787/api/chat/ws", {
      headers: {
        Origin: "http://localhost:18786",
        Upgrade: "websocket",
      },
    }),
    env,
  );
  assert.equal(localProxy.status, 101);
  assert.equal(forwarded.length, 2);

  const originalConsoleError = console.error;
  const logLines = [];
  console.error = (line) => logLines.push(String(line));
  try {
    const unavailable = await routes.connectWebSocket(
      createRequest("https://example.com/api/chat/ws", {
        headers: {
          Origin: "https://example.com",
          Upgrade: "websocket",
        },
      }),
      { DB: db },
    );
    assert.equal(unavailable.status, 503);
  } finally {
    console.error = originalConsoleError;
  }
  assert.equal(logLines.length, 1);
  assert.match(logLines[0], /"event":"chat\.websocket_unavailable"/);
  assert.match(logLines[0], /"reason":"binding_missing"/);
  assert.doesNotMatch(logLines[0], /session-1|user-1|Cookie/i);
  sqlite.close();
});
