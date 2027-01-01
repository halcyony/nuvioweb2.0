import { test, expect } from "@playwright/test";
import { installFakeAccount, enterPastStartup } from "./fakeAccount.mjs";

const ADDON = "https://tile-page.example.invalid";
const PAGE = 20;
const TOTAL = 50;
// Score rises and year falls with the number, so each order has a clear first.
const films = Array.from({ length: TOTAL }, (_, index) => ({
  id: `tt800${String(index).padStart(4, "0")}`,
  type: "movie",
  name: `Film ${String.fromCharCode(90 - (index % 26))}${index}`,
  poster: "/assets/fit-poster.svg",
  releaseInfo: `${2020 - index} · ★ ${(4 + index / 10).toFixed(1)}`
}));

async function openTile(context, page, baseURL, pageSize = PAGE) {
  const asked = [];
  await context.route("**/*", (route) => route.request().url().startsWith(`${baseURL}/`) ? route.continue() : route.abort("blockedbyclient"));
  const account = await installFakeAccount(context, { addons: [ADDON] });
  account.store.set("watched:1", []);
  await context.route("**/fit-poster.svg", (route) => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 150"><rect width="100" height="150" fill="#345573"/></svg>' }));
  await context.route(`${ADDON}/**`, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    let json;
    if (pathname === "/manifest.json") json = { id: "example.tilepage", version: "1.0.0", name: "Fixture", types: ["movie", "series"], resources: ["catalog", "meta"], catalogs: [{ type: "series", id: "shows", name: "Series" }, { type: "movie", id: "films", name: "Films", extra: [{ name: "skip" }, { name: "search" }] }] };
    else if (pathname.startsWith("/meta/")) json = { meta: { ...films.find((film) => pathname.includes(film.id)), description: "A synthetic story." } };
    else if (pathname.includes("/series/")) json = { metas: [{ id: "tt8100000", type: "series", name: "A Series", poster: "/assets/fit-poster.svg" }] };
    else {
      const search = /search=([^&.]+)/.exec(decodeURIComponent(pathname))?.[1];
      const matching = search ? films.filter((film) => film.name.startsWith(search)) : films;
      const skip = Number(/skip=(\d+)/.exec(decodeURIComponent(pathname))?.[1] || 0);
      asked.push(skip);
      json = { metas: matching.slice(skip, skip + pageSize) };
    }
    return route.fulfill({ headers: { "access-control-allow-origin": "*" }, json });
  });
  await context.route("**/rest/v1/rpc/sync_pull_collections", (route) => route.fulfill({ json: [{ collections_json: [{ id: "c", title: "Tiles", showAllTab: false, folders: [{ id: "films", title: "Tile", tileShape: "LANDSCAPE", sources: [{ provider: "addon", addonId: "example.tilepage", addonBaseUrl: ADDON, type: "movie", catalogId: "films", title: "Films" }, { provider: "addon", addonId: "example.tilepage", addonBaseUrl: ADDON, type: "series", catalogId: "shows", title: "Series" }] }] }] }] }));
  await page.goto("/");
  await enterPastStartup(page, { expect });
  return asked;
}

const cards = (page) => page.locator("#folderDetail .seeall-grid .seeall-card");
const names = (page) => page.locator("#folderDetail .seeall-grid .seeall-card-title").allTextContents();

