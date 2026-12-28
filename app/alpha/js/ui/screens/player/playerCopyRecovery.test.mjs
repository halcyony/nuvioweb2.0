import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PlayerController } from "../../../core/player/playerController.js";
import { LocalStore } from "../../../core/storage/localStore.js";
import { PlayerSettingsStore } from "../../../data/local/playerSettingsStore.js";
import { PlayerScreen } from "./playerScreen.js";

globalThis.__NUVIO_PLATFORM__ = "browser";

const copies = [
  { title: "Usenet 1080p AAC", url: "https://example.invalid/a.mkv" },
  { title: "Usenet 1080p AAC", url: "https://example.invalid/b.mkv" }
];

function createScreen(overrides) {
  // Stub drawing and playback setup. Keep the source choice and resume logic.
  const screen = Object.assign(Object.create(PlayerScreen), {
    params: { itemType: "movie" },
    activePlaybackUrl: copies[0].url,
    currentStreamIndex: 0,
    streamCandidates: copies,
    silentAudioFallbackAttempts: new Set(),
    isActiveMountToken: () => true,
    isExternalFrameMode: () => false,
    getPlaybackSourceContext: () => null,
    isCurrentSourceLikelyHls: () => false,
    buildPlaybackContext: () => ({}),
    ...overrides
  });
  for (const method of [
    "clearStartupError", "updateLoadingVisibility", "clearBufferingSpinnerTimer",
    "enableStartupAudioGate", "cancelSeekPreview", "clearPlaybackStallGuard",
    "clearSubtitleCueStyleBindings", "closeSourcesPanel", "clearStartupAudioPreferenceRetry",
    "releaseOfflineSubtitleObjectUrls", "clearMountedExternalSubtitleTracks",
    "replaceBrowserMediaSession", "clearTrackDiscoveryTimer", "resetPictureInPictureAvailability",
    "loadSubtitles", "loadManifestTrackDataForCurrentStream", "startTrackDiscoveryWindow",
    "updateModalBackdrop", "renderSubtitleDialog", "renderAudioDialog", "renderSpeedDialog",
    "refreshTrackDialogs", "updateUiTick", "setControlsVisible", "schedulePlaybackStallGuard",
    "markPlaybackProgress"
  ]) screen[method] = () => {};
  return screen;
}

test("manual source choice after the recovery deadline keeps the detached position", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const video = {
    currentTime: 644,
    readyState: 4,
    pause() { this.paused = true; },
    removeAttribute() {},
    load() { this.currentTime = 0; this.readyState = 0; }
  };
  const savedPositions = [];
  const player = Object.assign(Object.create(PlayerController), {
    canRecoverPlayback: true,
    currentItemId: "fixture",
    video,
    emitVideoEvent() {},
    flushProgress(positionMs) { savedPositions.push(positionMs); }
  });
  const getCurrentTime = PlayerController.getCurrentTimeSeconds.bind(player);
  t.mock.method(PlayerController, "getCurrentTimeSeconds", getCurrentTime);
  const signal = player.beginPlaybackRecovery();
  t.mock.timers.tick(90_000);
  assert.equal(signal.aborted, true);
  assert.equal(video.currentTime, 0);
  await player.flushCurrentProgress();
  assert.deepEqual(savedPositions, [644_000]);
  for (const copy of copies) {
    const screen = createScreen({
      startPlayerControllerPlayback() {
        assert.equal(this.pendingPlaybackRestore?.timeSeconds, 644);
      }
    });
    await screen.playStreamByUrl(copy.url, { preservePlaybackState: true, resetSilentAudioState: false });
  }
  assert.equal(player.seekToSeconds(0), true);
  assert.equal(player.getCurrentTimeSeconds(), 0);
});

