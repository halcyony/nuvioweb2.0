import { test, expect } from "@playwright/test";
import { installFakeAccount, openSignedInHome } from "./fakeAccount.mjs";

const ADDON = "https://dots.example.invalid";
const films = Array.from({ length: 6 }, (_, index) => ({
  id: `tt700010${index}`, type: "movie", name: `Film ${index}`, poster: "/assets/fit-poster.svg", background: "/assets/fit-poster.svg",
  description: "A story that is long enough to fill three lines on a phone, so the column is as tall as it gets and the button sits as low as it can."
}));

for (const [width, height] of [[375, 667], [393, 852], [430, 932]]) {
  test.describe(`${width}x${height}`, () => {
    test.use({ viewport: { width, height }, hasTouch: true, isMobile: true });
    test("the dots of the big picture stand clear of its button", async ({ page, context }) => {
      await installFakeAccount(context, { addons: [ADDON] });
      await context.route("**/fit-poster.svg", (route) => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 3"><rect width="2" height="3" fill="#345573"/></svg>' }));
      await context.route(`${ADDON}/**`, (route) => {
        const { pathname } = new URL(route.request().url());
        const json = pathname === "/manifest.json"
          ? { id: "example.dots", version: "1.0.0", name: "Dots", types: ["movie"], idPrefixes: ["tt"], resources: ["catalog", "meta"], catalogs: [{ type: "movie", id: "films", name: "Films" }] }
          : pathname.startsWith("/meta/") ? { meta: films.find(({ id }) => pathname.includes(id)) } : { metas: films };
        return route.fulfill({ headers: { "access-control-allow-origin": "*" }, json });
      });
      await openSignedInHome(page, { expect });
      const button = page.locator("#home .desktop-hero-details-button");
      const dots = page.locator("#home .desktop-hero-carousel-dot");
      await expect(dots.nth(3)).toBeVisible();
      await expect(async () => {
        const above = await button.boundingBox();
        const below = await page.locator("#home .desktop-hero-carousel-dots").boundingBox();
        expect(below.height).toBeGreaterThanOrEqual(44);
        // What hangs outside the picture is cut off and cannot be touched.
        const picture = await page.locator("#home .home-modern-hero-card").boundingBox();
        expect(below.y + below.height).toBeLessThanOrEqual(picture.y + picture.height + 1);
        expect(below.y).toBeGreaterThanOrEqual(above.y + above.height - 1);
      }).toPass({ timeout: 5000 });
      if (process.env.SHOT) await page.screenshot({ path: `/tmp/dots-${width}.png` });
      await dots.nth(3).tap();
      await expect(dots.nth(3)).toHaveClass(/is-active/);
    });
  });
}
