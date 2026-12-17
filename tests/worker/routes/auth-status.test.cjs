const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const COMPILED_ROOT =
  process.env.WORKER_TEST_OUTDIR || path.join(process.cwd(), ".test-dist");

function loadModule(relativePath) {
  const target = path.join(COMPILED_ROOT, relativePath);
  delete require.cache[target];
  return require(target);
}

test("auth status returns 401 for unauthenticated requests", async () => {
  const { status } = loadModule("routes/authStatus.js");
  const response = await status(
    new Request("https://example.com/api/auth/status"),
  );

  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { authenticated: false });
});

test("auth status returns only the existing public user fields", async () => {
  const { status } = loadModule("routes/authStatus.js");
  const request = Object.assign(
    new Request("https://example.com/api/auth/status"),
    {
      user: {
        id: "user-1",
        username: "alice",
        role: "user",
        status: "active",
        quota_bytes: 123456,
      },
    },
  );

  const response = await status(request);

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    authenticated: true,
    user: {
      id: "user-1",
      username: "alice",
      role: "user",
      status: "active",
    },
  });
});

test("router applies authentication before lazily loading the status handler", async () => {
  const { router } = loadModule("router.js");
  const anonymousResponse = await router.handle(
    new Request("https://example.com/api/auth/status"),
    {},
    {},
  );
  assert.equal(anonymousResponse.status, 401);

  const request = Object.assign(
    new Request("https://example.com/api/auth/status"),
    {
      user: {
        id: "user-2",
        username: "bob",
        role: "user",
        status: "active",
        quota_bytes: 1,
      },
    },
  );
  const response = await router.handle(request, {}, {});

  assert.equal(response.status, 200);
  assert.equal((await response.json()).user.username, "bob");
});
