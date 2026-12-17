import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

function readSource(path) {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

const modal = readSource(
  "../../../../frontend/src/components/shares/UserShareModal.vue",
);
const filesView = readSource("../../../../frontend/src/views/Files.vue");
const textsView = readSource("../../../../frontend/src/views/Texts.vue");
const filesCards = readSource(
  "../../../../frontend/src/components/files/FilesCardView.vue",
);
const textsCards = readSource(
  "../../../../frontend/src/components/texts/TextsCardView.vue",
);
const api = readSource("../../../../frontend/src/services/api.js");
const chinese = readSource(
  "../../../../frontend/src/locales/zh-CN/pages/userShares.js",
);
const english = readSource(
  "../../../../frontend/src/locales/en-US/pages/userShares.js",
);

test("user share modal supports username search, multi-select, list and revoke", () => {
  assert.match(modal, /api\.searchShareRecipients\(value\)/);
  assert.match(modal, /selectedRecipients\.value\.map\(\(item\) => item\.id\)/);
  assert.match(modal, /api\.addResourceShares\(/);
  assert.match(modal, /api\.getResourceShares\(/);
  assert.match(modal, /api\.revokeResourceShare\(/);
  assert.match(modal, /publicLoginWarning/);
  assert.match(modal, /canAdd: \{ type: Boolean, default: true \}/);
});

test("files and texts show incoming shares and provide owner management entry points", () => {
  assert.match(filesView, /resource-type="files"/);
  assert.match(
    filesView,
    /@user-share="\(row\) => showFileShare\(row, 'users'\)"/,
  );
  assert.match(filesCards, /row\.shared_by/);
  assert.match(filesCards, /emit\('user-share', row\)/);
  assert.match(textsView, /resource-type="texts"/);
  assert.match(textsView, /userShares\.sharedBy/);
  assert.match(textsCards, /row\.shared_by/);
  assert.match(textsCards, /emit\('user-share', row\)/);
});

test("文档更多菜单区分普通分享和账号分享", () => {
  assert.match(
    textsView,
    /key: 'share',\s*label: t\('texts\.actions\.share'\),\s*icon: Share2/,
  );
  assert.match(textsView, /key: 'manage-user-shares'/);
  assert.match(
    textsView,
    /label: t\('texts\.actions\.shareTo'\),\s*icon: UsersRound/,
  );
  assert.match(
    readSource("../../../../frontend/src/locales/zh-CN/pages/texts.js"),
    /shareTo: '分享至'/,
  );
  assert.match(
    readSource("../../../../frontend/src/locales/en-US/pages/texts.js"),
    /shareTo: 'Share with users'/,
  );
});

test("incoming recipients do not get edit, delete, or reshare actions", () => {
  assert.match(
    filesCards,
    /v-if="!row\.shared_by" :content="t\('files\.rename\.action'\)"/,
  );
  assert.match(
    filesCards,
    /v-if="!row\.shared_by" :content="t\('files\.actions\.delete'\)"/,
  );
  assert.match(
    textsCards,
    /v-if="!row\.shared_by" :content="t\('texts\.actions\.edit'\)"/,
  );
  assert.match(
    textsCards,
    /v-if="!row\.shared_by" :content="t\('texts\.actions\.share'\)"/,
  );
  assert.match(
    textsCards,
    /v-if="!row\.shared_by" :content="t\('texts\.actions\.delete'\)"/,
  );
});

test("account share API and bilingual strings are aligned", () => {
  for (const method of [
    "searchShareRecipients",
    "getResourceShares",
    "addResourceShares",
    "revokeResourceShare",
  ]) {
    assert.match(api, new RegExp(`${method}\\(`));
  }

  for (const key of [
    "title",
    "addTitle",
    "recipientsTitle",
    "publicLoginWarning",
    "sharedBy",
    "revokeSuccess",
  ]) {
    assert.match(chinese, new RegExp(`${key}:`));
    assert.match(english, new RegExp(`${key}:`));
  }
});
