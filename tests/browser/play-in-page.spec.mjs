import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { test, expect } from "@playwright/test";
import { fakeAccount, installFakeAccount, openSignedInHome } from "./fakeAccount.mjs";
import { fingerprintRestartCopy } from "../../app/alpha/js/core/player/playbackRestart.js";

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

async function start(page, context, streams, { answerAfterMs = 0, addons = [], progress = 0 } = {}) {
  await installFakeAccount(context, { addons: [ADDON, ...addons], startsByItself: true });
  if (progress) {
    await context.addInitScript((positionMs) => {
      const row = { profileId: "1", contentId: "tt9000001", contentType: "movie", positionMs, durationMs: 40000, updatedAt: Date.now() - 60000 };
      localStorage.setItem("watchProgressItems", JSON.stringify([row]));
    }, progress * 1000);
  }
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
  const playButton = page.locator('button[data-action="playDefault"]');
  if (progress) await expect(playButton).toContainText(/resume/i);
  await playButton.click();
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

test("a background restart waits for the profile PIN and uses newer progress", async ({ page, context }) => {
  const account = await installFakeAccount(context, { addons: [ADDON] });
  const itemId = "tt9000003";
  const fixtureUrl = `${MEDIA}/multi-audio.mkv`;
  const now = Date.now();
  const copyKey = await fingerprintRestartCopy({ addonId: "example.sources", url: fixtureUrl });
  await context.route("**/rest/v1/rpc/sync_pull_profile_locks", (route) =>
    route.fulfill({ json: [{ profile_index: 1, pin_enabled: true }], headers: cors })
  );
  let verified = false;
  await context.route("**/rest/v1/rpc/verify_profile_pin", (route) => {
    verified = route.request().postDataJSON().p_pin === "1234";
    return route.fulfill({ json: { unlocked: verified }, headers: cors });
  });
  let requestedCopy = false;
  await context.route(`${ADDON}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/manifest.json") {
      return route.fulfill({ json: {
        id: "example.sources", version: "1.0.0", name: "Sources", types: ["movie"],
        idPrefixes: ["tt"], resources: ["stream"], catalogs: []
      }, headers: cors });
    }
    requestedCopy = true;
    return route.fulfill({ json: { streams: [{ name: "Usenet 1080p", url: fixtureUrl }] }, headers: cors });
  });
  account.store.set("progress:1", [{
    content_id: itemId, content_type: "movie", position: 3100, duration: 6000,
    last_watched: now - 1000, progress_key: itemId
  }]);
  await context.addInitScript((checkpoint) => {
    window.ManagedMediaSource = window.MediaSource;
    if (sessionStorage.getItem("fixture-installed")) return;
    sessionStorage.setItem("fixture-installed", "1");
    sessionStorage.setItem("nuvio.playback.restart", JSON.stringify(checkpoint));
  }, {
    userId: fakeAccount.owner, accountId: fakeAccount.id, profileId: "1", itemId,
    itemType: "movie", copyKey, state: "paused", positionMs: 800,
    activityAt: now - 2500, hiddenAt: now - 500
  });

  await page.goto("/");
  await expect(page.locator('[data-overlay-root="pin"]')).toBeVisible();
  expect(requestedCopy).toBe(false);
  const pin = page.locator('[data-role="native-pin-input"]');
  await pin.fill("9999");
  await expect(page.getByText("Invalid PIN. Try again.")).toBeVisible();
  expect(requestedCopy).toBe(false);
  await pin.fill("1234");
  await expect.poll(() => verified).toBe(true);
  await expect.poll(async () => (await player(page)).time, { timeout: 20_000 }).toBeGreaterThan(2.5);
  await expect.poll(() => page.locator("#videoPlayer").evaluate((video) => video.paused)).toBe(true);
  expect(await page.evaluate(() => sessionStorage.getItem("nuvio.playback.restart"))).toBeNull();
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

test("the film's own picture subtitles are drawn over it, at its edges", async ({ page, context }) => {
  await context.addInitScript(() => {
    document.addEventListener("playing", (event) => (event.target.playbackRate = 0.1), true);
  });
  await start(page, context, [{ name: "1080p (nzb)", title: "Film 1080p BluRay", url: `${MEDIA}/picture-subtitles.mkv` }]);
  await expect.poll(async () => (await player(page)).time, { timeout: 20000 }).toBeGreaterThan(0.05);
  const jump = (seconds) => page.locator("#videoPlayer").evaluate((video, to) => (video.currentTime = to), seconds);
  const drawn = () =>
    page.evaluate(() => {
      const video = document.querySelector("#videoPlayer").getBoundingClientRect();
      return [...document.querySelectorAll("#playerPictureSubtitles canvas")].map((canvas) => {
        const box = canvas.getBoundingClientRect();
        const middle = canvas.getContext("2d").getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data;
        return {
          white: Math.min(...middle) > 240,
          low: box.top > video.top + video.height / 2,
          inside: box.left >= 0 && box.right <= innerWidth && box.top >= video.top && box.bottom <= video.bottom,
          large: box.height > 12,
          size: [canvas.width, canvas.height]
        };
      });
    });
  const line = { white: true, low: true, inside: true, large: true };
  // English comes by itself; the Spanish track is there too.
  await jump(1);
  await expect.poll(drawn, { timeout: 15000 }).toEqual([{ ...line, size: [600, 60] }]);
  await jump(2.8);
  await expect.poll(drawn).toEqual([]);
  await jump(3.5);
  await expect.poll(drawn).toEqual([{ ...line, low: false, size: [400, 60] }, { ...line, size: [800, 60] }]);
  // Back to a line that was read before.
  await jump(1.5);
  await expect.poll(drawn).toEqual([{ ...line, size: [600, 60] }]);
});

test("when no source can play in the page, the player app opens", async ({ page, context }) => {
  const opened = await start(page, context, [
    { name: "1080p [RD]", title: "Film 1080p", url: `${REFUSED}/multi-audio.mkv` }
  ]);
  await expect.poll(() => opened.some((url) => url.startsWith("outplayer:")), { timeout: 20000 }).toBe(true);
});

test("a usenet source refused by fetch stays on the source list", async ({ page, context }) => {
  const opened = await start(page, context, [
    { name: "1080p (nzb)", title: "Film 1080p", url: `${REFUSED}/multi-audio.mkv` }
  ]);
  await expect(page.getByText("The selected file could not be reached.", { exact: false })).toBeVisible();
  await expect(page.locator('#stream [data-action="playStream"]')).toBeVisible();
  expect(opened.some((url) => url.startsWith("outplayer:"))).toBe(false);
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

test("an add-on's ASS subtitle shows its lines, one that does not load says so, and the report tells", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const SUBS = "https://subs.example";
  const ass = "[Script Info]\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:00.00,0:00:06.00,Default,,0,0,0,,{\\i1}A line\\Nand more\n";
  await context.route(`${SUBS}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/manifest.json")
      return route.fulfill({ headers: cors, json: { id: "example.subs", version: "1.0.0", name: "Subs", types: ["movie"], resources: ["subtitles"], catalogs: [] } });
    if (pathname === "/gone.srt") return route.fulfill({ status: 404, headers: cors });
    if (pathname === "/film.ass") return route.fulfill({ headers: cors, contentType: "text/plain", body: ass });
    return route.fulfill({ headers: cors, json: { subtitles: [
      { id: "gone", lang: "eng", url: `${SUBS}/gone.srt` }, { id: "ass", lang: "eng", url: `${SUBS}/film.ass` }
    ] } });
  });
  await context.addInitScript(() => {
    document.addEventListener("playing", (event) => (event.target.playbackRate = 0.1), true);
  });
  await start(page, context, [{ name: "1080p (nzb)", title: "Film 1080p WEB-DL AAC", url: `${MEDIA}/multi-audio.mkv` }], { addons: [SUBS] });
  // The first does not load, so the player takes the next by itself.
  const showing = () => page.locator("#videoPlayer").evaluate((video) =>
    [...video.textTracks].filter((track) => track.mode === "showing").map((track) => track.cues?.[0]?.text.replace(/<[^>]*>/g, "")));
  await expect.poll(showing, { timeout: 20000 }).toEqual(["A line\nand more"]);
  const report = await copyPlayerReport(page);
  expect(report).toContain("Subtitle: Subs, eng, failed (HTTP 404)");
  expect(report).toContain("Subtitle: Subs, eng, ASS 1 lines");
  expect(report).not.toContain("subs.example");
});

