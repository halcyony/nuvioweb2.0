import { test, expect } from "@playwright/test";
import { installFakeAccount, enterPastStartup, openSignedInHome } from "./fakeAccount.mjs";

const ADDON = "https://lists.example";
const headers = { "access-control-allow-origin": "*" };
const film = (id, name) => ({ id, type: "movie", name });
test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true });

// `answer(path)` may hold a list back with a promise.
async function openTile(page, context, answer) {
  await installFakeAccount(context, { addons: [ADDON] });
  await context.route(`${ADDON}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    const json = (body) => route.fulfill({ headers, json: body }).catch(() => {});
    if (pathname === "/manifest.json") return json({ id: "example.lists", version: "1.0.0", name: "Lists", types: ["movie", "series"], idPrefixes: ["tt"], resources: ["catalog"], catalogs: [{ type: "movie", id: "picks", name: "Picks", extra: [{ name: "search", isRequired: true }] }, { type: "movie", id: "wide", name: "Wide" }] });
    if (pathname.includes("/picks")) { await answer("picks"); return json({ metas: [film("tt1", "A Pick")] }); }
    await answer("wide");
    return json({ metas: [film("tt2", "A Wide Film")] });
  });
  const source = (catalogId, title) => ({ provider: "addon", addonId: "example.lists", addonBaseUrl: ADDON, type: "movie", catalogId, title });
  await context.route("**/rest/v1/rpc/sync_pull_collections", (route) => route.fulfill({ json: [{ collections_json: [{ id: "c", title: "Tiles", showAllTab: false, folders: [{ id: "f", title: "Drama", tileShape: "LANDSCAPE", sources: [source("picks", "My picks"), source("wide", "Popular")] }] }] }] }));
  await page.goto("/");
  await enterPastStartup(page, { expect });
  await expect(page.locator("#home")).toContainText("A Wide Film");
  await page.locator(".home-collection-card").first().tap();
  await expect(page.locator("#folderDetail")).toBeVisible();
}
const never = new Promise(() => {});

test("Back from a tile page whose lists never answer goes to Home", async ({ page, context }) => {
  await openTile(page, context, (list) => (list === "picks" ? never : null));
  await page.waitForTimeout(600);
  await page.goBack();
  await expect(page.locator("#home")).toBeVisible();
});

test("a silent first list does not hold back the next one, and joins at the top when it answers", async ({ page, context }) => {
  let answer = () => {};
  const held = new Promise((resolve) => (answer = resolve));
  await openTile(page, context, (list) => (list === "picks" ? held : null));
  const page_ = page.locator("#folderDetail");
  await expect(page_).toContainText("Loading…");
  await expect(page_).not.toContainText("No items available");
  await expect(page_).toContainText("A Wide Film", { timeout: 8000 });
  answer();
  await expect(page_.locator(".seeall-card-title").first()).toHaveText("A Pick");
});

test("a title that is pressed while another list arrives opens all the same", async ({ page, context }) => {
  let answer = () => {};
  const held = new Promise((resolve) => (answer = resolve));
  await openTile(page, context, (list) => (list === "picks" ? held : null));
  const card = page.locator("#folderDetail .seeall-card").first();
  await expect(card).toBeVisible({ timeout: 8000 });
  const box = await card.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  answer();
  await page.waitForTimeout(350);
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.__NUVIO_CURRENT_ROUTE__)).toBe("detail");
});

for (const place of ["home", "folderDetail"]) test(`the press that brings the app to the front counts, ${place}`, async ({ page, context }) => {
  await installFakeAccount(context, { addons: [ADDON] });
  await context.route(`${ADDON}/**`, (route) => route.fulfill({ headers, json: route.request().url().endsWith("/manifest.json")
    ? { id: "example.lists", version: "1.0.0", name: "Lists", types: ["movie"], idPrefixes: ["tt"], resources: ["catalog"], catalogs: [{ type: "movie", id: "wide", name: "Wide" }] }
    : { metas: [film("tt2", "A Wide Film")] } }));
  await context.route("**/rest/v1/rpc/sync_pull_collections", (route) => route.fulfill({ json: [{ collections_json: [{ id: "c", title: "Tiles", showAllTab: false, folders: [{ id: "f", title: "Drama", tileShape: "LANDSCAPE", sources: [{ provider: "addon", addonId: "example.lists", addonBaseUrl: ADDON, type: "movie", catalogId: "wide", title: "Wide" }] }] }] }] }));
  await openSignedInHome(page, { expect });
  if (place === "folderDetail") await page.locator(".home-collection-card").first().tap();
  const card = page.locator(place === "home" ? '#home .home-poster-card[data-item-id="tt2"]' : "#folderDetail .seeall-card").first();
  // The lists of the page may still arrive and draw it once more.
  await expect(card).toBeVisible();
  await page.waitForTimeout(1500);
  await card.scrollIntoViewIfNeeded();
  const box = await card.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("blur"));
    window.addEventListener("mousedown", () => window.dispatchEvent(new Event("focus")), { once: true });
  });
  await card.evaluate((node) => { node.dataset.pressed = "yes"; });
  await page.mouse.down();
  expect(await page.locator('[data-pressed="yes"]').count()).toBe(1);
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.__NUVIO_CURRENT_ROUTE__)).toBe("detail");
});