test.describe("on a phone", () => {
  test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true });

  test("a tile page keeps loading as it is scrolled, then orders everything", async ({ context, page, baseURL }) => {
    const asked = await openTile(context, page, baseURL);
    asked.length = 0;
    await page.locator('.home-collection-card').first().tap();
    await expect(cards(page).first()).toBeVisible();
    await cards(page).first().evaluate((node) => { node.dataset.sameNode = "yes"; });
    await expect(async () => {
      await page.locator("#folderDetail").evaluate((screen) => {
        for (const node of [screen, screen.querySelector(".seeall-shell")]) node.scrollTop = node.scrollHeight;
      });
      await expect(cards(page)).toHaveCount(TOTAL, { timeout: 400 });
    }).toPass({ timeout: 10000 });
    // Every page, none skipped. Home may already have fetched the first one.
    expect([...new Set(asked)].filter((skip) => skip > 0 && skip < TOTAL)).toEqual([20, 40]);
    expect(await names(page)).toEqual(films.map((film) => film.name));
    await expect(page.locator('[data-same-node="yes"]')).toHaveCount(1);

    await page.getByRole("button", { name: "Top rated" }).tap();
    await expect.poll(async () => (await names(page))[0]).toBe(films.at(-1).name);
    await expect(page.getByRole("button", { name: "Top rated" })).toHaveAttribute("aria-pressed", "true");
    expect(await page.locator("#folderDetail").evaluate((node) => node.scrollWidth)).toBeLessThanOrEqual(393);

    // Opening a title and coming back keeps the order.
    await cards(page).nth(1).tap();
    await expect(page.locator("#detail")).toBeVisible();
    // Visible comes a moment before the page counts as opened.
    await expect.poll(() => page.evaluate(() => window.__NUVIO_CURRENT_ROUTE__ === "detail" && history.state?.route === "detail")).toBe(true);
    await page.goBack();
    await expect(page.locator("#folderDetail")).toBeVisible();
    await expect.poll(async () => (await names(page))[0]).toBe(films.at(-1).name);
  });

  test("ordering from the top knows more than the first page", async ({ context, page, baseURL }) => {
    await openTile(context, page, baseURL);
    await page.locator('.home-collection-card').first().tap();
    await page.getByRole("button", { name: "Top rated" }).tap();
    await expect.poll(async () => (await names(page))[0]).toBe(films.at(-1).name);
    await expect(cards(page)).toHaveCount(TOTAL);
  });

  test("the page is named after the picture, and Series is one tap away", async ({ context, page, baseURL }) => {
    await openTile(context, page, baseURL);
    await page.locator(".home-collection-card").first().tap();
    await expect(page.locator("#folderDetail h1")).toHaveText("Tile");
    if (process.env.SHOT) { await page.waitForTimeout(500); await page.screenshot({ path: "/tmp/tile-phone.png" }); }
    await page.locator("#folderDetail .folder-detail-tab", { hasText: "Series" }).tap();
    await expect(cards(page)).toHaveCount(1);
    await expect(cards(page)).toContainText("A Series");
    if (process.env.SHOT) { await page.setViewportSize({ width: 1366, height: 768 }); await page.locator("#folderDetail .folder-detail-tab").first().click(); await page.waitForTimeout(500); await page.screenshot({ path: "/tmp/tile-pc.png" }); }
  });

  const scrollUntil = async (page, screen, grid, count) => expect(async () => {
    await page.locator(screen).evaluate((node) => { node.scrollTop = node.scrollHeight; });
    await expect(page.locator(`${screen} ${grid}`)).toHaveCount(count, { timeout: 400 });
  }).toPass({ timeout: 10000 });

  test("See all of a search reaches the last match", async ({ context, page, baseURL }) => {
    await openTile(context, page, baseURL);
    await page.getByRole("button", { name: "Search", exact: true }).tap();
    await page.locator(".search-input-field").fill("Film");
    await page.locator(".search-seeall-card").first().evaluate((node) => node.click());
    await expect(page.locator("#catalogSeeAll .seeall-card").first()).toBeVisible();
    await scrollUntil(page, "#catalogSeeAll", ".seeall-card", TOTAL);
  });

  test("See all of a search asks for more of that search", async ({ context, page, baseURL }) => {
    // Twelve a page, and "Film" matches everything while "Film Z" matches two.
    await openTile(context, page, baseURL, 12);
    await page.getByRole("button", { name: "Search", exact: true }).tap();
    await page.locator(".search-input-field").fill("Film Z");
    await page.locator(".search-seeall-card").first().evaluate((node) => node.click());
    await expect(page.locator("#catalogSeeAll .seeall-card")).toHaveCount(2);
    await page.locator("#catalogSeeAll").evaluate((node) => { node.scrollTop = node.scrollHeight; });
    await page.waitForTimeout(600);
    await expect(page.locator("#catalogSeeAll .seeall-card")).toHaveCount(2);
  });

  test("Discover reaches the last title", async ({ context, page, baseURL }) => {
    await openTile(context, page, baseURL);
    await page.getByRole("button", { name: "Search", exact: true }).tap();
    await expect(async () => {
      if (!(await page.locator("#discover .discover-main").isVisible())) await page.locator(".search-discover-btn").click({ timeout: 1000 });
      await expect(page.locator("#discover .seeall-card").first()).toBeVisible({ timeout: 1500 });
    }).toPass({ timeout: 8000 });
    await scrollUntil(page, "#discover", ".seeall-card", TOTAL);
  });

  test("a list that starts short gains its order buttons", async ({ context, page, baseURL }) => {
    await openTile(context, page, baseURL, 8);
    await page.locator('.home-collection-card').first().tap();
    await expect(page.getByRole("button", { name: "Top rated" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Newest" })).toHaveCount(1);
  });
});

test("a TV remote reaches the orders and the end of the list", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 720 }, userAgent: "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/68.0.3440.106 Safari/537.36" });
  const page = await context.newPage();
  await openTile(context, page, baseURL);
  await page.locator(".home-collection-card").first().click();
  await expect(cards(page).first()).toBeVisible();
  await cards(page).first().focus();
  await cards(page).first().evaluate((node) => {
    document.querySelectorAll("#folderDetail .focused").forEach((other) => other.classList.remove("focused"));
    node.classList.add("focused");
  });
  await page.keyboard.press("ArrowUp");
  const focused = page.locator("#folderDetail .focused");
  await expect(focused).toHaveAttribute("data-action", "orderList");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Top rated" })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await names(page))[0]).toBe(films.at(-1).name);
  await expect(focused).toHaveText("Top rated");
  await page.keyboard.press("ArrowDown");
  await expect(focused).toHaveClass(/seeall-card/);
  await context.close();
});

