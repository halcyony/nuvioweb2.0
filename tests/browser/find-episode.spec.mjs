import { test, expect } from "@playwright/test";
import { installFakeAccount, openSignedInHome } from "./fakeAccount.mjs";

const ADDON = "https://sources.example";
const cors = { "access-control-allow-origin": "*" };

async function openShow(context, page, { seasons = 2, length = 40 } = {}) {
  await installFakeAccount(context, { addons: [ADDON] });
  const videos = Array.from({ length: seasons }, (_, index) => index + 1).flatMap((season) => Array.from({ length }, (_, index) => ({
    id: `tt9000003:${season}:${index + 1}`, season, episode: index + 1,
    title: season === 2 && index === 29 ? "The Harbour" : `Chapter ${index + 1}`, released: "2020-01-01T00:00:00Z"
  })));
  const show = { id: "tt9000003", type: "series", name: "A Long Show", description: "Long." };
  await context.route(`${ADDON}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    const json = (body) => route.fulfill({ json: body, headers: cors });
    if (pathname === "/manifest.json") return json({
      id: "example.sources", version: "1.0.0", name: "Sources", types: ["series"], idPrefixes: ["tt"],
      resources: ["catalog", "meta", "stream"], catalogs: [{ type: "series", id: "shows", name: "Shows" }]
    });
    if (pathname.startsWith("/catalog/")) return json({ metas: [show] });
    if (pathname.startsWith("/meta/")) return json({ meta: { ...show, videos } });
    return json({ streams: [] });
  });
  await openSignedInHome(page, { expect });
  await page.locator('#home .home-poster-card[data-item-id="tt9000003"]').first().click();
  await expect(page.locator(".series-episode-card").first()).toBeVisible();
}

for (const [device, viewport] of Object.entries({ phone: { width: 390, height: 844 }, pc: { width: 1366, height: 768 } })) {
  test(`${device}: an episode deep in another season is one search away`, async ({ context, page }) => {
    await page.setViewportSize(viewport);
    await openShow(context, page);
    await page.locator("[data-action='findEpisode']").click();
    const box = page.locator(".episode-finder");
    await expect(box).toBeVisible();
    const size = await box.boundingBox();
    expect(size.x).toBeGreaterThanOrEqual(0);
    expect(size.x + size.width).toBeLessThanOrEqual(viewport.width);
    await expect(box.locator("input")).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(box.locator(".episode-finder-row").last()).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(box.locator("input")).toBeFocused();
    await box.locator("input").fill("harb");
    await expect(box.locator(".episode-finder-row")).toHaveText([/S2 E30\s*The Harbour/]);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/finder-${device}.png` });
    await box.locator("input").press("Enter");
    await expect(box).toHaveCount(0);
    await expect(page.locator(".series-season-select-value")).toHaveText("Season 2");
    await expect(page.locator(".series-episode-card[data-episode-index='29']")).toBeInViewport();
  });
}

test("arrows and OK reach the season and choose another", async ({ context, page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openShow(context, page);
  await page.locator(".series-detail-actions .focusable").first().focus();
  await expect.poll(async () => {
    if (await page.locator(".series-season-select-shell.focused").count()) return true;
    await page.keyboard.press("ArrowDown");
    return false;
  }, { intervals: [300] }).toBe(true);
  await page.keyboard.press("Enter");
  await expect(page.locator(".nuvio-dialog-title")).toHaveText("Season");
  await page.waitForTimeout(400);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.locator(".series-season-select-value")).toHaveText("Season 2");
});

test("the last of thirty seasons can be seen and chosen with arrows", async ({ context, page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openShow(context, page, { seasons: 30, length: 1 });
  await page.locator(".series-detail-actions .focusable").first().focus();
  await expect.poll(async () => {
    if (await page.locator(".series-season-select-shell.focused").count()) return true;
    await page.keyboard.press("ArrowDown");
    return false;
  }, { intervals: [300] }).toBe(true);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(400);
  for (let step = 0; step < 29; step += 1) await page.keyboard.press("ArrowDown");
  const last = page.locator(".nuvio-dialog-button.focused");
  await expect(last).toHaveText(/Season 30/);
  const [own, panel] = [await last.boundingBox(), await page.locator(".nuvio-dialog-panel").boundingBox()];
  expect(own.y + own.height).toBeLessThanOrEqual(panel.y + panel.height);
  await page.keyboard.press("Enter");
  await expect(page.locator(".series-season-select-value")).toHaveText("Season 30");
});