const FILM = gunzipSync(readFileSync(new URL("../fixtures/media/breaks/film.mkv.gz", import.meta.url)));
// The index at the very end stays readable; only film data goes missing.
const isMissing = (start, end) => end > FILM.length * 0.6 && start < FILM.length * 0.98;
const nzb = (name) => ({ name: "1080p (nzb)", title: `Film 1080p WEB-DL AAC ${name}`, url: `https://nzb.example/${name}`, behaviorHints: { filename: `${name}.mkv` } });

/** Serves the film by ranges; `answer(name, start, end)` may return a status to fail with, or a promise. */
async function serveCopies(context, answer) {
  const asked = [];
  await context.route("https://nzb.example/**", async (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    const headers = { ...cors, "access-control-expose-headers": "content-range,content-length", "accept-ranges": "bytes", "content-type": "video/x-matroska" };
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: { ...headers, "access-control-allow-headers": "range" } });
    const [, from = "0", to = ""] = /bytes=(\d+)-(\d*)/.exec(route.request().headers().range || "") || [];
    const start = Number(from), end = Math.min(FILM.length - 1, to ? Number(to) : FILM.length - 1);
    if (!asked.includes(name)) asked.push(name);
    const status = await answer(name, start, end);
    if (status) return route.fulfill({ status, headers }).catch(() => {});
    return route.fulfill({ status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${FILM.length}` }, body: FILM.subarray(start, end + 1) }).catch(() => {});
  });
  return asked;
}

async function copyPlayerReport(page) {
  await page.locator("#player").click({ position: { x: 200, y: 200 } });
  await page.locator('#player [data-action="source"]').first().click({ force: true });
  await page.getByRole("button", { name: "Copy report", exact: true }).click();
  return page.evaluate(() => navigator.clipboard.readText());
}

test("the report lists failed startup copies before the one that played", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const failures = [];
  await serveCopies(context, (name) => {
    if (name === "playable") return 0;
    failures.push(name);
    return name === "private-first" ? 404 : 503;
  });
  await start(page, context, [nzb("private-first"), nzb("private-second"), nzb("playable")]);
  await expect.poll(async () => (await player(page)).time, { timeout: 20_000 }).toBeGreaterThan(0.3);
  const report = await copyPlayerReport(page);
  expect(report).toMatch(/Failed copy 1[\s\S]*HTTP 404[\s\S]*Failed copy 2[\s\S]*HTTP 503/);
  expect(report).not.toMatch(/https?:|nzb\.example|private-first|private-second|playable\.mkv/);
  expect(failures).toEqual(["private-first", "private-second"]);
});

test("a copy that breaks halfway gives way to the next one at the same place, and is not tried again", async ({ page, context }) => {
  test.setTimeout(90000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  let broken = false;
  // The second half of the first copy never comes: first slowly, then not at all.
  const asked = await serveCopies(context, async (name, start, end) => {
    if (name === "dead") return 404;
    if (name !== "first" || !isMissing(start, end)) return 0;
    while (!broken) await new Promise((resolve) => setTimeout(resolve, 100));
    return 404;
  });
  const opened = await start(page, context, [nzb("first"), nzb("dead"), nzb("second")]);
  await expect.poll(async () => (await player(page)).time, { timeout: 20000 }).toBeGreaterThan(4);
  expect(asked).toEqual(["first"]);
  const stoppedAt = (await player(page)).time;
  broken = true;
  await expect.poll(() => asked.includes("second"), { timeout: 40000 }).toBe(true);
  // Moving again: the first moment that counts is already past where it stopped.
  // Another copy can come with a new video element, so it is looked up each time.
  const resumedAt = await page.evaluate(() => new Promise((resolve) => {
    let last = -1;
    const timer = setInterval(() => {
      const video = document.getElementById("videoPlayer");
      if (!video.paused && video.readyState >= 3 && last > 0.2 && video.currentTime > last) { clearInterval(timer); resolve(video.currentTime); }
      last = video.currentTime;
    }, 100);
  }));
  expect(resumedAt).toBeGreaterThan(stoppedAt - 1);
  expect(resumedAt).toBeLessThan(35);
  await expect.poll(() => page.locator("#videoPlayer").evaluate((video) => !video.paused)).toBe(true);
  expect(asked).toEqual(["first", "dead", "second"]);
  expect(opened.filter((url) => url.startsWith("outplayer:"))).toEqual([]);
  const kept = await page.evaluate(() => localStorage.failedCopies);
  expect(Object.keys(JSON.parse(kept))).toHaveLength(1);
  expect(kept).not.toMatch(/first|nzb/);
  const report = await copyPlayerReport(page);
  expect(report).toMatch(/Failed copy 1[\s\S]*Result: [^\n]+[\s\S]*Failed copy 2[\s\S]*HTTP 404/);
  expect(report).not.toMatch(/https?:|nzb\.example|first\.mkv|dead\.mkv/);
});

for (const paused of [false, true]) {
  test(`a jump made while the connection is away stays${paused ? ", and a paused film stays paused" : ""}`, async ({ page, context }) => {
    test.setTimeout(90000);
    let away = false, back = false;
    await serveCopies(context, async (name, start, end) => (away || (!back && isMissing(start, end)) ? 503 : 0));
    await start(page, context, [nzb("only")]);
    await expect.poll(async () => (await player(page)).time, { timeout: 20000 }).toBeGreaterThan(6);
    const session = () => page.locator("#videoPlayer").evaluate((video) => video.currentSrc);
    const before = await session();
    away = true;
    // The running read gives up after about 16 seconds; then every start waits.
    await page.locator("#videoPlayer").evaluate((video) => video.pause());
    await page.waitForTimeout(18000);
    expect(await session()).toBe(before);
    await page.locator("#videoPlayer").evaluate((video, hold) => { if (!hold) void video.play(); video.currentTime = 15; }, paused);
    await page.waitForTimeout(500);
    away = false; back = true;
    await expect.poll(session, { timeout: 20000 }).not.toBe(before);
    await expect.poll(() => page.locator("#videoPlayer").evaluate((video) => video.readyState), { timeout: 15000 }).toBeGreaterThan(2);
    const now = await page.locator("#videoPlayer").evaluate((video) => [video.currentTime, video.paused]);
    expect(now[0]).toBeGreaterThan(14);
    await page.waitForTimeout(1500);
    const later = await page.locator("#videoPlayer").evaluate((video) => [video.currentTime, video.paused]);
    expect(later[1]).toBe(paused);
    if (paused) expect(later[0]).toBeCloseTo(15, 0);
    else expect(later[0]).toBeGreaterThan(now[0]);
  });
}

test("a jump back shows a picture at once, also where the browser can hold little film", async ({ page, context }) => {
  test.setTimeout(60000);
  // An iPhone holds only so much; what was read further on filled all of it.
  await context.addInitScript(() => {
    const append = SourceBuffer.prototype.appendBuffer;
    SourceBuffer.prototype.appendBuffer = function (bytes) {
      let held = 0;
      for (let index = 0; index < this.buffered.length; index += 1) held += this.buffered.end(index) - this.buffered.start(index);
      if (held > 12) throw new DOMException("full", "QuotaExceededError");
      return append.call(this, bytes);
    };
  });
  await serveCopies(context, async () => 0);
  await start(page, context, [nzb("only")]);
  await expect.poll(async () => (await player(page)).time, { timeout: 20000 }).toBeGreaterThan(1);
  const jump = (to) => page.locator("#videoPlayer").evaluate((video, time) => { video.currentTime = time; }, to);
  await jump(25);
  await expect.poll(async () => (await player(page)).time, { timeout: 15000 }).toBeGreaterThan(27);
  const source = await page.locator("#videoPlayer").evaluate((video) => video.currentSrc);
  await jump(10);
  await expect.poll(async () => (await player(page)).time, { timeout: 3000 }).toBeGreaterThan(10.3);
  await page.waitForTimeout(3000);
  expect(await page.locator("#videoPlayer").evaluate((video) => [video.currentSrc, video.currentTime > 12])).toEqual([source, true]);
});

test("when the connection is gone, no other copy is spent on it", async ({ page, context }) => {
  let broken = false;
  const asked = await serveCopies(context, async (name, start, end) => {
    if (!isMissing(start, end)) return 0;
    while (!broken) await new Promise((resolve) => setTimeout(resolve, 100));
    return 404;
  });
  await start(page, context, [nzb("first"), nzb("second")]);
  await expect.poll(async () => (await player(page)).time, { timeout: 20000 }).toBeGreaterThan(1);
  await context.route("**/nuvio.env.js", (route) => route.abort());
  broken = true;
  await page.waitForTimeout(9000);
  expect(asked).toEqual(["first"]);
});

// What iPhone does (measured in tests/safari): without a tap a video starts only
// while it is silent, and turning its sound on pauses it.
async function needATapForSound(context) {
  await context.addInitScript(() => {
    const media = HTMLMediaElement.prototype;
    const play = media.play;
    const { get, set } = Object.getOwnPropertyDescriptor(media, "muted");
    let tapped = false;
    addEventListener("click", ({ target }) => (tapped = Boolean(target.closest?.(".player-tap-to-start"))), true);
    media.play = function () {
      if (!this.muted && !tapped) {
        this.pause();
        return Promise.reject(new DOMException("The request is not allowed by the user agent", "NotAllowedError"));
      }
      return play.call(this);
    };
    Object.defineProperty(media, "muted", {
      configurable: true,
      get,
      set(value) {
        const silent = get.call(this);
        set.call(this, value);
        if (silent && !value && !tapped) this.pause();
      }
    });
  });
}

test("where sound needs a tap, the player asks for it instead of loading for ever", async ({ page, context }) => {
  await needATapForSound(context);
  await serveCopies(context, () => 0);
  await start(page, context, [nzb("first")]);
  const button = page.locator(".player-tap-to-start");
  await expect(button).toBeVisible({ timeout: 15000 });
  await button.click();
  await expect.poll(async () => (await player(page)).time).toBeGreaterThan(2);
  expect(await page.locator("#videoPlayer").evaluate((video) => [video.paused, video.muted])).toEqual([false, false]);
  await expect(button).toHaveCount(0);
});

test("a saved place is read from there, not from the start of the film", async ({ page, context }) => {
  const read = [];
  await serveCopies(context, (name, start) => (read.push(start), 0));
  await start(page, context, [nzb("first")], { progress: 30 });
  await expect.poll(async () => (await player(page)).time, { timeout: 20000 }).toBeGreaterThan(30.5);
  const early = read.filter((start) => start > FILM.length * 0.1 && start < FILM.length * 0.6);
  expect(early).toEqual([]);
});

test("fingers work the picture as in the Nuvio app", async ({ page, context }) => {
  await serveCopies(context, () => 0);
  await start(page, context, [nzb("first")]);
  await expect.poll(async () => (await player(page)).time, { timeout: 20000 }).toBeGreaterThan(1);
  const cdp = await context.newCDPSession(page);
  const touch = (type, x) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: x === undefined ? [] : [{ x, y: 300 }] });
  const tap = async (x, times = 1) => {
    for (let i = 0; i < times; i += 1) {
      await touch("touchStart", x);
      await touch("touchEnd");
    }
  };
  const film = () => page.locator("#videoPlayer").evaluate((video) => ({ time: video.currentTime, paused: video.paused }));
  const controls = page.locator("#player .player-controls-overlay");
  await expect(controls).toHaveClass(/hidden/, { timeout: 10000 });

  await tap(196);
  await expect(controls).not.toHaveClass(/hidden/);
  await tap(196);
  await expect(controls).toHaveClass(/hidden/, { timeout: 1500 });
  expect((await film()).paused).toBe(false);

  await tap(196, 2);
  await expect.poll(async () => (await film()).paused).toBe(true);
  // Long enough for the title card that covers a paused film.
  await page.waitForTimeout(7000);
  await page.screenshot({ path: "test-results/paused.png" });
  await tap(196, 2);
  await expect.poll(async () => (await film()).paused).toBe(false);

  let before = (await film()).time;
  await tap(330, 2);
  await expect.poll(async () => (await film()).time - before).toBeGreaterThan(9);
  before = (await film()).time;
  await touch("touchStart", 300);
  for (const x of [270, 240, 210, 180]) await touch("touchMove", x);
  await expect(page.locator("#playerGestureFeedback")).toContainText(/\(−0:1\d\)/);
  await touch("touchEnd");
  await expect.poll(async () => before - (await film()).time).toBeGreaterThan(Math.min(12, before - 4));
  expect((await film()).paused).toBe(false);
});

test("a film that takes long offers its report right on the waiting picture", async ({ page, context }) => {
  // The look at the source gives up after 20 seconds, then the player waits.
  test.setTimeout(70000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  // No answer at all: left open on purpose.
  await context.route("https://slow.example/**", () => {});
  await start(page, context, [{ name: "1080p (nzb)", title: "Film 1080p WEB-DL AAC", url: "https://slow.example/film.mkv" }]);
  await expect(page.locator("#player")).toBeVisible({ timeout: 30000 });
  const report = page.locator("[data-copy-loading-report]");
  await expect(report).toBeHidden();
  await expect(report).toBeVisible({ timeout: 15000 });
  await page.screenshot({ path: "/tmp/loading-report.png" });
  await report.tap();
  await expect(report).toHaveText("Playback report copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("Nuvio");
  await context.unrouteAll({ behavior: "ignoreErrors" });
});
