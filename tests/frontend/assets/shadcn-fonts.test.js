import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const PROJECT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const FONT_STYLESHEET = path.join(
  PROJECT_ROOT,
  "frontend/src/assets/shadcn-fonts.css",
);

test("shadcn font declarations do not import fonts from Google at startup", () => {
  const stylesheet = fs.readFileSync(FONT_STYLESHEET, "utf8");

  assert.doesNotMatch(stylesheet, /fonts\.googleapis\.com|fonts\.gstatic\.com/);
  assert.match(stylesheet, /url\('\/fonts\/geist-sans-400\.woff2'\)/);
  assert.match(stylesheet, /font-display:\s*swap/);
});
