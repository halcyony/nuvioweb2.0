import { expect, test } from "@playwright/test";
import { installFakeAccount, openSignedInHome } from "./fakeAccount.mjs";

const addon = "https://waiting.example.invalid";
const headers = { "access-control-allow-origin": "*" };
const films = Array.from({ length: 24 }, (_, index) => ({
  id: `tt9600${String(index).padStart(3, "0")}`,
  name: `Fixture Film ${index + 1}`,
  type: "movie"
}));
const manifest = {
  id: "example.waiting", name: "Fixture Add-on", version: "1.0.0",
  resources: ["catalog", "meta"], types: ["movie"],
  catalogs: [{ id: "films", name: "Films", type: "movie", extra: [{ name: "search" }, { name: "skip" }] }]
};
const json = (route, body) => route.fulfill({ headers, json: body });
const refuse = (route, status = 500) => route.fulfill({ headers, status, json: {} });

test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });

test.beforeEach(async ({ context, baseURL }) => {
  await context.route("**/*", route => route.request().url().startsWith(baseURL + "/")
    ? route.fallback()
    : route.abort());
  await installFakeAccount(context, { addons: [addon] });
});

async function openSearch(page) {
  await openSignedInHome(page, { expect });
  await page.getByRole("button", { name: "Search", exact: true }).tap();
  return page.locator("#searchInput");
}

test("Search distinguishes silence, refusal and an empty reply, and shows results as they arrive", async ({ page, context }, testInfo) => {
  let phase = "silent";
  const oldReply = Promise.withResolvers();
  const middleReply = Promise.withResolvers();
  const lastReply = Promise.withResolvers();
  const requests = [];
  await context.route(`${addon}/**`, async route => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname);
    if (path === "/manifest.json") return json(route, {
      ...manifest,
      catalogs: ["films", "middle", "last"].map(id => ({ ...manifest.catalogs[0], id, name: id }))
    });
    const query = path.match(/search=([^/.]+)/)?.[1];
    if (!query) return json(route, { metas: films });
    requests.push(query);
    const isFirstCatalog = path.includes("/films/");
    if (query === "older") {
      if (!isFirstCatalog) return json(route, { metas: [] });
      await oldReply.promise;
      return json(route, { metas: [{ ...films[0], name: "Old Result" }] });
    }
    if (query === "empty") return isFirstCatalog ? json(route, { metas: [] }) : refuse(route);
    if (phase === "silent") return;
    if (phase === "refused") return refuse(route);
    if (query === "test") return json(route, { metas: isFirstCatalog ? [films[0]] : [] });
    if (path.includes("/middle/")) await middleReply.promise;
    if (path.includes("/last/")) await lastReply.promise;
    const name = isFirstCatalog ? "Current Result" : path.includes("/middle/") ? "Later Result" : "Last Result";
    return json(route, { metas: [{ ...films[0], name }] });
  });

  const input = await openSearch(page);
  const search = page.locator("#search");
  const retry = search.getByRole("button", { name: "Try again" });
  await input.fill("test");
  await expect.poll(() => requests.length).toBe(3);
  await expect(search.locator(".search-loading .nuvio-loading-indicator")).toBeVisible({ timeout: 1200 });
  await page.screenshot({ path: testInfo.outputPath("search-loading.png") });
  await expect(search.getByText("The add-ons did not answer")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("search-retry.png") });

  phase = "refused";
  await retry.tap();
  await expect.poll(() => requests.length).toBe(6);
  await expect(retry).toBeVisible();

  await input.focus();
  await page.keyboard.press("ArrowDown");
  await expect(retry).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => requests.length).toBe(9);
  await expect(retry).toBeVisible();

  phase = "working";
  await retry.click();
  await expect.poll(() => requests.length).toBe(12);
  await expect(search.getByText(films[0].name, { exact: true })).toBeVisible();

  await input.focus();
  await input.fill("empty");
  await expect(search.getByText("No Results", { exact: true })).toBeVisible();
  await input.fill("older");
  await expect.poll(() => requests.filter(query => query === "older").length).toBe(3);
  await input.fill("newer");
  await expect(search.getByText("Current Result", { exact: true })).toBeVisible();
  await expect(search.getByText("Later Result", { exact: true })).toHaveCount(0);
  const olderResponses = page.waitForResponse(response => response.url().includes("/films/search=older"));
  oldReply.resolve();
  await olderResponses;
  middleReply.resolve();
  await expect(search.getByText("Later Result", { exact: true })).toBeVisible();
  await expect(search.getByText("Last Result", { exact: true })).toHaveCount(0);
  lastReply.resolve();
  await expect(search.getByText("Last Result", { exact: true })).toBeVisible();
  await expect(search.getByText("Old Result", { exact: true })).toHaveCount(0);
});

