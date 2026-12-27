import { test, expect } from "@playwright/test";
import { installFakeAccount, enterPastStartup } from "./fakeAccount.mjs";
const ADDON = "https://rows.example.invalid", cors = { "access-control-allow-origin": "*" };
test.use({ viewport: { width: 428, height: 730 }, hasTouch: true, isMobile: true, serviceWorkers: "block" });
const item = (order, id, enabled) => ({ addon_id: "example.rows", type: "movie", catalog_id: id, enabled, order, custom_title: "", is_collection: false, collection_id: "" });
// A new account on a slow or dropping connection: Home must never show the rows
// the account hides, nor stay without its tiles.
for (const [name, plan] of Object.entries({
  "the hidden rows arrive after the add-ons": { sync_pull_home_catalog_settings: 1500 },
  "the hidden rows fail to download once": { sync_pull_home_catalog_settings: -1 },
  "the tiles arrive last": { sync_pull_collections: 2500 },
  "the tiles fail to download once": { sync_pull_collections: -1 }
})) test(`a new account shows only its own rows: ${name}`, async ({ page, context }) => {
  await installFakeAccount(context, { addons: [ADDON] });
  await context.route(`${ADDON}/**`, (route) => {
    const path = new URL(route.request().url()).pathname, film = { id: "tt9000001", type: "movie", name: "Original Fixture" };
    if (path === "/manifest.json") return route.fulfill({ headers: cors, json: { id: "example.rows", version: "1.0.0", name: "Rows", types: ["movie"], idPrefixes: ["tt"], resources: ["catalog", "meta"], catalogs: ["Christmas", "Trending"].map((n) => ({ type: "movie", id: n, name: n })) } });
    return route.fulfill({ headers: cors, json: path.startsWith("/catalog/") ? { metas: [film] } : { meta: film } });
  });
  const answers = {
    sync_pull_collections: [{ collections_json: [{ id: "moods", title: "Moods", folders: [{ id: "a", title: "Heists", tileShape: "LANDSCAPE", sources: [{ provider: "addon", addonId: "example.rows", addonBaseUrl: ADDON, type: "movie", catalogId: "Trending" }] }] }] }],
    sync_pull_home_catalog_settings: [{ settings_json: { items: [item(0, "Christmas", false), item(1, "Trending", false), { ...item(2, "", true), addon_id: "", type: "", is_collection: true, collection_id: "moods" }] }, updated_at: "2026-12-27T00:00:00Z" }]
  };
  const failed = {};
  for (const op of ["sync_pull_collections", "sync_pull_home_catalog_settings", "sync_pull_addons"])
    await context.route(`**/rest/v1/rpc/${op}`, async (route) => {
      const wait = plan[op] || 0;
      if (wait < 0 && (failed[op] = (failed[op] || 0) + 1) <= 1) return route.fulfill({ status: 500, json: {} });
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      return answers[op] ? route.fulfill({ json: answers[op] }) : route.fallback();
    });
  await page.goto("/"); await enterPastStartup(page, { expect });
  const rows = () => page.evaluate(() => [...document.querySelectorAll("#home section[data-row-key]")].map((row) => row.innerText.split("\n")[0]));
  const seen = new Set();
  await expect.poll(async () => { const now = await rows(); now.forEach((row) => seen.add(row)); return now.join(); }, { timeout: 15000, intervals: [100] }).toBe("Moods");
  expect([...seen].filter((row) => /Christmas|Trending/.test(row))).toEqual([]);
});

test("the hero shows films, never the tiles above them", async ({ page, context }) => {
  await installFakeAccount(context, { addons: [ADDON] });
  await context.route(`${ADDON}/**`, (route) => {
    const path = new URL(route.request().url()).pathname, films = [1, 2, 3].map((n) => ({ id: `tt900000${n}`, type: "movie", name: `Original Film ${n}` }));
    if (path === "/manifest.json") return route.fulfill({ headers: cors, json: { id: "example.rows", version: "1.0.0", name: "Rows", types: ["movie"], idPrefixes: ["tt"], resources: ["catalog", "meta"], catalogs: [{ type: "movie", id: "Trending", name: "Trending" }] } });
    return route.fulfill({ headers: cors, json: path.startsWith("/catalog/") ? { metas: films } : { meta: films[0] } });
  });
  const folder = (id, title) => ({ id, title, tileShape: "LANDSCAPE", sources: [{ provider: "addon", addonId: "example.rows", addonBaseUrl: ADDON, type: "movie", catalogId: "Trending" }] });
  await context.route("**/rest/v1/rpc/sync_pull_collections", (route) => route.fulfill({ json: [{ collections_json: [{ id: "moods", title: "Moods", folders: [folder("a", "Heists"), folder("b", "Castles")] }] }] }));
  await context.route("**/rest/v1/rpc/sync_pull_home_catalog_settings", (route) => route.fulfill({ json: [{ settings_json: { items: [{ ...item(0, "", true), addon_id: "", type: "", is_collection: true, collection_id: "moods" }, item(1, "Trending", true)] }, updated_at: "2026-12-27T00:00:00Z" }] }));
  await page.goto("/"); await enterPastStartup(page, { expect });
  await expect(page.locator("#home section[data-row-key]")).toHaveCount(2);
  await expect(page.locator("#home .home-hero-indicators > *")).toHaveCount(3);
  await expect(page.locator("#home .home-hero").first()).not.toContainText(/Heists|Castles|Moods/);
});