test("a source that is pressed while another add-on answers is the one that starts", async ({ page, context }) => {
  let answer = () => {};
  const held = new Promise((resolve) => (answer = resolve));
  const addons = ["https://one.example", "https://two.example"];
  await installFakeAccount(context, { addons });
  for (const [index, base] of addons.entries()) await context.route(`${base}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    const json = (body) => route.fulfill({ headers, json: body }).catch(() => {});
    if (pathname === "/manifest.json") return json({ id: `example.${index}`, version: "1.0.0", name: `Addon ${index}`, types: ["movie"], idPrefixes: ["tt"], resources: ["catalog", "meta", "stream"], catalogs: index ? [] : [{ type: "movie", id: "films", name: "Films" }] });
    if (pathname.startsWith("/catalog/")) return json({ metas: [film("tt9000001", "A Film")] });
    if (pathname.startsWith("/meta/")) return json({ meta: film("tt9000001", "A Film") });
    if (index) await held;
    return json({ streams: [{ name: `Source ${index}`, title: "Film 1080p", url: `https://media.example/${index}.mp4` }] });
  });
  await openSignedInHome(page, { expect });
  await page.locator('#home .home-poster-card[data-item-id="tt9000001"]').first().click();
  await page.locator('#detail button[data-action="playDefault"]').click();
  const source = page.locator('#stream [data-action="playStream"]').first();
  await expect(source).toBeVisible();
  const box = await source.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  answer();
  await page.waitForTimeout(350);
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.__NUVIO_CURRENT_ROUTE__)).toBe("player");
});

const show = { id: "tt9000002", type: "series", name: "A Slow Show", description: "What the list says." };
async function openShow(page, context, meta) {
  await installFakeAccount(context, { addons: [ADDON] });
  const asked = [];
  await context.route(`${ADDON}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    asked.push(pathname);
    const json = (body) => route.fulfill({ headers, json: body }).catch(() => {});
    if (pathname === "/manifest.json") return json({ id: "example.lists", version: "1.0.0", name: "Lists", types: ["series"], idPrefixes: ["tt"], resources: ["catalog", "meta", "stream"], catalogs: [{ type: "series", id: "shows", name: "Shows" }] });
    if (pathname.startsWith("/catalog/")) return json({ metas: [show] });
    if (pathname.startsWith("/stream/")) return json({ streams: [] });
    if (!(await meta())) return route.fulfill({ status: 500, headers }).catch(() => {});
    return json({ meta: { ...show, videos: [1, 2].map((episode) => ({ id: `${show.id}:1:${episode}`, season: 1, episode, title: `Part ${episode}` })) } });
  });
  await openSignedInHome(page, { expect });
  await page.locator(`#home .home-poster-card[data-item-id="${show.id}"]`).first().click();
  return asked;
}
const streams = (asked) => asked.filter((path) => path.startsWith("/stream/")).length;

test("episodes that come after seven seconds still show, and Play pressed before starts then", async ({ page, context }) => {
  const asked = await openShow(page, context, () => new Promise((resolve) => setTimeout(resolve, 7000, true)));
  const detail = page.locator("#detail");
  await expect(detail).toContainText("What the list says.");
  await detail.locator('button[data-action="playDefault"]').click();
  await page.waitForTimeout(5500);
  await expect(detail).not.toContainText(/offline|No episodes/);
  await expect.poll(() => streams(asked), { timeout: 6000 }).toBeGreaterThan(0);
});

test("episodes that did not load are asked for again by Play", async ({ page, context }) => {
  let up = false;
  const asked = await openShow(page, context, () => up);
  const detail = page.locator("#detail");
  await expect(detail).toContainText("The episodes did not load.", { timeout: 15000 });
  await expect(detail).not.toContainText("offline");
  up = true;
  await detail.locator('button[data-action="playDefault"]').click();
  await expect.poll(() => streams(asked), { timeout: 8000 }).toBeGreaterThan(0);
});
