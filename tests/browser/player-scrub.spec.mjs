import { test, expect } from "@playwright/test";
import { installFakeAccount, openSignedInHome } from "./fakeAccount.mjs";

const MEDIA = "http://127.0.0.1:4373/media/multi-audio";
const ADDON = "https://scrub.example";
const headers = { "access-control-allow-origin": "*" };

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test("a finger on the time bar moves the place by as much as it moves itself", async ({ page, context }) => {
  await installFakeAccount(context, { addons: [ADDON], startsByItself: true });
  const film = { id: "tt9000004", type: "movie", name: "Scrub Film", description: "A film." };
  await context.route(`${ADDON}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    const json = pathname === "/manifest.json"
      ? { id: "example.scrub", version: "1.0.0", name: "Scrub", types: ["movie"], idPrefixes: ["tt"], resources: ["catalog", "meta", "stream"], catalogs: [{ type: "movie", id: "films", name: "Films" }] }
      : pathname.startsWith("/catalog/") ? { metas: [film] }
      : pathname.startsWith("/meta/") ? { meta: film }
      : { streams: [{ name: "1080p", title: "Film 1080p WEB-DL AAC", url: `${MEDIA}/multi-audio.mp4` }] };
    return route.fulfill({ headers, json });
  });
  // The fixture is short: it must not end during the test.
  await context.addInitScript(() => {
    document.addEventListener("playing", (event) => (event.target.playbackRate = 0.07), true);
  });
  await openSignedInHome(page, { expect });
  await page.locator('#home .home-poster-card[data-item-id="tt9000004"]').first().click();
  await page.locator('button[data-action="playDefault"]').click();
  const video = page.locator("#videoPlayer");
  const place = () => video.evaluate((node) => node.currentTime);
  await expect.poll(place, { timeout: 20000 }).toBeGreaterThan(0.1);
  const duration = await video.evaluate((node) => node.duration);
  await video.evaluate((node) => {
    node.currentTime = node.duration * 0.25;
    node.jumps = 0;
    node.addEventListener("seeking", () => (node.jumps += 1));
  });
  await expect.poll(async () => (await place()) / duration).toBeCloseTo(0.25, 1);
  await expect.poll(() => video.evaluate((node) => node.seeking)).toBe(false);
  await video.evaluate((node) => (node.jumps = 0));
  const jumps = () => video.evaluate((node) => node.jumps);

  const controls = page.locator("#playerControlsOverlay");
  const showControls = async () => {
    if ((await controls.getAttribute("class")).includes("hidden")) await page.touchscreen.tap(195, 220);
    await expect(controls).not.toHaveClass(/\bhidden\b/);
  };
  await showControls();
  const bar = page.locator("#playerProgressShell");
  const box = await bar.boundingBox();
  expect(box.height).toBeGreaterThanOrEqual(40);
  const y = box.y + box.height / 2;

  // A tap far to the right changes nothing.
  await page.touchscreen.tap(box.x + box.width * 0.9, y);
  await expect(controls).not.toHaveClass(/\bhidden\b/);
  // The click of a tap may come a moment later.
  await page.waitForTimeout(500);
  expect(await jumps()).toBe(0);

  const touch = await context.newCDPSession(page);
  const send = (type, x) => touch.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  const fill = () => page.locator("#playerProgressFill").evaluate((node) => node.getBoundingClientRect().width / node.parentElement.getBoundingClientRect().width);
  // Starting in the middle, not where the film is.
  await showControls();
  const from = box.x + box.width * 0.5;
  const before = (await place()) / duration;
  await send("touchStart", from);
  for (let step = 1; step <= 10; step += 1) await send("touchMove", from + (box.width * 0.4 * step) / 10);
  await expect.poll(fill).toBeCloseTo(before + 0.4, 1);
  expect(await jumps()).toBe(0);
  await send("touchEnd");
  await expect.poll(async () => (await place()) / duration).toBeCloseTo(before + 0.4, 1);
  await expect.poll(jumps).toBe(1);

  // And back, starting somewhere else.
  await showControls();
  await send("touchStart", box.x + box.width * 0.4);
  for (let step = 1; step <= 10; step += 1) await send("touchMove", box.x + box.width * (0.4 - 0.03 * step));
  await send("touchEnd");
  await expect.poll(async () => (await place()) / duration).toBeCloseTo(before + 0.1, 1);
  await expect.poll(jumps).toBe(2);
});
