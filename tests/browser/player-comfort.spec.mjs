import { test, expect } from "@playwright/test";
import { installFakeAccount, openSignedInHome } from "./fakeAccount.mjs";

const MEDIA = "http://127.0.0.1:4373/media/multi-audio";
const ADDON = "https://comfort.example";
const headers = { "access-control-allow-origin": "*" };

test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true });

test("subtitles can be set by ear and given a background, and the sources say what is playing", async ({ page, context }) => {
  test.setTimeout(60000);
  await installFakeAccount(context, { addons: [ADDON], startsByItself: true });
  const film = { id: "tt9000003", type: "movie", name: "Original Film", description: "A film." };
  await context.route(`${ADDON}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/line.vtt")
      return route.fulfill({ headers, contentType: "text/vtt", body: "WEBVTT\n\n00:00.000 --> 00:06.000\nA line to read\n" });
    const json = pathname === "/manifest.json"
      ? { id: "example.comfort", version: "1.0.0", name: "Comfort", types: ["movie"], idPrefixes: ["tt"], resources: ["catalog", "meta", "stream"], catalogs: [{ type: "movie", id: "films", name: "Films" }] }
      : pathname.startsWith("/catalog/") ? { metas: [film] }
      : pathname.startsWith("/meta/") ? { meta: film }
      : { streams: [{ name: "1080p", title: "Film 1080p WEB-DL AAC", url: `${MEDIA}/multi-audio.mp4`, subtitles: [{ id: "en", lang: "eng", url: `${ADDON}/line.vtt` }] }] };
    return route.fulfill({ headers, json });
  });
  await context.addInitScript(() => {
    document.addEventListener("playing", (event) => (event.target.playbackRate = 0.07), true);
  });
  await openSignedInHome(page, { expect });
  await page.locator('#home .home-poster-card[data-item-id="tt9000003"]').first().click();
  await page.locator('button[data-action="playDefault"]').click();
  const video = page.locator("#videoPlayer");
  await expect.poll(() => video.evaluate((node) => node.currentTime), { timeout: 20000 }).toBeGreaterThan(0.05);
  const open = async (selector) => expect(async () => {
    if (!(await page.locator(selector).first().isVisible())) await page.locator("#player").tap({ position: { x: 190, y: 200 }, timeout: 1000 });
    await page.locator(selector).first().tap({ timeout: 500 });
  }).toPass({ timeout: 10000 });

  await open('#player [data-action="subtitleDialog"]');
  const dialog = page.locator("#playerSubtitleDialog");
  await expect(dialog).toBeVisible();
  const language = dialog.locator('[data-subtitle-rail="language"]').filter({ hasText: "English" }).first();
  if (await language.isVisible()) await language.tap();
  const row = (name) => dialog.locator(".player-dialog-style-item").filter({ has: page.locator(".player-dialog-item-main", { hasText: new RegExp(`^${name}$`) }) });
  await expect(row("Set by ear")).toHaveCount(1);
  const to = (seconds) => video.evaluate((node, at) => { node.pause(); node.currentTime = at; }, seconds);

  await row("Background").locator(".player-dialog-step-plus").tap();
  await expect(row("Background")).toContainText("50%");
  expect(await video.evaluate((node) => node.style.getPropertyValue("--player-subtitle-background"))).toBe("#00000080");

  // The menu would cover the film: it goes, and a small bar takes over.
  await to(1);
  await expect.poll(() => video.evaluate((node) => node.currentTime)).toBeCloseTo(1, 1);
  await row("Set by ear").getByRole("button").tap();
  await expect(dialog).toHaveClass(/(^| )hidden( |$)/);
  const bar = page.locator(".player-ear-bar");
  await expect.poll(() => video.evaluate((node) => node.paused)).toBe(false);
  await to(1);
  await expect.poll(() => video.evaluate((node) => node.currentTime)).toBeCloseTo(1, 1);
  await bar.getByRole("button", { name: "Heard" }).tap();
  await expect(bar).toContainText("Now press Saw");
  await page.waitForTimeout(600);
  if (process.env.SHOT) await page.screenshot({ path: "/tmp/ear.png" });
  await to(3);
  await expect.poll(() => video.evaluate((node) => node.currentTime)).toBeCloseTo(3, 1);
  await page.keyboard.press("ArrowRight"); // Saw, on a remote
  await expect(bar).toContainText("-2");
  expect(await video.evaluate((node) => node.currentTime)).toBeCloseTo(3, 1);
  await bar.getByRole("button", { name: "Done" }).tap();
  await expect(bar).toHaveCount(0);
  await page.waitForTimeout(600);

  await open('#player [data-action="source"]');
  await expect(page.locator(".player-sources-playing")).toContainText(/Playing: \d+ × \d+/);
  await page.waitForTimeout(700);
  if (process.env.SHOT) await page.screenshot({ path: "/tmp/playing.png" });
});
