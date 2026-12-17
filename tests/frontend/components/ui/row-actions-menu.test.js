import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (relativePath) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

const menuSource = read(
  "../../../../frontend/src/components/ui/table/RowActionsMenu.vue",
);

test("行操作菜单通过 Portal 避免表格滚动容器裁切", () => {
  assert.match(menuSource, /<DropdownMenuPortal>/);
  assert.match(menuSource, /<DropdownMenuContent/);
  assert.match(menuSource, /align="end"/);
  assert.match(menuSource, /row-action-menu-content/);
  assert.match(menuSource, /:global\(\.row-action-menu-content\)/);
  assert.match(menuSource, /z-index:\s*1200/);
  assert.match(menuSource, /min-width:\s*max-content/);
  assert.doesNotMatch(menuSource, /min-width:\s*180px/);
  assert.match(menuSource, /:global\(\.row-action-menu-item\)/);
});

test("行操作菜单支持可访问标签、禁用状态、危险操作和加载状态", () => {
  assert.match(menuSource, /role="group" :aria-label="groupLabel"/);
  assert.match(menuSource, /:aria-label="action\.label"/);
  assert.match(menuSource, /:aria-label="moreLabel"/);
  assert.match(menuSource, /:disabled="isActionDisabled\(action\)"/);
  assert.match(menuSource, /action\.type === 'danger'/);
  assert.match(menuSource, /action\.loading/);
});

test("文件、文档、挂载、分享和用户列表使用紧凑行操作菜单", () => {
  const listSources = [
    "../../../../frontend/src/components/files/fileTableColumns.js",
    "../../../../frontend/src/views/Texts.vue",
    "../../../../frontend/src/components/mount/mountTableColumns.js",
    "../../../../frontend/src/components/shares/shareTableColumns.js",
    "../../../../frontend/src/views/Users.vue",
  ];

  for (const path of listSources) {
    const source = read(path);
    assert.match(source, /RowActionsMenu/);
    assert.match(source, /common\.moreActions/);
    assert.match(
      source,
      /width: get(?:File|Text)ActionColumnWidth\(\)|width: getRowActionsColumnWidth\(\)/,
    );
  }
});

test("挂载对象的下载入口保留在菜单中，避免三个图标挤占操作列", () => {
  const mountSource = read(
    "../../../../frontend/src/components/mount/mountTableColumns.js",
  );
  assert.match(mountSource, /primaryActions:\s*\[\s*\{\s*key:\s*'preview'/);
  assert.match(
    mountSource,
    /const actions = \[\s*\{\s*key:\s*'download'[\s\S]*onDownloadObject\(row\.key\)/,
  );
});

test("更多操作按钮的翻译在中英文环境下都有定义", () => {
  for (const localePath of [
    "../../../../frontend/src/locales/zh-CN/common.js",
    "../../../../frontend/src/locales/en-US/common.js",
  ]) {
    assert.match(read(localePath), /moreActions:/);
  }
});
