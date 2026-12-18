import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { createNavigationFeedback } from "../../../frontend/src/router/navigationFeedback.js";

const readSource = (relativePath) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

const createRoute = (name, path, overrides = {}) => ({
  name,
  path,
  meta: {
    requiresAuth: true,
    navigationSkeleton: "table",
    ...overrides,
  },
});

test("首次进入受保护路由时，在目标页面模块解析期间保留待导航反馈", async () => {
  const feedback = createNavigationFeedback();
  let resolveComponent;
  const target = createRoute("Files", "/");
  const loadComponent = feedback.createRouteComponentLoader(
    "Files",
    () =>
      new Promise((resolve) => {
        resolveComponent = resolve;
      }),
  );

  assert.equal(feedback.beginNavigation(target), true);
  const componentPromise = loadComponent();

  assert.deepEqual(feedback.pendingNavigation.value, {
    name: "Files",
    path: "/",
    variant: "table",
  });
  assert.equal(feedback.isRouteLoaded("Files"), false);

  const component = { default: { name: "FilesPage" } };
  resolveComponent(component);
  assert.equal(await componentPromise, component);
  assert.equal(feedback.isRouteLoaded("Files"), true);
  assert.equal(feedback.clearNavigation(target), true);
  assert.equal(feedback.pendingNavigation.value, null);
});

test("已加载页面复访不显示骨架，未认证路由不设置待导航状态", async () => {
  const feedback = createNavigationFeedback();
  const target = createRoute("Texts", "/texts");
  const loadComponent = feedback.createRouteComponentLoader(
    "Texts",
    async () => ({ default: {} }),
  );

  await loadComponent();
  assert.equal(feedback.beginNavigation(target), false);
  assert.equal(feedback.pendingNavigation.value, null);

  assert.equal(
    feedback.beginNavigation({ name: "Login", path: "/login", meta: {} }),
    false,
  );
  assert.equal(feedback.pendingNavigation.value, null);
});

test("旧导航失败清理时不会移除更新的目标页状态", () => {
  const feedback = createNavigationFeedback();
  const firstRoute = createRoute("Texts", "/texts");
  const nextRoute = createRoute("Chat", "/chat", {
    navigationSkeleton: "cards",
  });

  feedback.beginNavigation(firstRoute);
  feedback.beginNavigation(nextRoute);

  assert.equal(feedback.clearNavigation(firstRoute), false);
  assert.deepEqual(feedback.pendingNavigation.value, {
    name: "Chat",
    path: "/chat",
    variant: "cards",
  });
  assert.equal(feedback.clearNavigation(nextRoute), true);
});

test("目标页面模块加载失败时不记为已加载，路由错误清理后恢复当前页面", async () => {
  const feedback = createNavigationFeedback();
  const target = createRoute("Chat", "/chat", {
    navigationSkeleton: "messages",
  });
  const loadComponent = feedback.createRouteComponentLoader(
    "Chat",
    async () => {
      throw new Error("chunk load failed");
    },
  );

  feedback.beginNavigation(target);
  await assert.rejects(loadComponent, /chunk load failed/);

  assert.equal(feedback.isRouteLoaded("Chat"), false);
  assert.equal(feedback.clearNavigation(target), true);
  assert.equal(feedback.pendingNavigation.value, null);
});

test("认证与管理员检查先于反馈状态，成功和加载错误都会清理状态", () => {
  const routerSource = readSource("../../../frontend/src/router/index.js");
  const authCheckEnd = routerSource.indexOf(
    "if (to.meta.requiresAdmin && !authStore.isAdmin)",
  );
  const pendingStart = routerSource.indexOf("beginNavigation(to)");
  const nextAfterPending = routerSource.indexOf("next()", pendingStart);

  assert.ok(authCheckEnd >= 0);
  assert.ok(pendingStart > authCheckEnd);
  assert.ok(nextAfterPending > pendingStart);
  assert.match(
    routerSource,
    /router\.afterEach\(\(to\) =>\s*\{\s*clearNavigation\(to\)/,
  );
  assert.match(
    routerSource,
    /router\.onError\(\(_error, to\) =>\s*\{\s*clearNavigation\(to\)/,
  );
  assert.match(
    routerSource,
    /createRouteComponentLoader\('Chat',\s*\(\) => import\('\.\.\/views\/Chat\.vue'\)\)/,
  );
  assert.match(
    routerSource,
    /name: 'Chat',[\s\S]*?navigationSkeleton: 'messages'/,
  );
});

test("布局和两种导航都使用共享待导航状态并保留当前页面实例", () => {
  const layoutSource = readSource(
    "../../../frontend/src/components/layout/AppLayout.vue",
  );
  const sidebarSource = readSource(
    "../../../frontend/src/components/layout/BrutalSidebar.vue",
  );
  const tabbarSource = readSource(
    "../../../frontend/src/components/layout/MobileTabbar.vue",
  );

  assert.match(layoutSource, /v-show="!isNavigationPending"/);
  assert.match(layoutSource, /:aria-busy="isNavigationPending"/);
  assert.match(
    layoutSource,
    /<PageSkeleton :variant="pendingNavigation\.variant" \/>/,
  );
  assert.match(
    sidebarSource,
    /pendingNavigation\.value\?\.path \|\| route\.path/,
  );
  assert.match(
    tabbarSource,
    /pendingNavigation\.value\?\.path \|\| route\.path/,
  );
});
