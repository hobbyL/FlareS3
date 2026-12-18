const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createSqliteDb } = require("../helpers/sqlite-db.cjs");

const COMPILED_ROOT =
  process.env.WORKER_TEST_OUTDIR || path.join(process.cwd(), ".test-dist");

function loadChatRoom() {
  const target = path.join(COMPILED_ROOT, "durableObjects/chatRoom.js");
  delete require.cache[target];
  return require(target).ChatRoom;
}

function createSocket(
  userId = "user-1",
  username = "alice",
  sessionId = "session-1",
) {
  return {
    events: [],
    closed: [],
    deserializeAttachment() {
      return { id: userId, username, sessionId };
    },
    serializeAttachment(value) {
      this.attachment = value;
    },
    send(value) {
      this.events.push(JSON.parse(value));
    },
    close(code, reason) {
      this.closed.push({ code, reason });
    },
  };
}

function createContext(sockets = []) {
  const values = new Map();
  return {
    values,
    ctx: {
      getWebSockets() {
        return sockets;
      },
      acceptWebSocket(socket) {
        sockets.push(socket);
      },
      storage: {
        async transaction(callback) {
          return callback({
            async get(key) {
              return values.get(key);
            },
            async put(key, value) {
              values.set(key, value);
            },
          });
        },
        async setAlarm(when) {
          this.alarmAt = when;
        },
      },
    },
  };
}

function createDb() {
  const { db, sqlite } = createSqliteDb({ throughMigration: "0013" });
  sqlite
    .prepare(
      `INSERT INTO users (id, username, password_hash, role, status, quota_bytes, created_at, updated_at)
       VALUES ('user-1', 'alice', 'hash', 'user', 'active', 1024, '2026-01-01', '2026-01-01')`,
    )
    .run();
  sqlite
    .prepare(
      `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at)
       VALUES ('session-1', 'user-1', 'session-token-hash', '2030-01-01T00:00:00.000Z', '2026-01-01')`,
    )
    .run();
  return { db, sqlite };
}

test("chat room persists a message before broadcasting it to every connected socket", async () => {
  const ChatRoom = loadChatRoom();
  const { db, sqlite } = createDb();
  const sender = createSocket();
  const recipient = createSocket("user-2", "bob");
  const { ctx } = createContext([sender, recipient]);
  const room = new ChatRoom(ctx, { DB: db });

  await room.webSocketMessage(
    sender,
    JSON.stringify({
      type: "message.send",
      content: " hello ",
      request_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    }),
  );

  const stored = sqlite.prepare("SELECT * FROM chat_messages").get();
  assert.equal(stored.content, "hello");
  assert.equal(stored.username, "alice");
  assert.equal(sender.events.length, 1);
  assert.equal(recipient.events.length, 1);
  assert.equal(sender.events[0].type, "message.created");
  assert.equal(sender.events[0].message.content, "hello");
  assert.equal(sender.events[0].message.id, String(stored.id));
  assert.equal(
    sender.events[0].request_id,
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  );
  sqlite.close();
});

test("chat room rejects empty, malformed, non-text, and overlong messages", async () => {
  const ChatRoom = loadChatRoom();
  const { db, sqlite } = createDb();
  const socket = createSocket();
  const { ctx } = createContext([socket]);
  const room = new ChatRoom(ctx, { DB: db });

  await room.webSocketMessage(socket, "not-json");
  await room.webSocketMessage(
    socket,
    JSON.stringify({ type: "message.send", content: "  " }),
  );
  await room.webSocketMessage(
    socket,
    JSON.stringify({ type: "message.send", content: "🙂".repeat(2001) }),
  );
  await room.webSocketMessage(socket, new ArrayBuffer(4));

  assert.equal(
    sqlite.prepare("SELECT COUNT(*) AS n FROM chat_messages").get().n,
    0,
  );
  assert.deepEqual(
    socket.events.map((event) => event.code),
    [
      "chat_invalid_message",
      "chat_empty_message",
      "chat_message_too_long",
      "chat_invalid_message",
    ],
  );
  sqlite.close();
});

