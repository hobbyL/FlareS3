const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const COMPILED_ROOT =
  process.env.WORKER_TEST_OUTDIR || path.join(process.cwd(), ".test-dist");

function compiledPath(relativePath) {
  return path.join(COMPILED_ROOT, relativePath);
}

function loadModule(relativePath) {
  const target = compiledPath(relativePath);
  delete require.cache[target];
  return require(target);
}

function clearModule(relativePath) {
  delete require.cache[compiledPath(relativePath)];
}

function createDb({ runHandlers = [], allHandlers = [] }) {
  const state = {
    runs: [],
    alls: [],
    batches: [],
  };

  function consume(list, sql, args) {
    const index = list.findIndex((handler) => handler.match.test(sql));
    if (index === -1) {
      if (
        /DELETE FROM (chat_messages|upload_reservations|job_runs|api_tokens)/.test(
          sql,
        )
      )
        return { meta: { changes: 0 } };
      throw new Error(`unexpected run SQL: ${sql} / ${JSON.stringify(args)}`);
    }
    const [handler] = list.splice(index, 1);
    return typeof handler.value === "function"
      ? handler.value(args, sql, state)
      : handler.value;
  }

  return {
    state,
    db: {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              __sql: sql,
              __args: args,
              async run() {
                state.runs.push({ sql, args });
                return consume(runHandlers, sql, args);
              },
              // texts 回收站分批清理需要 SELECT 分页；默认空结果让循环
              // 立即退出（无软删除数据可清理），需要模拟数据时用 allHandlers
              async all() {
                state.alls.push({ sql, args });
                const index = (allHandlers || []).findIndex((handler) =>
                  handler.match.test(sql),
                );
                if (index === -1) {
                  return { results: [] };
                }
                const [handler] = (allHandlers || []).splice(index, 1);
                return typeof handler.value === "function"
                  ? handler.value(args, sql, state)
                  : handler.value;
              },
            };
          },
        };
      },
      async batch(statements) {
        state.batches.push(
          statements.map((statement) => ({
            sql: statement.__sql,
            args: statement.__args || [],
          })),
        );
        const results = [];
        for (const statement of statements) {
          results.push(await statement.run());
        }
        return results;
      },
    },
  };
}

function createLifecycleDb({
  firstHandlers = [],
  allHandlers = [],
  runHandlers = [],
} = {}) {
  const state = {
    firsts: [],
    alls: [],
    runs: [],
    batches: [],
  };

  function consume(list, sql, args, kind) {
    const index = list.findIndex((handler) => handler.match.test(sql));
    if (index === -1) {
      if (
        /DELETE FROM (chat_messages|upload_reservations|job_runs|api_tokens)/.test(
          sql,
        )
      )
        return { meta: { changes: 0 } };
      if (kind === "run" && /^(CREATE|ALTER TABLE)/.test(sql.trim())) {
        return { meta: { changes: 0 } };
      }
      throw new Error(
        `unexpected ${kind} SQL: ${sql} / ${JSON.stringify(args)}`,
      );
    }
    const [handler] = list.splice(index, 1);
    return typeof handler.value === "function"
      ? handler.value(args, sql, state)
      : handler.value;
  }

  function createBoundStatement(sql, args) {
    return {
      __sql: sql,
      __args: args,
      async first(columnName) {
        state.firsts.push({ sql, args, columnName });
        const value = consume(firstHandlers, sql, args, "first");
        if (
          columnName &&
          value &&
          typeof value === "object" &&
          columnName in value
        ) {
          return value[columnName];
        }
        return value;
      },
      async all() {
        state.alls.push({ sql, args });
        return consume(allHandlers, sql, args, "all");
      },
      async run() {
        state.runs.push({ sql, args });
        return consume(runHandlers, sql, args, "run");
      },
    };
  }

  return {
    state,
    db: {
      prepare(sql) {
        return {
          bind(...args) {
            return createBoundStatement(sql, args);
          },
          async all() {
            state.alls.push({ sql, args: [] });
            return consume(allHandlers, sql, [], "all");
          },
          async run() {
            state.runs.push({ sql, args: [] });
            return consume(runHandlers, sql, [], "run");
          },
        };
      },
      async batch(statements) {
        state.batches.push(
          statements.map((statement) => ({
            sql: statement.__sql,
            args: statement.__args || [],
          })),
        );
        const results = [];
        for (const statement of statements) {
          results.push(await statement.run());
        }
        return results;
      },
    },
  };
}

