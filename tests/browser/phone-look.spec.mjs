import { test, expect } from "@playwright/test";
import { installFakeAccount, openSignedInHome } from "./fakeAccount.mjs";

// Home on an upright iPhone, and lists from TMDB through the server's key.
const ADDON = "https://rows.example.invalid";
const cors = { "access-control-allow-origin": "*" };
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";
test.use({ viewport: { width: 428, height: 730 }, userAgent: IPHONE, hasTouch: true, isMobile: true, serviceWorkers: "block" });

async function rows(context) {
  await context.addInitScript(() => Object.defineProperty(navigator, "hardwareConcurrency", { get: () => 4 }));
  const film = { id: "tt9000001", type: "movie", name: "Original Fixture", description: "A long story about very little. ".repeat(40) };
  await context.route(`${ADDON}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/manifest.json")
      return route.fulfill({ headers: cors, json: {
        id: "example.rows", version: "1.0.0", name: "Rows", types: ["movie"], idPrefixes: ["tt"],
        resources: ["catalog", "meta"], catalogs: [{ type: "movie", id: "films", name: "Films" }]
      } });
    return route.fulfill({ headers: cors, json: path.startsWith("/catalog/") ? { metas: [film] } : { meta: film } });
  });
}

test("a long hero text stops at three lines and an iPhone keeps its movement", async ({ page, context }) => {
  await installFakeAccount(context, { addons: [ADDON] });
  await rows(context);
  await openSignedInHome(page, { expect });
  const text = page.locator(".home-hero-description");
  await expect(text).toContainText("A long story");
  await expect.poll(() => text.evaluate((node) => node.clientHeight / parseFloat(getComputedStyle(node).lineHeight))).toBeLessThan(3.2);
  await expect(page.locator("html")).not.toHaveClass(/performance-constrained/);
  expect(await page.evaluate(() => document.scrollingElement.scrollWidth <= innerWidth)).toBe(true);
});

test("a tile made of TMDB lists works through the server, without a key on the phone", async ({ page, context }) => {
  const account = await installFakeAccount(context, { addons: [ADDON] });
  await rows(context);
  await context.route("**/nuvio.env.js", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `${await response.text()}\n;globalThis.__NUVIO_ENV__.TMDB_ON_SERVER = "true";` });
  });
  await context.route("**/rest/v1/rpc/sync_pull_collections", (route) =>
    route.fulfill({ json: [{ collections_json: [{ id: "new", title: "New", folders: [{
      id: "films", title: "New Films", tileShape: "LANDSCAPE",
      sources: [{ provider: "tmdb", title: "Popular", tmdbSourceType: "DISCOVER", mediaType: "MOVIE", sortBy: "popularity.desc", filters: {} }]
    }] }] }] }));
  const asked = [];
  await context.route("**/tmdb/3/**", (route) => {
    asked.push(new URL(route.request().url()).pathname);
    return route.fulfill({ json: { page: 1, total_pages: 1, results: [{ id: 5, title: "From The Server", release_date: "2026-01-01", poster_path: null }] } });
  });
  let direct = 0;
  await context.route("https://api.themoviedb.org/**", (route) => { direct += 1; return route.abort(); });
  await openSignedInHome(page, { expect });
  await page.locator(".home-collection-card").first().click();
  await expect(page.locator("#folderDetail")).toContainText("From The Server");
  expect(asked).toContain("/tmdb/3/discover/movie");
  expect(direct).toBe(0);
  expect(account.unexpected).toEqual([]);
});
