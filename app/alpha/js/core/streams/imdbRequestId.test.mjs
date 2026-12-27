import assert from "node:assert/strict";
import test from "node:test";
import { imdbRequestIdFor, parseTmdbRequestId } from "./imdbRequestId.js";

test("a TMDB film or episode is asked for by its IMDb id", async () => {
  assert.deepEqual(parseTmdbRequestId("tmdb:671:1:2"), { tmdbId: "671", suffix: ":1:2" });
  assert.equal(parseTmdbRequestId("tt0241527"), null);
  assert.equal(parseTmdbRequestId("kitsu:12:1"), null);
  assert.equal(await imdbRequestIdFor("movie", "tmdb:671", { imdbId: "tt0241527" }), "tt0241527");
  const asked = [];
  const lookups = [
    async () => { throw new Error("no key"); },
    async (id) => { asked.push(id); return "tt0944947"; }
  ];
  assert.equal(await imdbRequestIdFor("series", "tmdb:1399:2:7", { lookups }), "tt0944947:2:7");
  // Known from now on, so the next episode asks nobody.
  assert.equal(await imdbRequestIdFor("series", "tmdb:1399:2:8", { lookups }), "tt0944947:2:8");
  assert.deepEqual(asked, ["1399"]);
});

test("an unknown id and a slow lookup leave the request as it was", async () => {
  assert.equal(await imdbRequestIdFor("movie", "tmdb:5", { lookups: [async () => ""] }), "");
  assert.equal(await imdbRequestIdFor("movie", "tmdb:6", { lookups: [() => new Promise(() => {})], timeoutMs: 20 }), "");
  assert.equal(await imdbRequestIdFor("movie", "tt1", { lookups: [async () => "tt2"] }), "");
});
