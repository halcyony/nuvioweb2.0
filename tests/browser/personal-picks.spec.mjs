import { readFileSync } from "node:fs";
import { test, expect } from "@playwright/test";
import { installFakeAccount, openSignedInHome } from "./fakeAccount.mjs";

// The device's own recommendation rows, switched in Settings > Layout.
const ADDON = "https://rows.example.invalid";
const cors = { "access-control-allow-origin": "*" };
const { titles } = JSON.parse(readFileSync(new URL("../../app/alpha/assets/data/pick-lists.json", import.meta.url), "utf8"));
test.use({ viewport: { width: 428, height: 730 }, hasTouch: true, isMobile: true, serviceWorkers: "block" });

async function device(context, shared) {
  const account = await installFakeAccount(context, { addons: [ADDON], shared });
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
  return account;
}

test("my picks: fed with titles, shown at the top and switched off again", async ({ page, context }) => {
  const account = await device(context);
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
  // The rows never leave the device; the titles somebody rated do.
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

test("a heart follows the account to another device, and so does taking it away", async ({ context, browser, baseURL }) => {
  test.setTimeout(60000);
  const account = await device(context);
  const other = await browser.newContext({ baseURL, viewport: { width: 1366, height: 768 }, serviceWorkers: "block" });
  await device(other, account);
  const lovedOn = async (page) => {
    await page.goto("/");
    await openSignedInHome(page, { expect });
    await page.waitForTimeout(1500);
    await page.locator("#home").getByText("Settings", { exact: true }).filter({ visible: true }).first().click();
    await page.locator("#settings").getByText("Layout", { exact: true }).first().click();
    await page.getByText("Titles you loved").click();
    return page.locator("[data-text-dialog-role=field]");
  };
  const save = async (page) => {
    await page.locator("[data-text-dialog-action=save]").click();
    await expect(page.locator("[data-text-dialog-role=field]")).toHaveCount(0);
    await page.waitForTimeout(500);
  };
  const phone = await context.newPage();
  await (await lovedOn(phone)).fill("Elsbeth, High Potential");
  await save(phone);
  const record = () => account.store.get("web_taste:1")?.[0].settings_json;
  await expect.poll(() => record()?.titles.map(({ name }) => name)).toEqual(["Elsbeth", "High Potential"]);

  const pc = await other.newPage();
  const field = await lovedOn(pc);
  await expect(field).toHaveValue("Elsbeth, High Potential");
  await field.fill("High Potential");
  await save(pc);
  await expect.poll(() => record().titles.filter(({ which }) => which).length).toBe(1);

  // Also with the rows switched off.
  await phone.getByText("My picks", { exact: true }).click();
  await expect(phone.getByText("Titles you loved")).toHaveCount(0);
  await phone.close();
  const again = await context.newPage();
  await openSignedInHome(again, { expect });
  await expect.poll(() => again.evaluate(() => JSON.parse(localStorage.getItem("personalPicks"))["1"].loved.map(({ name }) => name))).toEqual(["High Potential"]);
  expect(account.unexpected).toEqual([]);
  await other.close();
});
