import { test, expect } from "@playwright/test";
import { installFakeAccount, openSignedInHome } from "./fakeAccount.mjs";

// A white poster is the worst picture for the words on top of it.
const ADDON = "https://white.example.invalid";
const film = { id: "tt7000200", type: "movie", name: "White Film", poster: "/assets/white.svg", background: "/assets/white.svg", releaseInfo: "2024", genres: ["Drama", "Romance"], description: "A story that is long enough to fill three lines on a phone, so the column is as tall as it gets and the button sits as low as it can." };
const films = [film, { ...film, id: "tt7000201" }];

for (const [width, height] of [[390, 844], [1440, 900]]) {
  test(`the words over a white picture can be read, ${width} wide`, async ({ page, context }) => {
    await page.setViewportSize({ width, height });
    await installFakeAccount(context, { addons: [ADDON] });
    await context.route("**/white.svg", (route) => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 9"><rect width="16" height="9" fill="#fff"/></svg>' }));
    await context.route(`${ADDON}/**`, (route) => {
      const { pathname } = new URL(route.request().url());
      const json = pathname === "/manifest.json"
        ? { id: "example.white", version: "1.0.0", name: "White", types: ["movie"], idPrefixes: ["tt"], resources: ["catalog", "meta"], catalogs: [{ type: "movie", id: "films", name: "Films" }] }
        : pathname.startsWith("/meta/") ? { meta: film } : { metas: films };
      return route.fulfill({ headers: { "access-control-allow-origin": "*" }, json });
    });
    await openSignedInHome(page, { expect });
    await expect(page.locator("#home .desktop-hero-details-button")).toBeVisible();
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `/tmp/white-${width}.png` });
    const parts = [".home-modern-hero-meta-line", ".home-hero-description", ".home-hero-title-text"];
    const colors = {};
    for (const part of parts) {
      colors[part] = await page.locator(`#home ${part}`).first().evaluate((element) => getComputedStyle([...element.querySelectorAll("*")].findLast((child) => child.textContent.trim()) || element).color);
    }
    await page.addStyleTag({ content: "#home .home-hero-copy * { color: transparent !important; transition: none !important; text-shadow: none !important; } #home .desktop-hero-details-button { opacity: 0 !important; }" });
    const contrast = async (selector) => {
      const color = colors[selector];
      const node = page.locator(`#home ${selector}`).first();
      const box = await node.boundingBox();
      const shot = (await page.screenshot({ clip: box })).toString("base64");
      return page.evaluate(async ({ shot, color }) => {
        const image = new Image();
        image.src = `data:image/png;base64,${shot}`;
        await image.decode();
        const canvas = new OffscreenCanvas(image.width, image.height).getContext("2d");
        canvas.drawImage(image, 0, 0);
        const { data } = canvas.getImageData(0, 0, image.width, image.height);
        const light = ([r, g, b]) => [r, g, b].map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        let brightest = [0, 0, 0];
        for (let at = 0; at < data.length; at += 4) if (data[at] + data[at + 1] + data[at + 2] > brightest[0] + brightest[1] + brightest[2]) brightest = [data[at], data[at + 1], data[at + 2]];
        const [r, g, b, a = 1] = color.match(/[\d.]+/g).map(Number);
        const shown = [r, g, b].map((v, i) => v * a + brightest[i] * (1 - a));
        const [high, low] = [light(shown), light(brightest)].sort((x, y) => y - x);
        return { contrast: Number(((high + 0.05) / (low + 0.05)).toFixed(2)), color, brightest };
      }, { shot, color });
    };
    for (const part of parts) {
      const found = await contrast(part);
      expect.soft(found.contrast, `${part} ${JSON.stringify(found)}`).toBeGreaterThanOrEqual(part.includes("title") ? 3 : 4.5);
    }
  });
}