test("Cast stops waiting after 20 seconds, retries a refusal and reserves not found for 404", async ({ page, context }, testInfo) => {
  await context.addInitScript(() => localStorage.setItem("tmdbSettings", JSON.stringify({
    enabled: true, apiKey: "fake-tmdb-key", useDetails: false, useArtwork: false
  })));
  await context.route(`${addon}/**`, route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/manifest.json") return json(route, manifest);
    if (path.startsWith("/meta/")) return json(route, {
      meta: { ...films[0], cast: [{ name: "Fixture Actor", id: 97123, photo: "/fixture.jpg" }] }
    });
    return json(route, { metas: films });
  });
  let attempts = 0;
  let missing = false;
  await context.route("**/3/person/97123?**", route => {
    attempts += 1;
    if (attempts === 1) return;
    if (attempts === 2) return refuse(route);
    if (missing) return refuse(route, 404);
    return json(route, { id: 97123, name: "Fixture Actor", biography: "Fixture biography" });
  });

  await openSignedInHome(page, { expect });
  await page.locator(`#home .home-poster-card[data-item-id="${films[0].id}"]`).first().tap();
  const actor = page.locator('#detail [data-cast-id="97123"]').first();
  await expect(actor).toBeVisible();
  await page.clock.install();
  await actor.tap();
  const cast = page.locator("#castDetail");
  const retry = cast.getByRole("button", { name: "Try again" });
  await expect.poll(() => attempts).toBe(1);
  await expect(cast.getByText("Loading person details…")).toBeVisible();
  await page.clock.fastForward(19_000);
  await expect(cast.getByText("Loading person details…")).toBeVisible();
  await page.clock.fastForward(1_000);
  await expect(cast.getByText("This page did not load")).toBeVisible({ timeout: 2000 });
  await page.screenshot({ path: testInfo.outputPath("cast-retry.png") });
  await retry.tap();
  await expect.poll(() => attempts).toBe(2);
  await expect(cast.getByText("This page did not load")).toBeVisible();
  await retry.tap();
  await expect(cast.getByRole("heading", { name: "Fixture Actor" })).toBeVisible();
  missing = true;
  await page.goBack();
  await actor.tap();
  await expect(cast.getByText("Person profile not found.")).toBeVisible();
  await expect(retry).toHaveCount(0);
});

test("See All keeps its cards and retries the same page after the cooldown", async ({ page, context }, testInfo) => {
  const reply = Promise.withResolvers();
  const skips = [];
  await context.route(`${addon}/**`, async route => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname);
    if (path === "/manifest.json") return json(route, manifest);
    const skip = path.match(/skip=(\d+)/)?.[1];
    if (!skip) return json(route, { metas: films });
    skips.push(skip);
    if (skips.length === 1) {
      await reply.promise;
      return refuse(route);
    }
    const index = Number(skip);
    // Search's shelf can show fewer cards than the add-on sent.
    const nextPage = index < films.length ? films.slice(index) : [];
    if (skips.length === 2) nextPage.push({ ...films[0], id: "tt9700001", name: "Recovered Film" });
    return json(route, { metas: nextPage });
  });

  const input = await openSearch(page);
  await input.fill("film");
  await page.locator("#search .search-seeall-card").tap();
  const screen = page.locator("#catalogSeeAll");
  const cards = screen.locator(".seeall-card");
  const bottom = () => screen.evaluate(node => node.scrollTo({ top: node.scrollHeight, behavior: "instant" }));
  await expect(cards.first()).toBeVisible();
  const count = await cards.count();
  await cards.first().evaluate(node => { node.dataset.originalCard = "true"; });
  await page.clock.install();
  await bottom();
  await expect.poll(() => skips.length).toBe(1);
  await expect(screen.locator(".seeall-loading .nuvio-loading-indicator")).toBeVisible({ timeout: 1200 });
  await page.screenshot({ path: testInfo.outputPath("see-all-loading.png") });
  reply.resolve();
  await expect(screen.getByText("Trying again…")).toBeVisible();
  await expect(cards).toHaveCount(count);
  await expect(cards.first()).toHaveAttribute("data-original-card", "true");
  await page.screenshot({ path: testInfo.outputPath("see-all-retry.png") });
  await screen.evaluate(node => node.scrollTo({ top: 0, behavior: "instant" }));
  await bottom();
  await page.clock.fastForward(9_000);
  expect(skips).toHaveLength(1);
  await screen.evaluate(node => node.scrollTo({ top: 0, behavior: "instant" }));
  await page.clock.fastForward(1_000);
  expect(skips).toHaveLength(1);
  await bottom();
  await expect(screen.getByText("Recovered Film", { exact: true })).toBeVisible();
  expect(skips[1]).toBe(skips[0]);
  await expect(cards.first()).toHaveAttribute("data-original-card", "true");
});
