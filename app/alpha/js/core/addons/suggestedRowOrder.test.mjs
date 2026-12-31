import test from "node:test";
import assert from "node:assert/strict";
import { addMissingRows, collectionRowTitle, sortBySuggestedOrder, suggestedRank } from "./suggestedRowOrder.js";

const names = new Map(Object.entries({
  new: "New & Hot", made: "Made for You", because: "Because you watched Inkheart", films: "AI Recommendations",
  series: "AI Recommendations", moods: "Moods", decades: "Decades", popular: "Popular"
}));

test("a new Home starts in the suggested order, other rows after it", () => {
  assert.deepEqual(addMissingRows([], ["popular", "films", "series", "because", "decades", "moods", "made", "new"], names),
    ["because", "films", "series", "new", "made", "moods", "decades", "popular"]);
});

test("rows that arrive later take their place, unless Home was arranged by hand", () => {
  assert.deepEqual(addMissingRows(["because", "films", "popular"], ["new", "decades"], names),
    ["because", "films", "new", "decades", "popular"]);
  assert.deepEqual(addMissingRows(["moods", "new"], ["made", "popular"], names), ["moods", "new", "made", "popular"]);
  assert.deepEqual(addMissingRows(["popular", "x"], ["y"], names), ["popular", "x", "y"]);
});

test("sorting keeps rows of the same rank and unknown rows in their order", () => {
  assert.deepEqual(sortBySuggestedOrder(["b", "Moods", "a", "New and Hot"], (name) => name), ["New and Hot", "Moods", "b", "a"]);
});

test("the fixed set of themes does not claim to follow the viewer", () => {
  assert.equal(collectionRowTitle({ id: "my-foryou", title: "Made for You" }), "Favourite Themes");
  assert.equal(collectionRowTitle({ id: "my-foryou", title: "Renamed" }), "Renamed");
  assert.equal(collectionRowTitle({ id: "other", title: "Made for You" }), "Made for You");
  assert.equal(suggestedRank("Favourite Themes"), suggestedRank("Made for You"));
});
