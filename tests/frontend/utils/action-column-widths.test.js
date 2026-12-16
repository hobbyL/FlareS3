import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  getFileActionColumnWidth,
  getTextActionColumnWidth,
} from "../../../frontend/src/utils/actionColumnWidths.js";

test("文件和文档操作列使用内容宽度适配主题与语言", () => {
  assert.equal(getFileActionColumnWidth(), "max-content");
  assert.equal(getTextActionColumnWidth(), "max-content");
});

test("表格支持内在列宽并让操作按钮保持单行", () => {
  for (const componentPath of [
    "../../../frontend/src/components/files/FilesTableView.vue",
    "../../../frontend/src/components/texts/TextsTableView.vue",
  ]) {
    const source = readFileSync(
      new URL(componentPath, import.meta.url),
      "utf8",
    );
    assert.match(source, /table-layout:\s*auto;/);
    assert.match(source, /width:\s*max-content;/);
    assert.match(source, /min-width:\s*100%;/);
    assert.match(
      source,
      /:deep\(\.action-buttons\)\s*\{[^}]*flex-wrap:\s*nowrap;/,
    );
  }

  for (const tablePath of [
    "../../../frontend/src/components/ui/table/BrutalTable.vue",
    "../../../frontend/src/components/ui/table/ShadcnTable.vue",
  ]) {
    const source = readFileSync(new URL(tablePath, import.meta.url), "utf8");
    assert.match(source, /typeof col\.width === 'number'/);
  }
});