test("cleanupRetention deletes stale sessions, rate limits and audit logs using bounded thresholds", async () => {
  const retention = loadModule("jobs/cleanupRetention.js");
  const { db, state } = createDb({
    runHandlers: [
      {
        match: /DELETE FROM sessions/,
        value: { meta: { changes: 2 } },
      },
      {
        match: /DELETE FROM rate_limits/,
        value: { meta: { changes: 3 } },
      },
      // audit_logs 分批循环：第一轮删 4 条，第二轮清空后停止
      {
        match: /DELETE FROM audit_logs/,
        value: { meta: { changes: 4 } },
      },
      {
        match: /DELETE FROM audit_logs/,
        value: { meta: { changes: 0 } },
      },
      {
        match: /DELETE FROM share_access_logs/,
        value: { meta: { changes: 5 } },
      },
      {
        match: /DELETE FROM share_access_logs/,
        value: { meta: { changes: 0 } },
      },
    ],
  });

  const now = new Date("2026-04-11T00:00:00.000Z");
  const result = await retention.cleanupRetention({ DB: db }, now);

  assert.equal(result.jobName, "cleanupRetention");
  assert.equal(result.status, "success");
  assert.equal(result.processed, 14);
  assert.equal(result.succeeded, 14);
  assert.equal(result.failed, 0);
  assert.equal(typeof result.startedAt, "string");
  assert.equal(typeof result.finishedAt, "string");
  assert.equal(typeof result.durationMs, "number");
  assert.deepEqual(result.details, {
    sessions: 2,
    rateLimits: 3,
    auditLogs: 4,
    shareAccessLogs: 5,
    textsTrash: 0,
    filesTrash: 0,
    chatMessages: 0,
    uploadReservations: 0,
    jobRuns: 0,
    apiTokens: 0,
  });

  const sessionRun = state.runs.find((entry) =>
    /DELETE FROM sessions/.test(entry.sql),
  );
  assert.deepEqual(sessionRun.args, [
    new Date(now.getTime() - retention.SESSION_RETENTION_MS).toISOString(),
    now.toISOString(),
  ]);

  const rateLimitRun = state.runs.find((entry) =>
    /DELETE FROM rate_limits/.test(entry.sql),
  );
  assert.deepEqual(rateLimitRun.args, [
    new Date(now.getTime() - retention.RATE_LIMIT_RETENTION_MS).toISOString(),
    now.toISOString(),
  ]);

  const auditRun = state.runs.find((entry) =>
    /DELETE FROM audit_logs/.test(entry.sql),
  );
  assert.ok(auditRun, "audit_logs DELETE 应至少执行一轮");
  assert.deepEqual(auditRun.args, [
    new Date(now.getTime() - retention.AUDIT_LOG_RETENTION_MS).toISOString(),
  ]);
  // 过期 audit_logs 必须按 LIMIT 批量删除，避免首次清理 90 天积压时长事务
  assert.match(auditRun.sql, /WHERE id IN \(/);
  assert.match(
    auditRun.sql,
    new RegExp(`LIMIT ${retention.AUDIT_LOG_DELETE_BATCH_SIZE}`),
  );

  const shareAccessRun = state.runs.find((entry) =>
    /DELETE FROM share_access_logs/.test(entry.sql),
  );
  assert.ok(shareAccessRun, "share_access_logs DELETE 应至少执行一轮");
  assert.deepEqual(shareAccessRun.args, [
    new Date(
      now.getTime() - retention.SHARE_ACCESS_LOG_RETENTION_MS,
    ).toISOString(),
  ]);
  assert.match(shareAccessRun.sql, /WHERE id IN \(/);
  assert.match(
    shareAccessRun.sql,
    new RegExp(`LIMIT ${retention.AUDIT_LOG_DELETE_BATCH_SIZE}`),
  );
});

test("cleanupRetention prunes chat messages older than 90 days in bounded batches", async () => {
  const retention = loadModule("jobs/cleanupRetention.js");
  const { db, state } = createDb({
    runHandlers: [
      { match: /DELETE FROM sessions/, value: { meta: { changes: 0 } } },
      { match: /DELETE FROM rate_limits/, value: { meta: { changes: 0 } } },
      { match: /DELETE FROM audit_logs/, value: { meta: { changes: 0 } } },
      {
        match: /DELETE FROM share_access_logs/,
        value: { meta: { changes: 0 } },
      },
      { match: /DELETE FROM chat_messages/, value: { meta: { changes: 3 } } },
      { match: /DELETE FROM chat_messages/, value: { meta: { changes: 0 } } },
    ],
  });
  const now = new Date("2026-12-17T00:00:00.000Z");

  const result = await retention.cleanupRetention({ DB: db }, now);

  assert.equal(result.details.chatMessages, 3);
  assert.equal(result.processed, 3);
  const chatRuns = state.runs.filter((entry) =>
    /DELETE FROM chat_messages/.test(entry.sql),
  );
  assert.equal(chatRuns.length, 2);
  assert.deepEqual(chatRuns[0].args, [
    new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000).toISOString(),
  ]);
  assert.match(chatRuns[0].sql, /WHERE id IN \(/);
  assert.match(
    chatRuns[0].sql,
    new RegExp(`LIMIT ${retention.CHAT_MESSAGE_DELETE_BATCH_SIZE}`),
  );
});

test("cleanupRetention loops batched audit_logs DELETE until a round deletes nothing", async () => {
  const retention = loadModule("jobs/cleanupRetention.js");
  const { db, state } = createDb({
    runHandlers: [
      { match: /DELETE FROM sessions/, value: { meta: { changes: 0 } } },
      { match: /DELETE FROM rate_limits/, value: { meta: { changes: 0 } } },
      { match: /DELETE FROM audit_logs/, value: { meta: { changes: 500 } } },
      { match: /DELETE FROM audit_logs/, value: { meta: { changes: 500 } } },
      { match: /DELETE FROM audit_logs/, value: { meta: { changes: 300 } } },
      { match: /DELETE FROM audit_logs/, value: { meta: { changes: 0 } } },
      {
        match: /DELETE FROM share_access_logs/,
        value: { meta: { changes: 0 } },
      },
    ],
  });

  const result = await retention.cleanupRetention({ DB: db }, new Date());

  assert.equal(result.status, "success");
  assert.equal(result.details.auditLogs, 1300);
  assert.equal(result.details.shareAccessLogs, 0);
  const auditRuns = state.runs.filter((entry) =>
    /DELETE FROM audit_logs/.test(entry.sql),
  );
  assert.equal(auditRuns.length, 4, "500+500+300+0 共 4 轮");
});

test("cleanupRetention caps audit_logs batches per cron run and logs a warning", async () => {
  const retention = loadModule("jobs/cleanupRetention.js");
  const rounds = retention.AUDIT_LOG_DELETE_MAX_ROUNDS;
  const { db } = createDb({
    runHandlers: [
      { match: /DELETE FROM sessions/, value: { meta: { changes: 0 } } },
      { match: /DELETE FROM rate_limits/, value: { meta: { changes: 0 } } },
      // 每轮都删满一批：验证达到轮数上限后主动停止，剩余行留给下次 cron
      ...Array.from({ length: rounds }, () => ({
        match: /DELETE FROM audit_logs/,
        value: { meta: { changes: retention.AUDIT_LOG_DELETE_BATCH_SIZE } },
      })),
      {
        match: /DELETE FROM share_access_logs/,
        value: { meta: { changes: 0 } },
      },
    ],
  });

  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args);
  let result;
  try {
    result = await retention.cleanupRetention({ DB: db }, new Date());
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(result.status, "success");
  assert.equal(
    result.details.auditLogs,
    rounds * retention.AUDIT_LOG_DELETE_BATCH_SIZE,
  );
  assert.equal(warnings.length, 1);
  const log = JSON.parse(warnings[0][0]);
  assert.equal(log.level, "warn");
  assert.equal(log.event, "job.cleanupRetention.auditLogsCapped");
});

test("cleanupRetention caps share_access_logs batches per cron run and logs a warning", async () => {
  const retention = loadModule("jobs/cleanupRetention.js");
  const rounds = retention.AUDIT_LOG_DELETE_MAX_ROUNDS;
  const { db } = createDb({
    runHandlers: [
      { match: /DELETE FROM sessions/, value: { meta: { changes: 0 } } },
      { match: /DELETE FROM rate_limits/, value: { meta: { changes: 0 } } },
      { match: /DELETE FROM audit_logs/, value: { meta: { changes: 0 } } },
      // share_access_logs 每轮删满一批：验证轮数上限与独立 capped 告警事件
      ...Array.from({ length: rounds }, () => ({
        match: /DELETE FROM share_access_logs/,
        value: { meta: { changes: retention.AUDIT_LOG_DELETE_BATCH_SIZE } },
      })),
    ],
  });

  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args);
  let result;
  try {
    result = await retention.cleanupRetention({ DB: db }, new Date());
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(result.status, "success");
  assert.equal(
    result.details.shareAccessLogs,
    rounds * retention.AUDIT_LOG_DELETE_BATCH_SIZE,
  );
  assert.equal(warnings.length, 1);
  const log = JSON.parse(warnings[0][0]);
  assert.equal(log.level, "warn");
  assert.equal(log.event, "job.cleanupRetention.shareAccessLogsCapped");
  assert.equal(log.table, "share_access_logs");
});

test("cleanupExpired releases active upload reservation after marking expired file deleted", async () => {
  clearModule("jobs/cleanupExpired.js");
  clearModule("services/storage/factory.js");
  const r2 = loadModule("services/r2.js");
  const cleanupExpiredModule = loadModule("jobs/cleanupExpired.js");

  r2.resolveR2ConfigForKey = async () => ({ id: "config-1", config: {} });
  r2.deleteObject = async () => {};

  const { db, state } = createLifecycleDb({
    allHandlers: [
      {
        match:
          /SELECT id, r2_key, upload_status, multipart_upload_id, config_id, upload_key, expires_at FROM files[\s\S]*expires_at < \?[\s\S]*COALESCE\(upload_updated_at, created_at\) < \?/,
        value: {
          results: [
            {
              id: "file-1",
              r2_key: "flares3/config-1/demo.bin",
              upload_status: "pending",
              multipart_upload_id: null,
              config_id: "config-1",
            },
          ],
        },
      },
    ],
    runHandlers: [
      {
        match:
          /UPDATE upload_reservations[\s\S]*SET status = 'released', updated_at = \?[\s\S]*NOT EXISTS/,
        value: { meta: { changes: 0 } },
      },
      {
        match:
          /UPDATE files SET upload_status = 'deleted', deleted_at = \?, deletion_started_at = COALESCE/,
        value: { meta: { changes: 1 } },
      },
      {
        match: /INSERT INTO delete_queue/,
        value: { meta: { changes: 1 } },
      },
      {
        match:
          /UPDATE upload_reservations SET status = \?, updated_at = \? WHERE file_id = \? AND status = 'active'/,
        value: { meta: { changes: 1 } },
      },
    ],
  });

  const result = await cleanupExpiredModule.cleanupExpired({ DB: db });

  assert.equal(result.jobName, "cleanupExpired");
  assert.equal(result.status, "success");
  assert.equal(result.succeeded, 1);
  assert.equal(state.batches.length, 1);
  const releaseRun = state.runs.find((entry) =>
    /UPDATE upload_reservations SET status = \?, updated_at = \? WHERE file_id = \? AND status = 'active'/.test(
      entry.sql,
    ),
  );
  assert.deepEqual(releaseRun.args[0], "released");
  assert.deepEqual(releaseRun.args[2], "file-1");
});

test("cleanupExpired releases stale orphan upload reservations even when no file expired", async () => {
  clearModule("jobs/cleanupExpired.js");
  clearModule("services/storage/factory.js");
  const cleanupExpiredModule = loadModule("jobs/cleanupExpired.js");
  const uploadReservationsModule = loadModule("services/uploadReservations.js");
  const now = new Date("2026-06-05T12:00:00.000Z");

  const { db, state } = createLifecycleDb({
    allHandlers: [
      {
        match:
          /SELECT id, r2_key, upload_status, multipart_upload_id, config_id, upload_key, expires_at FROM files[\s\S]*expires_at < \?[\s\S]*COALESCE\(upload_updated_at, created_at\) < \?/,
        value: { results: [] },
      },
    ],
    runHandlers: [
      {
        match:
          /UPDATE upload_reservations[\s\S]*SET status = 'released', updated_at = \?[\s\S]*NOT EXISTS/,
        value: { meta: { changes: 2 } },
      },
    ],
  });

  const result = await cleanupExpiredModule.cleanupExpired({ DB: db }, now);

  assert.equal(result.jobName, "cleanupExpired");
  assert.equal(result.status, "success");
  assert.equal(result.processed, 2);
  assert.equal(result.succeeded, 2);
  assert.equal(result.failed, 0);
  assert.equal(result.details.orphanReservationsReleased, 2);

  const orphanCleanupRun = state.runs.find((entry) =>
    /UPDATE upload_reservations[\s\S]*SET status = 'released', updated_at = \?[\s\S]*NOT EXISTS/.test(
      entry.sql,
    ),
  );
  assert.deepEqual(orphanCleanupRun.args, [
    "2026-06-05T12:00:00.000Z",
    new Date(
      now.getTime() -
        uploadReservationsModule.ORPHAN_UPLOAD_RESERVATION_GRACE_MS,
    ).toISOString(),
  ]);
});

test("cleanupExpired enqueues expired explicit provider file without deleting before the claim", async () => {
  clearModule("jobs/cleanupExpired.js");
  clearModule("services/storage/factory.js");
  const storageFactory = loadModule("services/storage/factory.js");
  const cleanupExpiredModule = loadModule("jobs/cleanupExpired.js");

  let deletedKey = "";
  storageFactory.createProvider = async (_env, configId) => {
    assert.equal(configId, "webdav-1");
    return {
      async delete(key) {
        deletedKey = key;
      },
    };
  };

  const { db, state } = createLifecycleDb({
    allHandlers: [
      {
        match:
          /SELECT id, r2_key, upload_status, multipart_upload_id, config_id, upload_key, expires_at FROM files[\s\S]*expires_at < \?[\s\S]*COALESCE\(upload_updated_at, created_at\) < \?/,
        value: {
          results: [
            {
              id: "file-webdav-1",
              r2_key: "storage/webdav-1/demo.bin",
              upload_status: "completed",
              multipart_upload_id: null,
              config_id: "webdav-1",
            },
          ],
        },
      },
    ],
    runHandlers: [
      {
        match:
          /UPDATE upload_reservations[\s\S]*SET status = 'released', updated_at = \?[\s\S]*NOT EXISTS/,
        value: { meta: { changes: 0 } },
      },
      {
        match:
          /UPDATE files SET upload_status = 'deleted', deleted_at = \?, deletion_started_at = COALESCE/,
        value: { meta: { changes: 1 } },
      },
      {
        match: /INSERT INTO delete_queue/,
        value: { meta: { changes: 1 } },
      },
      {
        match:
          /UPDATE upload_reservations SET status = \?, updated_at = \? WHERE file_id = \? AND status = 'active'/,
        value: { meta: { changes: 1 } },
      },
    ],
  });

  const result = await cleanupExpiredModule.cleanupExpired({ DB: db });

  assert.equal(result.status, "success");
  assert.equal(result.succeeded, 1);
  assert.equal(deletedKey, "");
  assert.equal(state.batches.length, 1);
});

test("cleanupDeleteQueue releases active upload reservation before deleting file row", async () => {
  clearModule("jobs/cleanupDeleteQueue.js");
  clearModule("services/storage/factory.js");
  const r2 = loadModule("services/r2.js");
  const cleanupDeleteQueueModule = loadModule("jobs/cleanupDeleteQueue.js");

  r2.resolveR2ConfigForKey = async () => ({ id: "config-1", config: {} });
  r2.deleteObject = async () => {};

  const { db, state } = createLifecycleDb({
    allHandlers: [
      {
        match:
          /SELECT dq\.id, dq\.file_id, dq\.r2_key, COALESCE[\s\S]*FROM delete_queue dq[\s\S]*WHERE dq\.processed_at IS NULL[\s\S]*ORDER BY dq\.created_at ASC[\s\S]*LIMIT \?/,
        value: {
          results: [
            {
              id: "queue-1",
              file_id: "file-1",
              r2_key: "flares3/config-1/demo.bin",
              config_id: "config-1",
              multipart_upload_id: null,
            },
          ],
        },
      },
    ],
    runHandlers: [
      {
        match: /DELETE FROM delete_queue WHERE id IN/,
        value: { meta: { changes: 0 } },
      },
      {
        match: /UPDATE files SET deletion_started_at = COALESCE/,
        value: { meta: { changes: 1 } },
      },
      {
        match:
          /UPDATE upload_reservations SET status = \?, updated_at = \? WHERE file_id = \? AND status = 'active'/,
        value: { meta: { changes: 1 } },
      },
      {
        match: /DELETE FROM file_shares WHERE file_id = \?/,
        value: { meta: { changes: 1 } },
      },
      {
        match: /DELETE FROM files WHERE id = \?/,
        value: { meta: { changes: 1 } },
      },
      {
        match: /UPDATE delete_queue SET processed_at = \? WHERE id = \?/,
        value: { meta: { changes: 1 } },
      },
    ],
  });

  const result = await cleanupDeleteQueueModule.cleanupDeleteQueue({ DB: db });

  assert.equal(result.jobName, "cleanupDeleteQueue");
  assert.equal(result.status, "success");
  assert.equal(result.succeeded, 1);
  assert.equal(state.batches.length, 1);
  const releaseIndex = state.runs.findIndex((entry) =>
    /UPDATE upload_reservations SET status = \?, updated_at = \? WHERE file_id = \? AND status = 'active'/.test(
      entry.sql,
    ),
  );
  const shareDeleteIndex = state.runs.findIndex((entry) =>
    /DELETE FROM file_shares WHERE file_id = \?/.test(entry.sql),
  );
  const deleteIndex = state.runs.findIndex((entry) =>
    /DELETE FROM files WHERE id = \?/.test(entry.sql),
  );
  assert.notEqual(releaseIndex, -1);
  assert.notEqual(shareDeleteIndex, -1);
  assert.notEqual(deleteIndex, -1);
  assert.ok(releaseIndex < shareDeleteIndex);
  assert.ok(shareDeleteIndex < deleteIndex);
  assert.ok(releaseIndex < deleteIndex);
  assert.deepEqual(state.runs[releaseIndex].args[0], "released");
  assert.deepEqual(state.runs[releaseIndex].args[2], "file-1");
});

test("cleanupDeleteQueue deletes explicit provider object before clearing queue row", async () => {
  clearModule("jobs/cleanupDeleteQueue.js");
  clearModule("services/storage/factory.js");
  const storageFactory = loadModule("services/storage/factory.js");
  const cleanupDeleteQueueModule = loadModule("jobs/cleanupDeleteQueue.js");

  let deletedKey = "";
  storageFactory.createProvider = async (_env, configId) => {
    assert.equal(configId, "webdav-1");
    return {
      async delete(key) {
        deletedKey = key;
      },
    };
  };

  const { db, state } = createLifecycleDb({
    allHandlers: [
      {
        match:
          /SELECT dq\.id, dq\.file_id, dq\.r2_key, COALESCE[\s\S]*FROM delete_queue dq[\s\S]*WHERE dq\.processed_at IS NULL[\s\S]*ORDER BY dq\.created_at ASC[\s\S]*LIMIT \?/,
        value: {
          results: [
            {
              id: "queue-webdav-1",
              file_id: "file-webdav-1",
              r2_key: "storage/webdav-1/demo.bin",
              config_id: "webdav-1",
              multipart_upload_id: null,
            },
          ],
        },
      },
    ],
    runHandlers: [
      {
        match: /DELETE FROM delete_queue WHERE id IN/,
        value: { meta: { changes: 0 } },
      },
      {
        match: /UPDATE files SET deletion_started_at = COALESCE/,
        value: { meta: { changes: 1 } },
      },
      {
        match:
          /UPDATE upload_reservations SET status = \?, updated_at = \? WHERE file_id = \? AND status = 'active'/,
        value: { meta: { changes: 1 } },
      },
      {
        match: /DELETE FROM file_shares WHERE file_id = \?/,
        value: { meta: { changes: 1 } },
      },
      {
        match: /DELETE FROM files WHERE id = \?/,
        value: { meta: { changes: 1 } },
      },
      {
        match: /UPDATE delete_queue SET processed_at = \? WHERE id = \?/,
        value: { meta: { changes: 1 } },
      },
    ],
  });

  const result = await cleanupDeleteQueueModule.cleanupDeleteQueue({ DB: db });

  assert.equal(result.status, "success");
  assert.equal(result.succeeded, 1);
  assert.equal(deletedKey, "storage/webdav-1/demo.bin");
  assert.equal(state.batches.length, 1);
});

test("cleanupRetention physically deletes expired trash texts and cascades shares", async () => {
  const retention = loadModule("jobs/cleanupRetention.js");
  const { db, state } = createDb({
    runHandlers: [
      { match: /DELETE FROM sessions/, value: { meta: { changes: 0 } } },
      { match: /DELETE FROM rate_limits/, value: { meta: { changes: 0 } } },
      { match: /DELETE FROM audit_logs/, value: { meta: { changes: 0 } } },
      {
        match: /DELETE FROM share_access_logs/,
        value: { meta: { changes: 0 } },
      },
      // texts 回收站 batch 内的三条级联 DELETE（batch 复用 run consume）
      {
        match: /DELETE FROM text_shares WHERE text_id IN/,
        value: { meta: { changes: 1 } },
      },
      {
        match: /DELETE FROM text_one_time_shares WHERE text_id IN/,
        value: { meta: { changes: 0 } },
      },
      {
        match: /DELETE FROM texts WHERE id IN/,
        value: { meta: { changes: 2 } },
      },
    ],
    allHandlers: [
      // texts 回收站分批：第一轮 2 行，第二轮空（循环退出）
      {
        match:
          /SELECT id FROM texts\s+WHERE deleted_at IS NOT NULL AND deleted_at < \?/,
        value: (args) => {
          if (args[0] === "sentinel") return { results: [] };
          return { results: [{ id: "text-a" }, { id: "text-b" }] };
        },
      },
      {
        match:
          /SELECT id FROM texts\s+WHERE deleted_at IS NOT NULL AND deleted_at < \?/,
        value: { results: [] },
      },
    ],
  });
  const now = new Date("2026-10-09T00:00:00.000Z");
  const result = await retention.cleanupRetention({ DB: db }, now);

  assert.equal(result.status, "success");
  assert.equal(result.details.textsTrash, 2);
  assert.equal(result.processed, 2);
  // shares 级联删除走 batch（text_shares / text_one_time_shares / texts 同批）
  assert.equal(state.batches.length, 2);
  assert.deepEqual(
    state.batches[0].map((statement) => statement.sql),
    [
      "DELETE FROM text_shares WHERE text_id IN (?,?)",
      "DELETE FROM text_one_time_shares WHERE text_id IN (?,?)",
      "DELETE FROM texts WHERE id IN (?,?)",
    ],
  );
  // 阈值参数 = 30 天保留期
  const selectAll = state.alls.find((entry) =>
    /SELECT id FROM texts/.test(entry.sql),
  );
  assert.deepEqual(selectAll.args, [
    new Date(now.getTime() - retention.TEXTS_TRASH_RETENTION_MS).toISOString(),
  ]);
});

test("cleanupRetention keeps recent soft-deleted texts within retention window", async () => {
  const retention = loadModule("jobs/cleanupRetention.js");
  const { db, state } = createDb({
    runHandlers: [
      { match: /DELETE FROM sessions/, value: { meta: { changes: 0 } } },
      { match: /DELETE FROM rate_limits/, value: { meta: { changes: 0 } } },
      { match: /DELETE FROM audit_logs/, value: { meta: { changes: 0 } } },
      {
        match: /DELETE FROM share_access_logs/,
        value: { meta: { changes: 0 } },
      },
    ],
  });

  const result = await retention.cleanupRetention({ DB: db }, new Date());

  // 无软删除数据：textsTrash 为 0 且不触发任何 texts DELETE batch
  assert.equal(result.status, "success");
  assert.equal(result.details.textsTrash, 0);
  assert.equal(state.batches.length, 1);
});
