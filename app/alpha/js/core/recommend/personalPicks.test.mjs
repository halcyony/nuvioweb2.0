import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inferTags, pickFor, readPickLists, seedsFromHistory } from "./personalPicks.js";

const library = readPickLists(JSON.parse(readFileSync(new URL("../../../assets/data/pick-lists.json", import.meta.url), "utf8")));
const seed = (key, weight = 1) => ({ title: library.byKey.get(key), weight });
const ELSBETH = "series:226285", HIGH_POTENTIAL = "series:226637", HOUSE = "series:1408", THRONES = "series:1399", ONE_PIECE = "series:37854";
const pick = (seeds, type = "series", more = {}) =>
  pickFor({ seeds, type, library, seen: new Set(seeds.map((entry) => entry.title.key)), limit: 12, ...more });

test("three detective shows leave room for the dragons and the pirates", () => {
  const picks = pick([ELSBETH, HIGH_POTENTIAL, HOUSE, THRONES, ONE_PIECE].map((key) => seed(key)));
  assert.equal(picks.length, 12);
  const groups = new Map();
  picks.forEach(({ group }) => groups.set(group.join(), (groups.get(group.join()) || 0) + 1));
  assert.equal(groups.size, 3);
  assert.ok(Math.max(...groups.values()) <= 6);
  assert.ok(picks.some(({ title }) => title.name === "Monk"));
});

test("nothing seen comes back and a franchise gives two titles at most", () => {
  const films = pick([seed(ONE_PIECE), seed(THRONES)], "movie", { limit: 40 }).map(({ title }) => title);
  assert.ok(films.filter((title) => title.tags.includes("f-potter")).length <= 2);
  assert.ok(films.filter((title) => title.name.startsWith("Pirates of the Caribbean")).length <= 2);
  const seen = new Set([ELSBETH, "series:1695"]);
  assert.ok(!pick([seed(ELSBETH)], "series", { seen }).some(({ title }) => seen.has(title.key)));
});

test("a disliked title pushes down what resembles it", () => {
  const place = (seeds) => pick(seeds, "series", { limit: 60 }).findIndex(({ title }) => title.key === "series:1695");
  const before = place([seed(ELSBETH)]);
  const after = place([seed(ELSBETH), seed("series:1447", -1)]);
  assert.ok(before >= 0);
  assert.ok(after < 0 || after > before);
});

test("a title in no list takes the lists of what TMDB finds alike", () => {
  const alike = [ELSBETH, HIGH_POTENTIAL, "series:1695"].map((key) => ({ key }));
  assert.ok(inferTags(alike, library).includes("detectives"));
  assert.deepEqual(inferTags(alike.slice(0, 1), library), []);
});

test("history: finished counts, leaving early does not count against, saved counts a little and is not suggested", () => {
  const now = Date.UTC(2026, 11, 27), old = now - 90 * 86400000;
  const { entries, seenNames } = seedsFromHistory({
    watched: [
      { contentId: "tt1", contentType: "movie", title: "Seen", watchedAt: now },
      ...[1, 2, 3, 4, 5].map((episode) => ({ contentId: "tt2", contentType: "series", title: "Whole", season: 1, episode, watchedAt: now }))
    ],
    progress: [
      { contentId: "tt3", contentType: "movie", positionMs: 5, durationMs: 100, updatedAt: old },
      { contentId: "tt4", contentType: "movie", positionMs: 5, durationMs: 100, updatedAt: now }
    ],
    saved: [{ contentId: "tt5", contentType: "series", title: "Later" }]
  }, now);
  const weight = Object.fromEntries(entries.map((entry) => [entry.id, entry.weight]));
  assert.deepEqual(weight, { tt1: 1, tt2: 1, tt3: 0, tt4: 0, tt5: 0.4 });
  assert.ok(seenNames.has("series:later"));
  assert.deepEqual(entries.filter((entry) => entry.saved).map((entry) => entry.id), ["tt5"]);
});
