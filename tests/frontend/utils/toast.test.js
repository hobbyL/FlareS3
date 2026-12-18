import test from "node:test";
import assert from "node:assert/strict";

import { findDuplicateToast } from "../../../frontend/src/utils/toast.js";

test("检测当前仍显示的同类型同文案提醒，避免拦截器和页面重复弹出", () => {
  const toasts = [
    { id: 1, type: "error", message: "读取对象列表失败" },
    { id: 2, type: "warning", message: "请求过于频繁" },
  ];

  assert.equal(findDuplicateToast(toasts, "读取对象列表失败", "error")?.id, 1);
  assert.equal(findDuplicateToast(toasts, "请求过于频繁", "warning")?.id, 2);
});

test("不同类型、文案或已消失的提醒不会彼此屏蔽", () => {
  const toasts = [{ id: 1, type: "error", message: "读取对象列表失败" }];

  assert.equal(findDuplicateToast(toasts, "读取对象列表失败", "warning"), null);
  assert.equal(findDuplicateToast(toasts, "其他错误", "error"), null);
  assert.equal(findDuplicateToast([], "读取对象列表失败", "error"), null);
});
