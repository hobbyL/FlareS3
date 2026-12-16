import test from "node:test";
import assert from "node:assert/strict";
import { useFreshPinia } from "../helpers/pinia.js";
import api from "../../../frontend/src/services/api.js";
import { useFilesStore } from "../../../frontend/src/stores/files.js";

function fixture(t) {
  useFreshPinia();
  const requests = [];
  const send = (page, limit, filters) =>
    new Promise((resolve, reject) =>
      requests.push({
        page,
        filters,
        reject,
        complete: (id) => resolve({ page, limit, files: [{ id }], total: 5 }),
      }),
    );
  t.mock.method(api, "getFiles", send);
  t.mock.method(api, "getTrashFiles", send);
  return { store: useFilesStore(), requests };
}

test("an older directory response cannot replace the current page or filters", async (t) => {
  const { store, requests } = fixture(t);
  const a = store.fetchFiles(2, 20, { dir: "a" });
  const b = store.fetchFiles(1, 20, { dir: "b" });
  requests[1].complete("b");
  assert.equal(await b, true);
  requests[0].complete("a");
  assert.equal(await a, false);
  assert.deepEqual(store.files, [{ id: "b" }]);
  assert.equal(store.filters.dir, "b");
  assert.equal(store.page, 1);
  assert.equal(store.loading, false);
});
test("stale errors do not reset loading or report failure, current errors still propagate", async (t) => {
  const { store, requests } = fixture(t);
  const a = store.fetchFiles();
  const b = store.fetchFiles(1, 20, {}, { mode: "trash" });
  requests[0].reject(Error("old"));
  assert.equal(await a, false);
  assert.equal(store.loading, true);
  requests[1].reject(Error("new"));
  await assert.rejects(b, /new/);
  assert.equal(store.loading, false);
});
test("appends stay within the same query and cannot cross a trash switch", async (t) => {
  const { store, requests } = fixture(t);
  const filters = { dir: "a" };
  const first = store.fetchFiles(1, 20, filters);
  requests[0].complete("a");
  await first;
  const second = store.fetchFiles(2, 20, filters, { append: true });
  requests[1].complete("a2");
  await second;
  assert.deepEqual(
    store.files.map((f) => f.id),
    ["a", "a2"],
  );
  filters.dir = "b";
  const fresh = store.fetchFiles(3, 20, filters, { append: true });
  assert.equal(requests[2].page, 1);
  requests[2].complete("b");
  await fresh;
  assert.deepEqual(
    store.files.map((f) => f.id),
    ["b"],
  );
  const stale = store.fetchFiles(2, 20, filters, { append: true });
  const trash = store.fetchFiles(1, 20, {}, { mode: "trash" });
  requests[4].complete("trash");
  await trash;
  requests[3].complete("b2");
  assert.equal(await stale, false);
  assert.equal(store.mode, "trash");
  assert.deepEqual(
    store.files.map((f) => f.id),
    ["trash"],
  );
});
