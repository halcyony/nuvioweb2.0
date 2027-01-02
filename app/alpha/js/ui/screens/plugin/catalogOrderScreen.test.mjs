import { test } from "node:test";
import assert from "node:assert/strict";
import { CatalogOrderScreen, keepUnseenPlaces } from "./catalogOrderScreen.js";
import { HomeCatalogStore } from "../../../data/local/homeCatalogStore.js";

test("rows of an add-on that does not answer keep their places", () => {
  assert.deepEqual(keepUnseenPlaces(["b1", "a1", "b2", "a2"], ["a2", "a1"]), ["b1", "a2", "b2", "a1"]);
  // One nobody arranged yet goes last.
  assert.deepEqual(keepUnseenPlaces(["b1", "a1"], ["new", "a1"]), ["b1", "new", "a1"]);
  assert.deepEqual(keepUnseenPlaces([], ["a1", "a2"]), ["a1", "a2"]);
  assert.deepEqual(keepUnseenPlaces(["b1"], []), ["b1"]);
});

test("moving a row saves the unseen ones too", async (t) => {
  let saved;
  t.mock.method(HomeCatalogStore, "get", () => ({ order: ["b1", "a1", "b2", "a2"], disabled: ["b2"], customTitles: {} }));
  t.mock.method(HomeCatalogStore, "setOrder", (order, options) => (saved = { order, ...options }));
  const screen = Object.assign(Object.create(CatalogOrderScreen), { model: { items: [{ key: "a1" }, { key: "a2" }] }, render: async () => {} });
  await screen.moveItem("a1", 1);
  assert.deepEqual(saved, { order: ["b1", "a2", "b2", "a1"], move: { key: "a1", anchorKey: "a2", after: true } });
});
