import { readFileSync } from "node:fs";
import { test, expect } from "@playwright/test";
import { installFakeAccount, openSignedInHome } from "./fakeAccount.mjs";

// The device's own recommendation rows, switched in Settings > Layout.
const ADDON = "https://rows.example.invalid";
const cors = { "access-control-allow-origin": "*" };
const { titles } = JSON.parse(readFileSync(new URL("../../app/alpha/assets/data/pick-lists.json", import.meta.url), "utf8"));
test.use({ viewport: { width: 428, height: 730 }, hasTouch: true, isMobile: true, serviceWorkers: "block" });

test("my picks: fed with titles, shown at the top and switched off again", async ({ page, context }) => {
  const account = await installFakeAccount(context, { addons: [ADDON] });
  await context.route("**/nuvio.env.js", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `${await response.text()}\n;globalThis.__NUVIO_ENV__.TMDB_ON_SERVER = "true";` });
  });
  await context.route(`${ADDON}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    const film = { id: "tt9000001", type: "movie", name: "Original Fixture" };
    if (path === "/manifest.json")
      return route.fulfill({ headers: cors, json: {
        id: "example.rows", version: "1.0.0", name: "Rows", types: ["movie"], idPrefixes: ["tt"], resources: ["catalog", "meta"],
        catalogs: [{ type: "movie", id: "films", name: "Films" }, { type: "movie", id: "ai", name: "AI Recommendations" }]
      } });
    return route.fulfill({ headers: cors, json: path.startsWith("/catalog/") ? { metas: [film] } : { meta: film } });
  });
  await context.route("**/tmdb/3/**", (route) => {
    const [, kind, id] = /\/3\/(movie|tv)\/(\d+)$/.exec(new URL(route.request().url()).pathname) || [];
    const asked = /\/find\/tt(\d+)$/.exec(new URL(route.request().url()).pathname)?.[1];
    if (asked) return route.fulfill({ json: { movie_results: [], tv_results: [{ id: Number(asked) }] } });
    if (!id) return route.fulfill({ json: { results: [] } });
    const entry = titles.find((title) => title[0] === (kind === "movie" ? 0 : 1) && title[1] === Number(id));
    return route.fulfill({ json: { id: Number(id), name: entry[2], title: entry[2], poster_path: "/p.jpg", backdrop_path: "/b.jpg", overview: "About.", external_ids: { imdb_id: `tt${id}` } } });
  });
  const openLayout = async () => {
    await page.locator("#home").getByText("Settings", { exact: true }).first().click();
    await page.locator("#settings").getByText("Layout", { exact: true }).first().click();
  };
  const goHome = () => page.locator(".desktop-navigation:visible").getByText("Home", { exact: true }).filter({ visible: true }).last().click();
  await openSignedInHome(page, { expect });
  await expect(page.locator("#home")).toContainText("Films picked for you");
  await openLayout();
  await page.getByText("Titles you loved").click();
  await page.locator("[data-text-dialog-role=field]").fill("Elsbeth, High Potential, Game of Thrones (2011), Nobody Knows This One");
  await page.locator("[data-text-dialog-action=save]").click();
  await expect(page.getByText("Not found: Nobody Knows This One")).toBeVisible();
  await goHome();
  await expect(page.locator("#home")).toContainText("Series picked for you", { timeout: 15000 });
  await expect(page.locator("#home")).toContainText("Films picked for you");
  await expect(page.locator("#home")).toContainText("Because you watched");
  await expect(page.locator("#home section[data-row-key*=ai]:not([data-row-key^=personal])")).toHaveCount(0);
  await expect(page.locator('#home [data-item-title="Monk"]').first()).toBeAttached();
  expect(await page.locator("#home section[data-row-key]").first().getAttribute("data-row-key")).toBe("personal-picks:because");
  // Nothing about it leaves the device.
  expect(JSON.stringify([...account.store])).not.toContain("personal-picks");
  expect(account.unexpected).toEqual([]);
  // A thumb down on a pick takes it off Home and lands in the box.
  await page.locator('#home [data-item-title="Monk"]').first().click();
  await page.locator('#detail [data-action="thumbDown"]').click();
  await expect(page.locator('#detail [data-action="thumbDown"]')).toHaveAttribute("aria-pressed", "true");
  // One title has one rating: the heart takes over from the thumb, and back.
  await page.locator('#detail [data-action="heart"]').click();
  await expect(page.locator('#detail [data-action="heart"]')).toHaveCSS("color", "rgb(255, 59, 72)");
  await expect(page.locator('#detail [data-action="thumbDown"]')).toHaveAttribute("aria-pressed", "false");
  await page.locator('#detail [data-action="thumbDown"]').click();
  await expect(page.locator('#detail [data-action="heart"]')).toHaveAttribute("aria-pressed", "false");
  await page.locator("#detail [data-detail-back]").click();
  await expect(page.locator('#home [data-item-title="Monk"]')).toHaveCount(0, { timeout: 15000 });
  await openLayout();
  await page.getByText("Not for you").click();
  await expect(page.locator("[data-text-dialog-role=field]")).toHaveValue("Monk");
  await page.locator("[data-text-dialog-action=cancel]").click();
  await page.getByText("My picks", { exact: true }).click();
  await goHome();
  await expect(page.locator("#home section[data-row-key^=personal-picks]")).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator("#home")).toContainText("Films picked for you");
});
