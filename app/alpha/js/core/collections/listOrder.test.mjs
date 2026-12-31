import assert from "node:assert/strict";
import test from "node:test";
import { orderTitles, scoreOf } from "./listOrder.js";

const items = [
  { id: "1", name: "Banana 10", releaseInfo: "2001 · ★ 7.2" },
  { id: "2", name: "banana 9", released: "2024-05-01", imdbRating: 6.1 },
  { id: "3", name: "Apple", releaseInfo: "2024-11-02", rating: 8.4 },
  { id: "4", name: "No facts" }
];
const ids = (options) => orderTitles(items, options).map((item) => item.id).join("");

test("titles sort by score, date and name, and unknown ones go last", () => {
  assert.equal(ids({}), "1234");
  assert.equal(ids({ order: "rating" }), "3124");
  assert.equal(ids({ order: "newest" }).slice(-2), "14");
  assert.equal(ids({ order: "title" }), "3214");
  assert.equal(items[0].id, "1", "the list itself is left alone");
});

test("the score is read from the line under the poster when it is only there", () => {
  assert.equal(scoreOf(items[0]), 7.2);
  assert.equal(scoreOf({ releaseInfo: "2020" }), 0);
});

test("hiding watched titles keeps the order", () => {
  assert.equal(ids({ hideWatched: true, isWatched: (item) => item.id === "2" }), "134");
});

test("newest reads a full date out of the line under the poster", () => {
  const list = [{ id: "a", releaseInfo: "2024-01-01" }, { id: "b", releaseInfo: "2024-12-01" }];
  assert.deepEqual(orderTitles(list, { order: "newest" }).map((item) => item.id), ["b", "a"]);
});
