import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import zhCN from "../../../frontend/src/locales/zh-CN/pages/chat.js";
import enUS from "../../../frontend/src/locales/en-US/pages/chat.js";

test("chat locale trees expose matching keys in Chinese and English", () => {
  const getShape = (value) =>
    Object.fromEntries(
      Object.entries(value).map(([key, child]) => [
        key,
        child && typeof child === "object" ? getShape(child) : true,
      ]),
    );

  assert.deepEqual(getShape(zhCN.chat), getShape(enUS.chat));
});

test("chat view renders user messages as text and manages its KeepAlive socket", () => {
  const source = readFileSync(
    new URL("../../../frontend/src/views/Chat.vue", import.meta.url),
    "utf8",
  );

  assert.match(source, /onActivated\(/);
  assert.match(source, /onDeactivated\(/);
  assert.match(source, /new WebSocket\(/);
  assert.match(
    source,
    /api\.listChatMessages\(\{ after: cursor, limit: 100 \}\)/,
  );
  assert.match(source, /request_id: pendingMessageRequestId/);
  assert.doesNotMatch(source, /v-html=/);
});

test("chat header uses the shared page spacing and heading typography", () => {
  const source = readFileSync(
    new URL("../../../frontend/src/views/Chat.vue", import.meta.url),
    "utf8",
  );

  assert.match(
    source,
    /\.chat-header\s*\{\s*align-items:\s*flex-start;\s*justify-content:\s*space-between;\s*gap:\s*var\(--nb-space-lg\);/,
  );
  assert.match(
    source,
    /\.chat-heading h1\s*\{[^}]*font-family:\s*var\(--nb-heading-font-family,\s*var\(--nb-font-mono\)\);[^}]*font-size:\s*var\(--nb-font-size-2xl\);/,
  );
  assert.match(source, /<AppLayout>\s*<div class="chat-page">/);
  assert.doesNotMatch(source, /<AppLayout max-width=/);
  assert.doesNotMatch(source, /chat\.(subtitle|retention)/);
  assert.doesNotMatch(
    source,
    /chat-send-hint|chat-composer-meta|chat-composer-footer/,
  );
});

test("chat panel uses the shared card border, radius, and shadow tokens", () => {
  const source = readFileSync(
    new URL("../../../frontend/src/views/Chat.vue", import.meta.url),
    "utf8",
  );

  assert.match(
    source,
    /\.chat-panel\s*\{[^}]*border:\s*var\(--nb-border\);[^}]*border-radius:\s*var\(--nb-radius\);[^}]*box-shadow:\s*var\(--nb-shadow\);/,
  );
});

test("chat composer places the send button beside the message input", () => {
  const source = readFileSync(
    new URL("../../../frontend/src/views/Chat.vue", import.meta.url),
    "utf8",
  );

  assert.match(
    source,
    /<div class="chat-composer-row">\s*<textarea[\s\S]*?<button class="chat-send-button"/,
  );
  assert.match(
    source,
    /\.chat-composer-row\s*\{\s*display: grid;\s*grid-template-columns: minmax\(0, 1fr\) auto;\s*align-items: start;/,
  );
  assert.match(
    source,
    /\.chat-composer textarea\s*\{[^}]*width: 100%;[^}]*min-width: 0;/,
  );
});
