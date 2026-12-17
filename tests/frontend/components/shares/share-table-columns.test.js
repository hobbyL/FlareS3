import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(
  new URL(
    "../../../../frontend/src/components/shares/shareTableColumns.js",
    import.meta.url,
  ),
  "utf8",
);

test("分享列表始终在更多菜单提供访问记录，并按分享类型禁用", () => {
  const actionStart = source.indexOf("const accessLogAction = {");
  assert.notEqual(actionStart, -1, "访问记录菜单项应始终定义");

  const actionEnd = source.indexOf("\n        }", actionStart);
  assert.notEqual(actionEnd, -1, "访问记录菜单项应完整定义");
  const action = source.slice(actionStart, actionEnd);

  assert.match(action, /key:\s*'access-log'/);
  assert.match(action, /disabled:\s*!hasAccessLogConfig\(row\)/);
  assert.match(
    source.slice(actionEnd, actionEnd + 100),
    /actions\.push\(accessLogAction\)/,
  );
  assert.doesNotMatch(
    source.slice(0, actionStart),
    /if\s*\(hasAccessLogConfig\(row\)\)/,
    "访问记录菜单项不应因分享类型而隐藏",
  );
  assert.doesNotMatch(
    source.slice(actionEnd),
    /primaryActions\.push\(accessLogAction\)/,
    "访问记录应统一放在更多菜单中",
  );
});
