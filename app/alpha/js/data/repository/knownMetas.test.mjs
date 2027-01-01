import assert from "node:assert/strict";
import test from "node:test";
import { knownMeta, rememberMetas } from "./knownMetas.js";

test("a film and a show with the same number are kept apart, and the fuller text stays", () => {
  rememberMetas([
    { id: "tmdb:123", type: "movie", name: "Film", description: "About a film." },
    { id: "tmdb:123", type: "series", name: "Show", poster: "p" }
  ]);
  assert.equal(knownMeta("movie", "tmdb:123").name, "Film");
  assert.equal(knownMeta("tv", "tmdb:123").name, "Show");
  rememberMetas([{ id: "tmdb:123", type: "movie", name: "Film again", poster: "p" }]);
  assert.equal(knownMeta("movie", "tmdb:123").description, "About a film.");
  assert.equal(knownMeta("movie", "tt1"), null);
});