async function checkCopySearch(t, { nextPosition, pauseAfterStart }) {
  const fixture = await readFile(new URL("../../../../../../tests/fixtures/media/multi-audio/multi-audio.mkv", import.meta.url));
  const oldMediaSource = Object.getOwnPropertyDescriptor(globalThis, "MediaSource");
  Object.defineProperty(globalThis, "MediaSource", { configurable: true, value: { isTypeSupported: () => true } });
  t.after(() => oldMediaSource ? Object.defineProperty(globalThis, "MediaSource", oldMediaSource) : delete globalThis.MediaSource);
  t.mock.method(PlayerSettingsStore, "get", () => ({ webStartsByItself: true, defaultPlayer: "internal" }));
  t.mock.method(LocalStore, "get", (_key, fallback) => fallback);
  t.mock.method(LocalStore, "set", () => {});
  const recovery = new AbortController();
  t.mock.method(PlayerController, "beginPlaybackRecovery", () => recovery.signal);
  let finishFirstRead;
  let beginFirstRead;
  const firstRead = new Promise((resolve) => { beginFirstRead = resolve; });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "./nuvio.env.js") return new Response("fixture");
    assert.equal(url, copies[1].url);
    if (!finishFirstRead) {
      await new Promise((resolve) => { finishFirstRead = resolve; beginFirstRead(); });
    }
    const [, startText, endText] = /^bytes=(\d+)-(\d+)$/.exec(options.headers.Range);
    const start = Number(startText);
    const end = Math.min(Number(endText), fixture.length - 1);
    return new Response(fixture.subarray(start, end + 1), {
      status: 206,
      headers: { "Content-Range": `bytes ${start}-${end}/${fixture.length}` }
    });
  });

  let position = 610;
  const switched = [];
  const screen = createScreen({
    paused: false,
    copiesTried: 0,
    hasPresentedPlaybackFrame: true,
    failedPlaybackReports: [],
    getPlaybackCurrentSeconds: () => position,
    startPlayerControllerPlayback(url, { startPaused }) {
      switched.push({ url, startPaused, ...this.pendingPlaybackRestore });
    }
  });
  assert.equal(screen.tryNextCopy(), true);
  await firstRead;
  position = nextPosition;
  screen.paused = pauseAfterStart;
  finishFirstRead();
  for (let turn = 0; screen.nextCopySearch && turn < 100; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(screen.nextCopySearch, null);
  assert.equal(switched.length, 1);
  assert.equal(switched[0].url, copies[1].url);
  assert.equal(switched[0].timeSeconds, nextPosition);
  assert.equal(switched[0].paused, pauseAfterStart);
  assert.equal(switched[0].startPaused, pauseAfterStart);
  assert.equal(screen.pendingPlaybackRestore.timeSeconds, nextPosition);
  assert.equal(screen.pendingPlaybackRestore.paused, pauseAfterStart);
}

test("buffered playback does not cancel a slow search for a working copy", { timeout: 5000 }, (t) =>
  checkCopySearch(t, { nextPosition: 630, pauseAfterStart: false }));

test("a copy switch uses the latest rewind and pause", { timeout: 5000 }, (t) =>
  checkCopySearch(t, { nextPosition: 300, pauseAfterStart: true }));

test("a paused film whose next copy waits for Play is not taken for a stall", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(PlayerController, "getPlaybackReadyState", () => 1);
  t.mock.method(PlayerController, "getAlternativePlaybackEngine", () => null);
  const outcome = (startPaused) => {
    let searches = 0;
    PlayerController.playbackStartPaused = startPaused;
    const screen = createScreen({
      paused: startPaused,
      loadingVisible: true,
      hasPresentedPlaybackFrame: false,
      schedulePlaybackStallGuard: PlayerScreen.schedulePlaybackStallGuard,
      markPlaybackPresentedAfterAdvance: () => false,
      updateMediaSessionPlaybackState() {},
      tryNextCopy() { searches += 1; return true; }
    });
    screen.schedulePlaybackStallGuard = PlayerScreen.schedulePlaybackStallGuard;
    screen.schedulePlaybackStallGuard({ timeoutMs: 10 });
    t.mock.timers.tick(10);
    return { searches, loading: screen.loadingVisible };
  };
  t.after(() => { PlayerController.playbackStartPaused = false; });
  assert.deepEqual(outcome(false), { searches: 1, loading: true });
  assert.deepEqual(outcome(true), { searches: 0, loading: false });
});
