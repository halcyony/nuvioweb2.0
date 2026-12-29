import { test, expect } from "@playwright/test";
import { installFakeAccount, openSignedInHome } from "./fakeAccount.mjs";

const ADDON = "https://categories.example.invalid";
const fixture = Array.from({ length: 40 }, (_, index) => ({
  id: `tt9${String(index).padStart(6, "0")}`,
  name: `Fixture title ${index + 1}`,
  poster: "/assets/data/category-test-poster.svg",
  type: "movie"
}));

test.use({ hasTouch: true, isMobile: true, reducedMotion: "reduce" });

async function drag(session, x, y, dx, dy) {
  await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (let step = 1; step <= 8; step++) {
    await session.send("Input.dispatchTouchEvent", {
      type: "touchMove", touchPoints: [{ x: x + dx * step / 8, y: y + dy * step / 8 }]
    });
  }
  await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

test.beforeEach(async ({ context, baseURL }) => {
  await context.route("**/*", route => route.request().url().startsWith(baseURL + "/")
    ? route.fallback()
    : route.abort());
  await installFakeAccount(context, { addons: [ADDON] });
  await context.route("**/category-test-poster.svg", route => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 150"><rect width="100" height="150" fill="#28466a"/><circle cx="50" cy="65" r="28" fill="#92aac9"/></svg>'
  }));
  await context.route(`${ADDON}/**`, route => {
    const manifest = route.request().url().endsWith("/manifest.json");
    return route.fulfill({
      headers: { "access-control-allow-origin": "*" },
      json: manifest ? {
        id: "example.categories", version: "1.0.0", name: "Fixture Categories",
        types: ["movie", "series"], resources: ["catalog"],
        catalogs: [
          { type: "movie", id: "films", name: "Fixture Films", extra: [{ name: "search" }] },
          { type: "series", id: "series", name: "Fixture Series", extra: [{ name: "search" }] }
        ]
      } : { metas: fixture.map(item => ({
        ...item,
        type: route.request().url().includes("/series/") ? "series" : "movie"
      })) }
    });
  });
  await context.route("**/rest/v1/rpc/sync_pull_collections", route => route.fulfill({
    json: [{ collections_json: [{
      id: "collection", title: "Fixture Collection", folders: [{
        id: "films", title: "Fixture Tile", tileShape: "LANDSCAPE",
        sources: [{ provider: "addon", addonId: "example.categories", addonBaseUrl: ADDON, type: "movie", catalogId: "films" }]
      }]
    }] }]
  }));
});

const verticalTouch = "pan-y pinch-zoom";

for (const width of [390, 428, 440]) {
  test(`category scroll stays vertical at ${width}px`, async ({ page, context }, testInfo) => {
    await page.setViewportSize({ width, height: 850 });
    await openSignedInHome(page, { expect });
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await page.locator(".search-input-field").fill("Fixture");
    const rail = page.locator(".search-results-track").filter({ has: page.locator('.search-seeall-card[data-catalog-id="films"]') });
    await rail.scrollIntoViewIfNeeded();
    const box = await rail.boundingBox();
    const session = await context.newCDPSession(page);
    await drag(session, width - 45, box.y + box.height / 2, -width / 2, 0);
    await expect.poll(() => rail.evaluate(node => node.scrollLeft)).toBeGreaterThan(0);

    for (const catalog of ["films", "series"]) {
      await page.locator(`.search-seeall-card[data-catalog-id="${catalog}"]`).click();
      const screen = page.locator("#catalogSeeAll");
      const posters = screen.locator(".seeall-card-poster-wrap");
      await expect(posters.first()).toBeVisible();
      const layout = await posters.evaluateAll(nodes => ({
        viewport: innerWidth,
        document: document.scrollingElement.scrollWidth,
        screen: nodes[0].closest(".screen").scrollWidth,
        shell: nodes[0].closest(".seeall-shell").scrollWidth,
        left: Math.min(...nodes.map(node => node.getBoundingClientRect().left)),
        right: Math.max(...nodes.map(node => node.getBoundingClientRect().right))
      }));
      expect(layout.document).toBe(width);
      expect(layout.screen).toBe(width);
      expect(layout.shell).toBe(width);
      expect(layout.left).toBeGreaterThanOrEqual(0);
      expect(layout.right).toBeLessThanOrEqual(layout.viewport);
      if (width === 428 && catalog === "films") {
        await page.screenshot({ path: testInfo.outputPath("category-428.png") });
      }
      const scrollTop = () => screen.evaluate(node => node.scrollTop);
      const horizontalPosition = () => screen.evaluate(node => ({
        screen: node.scrollLeft, shell: node.querySelector(".seeall-shell").scrollLeft, page: scrollX
      }));
      const noSidewaysScroll = { screen: 0, shell: 0, page: 0 };
      const start = await scrollTop();
      await drag(session, width * 0.65, 600, -75, -250);
      await expect.poll(scrollTop).toBeGreaterThan(start);
      expect(await horizontalPosition()).toEqual(noSidewaysScroll);

      // Drag past both ends as well as through the middle of the grid.
      for (const direction of [-1, 1]) {
        await screen.evaluate((node, edge) => {
          node.scrollTo({ top: edge < 0 ? 0 : node.scrollHeight, behavior: "instant" });
        }, direction);
        await drag(session, width * 0.65, 425, -75, -direction * 220);
        expect(await horizontalPosition()).toEqual(noSidewaysScroll);
      }
      await expect(screen.locator(".seeall-shell")).toHaveCSS("touch-action", verticalTouch);
      await page.goBack();
      await expect(rail).toBeVisible();
    }
  });
}

for (const { name, panel, open } of [
  {
    name: "Collection",
    panel: "#folderDetail .desktop-folder-detail-shell",
    open: page => page.locator(".home-collection-card").first().click()
  },
  {
    name: "Discover",
    panel: "#discover .discover-main",
    open: async page => {
      await page.getByRole("button", { name: "Search", exact: true }).click();
      await expect(async () => {
        if (await page.locator("#discover .discover-main").isVisible()) return;
        await page.locator(".search-discover-btn").click({ timeout: 1000 });
        await expect(page.locator("#discover .discover-main")).toBeVisible({ timeout: 1000 });
      }).toPass({ timeout: 8000 });
    }
  }
]) {
  test(`${name} keeps touch panning on the vertical axis`, async ({ page }) => {
    await page.setViewportSize({ width: 428, height: 850 });
    await openSignedInHome(page, { expect });
    await open(page);
    const content = page.locator(panel);
    await expect(content.locator(".seeall-card-poster-wrap").first()).toBeVisible();
    expect(await content.evaluate(node => node.scrollWidth)).toBeLessThanOrEqual(428);
    await expect(content).toHaveCSS("touch-action", verticalTouch, { timeout: 1500 });
  });
}
