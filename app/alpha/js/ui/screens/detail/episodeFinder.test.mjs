import assert from "node:assert/strict";
import test from "node:test";
import { findEpisodes } from "./episodeFinder.js";

const episodes = [
  { season: 0, episode: 1, title: "Behind the Scenes" },
  ...Array.from({ length: 12 }, (_, index) => ({ season: 1, episode: index + 1, title: `Day ${index + 1}` })),
  ...Array.from({ length: 12 }, (_, index) => ({ season: 2, episode: index + 1, title: index === 4 ? "The Café Heist" : `Night ${index + 1}`, overview: index === 6 ? "A heist goes wrong" : "" }))
];
const codes = (query, season = 1) => findEpisodes(episodes, query, season).map((entry) => `${entry.season}x${entry.episode}`);

test("nothing typed shows the season on screen", () => {
  assert.equal(codes("", 2).length, 12);
  assert.ok(codes("", 2).every((code) => code.startsWith("2x")));
});

test("season and episode in the usual ways of writing", () => {
  for (const query of ["s2e5", "S02E05", "2x5", "s2 e5", "2:5"]) assert.deepEqual(codes(query), ["2x5"]);
  assert.deepEqual(codes("s9e9"), []);
});

test("a number means the season on screen first, then the others, then the count through the show", () => {
  assert.deepEqual(codes("5", 2).slice(0, 2), ["2x5", "1x5"]);
  assert.deepEqual(codes("ep 17", 1), ["2x5"]);
});

test("words find titles before descriptions, with or without accents", () => {
  assert.deepEqual(codes("heist"), ["2x5", "2x7"]);
  assert.deepEqual(codes("cafe"), ["2x5"]);
  assert.deepEqual(codes("nothing like it"), []);
});
