import { test, expect } from "@playwright/test";
import { installFakeAccount, openSignedInHome } from "./fakeAccount.mjs";

// Home on an upright iPhone, and lists from TMDB through the server's key.
const ADDON = "https://rows.example.invalid";
const cors = { "access-control-allow-origin": "*" };
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";
test.use({ viewport: { width: 428, height: 730 }, userAgent: IPHONE, hasTouch: true, isMobile: true, serviceWorkers: "block" });

async function rows(context, catalogs = []) {
  await context.addInitScript(() => Object.defineProperty(navigator, "hardwareConcurrency", { get: () => 4 }));
  const film = { id: "tt9000001", type: "movie", name: "Original Fixture", description: "A long story about very little. ".repeat(40) };
  await context.route(`${ADDON}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/manifest.json")
      return route.fulfill({ headers: cors, json: {
        id: "example.rows", version: "1.0.0", name: "Rows", types: ["movie"], idPrefixes: ["tt"],
        resources: ["catalog", "meta"], catalogs: [{ type: "movie", id: "films", name: "Films" }, ...catalogs]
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

test("Home starts in the suggested order, and one arranged by hand gets it from a button", async ({ page, context }) => {
  const account = await installFakeAccount(context, { addons: [ADDON] });
  await rows(context, [{ type: "movie", id: "because", name: "Because you watched Inkheart" }]);
  const tile = (id, title) => ({ id, title, folders: [{
    id: `${id}-1`, title: `${title} tile`, tileShape: "LANDSCAPE",
    sources: [{ provider: "addon", addonId: "example.rows", addonBaseUrl: ADDON, type: "movie", catalogId: "films" }]
  }] });
  const kept = { home: null };
  await context.route("**/rest/v1/rpc/sync_pull_collections", (route) =>
    route.fulfill({ json: [{ collections_json: [tile("d", "Directors"), tile("g", "Genres"), tile("n", "New & Hot"), tile("m", "Made for You")] }] }));
  await context.route("**/rest/v1/rpc/sync_pull_home_catalog_settings", (route) => route.fulfill({ json: kept.home ? [{ settings_json: kept.home }] : [] }));
  await context.route("**/rest/v1/rpc/sync_push_home_catalog_settings", (route) => {
    kept.home = route.request().postDataJSON().p_settings_json;
    return route.fulfill({ json: null });
  });
  await openSignedInHome(page, { expect });
  const titles = page.locator("#home .home-row-title");
  await expect(titles).toHaveText(["Because you watched Inkheart", /^New & Hot/, /^Made for You/, /^Genres/, /^Directors/, /^Films/]);
  expect(account.unexpected).toEqual([]);
  // Recommendations are drawn as tiles, the same size as the collection's.
  const width = (selector) => page.locator(selector).first().evaluate((node) => Math.round(node.getBoundingClientRect().width));
  expect(await width(".is-drawn-as-tile")).toBe(await width(".home-collection-card"));
  await expect(page.locator(".is-drawn-as-tile .home-poster-landscape-title").first()).toBeVisible();

  const collection = (order, collection_id) => ({ addon_id: "", type: "", catalog_id: "", enabled: true, order, custom_title: "", is_collection: true, collection_id });
  const catalog = (order, catalog_id) => ({ ...collection(order, ""), is_collection: false, addon_id: "example.rows", type: "movie", catalog_id });
  kept.home = { items: [
    collection(0, "g"), collection(1, "n"), collection(2, "d"), collection(3, "m"), catalog(4, "because"), catalog(5, "films")
  ] };
  await page.evaluate(() => Object.keys(localStorage).filter((key) => /homeCatalog/i.test(key)).forEach((key) => localStorage.removeItem(key)));
  await openSignedInHome(page, { expect });
  await expect(titles.first()).toHaveText(/^Genres/);
  await page.locator(".desktop-navigation").getByText("Settings", { exact: true }).first().click();
  await page.locator("#settings").getByText("Layout", { exact: true }).first().click();
  await page.getByText("Home rows", { exact: true }).first().click();
  await page.getByRole("button", { name: "Use the suggested order" }).click();
  await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
  const saved = () => (kept.home?.items || []).filter((item) => item.is_collection).sort((a, b) => a.order - b.order).map((item) => item.collection_id).join("");
  await expect.poll(saved).toBe("nmgd");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(saved).toBe("gndm");
});

test("a missing add-on is named after a second try, and Close is remembered", async ({ page, context }) => {
  await installFakeAccount(context, { addons: [ADDON, "https://down.example.invalid", "https://apps.example.invalid"] });
  await rows(context);
  let tries = 0;
  await context.route("https://down.example.invalid/**", (route) => { tries += 1; return route.abort(); });
  // Answers, but without leave for a web page to read it.
  await context.route("https://apps.example.invalid/**", (route) => route.fulfill({ json: { id: "x" } }));
  await openSignedInHome(page, { expect });
  await expect(page.locator(".home-hero-description")).toContainText("A long story");
  await expect(page.locator(".home-notice")).toHaveCount(0);
  await expect(page.locator(".home-notice")).toContainText("No answer from down.example.invalid", { timeout: 15000 });
  await expect(page.locator(".home-notice")).not.toContainText("apps.example.invalid");
  expect(tries).toBeGreaterThan(1);
  await page.getByRole("button", { name: "Close" }).click();
  await expect(page.locator(".home-notice")).toHaveCount(0);
  await page.reload();
  await openSignedInHome(page, { expect });
  await page.waitForTimeout(7000);
  await expect(page.locator(".home-notice")).toHaveCount(0);
});

test("a missing subtitle add-on gets one line, which a swipe removes until it has answered again", async ({ page, context }) => {
  // Three visits that each wait for the second try.
  test.setTimeout(90000);
  await installFakeAccount(context, { addons: [ADDON, "https://opensubtitles-v3.strem.io"] });
  await rows(context);
  let up = false;
  await context.route("https://opensubtitles-v3.strem.io/**", (route) =>
    up
      ? route.fulfill({ headers: cors, json: { id: "subs", version: "1.0.0", name: "Subs", types: ["movie"], resources: ["subtitles"], catalogs: [] } })
      : route.abort());
  const line = page.locator(".home-line");
  await openSignedInHome(page, { expect });
  await expect(line).toContainText("isn't answering", { timeout: 15000 });
  await expect(page.locator(".home-notice")).toHaveCount(0);
  const box = await line.boundingBox();
  await page.mouse.move(box.x + 60, box.y + 15);
  await page.mouse.down();
  await page.mouse.move(box.x + 220, box.y + 15, { steps: 5 });
  await page.mouse.up();
  await expect(line).toHaveCount(0);
  const reload = async () => { await page.reload(); await openSignedInHome(page, { expect }); await page.waitForTimeout(7000); };
  await reload();
  await expect(line).toHaveCount(0);
  up = true;
  await reload();
  await expect(line).toHaveCount(0);
  up = false;
  await reload();
  await expect(line).toHaveCount(1);
  await line.getByRole("button").click();
  await expect(line).toHaveCount(0);
});
