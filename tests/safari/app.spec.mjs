import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { test, expect } from "@playwright/test";
import { installFakeAccount, openSignedInHome } from "../browser/fakeAccount.mjs";

// From Home to a playing film in Apple's engine, with nothing forced on.
const MEDIA = "http://127.0.0.1:4373/media/multi-audio";
const ADDON = "https://sources.example";
const cors = { "access-control-allow-origin": "*" };
const FILM = gunzipSync(readFileSync(new URL("../fixtures/media/breaks/film.mkv.gz", import.meta.url)));

const cases = [
  { name: "film", url: "https://nzb.example/film.mkv", least: 2 },
  { name: "film from a saved place", url: "https://nzb.example/film.mkv", least: 14, saved: 12 },
  { name: "film with subtitles inside", url: `${MEDIA}/subtitles.mkv`, least: 1 },
  { name: "AC-3 sound", url: `${MEDIA}/ac3-only.mkv`, least: 1 },
  { name: "TrueHD sound", url: `${MEDIA}/dts-truehd.mkv`, least: 1 }
];

for (const { name, url, least, saved } of cases) {
  test(name, async ({ page, context }) => {
    const account = await installFakeAccount(context, { addons: [ADDON], startsByItself: true });
    const id = "tt9000001";
    if (saved) {
      account.store.set("progress:1", [{ content_id: id, content_type: "movie", video_id: id, position: saved * 1000, duration: 40000, last_watched: Date.now() - 60000, progress_key: id }]);
    }
    const film = { id, type: "movie", name: "Original Film", description: "A film." };
    await context.route(`${ADDON}/**`, (route) => {
      const { pathname } = new URL(route.request().url());
      const json = (body) => route.fulfill({ json: body, headers: cors });
      if (pathname === "/manifest.json") return json({ id: "example.sources", version: "1.0.0", name: "Sources", types: ["movie"], idPrefixes: ["tt"], resources: ["catalog", "meta", "stream"], catalogs: [{ type: "movie", id: "films", name: "Films" }] });
      if (pathname.startsWith("/catalog/")) return json({ metas: [film] });
      if (pathname.startsWith("/meta/")) return json({ meta: film });
      return json({ streams: [{ name: "1080p (nzb)", title: "Film 1080p WEB-DL", url }] });
    });
    await context.route("https://nzb.example/**", (route) => {
      const headers = { ...cors, "access-control-expose-headers": "*", "accept-ranges": "bytes", "content-type": "video/x-matroska" };
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: { ...headers, "access-control-allow-headers": "*" } });
      const [, from = "0", to = ""] = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range || "") || [];
      const start = Number(from);
      const end = Math.min(FILM.length - 1, to ? Number(to) : FILM.length - 1);
      return route.fulfill({ status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${FILM.length}` }, body: FILM.subarray(start, end + 1) }).catch(() => {});
    });
    const said = [];
    page.on("console", (message) => /warn|error/.test(message.type()) && said.push(message.text().slice(0, 200)));
    await context.addInitScript(() => {
      window.__events = [];
      const start = Date.now();
      for (const type of ["loadstart", "loadedmetadata", "loadeddata", "canplay", "play", "playing", "pause", "waiting", "stalled", "seeking", "seeked", "emptied", "error", "ratechange"]) {
        document.addEventListener(type, (event) => {
          if (event.target?.id === "videoPlayer") window.__events.push(`${((Date.now() - start) / 1000).toFixed(1)} ${type}@${event.target.currentTime.toFixed(1)}/${event.target.readyState}`);
        }, true);
      }
    });
    await openSignedInHome(page, { expect });
    await page.locator(`#home .home-poster-card[data-item-id="${id}"]`).first().click();
    await page.locator('button[data-action="playDefault"]').click();
    const look = () => page.locator("#videoPlayer").evaluate((video) => ({
      time: video.currentTime, state: video.readyState, network: video.networkState, paused: video.paused, muted: video.muted,
      source: video.currentSrc.slice(0, 5), error: video.error?.message || "",
      tracks: [...video.textTracks].map((track) => `${track.kind} ${track.language} ${track.mode} ${track.cues?.length ?? "-"}`),
      elements: [...video.querySelectorAll("track")].map((track) => `${track.readyState} ${track.src.slice(0, 5)}`),
      sound: video.audioTracks ? [...video.audioTracks].map((track) => track.enabled) : "none",
      managed: typeof ManagedMediaSource, loading: Boolean(document.querySelector("#playerUiRoot .player-loading, #playerLoading:not([hidden])")),
      events: window.__events.slice(-30).join(" | ")
    }));
    try {
      await expect.poll(async () => (await look()).time, { timeout: 25000 }).toBeGreaterThan(least);
      console.log(`PASS ${name}: ${JSON.stringify(await look())}`);
    } catch (error) {
      console.log(`FAIL ${name}: ${JSON.stringify(await look())}\n  said: ${said.slice(-12).join("\n        ")}`);
      throw error;
    }
  });
}
