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
const pixar = lists.lists.indexOf("f-pixar");
const animation = lists.lists.indexOf("g-animation");
const familyRecommendations = lists.titles.filter(([, , name]) => ["Zootopia", "Moana", "Frozen", "Bluey", "Hilda", "DuckTales"].includes(name));
const now = Date.now();

function install(t, { saved = [], watched = [], progress = [], ids = {}, recommendations = [] }) {
  t.mock.timers.enable({ apis: ["Date"], now });
  const storage = new Map();
  storage.set("personalPicksIds", JSON.stringify(ids));
  globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)), removeItem: (key) => storage.delete(key) };
  t.mock.method(TmdbSettingsStore, "get", () => ({ apiKey: "fixture" }));
  t.mock.method(SavedLibraryStore, "listForProfile", () => saved);
  t.mock.method(watchedItemsRepository, "getAll", async () => watched);
  t.mock.method(watchProgressRepository, "getAll", async () => progress);
  return t.mock.method(globalThis, "fetch", async (url) => {
    const address = String(url);
    if (address.includes("pick-lists.json")) return Response.json(lists);
    const { pathname, searchParams } = new URL(address);
    const [, type, raw] = /\/(movie|tv)\/(\d+)/.exec(pathname) || [];
    const id = Number(raw);
    const movie = type === "movie";
    const results = recommendations.filter(([kind]) => kind === (movie ? 0 : 1))
      .map(([, id, name]) => ({ id, title: name, vote_average: 8, vote_count: 400 }));
    if (pathname.endsWith("/recommendations")) return Response.json({ results });
    const title = lists.titles.find(([kind, knownId]) => kind === (movie ? 0 : 1) && knownId === id);
    const family = title?.[5].includes(pixar) || familyRecommendations.includes(title);
    const genres = [{ name: family ? (movie ? "Family" : "Kids") : "Drama" }];
    return Response.json({
      id, title: title?.[2] || `Title ${id}`, poster_path: "/p.jpg", vote_average: 7, genres,
      ...(searchParams.get("append_to_response") === "recommendations" ? { recommendations: { results } } : {})
    });
  });
}
const row = ([kind, id, name]) => ({ contentId: `tmdb:${id}`, contentType: kind ? "series" : "movie", title: name, updatedAt: now, watchedAt: now });
const shown = () => PersonalPicks.savedRows().flatMap(({ items }) => items);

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

const familyHistory = lists.titles.filter(([, , , , , tags]) => tags.includes(pixar)).slice(0, 7).map(row);
const adultAnimation = lists.titles.filter(([, , name]) => ["INVINCIBLE", "Hazbin Hotel", "Castlevania", "Perfect Blue"].includes(name));

test("a mostly Family history only gets Family or Kids picks", async (t) => {
  const fetch = install(t, { watched: familyHistory, recommendations: [...familyRecommendations, ...adultAnimation] });
  assert.equal(await PersonalPicks.refresh(), true);
  assert.ok(shown().length >= 3);
  const cards = shown();
  assert.ok(cards.every(({ genres }) => genres.includes("Family") || genres.includes("Kids")));
  adultAnimation.forEach(([, , name]) => assert.ok(!cards.some((item) => item.name === name)));
  assert.equal(fetch.mock.calls.filter(({ arguments: [url] }) => /\/movie\/\d+(?:\/recommendations\?|\?append_to_response=recommendations)/.test(url)).length, 7);
});

test("adult animation is still picked for a mixed history", async (t) => {
  const otherSeries = lists.titles.filter((title) => title[0] && title[5].includes(animation) && !adultAnimation.includes(title));
  install(t, {
    watched: [...familyHistory.slice(0, 2), ...titles.slice(0, 4).map(row), ...otherSeries.slice(-2).map(row)],
    recommendations: adultAnimation
  });
  assert.equal(await PersonalPicks.refresh(), true);
  adultAnimation.forEach(([, , name]) => assert.ok(shown().some((item) => item.name === name), name));
});

test("160 newer starts leave the rows from finished films intact", async (t) => {
  const watched = titles.slice(0, 4).map((title) => ({ ...row(title), watchedAt: Date.now() - 60000 }));
  const progress = [];
  const fetch = install(t, { watched, progress });
  assert.equal(await PersonalPicks.refresh(), true);
  const before = PersonalPicks.savedRows();
  assert.ok(before.length > 0);
  const requests = () => fetch.mock.calls.filter(({ arguments: [url] }) => !url.includes("pick-lists.json")).length;
  const requestsBefore = requests();
  progress.push(...Array.from({ length: 160 }, (_, index) => ({
    contentId: `tt999${index}`, contentType: "movie", positionMs: 5, durationMs: 100, updatedAt: Date.now()
  })));
  assert.equal(await PersonalPicks.refresh(), true);
  assert.deepEqual(PersonalPicks.savedRows(), before);
  assert.equal(requests() - requestsBefore, requestsBefore);
  const [direct, named] = shown();
  progress.push(
    { ...progress[0], contentId: direct.id },
    { ...progress[0], contentId: "tt9999999", title: named.name }
  );
  assert.equal(await PersonalPicks.refresh(), true);
  assert.ok(shown().length > 0);
  assert.ok(shown().every(({ id }) => id !== direct.id && id !== named.id));
});

test("known IDs and names beyond the lookup limit still suppress watched films", async (t) => {
  const watched = [
    ...titles.slice(0, 4).map(row),
    ...Array.from({ length: 146 }, (_, index) => ({ ...row([0, 900000 + index]), watchedAt: Date.now() - 60000 }))
  ];
  const ids = {};
  const fetch = install(t, { watched, ids });
  assert.equal(await PersonalPicks.refresh(), true);
  const [direct, cached, named] = shown();
  assert.ok(direct && cached && named);
  const cachedId = Number(cached.id.split(":")[1]);
  localStorage.setItem("personalPicksIds", JSON.stringify({ "movie:tt9990000": cachedId }));
  watched.push(
    { ...row([0, 0]), contentId: direct.id.replace("tmdb:", "tmdb:movie:"), watchedAt: 1 },
    { ...row([0, 0, "A translated title"]), contentId: "tt9990000", watchedAt: 1 },
    { ...row([0, 0, named.name]), contentId: "tt9990001", watchedAt: 1 }
  );
  assert.equal(await PersonalPicks.refresh(), true);
  assert.ok(shown().length > 0);
  for (const { id } of [direct, cached, named]) assert.ok(shown().every((item) => item.id !== id));
  assert.ok(fetch.mock.calls.every(({ arguments: [url] }) => !url.includes("/find/")));
});

test("the daily row needs a finished film or 0.6 points for a series", async (t) => {
  const elspeth = { ...row([1, 226285, "Elsbeth"]), season: 1 };
  const watched = [{ ...elspeth, episode: 1 }];
  install(t, { watched, saved: titles.slice(0, 8).map(row) });
  assert.equal(await PersonalPicks.refresh(), true);
  assert.ok(shown().length > 0);
  assert.ok(!PersonalPicks.savedRows().some(({ id }) => id === "because"));
  watched.push({ ...elspeth, episode: 2 }, { ...elspeth, episode: 3 });
  localStorage.removeItem("personalPicks");
  assert.equal(await PersonalPicks.refresh(), true);
  assert.equal(PersonalPicks.savedRows().find(({ id }) => id === "because")?.about, "Elsbeth");
});
