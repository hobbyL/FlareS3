import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const readSource = (relativePath) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

test("已登录路由使用按用户隔离的有限 KeepAlive 缓存", () => {
  const appSource = readSource("../../../frontend/src/App.vue");
  const routerSource = readSource("../../../frontend/src/router/index.js");

  assert.ok(
    appSource.includes(
      ":key=\"`${authStore.user?.id || 'anonymous'}:${authStore.user?.role || 'anonymous'}`\"",
    ),
  );
  assert.match(appSource, /<KeepAlive[\s\S]{0,240}:max="10"/);
  assert.match(appSource, /v-if="route\.meta\.keepAlive"/);
  assert.match(appSource, /:key="route\.name\s*\|\|\s*route\.path"/);
  const routeMetadata = [...routerSource.matchAll(/meta:\s*\{([^}]+)\}/g)].map(
    (match) => match[1],
  );
  const protectedRoutes = routeMetadata.filter((metadata) =>
    /requiresAuth:\s*true/.test(metadata),
  );

  assert.equal(protectedRoutes.length, 10);
  assert.ok(
    protectedRoutes.every((metadata) => /keepAlive:\s*true/.test(metadata)),
  );
  assert.doesNotMatch(
    routerSource,
    /path:\s*'\/login',[\s\S]{0,100}?keepAlive:\s*true/,
  );
});

test("每个已缓存页面都在再次激活时刷新数据", () => {
  const protectedViews = [
    "Dashboard",
    "Setup",
    "Users",
    "Audit",
    "Texts",
    "Shares",
    "More",
    "Files",
    "Mount",
  ];

  for (const view of protectedViews) {
    assert.match(
      readSource(`../../../frontend/src/views/${view}.vue`),
      /useRefreshOnActivated\(/,
      `${view} must refresh after KeepAlive activation`,
    );
  }

  const chatSource = readSource("../../../frontend/src/views/Chat.vue");
  assert.match(
    chatSource,
    /onActivated\(/,
    "Chat must reconnect after KeepAlive activation",
  );
  assert.match(
    chatSource,
    /onDeactivated\(/,
    "Chat must close its socket while inactive",
  );
});

test("已加载空列表在后台刷新时仍显示现有空状态", () => {
  for (const view of ["Users", "Audit", "Texts"]) {
    assert.match(
      readSource(`../../../frontend/src/views/${view}.vue`),
      /:loading="initialPageLoading"/,
      `${view} table loading must remain limited to the initial load`,
    );
  }

  assert.match(
    readSource("../../../frontend/src/components/shares/SharesListPanel.vue"),
    /:loading="initialPageLoading"/,
  );
  assert.match(
    readSource("../../../frontend/src/components/mount/MountBrowserPanel.vue"),
    /:loading="initialPageLoading \|\| deleting"/,
  );
});