test("picks and the wider list are one Films tab, whatever their names", async ({ context, page, baseURL }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  const broken = { series: false };
  await context.route("**/*", (route) => route.request().url().startsWith(`${baseURL}/`) ? route.continue() : route.abort("blockedbyclient"));
  await installFakeAccount(context, { addons: [ADDON] });
  await context.route("**/fit-poster.svg", (route) => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 150"><rect width="100" height="150" fill="#345573"/></svg>' }));
  const picks = [films[30], films[3], films[7]];
  const show = (id, name) => ({ id, type: "series", name, poster: "/assets/fit-poster.svg" });
  await context.route(`${ADDON}/**`, (route) => {
    const pathname = decodeURIComponent(new URL(route.request().url()).pathname);
    const catalog = (type, id, name, skip) => ({ type, id, name, ...(skip ? { extra: [{ name: "skip" }] } : {}) });
    const skip = Number(/skip=(\d+)/.exec(pathname)?.[1] || 0);
    const json = pathname === "/manifest.json"
      ? { id: "example.tilepage", version: "1.0.0", name: "Fixture", types: ["movie", "series"], resources: ["catalog", "meta"], catalogs: [catalog("movie", "picks", "My picks: Films"), catalog("series", "picks", "My picks: Series"), catalog("movie", "more", "Popular films", true), catalog("series", "more", "More series"), catalog("movie", "maguire", "Tobey Maguire")] }
      : pathname.includes("/movie/picks") ? { metas: picks }
      : pathname.includes("/movie/more") ? { metas: films.slice(skip, skip + PAGE) }
      : pathname.includes("/movie/maguire") ? { metas: films.slice(0, 3) }
      : pathname.includes("/series/picks") ? (broken.series = true, null)
      : { metas: [show("tt8100001", "A Wider Series")] };
    return json ? route.fulfill({ headers: { "access-control-allow-origin": "*" }, json }) : route.fulfill({ status: 500, body: "" });
  });
  const source = (type, catalogId, title) => ({ provider: "addon", addonId: "example.tilepage", addonBaseUrl: ADDON, type, catalogId, title });
  await context.route("**/rest/v1/rpc/sync_pull_collections", (route) => route.fulfill({ json: [{ collections_json: [{ id: "c", title: "Tiles", showAllTab: false, folders: [{ id: "spider", title: "Spider-Man", tileShape: "LANDSCAPE", sources: [source("movie", "picks", "My picks: Films"), source("series", "picks", "My picks: Series"), source("movie", "maguire", "Tobey Maguire"), source("movie", "more", "Popular films"), source("series", "more", "More series")] }] }] }] }));
  await page.goto("/");
  await enterPastStartup(page, { expect });
  await page.locator(".home-collection-card").first().click();
  const tabs = page.locator("#folderDetail .folder-detail-tabs button, #folderDetail .folder-detail-tabs [role=tab], #folderDetail .folder-detail-tabs .focusable");
  await expect(tabs).toHaveText(["Films", "Series", "Tobey Maguire"]);
  await expect(async () => {
    await page.locator("#folderDetail").evaluate((screen) => {
      for (const node of [screen, screen.querySelector(".seeall-shell")]) node.scrollTop = node.scrollHeight;
    });
    await expect(cards(page)).toHaveCount(TOTAL, { timeout: 400 });
  }).toPass({ timeout: 15000 });
  expect((await names(page)).slice(0, 4)).toEqual([...picks, films[0]].map((film) => film.name));
  // A picks list that fails leaves the wider one.
  await tabs.nth(1).click();
  await expect(page.locator("#folderDetail")).toContainText("A Wider Series");
  expect(broken.series).toBe(true);
});
