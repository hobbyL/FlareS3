import test from "node:test";
import assert from "node:assert/strict";
import { createRefreshOnActivatedHandler } from "../../../frontend/src/composables/useRefreshOnActivated.js";

test("复访时只在页面已加载且没有请求进行中时触发后台刷新", async () => {
  let loaded = false;
  let loading = false;
  let calls = 0;

  const activate = createRefreshOnActivatedHandler({
    isLoaded: () => loaded,
    isLoading: () => loading,
    refresh: () => {
      calls += 1;
    },
  });

  activate();
  assert.equal(calls, 0);

  loaded = true;
  loading = true;
  activate();
  assert.equal(calls, 0);

  loading = false;
  activate();
  assert.equal(calls, 1);
});

test("后台刷新拒绝时不会产生未处理的 Promise 拒绝", async () => {
  const activate = createRefreshOnActivatedHandler({
    isLoaded: () => true,
    isLoading: () => false,
    refresh: () => Promise.reject(new Error("request failed")),
  });

  assert.doesNotThrow(() => activate());
  await Promise.resolve();
});

test("刷新处理器要求明确的状态读取和刷新回调", () => {
  assert.throws(() => createRefreshOnActivatedHandler({}), TypeError);
});
