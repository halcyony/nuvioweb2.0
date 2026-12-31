import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import "../../ui/navigation/router.js";
import { SavedLibraryStore } from "../../data/local/savedLibraryStore.js";
import { watchedItemsRepository } from "../../data/repository/watchedItemsRepository.js";
import { watchProgressRepository } from "../../data/repository/watchProgressRepository.js";
import { TmdbSettingsStore } from "../../data/local/tmdbSettingsStore.js";
import { PersonalPicks } from "./personalPicksService.js";

const lists = JSON.parse(await readFile(new URL("../../../assets/data/pick-lists.json", import.meta.url), "utf8"));
const pirates = lists.lists.indexOf("f-pirates");
const titles = lists.titles.filter(([kind, , , , , tags]) => kind === 0 && tags.includes(pirates));

function install(t, { saved = [], watched = [] }) {
  const storage = new Map();
  globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)), removeItem: (key) => storage.delete(key) };
  t.mock.method(TmdbSettingsStore, "get", () => ({ apiKey: "fixture" }));
  t.mock.method(SavedLibraryStore, "listForProfile", () => saved);
  t.mock.method(watchedItemsRepository, "getAll", async () => watched);
  t.mock.method(watchProgressRepository, "getAll", async () => []);
  t.mock.method(globalThis, "fetch", async (url) => {
    const address = String(url);
    if (address.includes("pick-lists.json")) return Response.json(lists);
    if (address.includes("/recommendations")) return Response.json({ results: [] });
    const id = Number(/\/(?:movie|tv)\/(\d+)\?/.exec(address)?.[1]);
    return Response.json({ id, title: `Title ${id}`, poster_path: "/p.jpg", vote_average: 7 });
  });
}
const row = ([, id, name]) => ({ contentId: `tmdb:${id}`, contentType: "movie", title: name, updatedAt: Date.now(), watchedAt: Date.now() });

test("saved titles alone are enough for rows, and never claim to have been watched", async (t) => {
  install(t, { saved: titles.slice(0, 8).map(row) });
  assert.equal(await PersonalPicks.refresh(), true);
  const rows = PersonalPicks.savedRows();
  assert.ok(rows.some(({ id }) => id === "movie"));
  assert.ok(!rows.some(({ id }) => id === "because"));
  const shown = new Set(rows.flatMap(({ items }) => items.map(({ id }) => id)));
  titles.slice(0, 8).forEach(([, id]) => assert.ok(!shown.has(`tmdb:${id}`)));
});

test("what somebody watched gets a row of its own, a saved title does not", async (t) => {
  install(t, { watched: titles.slice(0, 4).map(row), saved: titles.slice(4, 8).map(row) });
  assert.equal(await PersonalPicks.refresh(), true);
  const because = PersonalPicks.savedRows().find(({ id }) => id === "because");
  assert.ok(titles.slice(0, 4).some(([, , name]) => name === because.about));
});
