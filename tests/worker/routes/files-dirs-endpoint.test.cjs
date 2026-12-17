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

const USER = {
  id: "user-1",
  username: "u1",
  role: "user",
  status: "active",
  quota_bytes: 1024,
};
const ADMIN_USER = { ...USER, id: "admin-1", username: "admin", role: "admin" };

function createGetRequest(url, user = USER) {
  const request = new Request(url, { method: "GET" });
  request.user = user;
  return request;
}

/** 按来源表路由 D1 结果，记录 SQL、参数和并发查询数。 */
function createDb(rows) {
  const state = { alls: [], activeAlls: 0, maxConcurrentAlls: 0 };

  function resolveAll(sql) {
    if (/FROM files f/.test(sql)) return { results: rows.files ?? [] };
    if (/FROM file_dirs/.test(sql)) return { results: rows.fileDirs ?? [] };
    throw new Error(`unexpected all SQL: ${sql}`);
  }

  return {
    state,
    db: {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              async all() {
                state.alls.push({ sql, args });
                state.activeAlls += 1;
                state.maxConcurrentAlls = Math.max(
                  state.maxConcurrentAlls,
                  state.activeAlls,
                );
                try {
                  await Promise.resolve();
                  return resolveAll(sql);
                } finally {
                  state.activeAlls -= 1;
                }
              },
            };
          },
        };
      },
    },
  };
}

test("listFileDirs 聚合去重并包含祖先；flares3 扁平与 storage 嵌套口径一致", async () => {
  const { listFileDirs } = loadModule("routes/fileListing.js");
  const { state, db } = createDb({
    files: [
      { r2_key: "storage/cfg1/a/b/x.pdf", config_id: "cfg1" },
      { r2_key: "storage/cfg1/a/c.pdf", config_id: "cfg1" },
      { r2_key: "flares3/cfg2/flat.pdf", config_id: "cfg2" }, // 扁平 → 不产生目录
      { r2_key: "uploads/legacy.pdf", config_id: null }, // legacy → 根
    ],
    fileDirs: [],
  });

  const response = await listFileDirs(
    createGetRequest("https://example.com/api/files/dirs"),
    { DB: db },
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  // a/b/x → a, a/b ； a/c → a ；扁平/legacy 无目录
  assert.deepEqual(body.dirs, ["a", "a/b"]);
  assert.equal(body.truncated, false, "未触达扫描上限时不得误报截断");
  assert.equal(state.alls.length, 2, "files 与 file_dirs 各一次聚合扫描");
  assert.equal(state.maxConcurrentAlls, 2, "两张来源表应并发扫描");
});

test("listFileDirs 普通用户强制 owner 边界", async () => {
  const { listFileDirs } = loadModule("routes/fileListing.js");
  const { state, db } = createDb({ files: [], fileDirs: [] });

  await listFileDirs(
    createGetRequest("https://example.com/api/files/dirs?owner_id=other"),
    {
      DB: db,
    },
  );
  const q = state.alls[0];
  assert.match(q.sql, /f\.owner_id = \?/);
  assert.equal(q.args[0], "user-1", "普通用户忽略 owner_id，强制自身");
});

test("listFileDirs admin 可按 owner_id 维度", async () => {
  const { listFileDirs } = loadModule("routes/fileListing.js");
  const { state, db } = createDb({ files: [], fileDirs: [] });

  await listFileDirs(
    createGetRequest(
      "https://example.com/api/files/dirs?owner_id=target",
      ADMIN_USER,
    ),
    { DB: db },
  );
  const q = state.alls[0];
  assert.equal(q.args[0], "target");
});

test("listFileDirs 空集返回 { dirs: [] }，未授权 401", async () => {
  const { listFileDirs } = loadModule("routes/fileListing.js");
  const { db } = createDb({ files: [], fileDirs: [] });
  const ok = await listFileDirs(
    createGetRequest("https://example.com/api/files/dirs"),
    {
      DB: db,
    },
  );
  const okBody = await ok.json();
  assert.deepEqual(okBody.dirs, []);
  assert.equal(okBody.truncated, false);

  const noUser = new Request("https://example.com/api/files/dirs", {
    method: "GET",
  });
  const unauth = await listFileDirs(noUser, { DB: db });
  assert.equal(unauth.status, 401);
});

test("listFileDirs 使用额外一行识别截断且不把哨兵目录加入结果", async () => {
  const { listFileDirs } = loadModule("routes/fileListing.js");
  const files = Array.from({ length: 5001 }, (_, index) => ({
    r2_key:
      index === 5000
        ? "storage/cfg1/files-sentinel/x.pdf"
        : "storage/cfg1/a/x.pdf",
    config_id: "cfg1",
  }));
  const fileDirs = Array.from({ length: 5001 }, (_, index) => ({
    dir: index === 5000 ? "dirs-sentinel" : "empty",
  }));
  const { state, db } = createDb({ files, fileDirs });

  const response = await listFileDirs(
    createGetRequest("https://example.com/api/files/dirs"),
    { DB: db },
  );
  const body = await response.json();
  assert.equal(body.truncated, true);
  assert.deepEqual(body.dirs, ["a", "empty"]);
  assert.equal(state.alls.length, 2, "不再为截断状态额外执行探测查询");
  assert.equal(state.maxConcurrentAlls, 2);
  for (const query of state.alls) {
    assert.equal(query.args[query.args.length - 1], 5001);
  }
});

test("listFileDirs 恰好达到扫描上限时不误报截断", async () => {
  const { listFileDirs } = loadModule("routes/fileListing.js");
  const files = Array.from({ length: 5000 }, () => ({
    r2_key: "storage/cfg1/a/x.pdf",
    config_id: "cfg1",
  }));
  const { db } = createDb({ files, fileDirs: [] });

  const response = await listFileDirs(
    createGetRequest("https://example.com/api/files/dirs"),
    { DB: db },
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.dirs, ["a"]);
  assert.equal(body.truncated, false);
});
