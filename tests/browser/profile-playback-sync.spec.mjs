import { setTimeout } from "node:timers/promises";
import { expect, test } from "@playwright/test";
import { enterPastStartup, installFakeAccount } from "./fakeAccount.mjs";

const origin = "http://127.0.0.1:4371";
const addon = `${origin}/sync-fixture`;
const film = { id: "sync-film", type: "movie", name: "Sync film" };
const mark = { id: "sync-mark", type: "movie", name: "Watch mark fixture" };
const remove = { id: "sync-remove", type: "movie", name: "Continue Watching fixture" };
const media = new URL("../fixtures/media/identity-progress/original-progress-vp8-opus.webm", import.meta.url);

test("playback and watch actions sync to the selected profile and the stopping point stays put", async ({ page, context }) => {
  test.setTimeout(60_000);
  page.setDefaultTimeout(8_000);
  await context.route("**/*", (route) => new URL(route.request().url()).origin === origin
    ? route.continue()
    : route.abort("blockedbyclient"));
  const resources = {
    "manifest.json": {
      id: "fixture.playback-sync", name: "Playback sync fixture", version: "1.0.0",
      resources: ["catalog", "meta", "stream"], types: ["movie"],
      catalogs: [{ id: "sync", name: "Sync fixtures", type: "movie" }]
    },
    "catalog/movie/sync.json": { metas: [film, mark, remove] },
    ...Object.fromEntries([film, mark, remove].map((meta) => [`meta/movie/${meta.id}.json`, { meta }])),
    [`stream/movie/${film.id}.json`]: {
      streams: [{ name: "Local sync film", url: `${addon}/film.webm`, behaviorHints: { notWebReady: false } }]
    }
  };
  await context.route(`${addon}/**`, (route) => {
    const path = new URL(route.request().url()).pathname.slice("/sync-fixture/".length);
    if (path === "film.webm") return route.fulfill({ path: decodeURIComponent(media.pathname), contentType: "video/webm" });
    return resources[path] ? route.fulfill({ json: resources[path] }) : route.fulfill({ status: 404 });
  });

  const { store, setProfiles } = await installFakeAccount(context, { addons: [addon] });
  setProfiles([{ profile_index: 1, name: "Main", is_primary: true }, { profile_index: 2, name: "Second" }]);
  store.set("addons:2", store.get("addons:1").map((row) => ({ ...row, profile_id: 2 })));
  const stamp = Date.now();
  const existingProgress = {
    content_id: remove.id, content_type: "movie", progress_key: remove.id, video_id: remove.id,
    season: null, episode: null, position: 48_000, duration: 120_000, last_watched: stamp
  };
  const existingWatched = { content_id: "sync-already-watched", content_type: "movie", title: "Already watched", season: null, episode: null, watched_at: stamp };
  for (const id of [1, 2]) {
    store.set(`progress:${id}`, [{ ...existingProgress }]);
    store.set(`watched:${id}`, [{ ...existingWatched }]);
  }
  const rows = (kind, id = 2) => store.get(`${kind}:${id}`) ?? [];
  const contents = (kind, id) => rows(kind, id).map((row) => row.content_id).sort();
  const card = (meta) => page.locator(`#home .home-poster-card[data-item-id="${meta.id}"]`).first();
  const removedCard = page.locator(`#home .home-continue-card[data-item-id="${remove.id}"]`);

  await page.goto("/");
  await enterPastStartup(page, { expect, profileId: "2" });
  await expect(removedCard).toBeVisible();
  await card(film).click();
  await page.locator('button[data-action="playDefault"]').click();
  await page.locator('[data-action="playStream"]').filter({ hasText: "Local sync film" }).click();
  const video = page.locator("video");
  await expect.poll(() => video.evaluate((element) => element.currentTime)).toBeGreaterThan(0);
  // Let Chromium decode and play the fixture while reaching 30 seconds before
  // the player's five-second periodic save under ordinary load.
  await video.evaluate((element) => { element.playbackRate = 16; });
  await expect.poll(() => video.evaluate((element) => element.currentTime), {
    intervals: [25, 50, 100]
  }).toBeGreaterThanOrEqual(30);
  await page.locator("[data-player-desktop-back]").click();
  await expect(async () => {
    expect(contents("progress")).toEqual([film.id, remove.id].sort());
    expect(rows("progress").find((row) => row.content_id === film.id).position).toBeGreaterThanOrEqual(30_000);
  }).toPass({ timeout: 5_000 });

  await page.locator("[data-stream-desktop-back]").click();
  await page.locator("[data-detail-back]").click();
  await card(mark).click();
  const watchedButton = page.locator('button[data-action="toggleWatched"]');
  await watchedButton.click();
  await expect.poll(() => contents("watched"), { timeout: 5_000 }).toEqual([existingWatched.content_id, mark.id].sort());
  await expect(watchedButton).toHaveClass(/is-selected/);
  await watchedButton.click();
  await expect.poll(() => rows("watched"), { timeout: 5_000 }).toEqual([existingWatched]);

  await page.locator("[data-detail-back]").click();
  await removedCard.click({ button: "right" });
  await page.getByText("Remove", { exact: true }).click();
  await expect(async () => {
    expect(contents("progress")).toEqual([film.id]);
    expect(rows("watched")).toEqual([existingWatched]);
    expect(rows("progress", 1)).toEqual([existingProgress]);
    expect(rows("watched", 1)).toEqual([existingWatched]);
    expect([...store.keys()].filter((key) => /^(watched|progress|library):/.test(key)).sort()).toEqual([
      "progress:1", "progress:2", "watched:1", "watched:2"
    ]);
  }).toPass({ timeout: 5_000 });
  await expect(removedCard).toBeHidden();

  const stoppingPoint = structuredClone(rows("progress")[0]);
  // This is an observation window for a late write, not a wait for convergence.
  await setTimeout(15_000);
  expect(rows("progress")).toEqual([stoppingPoint]);
});
