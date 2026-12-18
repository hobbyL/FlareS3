import test from "node:test";
import assert from "node:assert/strict";
import { createRefreshOnActivatedHandler } from "../../../frontend/src/composables/useRefreshOnActivated.js";

test("初始激活不重复加载，后续复访会刷新，即使首次加载失败", async () => {
  let loading = false;
  let calls = 0;

  const activate = createRefreshOnActivatedHandler({
    isLoading: () => loading,
    refresh: () => {
      calls += 1;
    },
  });

  activate();
  assert.equal(calls, 0);

  // Simulate an unsuccessful initial request. Returning to the page retries.
  activate();
  assert.equal(calls, 1);

  loading = true;
  activate();
  assert.equal(calls, 1);

  loading = false;
  activate();
  assert.equal(calls, 2);
});

test("后台刷新拒绝时不会产生未处理的 Promise 拒绝", async () => {
  const activate = createRefreshOnActivatedHandler({
    isLoading: () => false,
    refresh: () => Promise.reject(new Error("request failed")),
  });

  activate(); // Initial activation is handled by onMounted.
  assert.doesNotThrow(() => activate());
  await Promise.resolve();
});

test("刷新处理器要求明确的状态读取和刷新回调", () => {
  assert.throws(() => createRefreshOnActivatedHandler({}), TypeError);
  assert.throws(
    () => createRefreshOnActivatedHandler({ refresh: () => {} }),
    TypeError,
  );
  assert.throws(
    () => createRefreshOnActivatedHandler({ isLoading: () => false }),
    TypeError,
  );
});
