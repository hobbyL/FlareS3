const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");

const COMPILED_ROOT =
  process.env.WORKER_TEST_OUTDIR || path.join(process.cwd(), ".test-dist");

function loadModule(relativePath) {
  const target = path.join(COMPILED_ROOT, relativePath);
  delete require.cache[target];
  return require(target);
}

test("routing, status, and initialization modules defer password and business code imports", () => {
  const originalLoad = Module._load;
  const eagerlyLoaded = [];
  const eagerlyLoadedRoutes = [];
  const eagerlyLoadedBootstrap = [];
  Module._load = function (request, parent, isMain) {
    if (request === "bcryptjs") eagerlyLoaded.push(request);
    if (
      parent?.filename === path.join(COMPILED_ROOT, "index.js") &&
      request === "./middleware/bootstrapAdmin"
    ) {
      eagerlyLoadedBootstrap.push(request);
    }
    if (
      parent?.filename === path.join(COMPILED_ROOT, "router.js") &&
      typeof request === "string" &&
      request.startsWith("./routes/")
    ) {
      eagerlyLoadedRoutes.push(request);
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    loadModule("router.js");
    loadModule("index.js");
    assert.deepEqual(eagerlyLoadedRoutes, []);
    assert.deepEqual(eagerlyLoadedBootstrap, []);
    loadModule("middleware/bootstrapAdmin.js");
    loadModule("routes/auth.js");
    loadModule("routes/authStatus.js");
    loadModule("routes/users.js");
  } finally {
    Module._load = originalLoad;
  }

  assert.deepEqual(eagerlyLoaded, []);
});
