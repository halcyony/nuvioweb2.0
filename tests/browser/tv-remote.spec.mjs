import { test, expect } from "@playwright/test";
import { installFakeAccount, openSignedInHome } from "./fakeAccount.mjs";

// The player in an LG TV's browser, used with nothing but the remote: arrows,
// OK and the LG Back key.
const MEDIA = "http://127.0.0.1:4373/media/multi-audio";
const ADDON = "https://sources.example";
const LG =
  "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 WebAppManager";
const cors = { "access-control-allow-origin": "*" };
const LG_BACK = 461;

async function installShow(context) {
  const account = await installFakeAccount(context, { addons: [ADDON], startsByItself: true });
  const videos = [1, 2].map((episode) => ({
    id: `tt9000002:1:${episode}`,
    season: 1,
    episode,
    title: `Episode ${episode}`,
    released: "2026-01-01T00:00:00Z"
  }));
  const show = { id: "tt9000002", type: "series", name: "Original Show", description: "A show." };
  await context.route(`${ADDON}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    const json = (body) => route.fulfill({ json: body, headers: cors });
    if (pathname === "/manifest.json")
      return json({
        id: "example.sources",
        version: "1.0.0",
        name: "Sources",
        types: ["series"],
        idPrefixes: ["tt"],
        resources: ["catalog", "meta", "stream"],
        catalogs: [{ type: "series", id: "shows", name: "Shows" }]
      });
    if (pathname.startsWith("/catalog/")) return json({ metas: [show] });
    if (pathname.startsWith("/meta/")) return json({ meta: { ...show, videos } });
    return json({ streams: [{ name: "1080p", title: "Show 1080p WEB-DL AAC", url: `${MEDIA}/multi-audio.mp4` }] });
  });
  return account;
}

const remote = async (page, key) => {
  if (key === "Back") {
    await page.evaluate((keyCode) => {
      const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "keyCode", { get: () => keyCode });
      (document.activeElement || document.body).dispatchEvent(event);
    }, LG_BACK);
    await page.waitForTimeout(350); // Back presses closer together are one press.
    return;
  }
  await page.keyboard.press(key);
};

// The one control wearing the focus ring, by name.
const focused = (page) =>
  page.evaluate(() => {
    const nodes = [...document.querySelectorAll("#player .focused")].filter((node) =>
      node.matches(
        ".player-control-btn, .player-desktop-tool-button, .player-desktop-back-button, .player-progress-shell, .player-tap-to-start"
      )
    );
    if (nodes.length !== 1) return `${nodes.length} focused`;
    const node = nodes[0];
    if (node !== document.activeElement) return "ring without focus";
    if (node.matches(".player-progress-shell")) return "progress";
    if (node.matches(".player-desktop-back-button")) return "back";
    return node.dataset.action || node.dataset.playerDesktopAction || node.className;
  });

const video = (page) =>
  page.locator("#videoPlayer").evaluate((node) => ({ time: node.currentTime, paused: node.paused }));
const controls = (page) => page.locator("#playerControlsOverlay");
// Put away, whether or not the "paused" card has since taken their place.
const expectPutAway = (page) => expect(controls(page)).toHaveClass(/(^| )hidden( |$)/);
const route = (page) => page.evaluate(() => window.__NUVIO_CURRENT_ROUTE__);

async function playEpisode(page, context) {
  await installShow(context);
  // The fixture is six seconds long: slow it right down so it does not end.
  await context.addInitScript(() => {
    document.addEventListener("playing", (event) => (event.target.playbackRate = 0.07), true);
  });
  await openSignedInHome(page, { expect });
  await page.locator('#home .home-poster-card[data-item-id="tt9000002"]').first().click();
  await page.locator('button[data-action="playDefault"]').click();
  await expect.poll(async () => (await video(page)).time, { timeout: 20000 }).toBeGreaterThan(0.05);
}

for (const viewport of [{ width: 1920, height: 1080 }, { width: 960, height: 540 }]) {
  test.describe(`TV remote at ${viewport.width}x${viewport.height}`, () => {
    test.use({ userAgent: LG, viewport });

    test("every control is reachable, panels open with OK, and Back steps out", async ({ page, context }, info) => {
      test.setTimeout(90000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await playEpisode(page, context);
      await page.locator("#videoPlayer").evaluate((node) => node.pause());
      await expect(controls(page)).toBeVisible();

      // Put the controls away, then bring them back: the focus starts on Play.
      await remote(page, "Back");
      await expectPutAway(page);
      await remote(page, "ArrowUp");
      await expect(controls(page)).toBeVisible();
      expect(await focused(page)).toBe("playPause");

      await remote(page, "ArrowUp");
      expect(await focused(page)).toBe("progress");
      await remote(page, "ArrowUp");
      expect(await focused(page)).toBe("back");
      await remote(page, "ArrowDown");
      expect(await focused(page)).toBe("progress");
      await remote(page, "ArrowDown");
      expect(await focused(page)).toBe("playPause");

      const seen = ["playPause"];
      for (let step = 0; step < 12; step += 1) {
        await remote(page, "ArrowRight");
        const name = await focused(page);
        if (name === seen.at(-1)) break;
        seen.push(name);
      }
      expect(seen.slice(0, 7)).toEqual([
        "playPause", "subtitleDialog", "audioTrack", "source", "episodes", "more", "playNextEpisode"
      ]);
      expect(seen).toContain("fullscreen");
      await expect(page.locator("#player .focused").last()).toHaveCSS("outline-style", "solid");
      await page.screenshot({ path: info.outputPath("controls.png") });

      for (const [action, panel] of [
        ["subtitleDialog", "#playerSubtitleDialog"],
        ["audioTrack", "#playerAudioDialog"],
        ["source", "#playerSourcesPanel"],
        ["episodes", "#episodeSidePanel"]
      ]) {
        for (let step = 0; step < 12; step += 1) await remote(page, "ArrowLeft");
        for (let step = 0; step < seen.indexOf(action); step += 1) await remote(page, "ArrowRight");
        expect(await focused(page)).toBe(action);
        await remote(page, "Enter");
        await expect(page.locator(panel)).not.toHaveClass(/(^| )hidden( |$)/);
        await remote(page, "ArrowDown");
        await page.screenshot({ path: info.outputPath(`${action}.png`) });
        await remote(page, "Back");
        if (action === "episodes") await expect(page.locator(panel)).toHaveCount(0);
        else await expect(page.locator(panel)).toHaveClass(/(^| )hidden( |$)/);
        await expect(controls(page)).toBeVisible();
        expect(await focused(page)).toBe(action);
      }

      // More opens in place, on its first button.
      for (let step = 0; step < 12; step += 1) await remote(page, "ArrowLeft");
      for (let step = 0; step < seen.indexOf("more"); step += 1) await remote(page, "ArrowRight");
      await remote(page, "Enter");
      expect(await focused(page)).toBe("speed");
      await remote(page, "Enter");
      await expect(page.locator("#playerSpeedDialog")).not.toHaveClass(/(^| )hidden( |$)/);
      await remote(page, "Back");
      expect(await focused(page)).toBe("speed");
      await remote(page, "Back"); // closes More
      expect(await focused(page)).toBe("more");

      await remote(page, "Back"); // hides the controls
      await expectPutAway(page);
      expect(await route(page)).toBe("player");
      await remote(page, "Back"); // leaves
      await expect.poll(() => route(page)).not.toBe("player");
      expect(errors).toEqual([]);
    });

    test("with the controls away, Left and Right skip 10 seconds and OK pauses", async ({ page, context }) => {
      // The fixture is six seconds long, so claim ten minutes and note where the
      // player asks to go.
      await context.addInitScript(() => {
        const time = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime");
        window.__seeks = [];
        Object.defineProperty(HTMLMediaElement.prototype, "duration", { get: () => 600 });
        Object.defineProperty(HTMLMediaElement.prototype, "currentTime", {
          configurable: true,
          get() {
            return window.__seeks.length ? window.__seeks.at(-1) : time.get.call(this);
          },
          set(value) {
            window.__seeks.push(value);
          }
        });
      });
      await playEpisode(page, context);
      const paused = () => page.locator("#videoPlayer").evaluate((node) => node.paused);
      await remote(page, "Back");
      await expectPutAway(page);
      const skip = async (key) => {
        const from = (await video(page)).time;
        await remote(page, key);
        return (await video(page)).time - from;
      };
      expect(await skip("ArrowRight")).toBeCloseTo(10, 0);
      await page.waitForTimeout(800);
      await expectPutAway(page);
      expect(await skip("ArrowLeft")).toBeCloseTo(-10, 0);
      await page.waitForTimeout(800);
      await remote(page, "Enter");
      await expect.poll(paused).toBe(true);
      await expect(controls(page)).toBeVisible();
      expect(await focused(page)).toBe("playPause");
      await remote(page, "Enter");
      await expect.poll(paused).toBe(false);
    });
  });
}

test.describe("TV browser that will not start by itself", () => {
  test.use({ userAgent: LG, viewport: { width: 1920, height: 1080 } });

  for (const late of [false, true]) test(late ? "an OK in the moment the film starts by itself does not pause it" : "says Press OK to play, and OK plays", async ({ page, context }) => {
    await context.addInitScript(() => {
      // Like a real browser: nothing starts until somebody has pressed a key
      // on the player, however often the page asks.
      const play = HTMLMediaElement.prototype.play;
      window.__mayPlay = false;
      addEventListener("keydown", () => { if (document.querySelector(".player-tap-to-start")) window.__mayPlay = true; }, true);
      HTMLMediaElement.prototype.play = function () {
        if (!window.__mayPlay && this.id === "videoPlayer") {
          return Promise.reject(new DOMException("needs a gesture", "NotAllowedError"));
        }
        return play.call(this);
      };
    });
    await installShow(context);
    await openSignedInHome(page, { expect });
    await page.locator('#home .home-poster-card[data-item-id="tt9000002"]').first().click();
    await page.locator('button[data-action="playDefault"]').click();
    const button = page.locator(".player-tap-to-start");
    await expect(button).toContainText("Press OK to play", { timeout: 20000 });
    if (late) {
      await page.locator("#videoPlayer").evaluate((node) => { window.__mayPlay = true; return node.play(); });
      await expect(button).toHaveCount(0);
    }
    await remote(page, "Enter");
    await expect(button).toBeHidden();
    await expect.poll(async () => (await video(page)).paused).toBe(false);
    if (late) {
      await page.waitForTimeout(1100);
      await remote(page, "Enter");
      await expect.poll(async () => (await video(page)).paused).toBe(true);
    }
  });
});

test.describe("Sleep timer", () => {
  const withClock = (context) => context.addInitScript(() => {
    const now = Date.now.bind(Date);
    window.__ahead = 0;
    Date.now = () => now() + window.__ahead;
  });
  const ahead = (page, minutes) => page.evaluate((value) => { window.__ahead += value * 60000; }, minutes);
  const notice = (page) => page.locator(".player-sleep-notice");

  test.describe("on a TV", () => {
    test.use({ userAgent: LG, viewport: { width: 1920, height: 1080 } });
    test("any key keeps the film going, and without one it pauses", async ({ page, context }) => {
      test.setTimeout(60000);
      await withClock(context);
      await playEpisode(page, context);
      const paused = () => page.locator("#videoPlayer").evaluate((node) => node.paused);
      await remote(page, "Back");
      await expectPutAway(page);
      await remote(page, "ArrowUp");
      expect(await focused(page)).toBe("playPause");
      for (let step = 0; step < 12 && (await focused(page)) !== "more"; step += 1) await remote(page, "ArrowRight");
      await remote(page, "Enter");
      await remote(page, "ArrowRight");
      expect(await focused(page)).toBe("sleepTimer");
      await remote(page, "Enter");
      await expect(page.locator('#player [data-action="sleepTimer"]').first()).toHaveText(/15 min/);
      expect(await focused(page)).toBe("sleepTimer");

      await ahead(page, 14.7);
      await expect(notice(page)).toBeVisible();
      await remote(page, "Enter");
      await expect(notice(page)).toHaveCount(0);
      expect(await paused()).toBe(false);

      await ahead(page, 15.1);
      await expect.poll(paused).toBe(true);
      await expect(notice(page)).toHaveCount(0);
    });
  });

  test.describe("on a phone", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    test("it can be set from the more menu", async ({ page, context }) => {
      test.setTimeout(60000);
      await withClock(context);
      await playEpisode(page, context);
      const open = async (selector) => expect(async () => {
        if (!(await page.locator(selector).first().isVisible())) await page.locator("#player").tap({ position: { x: 190, y: 200 }, timeout: 1000 });
        await expect(page.locator(selector).first()).toBeVisible({ timeout: 500 });
      }).toPass({ timeout: 10000 });
      await open('#player [data-action="more"]');
      await page.locator('#player [data-action="more"]').first().tap();
      const sleep = page.locator('.player-mobile-more-action[data-action="sleepTimer"]');
      await sleep.tap();
      await expect(sleep).toHaveText(/15 min/);
      for (let step = 0; step < 5; step += 1) await sleep.tap();
      await expect(sleep).toHaveText("Sleep after episode");
      if (process.env.SHOT) await page.screenshot({ path: "/tmp/sleep.png" });
      await sleep.tap();
      await expect(sleep).toHaveText("Sleep");

      // A tap on the picture in the last half minute only says "still awake".
      await sleep.tap();
      await ahead(page, 14.7);
      await expect(notice(page)).toBeVisible();
      await expect(sleep).toHaveText("Sleep 1 min");
      await expect(sleep).toHaveAccessibleName("Sleep timer: Sleep 1 min");
      const { x, y, width, height } = await sleep.boundingBox();
      await page.touchscreen.tap(190, 420);
      await page.touchscreen.tap(x + width / 2, y + height / 2);
      await expect(notice(page)).toHaveCount(0);
      await expect(sleep).toHaveText(/30 min/);
      expect((await video(page)).paused).toBe(false);
    });
  });
});
