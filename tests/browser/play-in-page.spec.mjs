import { test, expect } from "@playwright/test";
import { installFakeAccount, openSignedInHome } from "./fakeAccount.mjs";

// An MKV that this browser can't open by itself plays inside the page, started
// by one press of Play, on a source the page is allowed to read. Chromium
// stands in for Safari: the same Media Source path, forced on.
const MEDIA = "http://127.0.0.1:4373/media/multi-audio";
const REFUSED = "http://127.0.0.1:4373/cors-denied/media/multi-audio";
const ADDON = "https://sources.example";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";
const cors = { "access-control-allow-origin": "*" };

test.use({ userAgent: IPHONE, viewport: { width: 393, height: 852 }, hasTouch: true });

async function start(page, context, streams, { answerAfterMs = 0, addons = [] } = {}) {
  await installFakeAccount(context, { addons: [ADDON, ...addons], startsByItself: true });
  await context.addInitScript(() => {
    window.ManagedMediaSource = window.MediaSource;
  });
  const film = { id: "tt9000001", type: "movie", name: "Original Film", description: "A film." };
  await context.route(`${ADDON}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    const json = (body) => route.fulfill({ json: body, headers: cors });
    if (pathname === "/manifest.json")
      return json({
        id: "example.sources",
        version: "1.0.0",
        name: "Sources",
        types: ["movie"],
        idPrefixes: ["tt"],
        resources: ["catalog", "meta", "stream"],
        catalogs: [{ type: "movie", id: "films", name: "Films" }]
      });
    if (pathname.startsWith("/catalog/")) return json({ metas: [film] });
    if (pathname.startsWith("/meta/")) return json({ meta: film });
    await new Promise((resolve) => setTimeout(resolve, answerAfterMs));
    return json({ streams });
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send("Page.enable");
  const opened = [];
  cdp.on("Page.frameRequestedNavigation", (event) => opened.push(event.url));
  await openSignedInHome(page, { expect });
  await page.locator('#home .home-poster-card[data-item-id="tt9000001"]').first().click();
  await page.locator('button[data-action="playDefault"]').click();
  return opened;
}

const player = (page) =>
  page.locator("#videoPlayer").evaluate((video) => ({
    time: video.currentTime,
    width: video.videoWidth,
    blob: video.currentSrc.startsWith("blob:")
  }));

test("Play starts a usenet MKV inside the page and passes over links it may not read", async ({ page, context }) => {
  const opened = await start(page, context, [
    { name: "1080p [RD]", title: "Film 1080p WEB-DL DD+", url: `${REFUSED}/multi-audio.mkv` },
    { name: "4K (nzb)", title: "Film 2160p DTS-HD MA", url: `${MEDIA}/ac3-only.mkv` },
    { name: "1080p ⁽ⁿᶻᵇ⁾", title: "Film 1080p WEB-DL AAC", url: `${MEDIA}/multi-audio.mkv` }
  ]);
  await expect.poll(async () => (await player(page)).time, { timeout: 20000 }).toBeGreaterThan(0.3);
  expect(await player(page)).toMatchObject({ blob: true });
  expect(opened.filter((url) => url.startsWith("outplayer:"))).toEqual([]);
});

test("an account without subtitles still gets the full English ones from the file", async ({ page, context }) => {
  await context.addInitScript(() => {
    if (localStorage.getItem("playerSettings")) return;
    localStorage.setItem(
      "playerSettings",
      JSON.stringify({
        __profileScoped: true,
        version: 1,
        profiles: { 1: { subtitleStyle: { preferredLanguage: "off", useForcedSubtitles: false } } }
      })
    );
  });
  // The film is six seconds long: slow it down so its lines can be read.
  await context.addInitScript(() => {
    document.addEventListener("playing", (event) => (event.target.playbackRate = 0.1), true);
  });
  await start(page, context, [{ name: "1080p (nzb)", title: "Film 1080p WEB-DL", url: `${MEDIA}/subtitles.mkv` }]);
  await expect.poll(async () => (await player(page)).time, { timeout: 20000 }).toBeGreaterThan(0.2);
  const showing = () =>
    page.locator("#videoPlayer").evaluate((video) =>
      [...video.textTracks].filter((track) => track.mode === "showing").map((track) => [track.language, track.cues?.[0]?.text])
    );
  await expect.poll(showing, { timeout: 15000 }).toEqual([["en", expect.stringContaining("English line")]]);
});

test("when no source can play in the page, the player app opens", async ({ page, context }) => {
  const opened = await start(page, context, [
    { name: "1080p [RD]", title: "Film 1080p", url: `${REFUSED}/multi-audio.mkv` }
  ]);
  await expect.poll(() => opened.some((url) => url.startsWith("outplayer:")), { timeout: 20000 }).toBe(true);
});

test("the wait offers the list, and Back from the film goes to its page", async ({ page, context }) => {
  const sources = [
    { name: "1080p (nzb)", title: "Film 1080p WEB-DL AAC", url: `${MEDIA}/multi-audio.mkv` },
    { name: "720p (nzb)", title: "Film 720p WEB-DL AAC", url: `${MEDIA}/eac3-surround.mkv` }
  ];
  await start(page, context, sources, { answerAfterMs: 2500 });
  const choose = page.getByRole("button", { name: "Choose a source myself" });
  await expect(choose).toBeVisible();
  await choose.click();
  await expect(page.locator('#stream [data-action="playStream"]')).toHaveCount(2);
  await page.waitForTimeout(4000);
  expect((await player(page)).width).toBe(0);

  await page.goBack();
  await page.locator('button[data-action="playDefault"]').click();
  await expect.poll(async () => (await player(page)).width, { timeout: 20000 }).toBeGreaterThan(0);
  await page.goBack();
  await expect(page.locator('button[data-action="playDefault"]')).toBeVisible();
  await expect(page.locator('#stream [data-action="playStream"]').first()).toBeHidden();
});

test("no sources at all: the list says so instead of waiting for ever", async ({ page, context }) => {
  await start(page, context, []);
  await expect(page.getByRole("button", { name: "Choose a source myself" })).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator("#stream")).toContainText(/source|stream/i);
});

test("when an episode ends the next one starts by itself, and Back goes to the series", async ({ page, context }) => {
  const account = await installFakeAccount(context, { addons: [ADDON], startsByItself: true });
  await context.addInitScript(() => {
    window.ManagedMediaSource = window.MediaSource;
  });
  const show = { id: "tt9000002", type: "series", name: "Original Show", description: "A show." };
  const videos = [1, 2, 3].map((episode) => ({
    id: `tt9000002:1:${episode}`,
    title: `Part ${episode}`,
    season: 1,
    episode,
    released: `2020-01-0${episode}T00:00:00.000Z`
  }));
  // Part 2 was left halfway on another device.
  account.store.set("progress:1", [{
    content_id: show.id, content_type: "series", video_id: `${show.id}:1:2`, season: 1, episode: 2,
    position: 3000, duration: 6000, last_watched: Date.now() - 86400000, progress_key: `${show.id}_s1e2`
  }]);
  const asked = [];
  await context.route(`${ADDON}/**`, (route) => {
    const pathname = decodeURIComponent(new URL(route.request().url()).pathname);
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
    asked.push(pathname.match(/tt9000002:1:(\d)/)?.[1]);
    return json({
      streams: [
        { name: "1080p [RD]", title: "Show 1080p", url: `${REFUSED}/multi-audio.mkv` },
        { name: "1080p (nzb)", title: "Show 1080p AAC", url: `${MEDIA}/multi-audio.mkv?n=${asked.at(-1)}` }
      ]
    });
  });
  await openSignedInHome(page, { expect });
  await page.locator('#home .home-poster-card[data-item-id="tt9000002"]').first().click();
  await expect(page.locator('button[data-action="playDefault"]')).toContainText("Resume S1E2");
  await page.locator("#detail").getByText("Part 1", { exact: true }).first().click();
  await expect.poll(async () => (await player(page)).time, { timeout: 20000 }).toBeGreaterThan(0.3);
  // The film is six seconds long, so the next part follows shortly.
  await expect.poll(() => asked.includes("2"), { timeout: 20000 }).toBe(true);
  await page.evaluate(() => document.addEventListener("playing", (event) => (event.target.playbackRate = 0.1), true));
  // It goes on from where that device stopped, not from the start.
  await expect.poll(async () => (await player(page)).time, { timeout: 20000 }).toBeGreaterThan(2.5);
  await expect(page.locator("#player")).toContainText(/S1\s?E2|Part 2/);
  await page.goBack();
  await expect(page.locator('button[data-action="playDefault"]')).toBeVisible();
});

test("the subtitle menu names a subtitle add-on that does not answer", async ({ page, context }) => {
  await context.route("https://opensubtitles-v3.strem.io/**", (route) => route.abort());
  await start(page, context, [{ name: "1080p", title: "Film 1080p WEB-DL AAC", url: `${MEDIA}/multi-audio.mkv` }], {
    addons: ["https://opensubtitles-v3.strem.io"]
  });
  await expect.poll(async () => (await player(page)).time, { timeout: 20000 }).toBeGreaterThan(0.3);
  await page.locator("#player").click({ position: { x: 200, y: 200 } });
  await page.locator('#player [data-action="subtitleDialog"]').click({ force: true });
  await expect(page.locator(".player-subtitle-missing")).toContainText("isn't answering");
});
