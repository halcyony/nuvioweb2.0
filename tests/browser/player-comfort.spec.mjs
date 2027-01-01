import { test, expect } from "@playwright/test";
import { installFakeAccount, openSignedInHome } from "./fakeAccount.mjs";

const MEDIA = "http://127.0.0.1:4373/media/multi-audio";
const ADDON = "https://comfort.example";
const headers = { "access-control-allow-origin": "*" };

const modes = [
  { name: "phone touch", viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  { name: "desktop mouse", viewport: { width: 1440, height: 900 } },
  {
    name: "TV remote",
    viewport: { width: 1920, height: 1080 },
    userAgent: "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 WebAppManager"
  }
];

for (const { name, ...options } of modes) {
  test.describe(name, () => {
    test.use(options);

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
      await expect.poll(() => video.evaluate((node) => node.currentTime), { timeout: 20000 }).toBeGreaterThan(0.1);
      const touch = options.hasTouch;
      const remote = Boolean(options.userAgent);
      const press = (key) => page.keyboard.press(key);
      const controls = page.locator("#playerControlsOverlay");
      const use = (locator) => touch ? locator.tap() : locator.click();
      const action = (name) => page.locator(`#player [data-action="${name}"]:visible`).first();
      const open = async (name) => {
        if (touch && (await controls.getAttribute("class")).includes("hidden")) {
          await page.touchscreen.tap(195, 220);
          await expect(controls).not.toHaveClass(/\bhidden\b/);
        }
        if (!touch) await page.mouse.move(200, 220);
        await use(action(name));
      };
      const dialog = page.locator("#playerSubtitleDialog");
      const row = (name) => dialog.locator(".player-dialog-style-item").filter({ has: page.locator(".player-dialog-item-main", { hasText: new RegExp(`^${name}$`) }) });
      const background = row("Background").locator(".player-dialog-step-plus");
      const start = row("Set by ear").getByRole("button");
      const to = async (seconds) => {
        await video.evaluate((node, at) => { node.pause(); node.currentTime = at; }, seconds);
        await expect.poll(() => video.evaluate((node) => node.currentTime)).toBeCloseTo(seconds, 1);
      };

      if (remote) {
        if (!(await controls.getAttribute("class")).includes("hidden")) await press("Escape");
        await press("ArrowUp");
        await press("ArrowRight");
        await expect(page.locator('#player [data-action="subtitleDialog"].focused')).toBeVisible();
        await press("Enter");
        await expect(dialog).toBeVisible();
        // Find the language with the fixture track, then move across to Style.
        if (await dialog.locator('[data-subtitle-rail="options"].focused').count()) await press("ArrowLeft");
        for (let step = 0; step < 5 && !(await dialog.locator('[data-subtitle-rail="language"].focused').textContent()).includes("English"); step += 1) {
          await press("ArrowDown");
        }
        await expect(dialog.locator('[data-subtitle-rail="language"].focused')).toContainText("English");
        await press("ArrowRight");
        await press("ArrowRight");
        for (let step = 0; step < 8; step += 1) await press("ArrowDown");
        await press("ArrowRight");
        await expect(background).toHaveClass(/\bfocused\b/);
        await press("Enter");
        for (let step = 0; step < 7; step += 1) await press("ArrowUp");
        await expect(start).toHaveClass(/\bfocused\b/);
      } else {
        if (!touch) {
          await open("more");
          const sleep = action("sleepTimer");
          await sleep.click();
          await expect(sleep).toContainText("15 min");
        }
        await open("subtitleDialog");
        await expect(dialog).toBeVisible();
        const language = dialog.locator('[data-subtitle-rail="language"]').filter({ hasText: "English" }).first();
        if (await language.isVisible()) await use(language);
        await use(background);
      }
      await expect(row("Background")).toContainText("50%");
      expect(await video.evaluate((node) => node.style.getPropertyValue("--player-subtitle-background"))).toBe("#00000080");

      await to(1);
      if (remote) await press("Enter");
      else await use(start);
      await expect(dialog).toHaveClass(/\bhidden\b/);
      const bar = page.locator(".player-ear-bar");
      await expect.poll(() => video.evaluate((node) => node.paused)).toBe(false);
      await to(1);
      if (remote) await press("ArrowLeft");
      else await use(bar.getByRole("button", { name: "Heard" }));
      await expect(bar).toContainText("Now press Saw");
      await to(3);
      if (remote) await press("ArrowRight");
      else await use(bar.getByRole("button", { name: "Saw" }));
      await expect(bar).toContainText("-2");
      expect(await video.evaluate((node) => node.currentTime)).toBeCloseTo(3, 1);
      await expect(page.locator("#playerGestureFeedback")).toBeHidden();

      if (remote) {
        await press("Enter");
        await press("ArrowDown");
        await press("ArrowDown");
        await expect(page.locator('#player [data-action="playPause"].focused')).toBeVisible();
        for (let step = 0; step < 3; step += 1) await press("ArrowRight");
        await expect(page.locator('#player [data-action="source"].focused')).toBeVisible();
        await press("Enter");
      } else if (touch) {
        await use(bar.getByRole("button", { name: "Done" }));
        await open("source");
      } else {
        // A click right after Done must reach Sources even during gesture cleanup.
        await expect(action("source")).toBeVisible();
        // The bar is drawn again now and then; between two drawings there is no box.
        let box = null;
        await expect.poll(async () => (box = await action("source").boundingBox())).not.toBeNull();
        const { x, y, width, height } = box;
        await bar.getByRole("button", { name: "Done" }).click();
        await page.mouse.click(x + width / 2, y + height / 2);
      }
      await expect(bar).toHaveCount(0);
      await expect(page.locator(".player-sources-playing")).toBeVisible();
      await expect(page.locator(".player-sources-playing")).toContainText(/Playing: \d+ × \d+/);
    });
  });
}