test("chat room enforces a per-user message rate limit across connections", async () => {
  const ChatRoom = loadChatRoom();
  const { db, sqlite } = createDb();
  const firstSocket = createSocket();
  const secondSocket = createSocket();
  const { ctx } = createContext([firstSocket, secondSocket]);
  const room = new ChatRoom(ctx, { DB: db });

  for (let index = 0; index < 10; index += 1) {
    await room.webSocketMessage(
      index % 2 ? firstSocket : secondSocket,
      JSON.stringify({ type: "message.send", content: `message ${index}` }),
    );
  }
  await room.webSocketMessage(
    secondSocket,
    JSON.stringify({ type: "message.send", content: "rate limited" }),
  );

  assert.equal(
    sqlite.prepare("SELECT COUNT(*) AS n FROM chat_messages").get().n,
    10,
  );
  assert.ok(
    firstSocket.events.some((event) => event.code === "chat_rate_limited") ||
      secondSocket.events.some((event) => event.code === "chat_rate_limited"),
  );
  sqlite.close();
});

test("chat room turns Durable Object rate-limit storage failures into client errors", async () => {
  const ChatRoom = loadChatRoom();
  const { db, sqlite } = createDb();
  const socket = createSocket();
  const ctx = {
    getWebSockets() {
      return [socket];
    },
    storage: {
      async transaction() {
        throw new Error("storage unavailable");
      },
    },
  };
  const room = new ChatRoom(ctx, { DB: db });

  await room.webSocketMessage(
    socket,
    JSON.stringify({ type: "message.send", content: "hello" }),
  );

  assert.deepEqual(socket.events, [
    { type: "error", code: "chat_message_failed" },
  ]);
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) AS n FROM chat_messages").get().n,
    0,
  );
  sqlite.close();
});

test("chat room caps each user's simultaneous WebSocket connections", async () => {
  const ChatRoom = loadChatRoom();
  const sockets = [createSocket(), createSocket(), createSocket()];
  const ctx = {
    getWebSockets() {
      return sockets;
    },
    acceptWebSocket() {
      throw new Error("connection should be rejected before upgrade");
    },
  };
  const room = new ChatRoom(ctx, { DB: {} });
  const response = await room.fetch(
    new Request("https://example.com/api/chat/ws", {
      headers: {
        Upgrade: "websocket",
        "X-Flares3-Chat-User-Id": "user-1",
        "X-Flares3-Chat-Username": "alice",
        "X-Flares3-Chat-Session-Id": "session-1",
      },
    }),
  );

  assert.equal(response.status, 429);
});

test("chat room reports an alarm setup failure without logging session data", async () => {
  const ChatRoom = loadChatRoom();
  const ctx = {
    getWebSockets() {
      return [];
    },
    acceptWebSocket() {
      throw new Error("connection must not be accepted");
    },
    storage: {
      async setAlarm() {
        throw new Error("sensitive-alarm-detail");
      },
    },
  };
  const room = new ChatRoom(ctx, { DB: {} });
  const originalConsoleError = console.error;
  const logLines = [];
  console.error = (line) => logLines.push(String(line));

  try {
    const response = await room.fetch(
      new Request("https://example.com/api/chat/ws", {
        headers: {
          Upgrade: "websocket",
          "X-Flares3-Chat-User-Id": "user-1",
          "X-Flares3-Chat-Username": "alice",
          "X-Flares3-Chat-Session-Id": "session-1",
        },
      }),
    );
    assert.equal(response.status, 503);
  } finally {
    console.error = originalConsoleError;
  }

  assert.equal(logLines.length, 1);
  assert.match(logLines[0], /"event":"chat\.websocket_unavailable"/);
  assert.match(logLines[0], /"reason":"alarm_setup_failed"/);
  assert.doesNotMatch(
    logLines[0],
    /user-1|alice|session-1|sensitive-alarm-detail/i,
  );
});

test("chat room closes sockets after their login session is revoked", async () => {
  const ChatRoom = loadChatRoom();
  const { db, sqlite } = createDb();
  const socket = createSocket();
  const { ctx } = createContext([socket]);
  const room = new ChatRoom(ctx, { DB: db });

  sqlite
    .prepare(
      "UPDATE sessions SET revoked_at = '2026-12-17T00:00:00.000Z' WHERE id = 'session-1'",
    )
    .run();
  await room.alarm();

  assert.equal(socket.closed.length, 1);
  assert.equal(socket.closed[0].code, 1008);
  assert.match(socket.closed[0].reason, /session/i);
  assert.ok(ctx.storage.alarmAt > Date.now());
  sqlite.close();
});
