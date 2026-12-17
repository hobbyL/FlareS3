import test from "node:test";
import assert from "node:assert/strict";

import {
  buildMobileTabbarItems,
  buildSidebarMenuItems,
} from "../../../frontend/src/utils/navigation.js";

const t = (key) => key;

test("buildSidebarMenuItems keeps dashboard at the top for admins", () => {
  assert.deepEqual(
    buildSidebarMenuItems({ isAdmin: true, t }).map((item) => item.path),
    [
      "/dashboard",
      "/",
      "/texts",
      "/shares",
      "/chat",
      "/mount",
      "/users",
      "/audit",
      "/setup",
    ],
  );
});

test("buildSidebarMenuItems includes public chat for regular users", () => {
  assert.deepEqual(
    buildSidebarMenuItems({ isAdmin: false, t }).map((item) => item.path),
    ["/", "/texts", "/shares", "/chat"],
  );
});

test("buildMobileTabbarItems exposes chat as a primary navigation tab", () => {
  const items = buildMobileTabbarItems({ t });
  assert.deepEqual(
    items.slice(0, 4).map(({ path, label, icon }) => ({ path, label, icon })),
    [
      { path: "/", label: "mobileNav.files", icon: "folder" },
      { path: "/texts", label: "mobileNav.texts", icon: "file-text" },
      { path: "/shares", label: "mobileNav.shares", icon: "share" },
      { path: "/chat", label: "mobileNav.chat", icon: "message-circle" },
    ],
  );
});
