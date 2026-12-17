import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const INDEX_HTML_URL = new URL("../../../frontend/index.html", import.meta.url);
const THEME_BOOTSTRAP_URL = new URL(
  "../../../frontend/public/theme-bootstrap.js",
  import.meta.url,
);

test("index.html inlines the theme bootstrap before loading the app", () => {
  const html = fs.readFileSync(INDEX_HTML_URL, "utf8");
  const themeBootstrap = fs.readFileSync(THEME_BOOTSTRAP_URL, "utf8").trim();
  const inlineScript = html.match(/<script>([\s\S]*?)<\/script>/);

  assert.ok(inlineScript, "expected an inline theme bootstrap script");
  assert.equal(inlineScript[1].replace(/^ {4}/gm, "").trim(), themeBootstrap);
  assert.ok(
    html.indexOf("<script>") < html.indexOf('<script type="module"'),
    "expected the theme bootstrap to run before the app module",
  );
  assert.doesNotMatch(html, /<script\s+src="\/theme-bootstrap\.js"><\/script>/);
  assert.ok(
    fs.existsSync(THEME_BOOTSTRAP_URL),
    "expected the canonical frontend/public/theme-bootstrap.js source to exist",
  );
});

test("only fingerprinted frontend assets receive long-lived immutable caching", () => {
  const headersUrl = new URL(
    "../../../frontend/public/_headers",
    import.meta.url,
  );
  const headers = fs.readFileSync(headersUrl, "utf8");

  assert.equal(
    headers.trim(),
    "/assets/*\n  Cache-Control: public, max-age=31556952, immutable\n\n" +
      "/fonts/*\n  Cache-Control: public, max-age=604800, stale-while-revalidate=86400",
  );
});
