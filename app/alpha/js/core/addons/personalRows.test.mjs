import assert from "node:assert/strict";
import test from "node:test";
import { isPersonalRow, withoutPersonalCatalogs, withoutPersonalTiles } from "./personalRows.js";

test("rows made from somebody's own account are recognised", () => {
  for (const name of ["Watchlist", "My Watchlist", "Trakt Watch List", "Recommended Movies", "AI Recommendations", "Picked for you", "Because you watched Monk", "Up Next", "Continue Watching", "My Favourites", "Your Library", "Recently Watched", "Plan to Watch", "Watched", "Favorites Movies"]) {
    assert.equal(isPersonalRow({ name }), true, name);
  }
  for (const id of ["mdblist.watchlist", "trakt.upnext", "tmdb.favorites", "trakt.recommendations.movies", "anilist.PLANNING", "user_watchlist_series", "trakt.calendar"]) {
    assert.equal(isPersonalRow({ id, name: "Row" }), true, id);
  }
});

test("ordinary rows stay", () => {
  for (const name of ["Popular", "Favourite Themes", "Most Watched This Week", "Top Watched", "Trending", "Critics' Favourites", "New Films", "The Watch", "Watchmen", "Drama", "Next Week", "The Criterion Collection", "Films for Everyone", "Top Rated", "History"]) {
    assert.equal(isPersonalRow({ name, id: "tmdb.top" }), false, name);
  }
  for (const id of ["tmdb.trending", "mdblist.1234", "trakt.popular.movies", "tmdb.year", "history-docs", "f-monsters-films"]) {
    assert.equal(isPersonalRow({ id, name: "Row" }), false, id);
  }
});

test("only personal catalogs and tiles are left out, and nothing is changed in place", () => {
  const addon = { id: "a", catalogs: [{ id: "x", name: "Popular" }, { id: "y", name: "Watchlist" }] };
  assert.deepEqual(withoutPersonalCatalogs(addon).catalogs.map(({ id }) => id), ["x"]);
  assert.equal(addon.catalogs.length, 2);
  const mine = { provider: "addon", catalogId: "trakt.watchlist", title: "Mine" };
  const top = { provider: "tmdb", tmdbSourceType: "DISCOVER", title: "Popular films" };
  const collections = [
    { id: "1", folders: [{ id: "a", sources: [mine] }, { id: "b", sources: [mine, top] }, { id: "c", sources: [top] }] },
    { id: "2", folders: [{ id: "d", sources: [mine] }] },
    { id: "3", folders: [] }
  ];
  const kept = withoutPersonalTiles(collections);
  assert.deepEqual(kept.map(({ id, folders }) => [id, folders.map((folder) => `${folder.id}${folder.sources.length}`)]), [["1", ["b1", "c1"]], ["3", []]]);
  assert.equal(collections[0].folders.length, 3);
});
