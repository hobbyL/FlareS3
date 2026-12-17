import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  getFileActionColumnWidth,
  getRowActionsColumnWidth,
  getTextActionColumnWidth,
} from "../../../frontend/src/utils/actionColumnWidths.js";

test("文件和文档操作列使用内容宽度适配主题与语言", () => {
  const width = "var(--nb-row-actions-column-width, 110px)";
  assert.equal(getRowActionsColumnWidth(), width);
  assert.equal(getFileActionColumnWidth(), width);
  assert.equal(getTextActionColumnWidth(), width);
});

test("文件和文档表格保留内容驱动的紧凑操作列", () => {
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
      /width:\s*var\(--nb-row-actions-column-width, 110px\);/,
    );
    assert.match(source, /:deep\([^)]*\.row-actions\)/);
  }

  for (const tablePath of [
    "../../../frontend/src/components/ui/table/BrutalTable.vue",
    "../../../frontend/src/components/ui/table/ShadcnTable.vue",
  ]) {
    const source = readFileSync(new URL(tablePath, import.meta.url), "utf8");
    assert.match(source, /typeof col\.width === 'number'/);
    assert.match(source, /col\.width \?\? 'auto'/);
  }
});
