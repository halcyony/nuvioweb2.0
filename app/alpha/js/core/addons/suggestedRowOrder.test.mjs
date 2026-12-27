import test from "node:test";
import assert from "node:assert/strict";
import { addMissingRows, sortBySuggestedOrder } from "./suggestedRowOrder.js";

const names = new Map(Object.entries({
  new: "New & Hot", made: "Made for You", because: "Because you watched Inkheart", films: "AI Recommendations",
  series: "AI Recommendations", moods: "Moods", decades: "Decades", popular: "Popular"
}));

test("a new Home starts in the suggested order, other rows after it", () => {
  assert.deepEqual(addMissingRows([], ["popular", "films", "series", "because", "decades", "moods", "made", "new"], names),
    ["new", "made", "because", "films", "series", "moods", "decades", "popular"]);
});

test("rows that arrive later take their place, unless Home was arranged by hand", () => {
  assert.deepEqual(addMissingRows(["because", "films", "popular"], ["new", "decades"], names),
    ["new", "because", "films", "decades", "popular"]);
  assert.deepEqual(addMissingRows(["moods", "new"], ["made", "popular"], names), ["moods", "new", "made", "popular"]);
  assert.deepEqual(addMissingRows(["popular", "x"], ["y"], names), ["popular", "x", "y"]);
});

test("sorting keeps rows of the same rank and unknown rows in their order", () => {
  assert.deepEqual(sortBySuggestedOrder(["b", "Moods", "a", "New and Hot"], (name) => name), ["New and Hot", "Moods", "b", "a"]);
});
