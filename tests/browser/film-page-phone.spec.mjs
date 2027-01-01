import { test, expect } from "@playwright/test";
import { installFakeAccount, openSignedInHome } from "./fakeAccount.mjs";

// A film's page on a phone, upright and sideways: everything to press is in
// sight and beside each other, and no line ends with a divider.
const film = { id: "tt9000001", type: "movie", name: "A Film With a Name That Goes On for Longer Than a Phone Is Wide, Judging by Its Jury", description: "A story.", releaseInfo: "2024", runtime: "2h 11m", imdbRating: "7.1", genres: ["Drama", "Science Fiction", "Mystery"], poster: "/assets/fit-poster.svg", background: "/assets/fit-poster.svg" };

for (const [width, height] of [[375, 667], [390, 844], [844, 390], [932, 430]]) {
  test.describe(`${width}x${height}`, () => {
    test.use({ viewport: { width, height }, hasTouch: true, isMobile: true });
    test("Play and the other buttons are in sight", async ({ page, context }) => {
      await installFakeAccount(context, { addons: ["https://sources.example"] });
      await context.route("**/fit-poster.svg", (route) => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 3"><rect width="2" height="3" fill="#345573"/></svg>' }));
      await context.route("https://sources.example/**", (route) => {
        const { pathname } = new URL(route.request().url());
        const json = pathname === "/manifest.json" ? { id: "example.sources", version: "1.0.0", name: "Sources", types: ["movie"], idPrefixes: ["tt"], resources: ["catalog", "meta"], catalogs: [{ type: "movie", id: "films", name: "Films" }] } : pathname.startsWith("/catalog/") ? { metas: [film] } : { meta: film };
        return route.fulfill({ headers: { "access-control-allow-origin": "*" }, json });
      });
      await openSignedInHome(page, { expect });
      await page.locator(`#home .home-poster-card[data-item-id="${film.id}"]`).first().tap();
      const play = page.locator('#detail button[data-action="playDefault"]');
      await expect(play).toBeVisible();
      await expect(page.locator("#detail")).toContainText("2h 11m");
      await page.waitForTimeout(500);
      const places = await page.evaluate(() => {
        const box = (node) => { const { top, bottom, left, right } = node.getBoundingClientRect(); return { top, bottom, left, right }; };
        const navigation = [...document.querySelectorAll(".desktop-navigation")].filter((node) => node.offsetParent !== null || node.getClientRects().length).map(box);
        return { play: box(document.querySelector('#detail button[data-action="playDefault"]')), navigation, round: [...document.querySelectorAll("#detail .series-detail-actions .series-circle-btn")].map(box) };
      });
      const navigationTop = Math.min(...places.navigation.filter(({ top }) => top > height / 2).map(({ top }) => top), height);
      expect(places.play.bottom, JSON.stringify(places)).toBeLessThanOrEqual(navigationTop);
      expect(new Set(places.round.map(({ top }) => Math.round(top))).size).toBe(1);
      for (const { left, right } of places.round) expect(left >= 0 && right <= width).toBe(true);
      await play.tap({ trial: true });
      // No divider at the end of a line.
      const loose = await page.evaluate(() => [...document.querySelectorAll("#detail .detail-meta-dot")].filter((dot) => {
        const next = dot.nextElementSibling?.getBoundingClientRect();
        const here = dot.getBoundingClientRect();
        return here.height && (!next || next.top > here.bottom);
      }).length);
      expect(loose).toBe(0);
    });
  });
}
