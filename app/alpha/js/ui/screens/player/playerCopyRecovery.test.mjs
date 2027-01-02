import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PlayerController } from "../../../core/player/playerController.js";
import { MAX_OTHER_SOURCES } from "../../../core/streams/playHere.js";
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

function enableMediaSource(t) {
  const oldMediaSource = Object.getOwnPropertyDescriptor(globalThis, "MediaSource");
  Object.defineProperty(globalThis, "MediaSource", { configurable: true, value: { isTypeSupported: () => true } });
  t.after(() => oldMediaSource ? Object.defineProperty(globalThis, "MediaSource", oldMediaSource) : delete globalThis.MediaSource);
}

async function checkCopySearch(t, { nextPosition, pauseAfterStart }) {
  const fixture = await readFile(new URL("../../../../../../tests/fixtures/media/multi-audio/multi-audio.mkv", import.meta.url));
  enableMediaSource(t);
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

function gatedPlayer(t, overrides = {}) {
  const calls = [];
  const player = Object.assign(Object.create(PlayerController), {
    video: { currentTime: 0, readyState: 0, paused: true, muted: false, play() { calls.push("play"); this.paused = false; return Promise.resolve(); }, pause() { calls.push("pause"); this.paused = true; } },
    startupAudioGateActive: true,
    startupAudioGatePausesPlayback: true,
    playbackRecovery: null,
    progressSaveTimer: null,
    recoveryExpiryPosition: null,
    emitVideoEvent() {},
    flushProgress() {},
    flushCurrentProgress() {},
    releaseExternalPlaybackOwnership() {},
    ...overrides
  });
  t.after(() => player.stopProgressSaveTimer());
  return { player, calls };
}

test("Play starts a copy that was chosen while paused and has loaded nothing", async (t) => {
  const held = gatedPlayer(t, { playbackStartPaused: true });
  held.player.resume();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(held.calls[0], "play");
  // The gate still decides when a source that did start is heard.
  const started = gatedPlayer(t, { playbackStartPaused: false });
  started.player.resume();
  assert.deepEqual(started.calls, []);
});

test("Play before the place is restored is not undone by the restore", (t) => {
  t.mock.method(PlayerController, "resume", () => {});
  const pause = t.mock.method(PlayerController, "pause", () => {});
  t.mock.method(PlayerController, "finishProgressRestore", () => {});
  const restore = { timeSeconds: 620, paused: true };
  const screen = createScreen({
    paused: true,
    pendingPlaybackRestore: restore,
    getPlaybackCurrentSeconds: () => 620,
    dismissPauseOverlay() {}, updateMediaSessionPlaybackState() {}, renderControlButtons() {}
  });
  screen.togglePause();
  screen.finalizePendingPlaybackRestore(restore);
  assert.equal(pause.mock.callCount(), 0);
  assert.equal(screen.paused, false);
});

test("a source picked after the recovery limit plays and is saved regularly", async (t) => {
  t.mock.method(PlayerController, "getCurrentTimeSeconds", () => 644);
  const pickedPaused = async (stoppedAt) => {
    PlayerController.recoveryExpiryPosition = stoppedAt;
    let paused;
    const screen = createScreen({ paused: true, startPlayerControllerPlayback() { paused = this.pendingPlaybackRestore.paused; } });
    await screen.playStreamByUrl(copies[1].url, { preservePlaybackState: true, resetSilentAudioState: false });
    return paused;
  };
  t.after(() => { PlayerController.recoveryExpiryPosition = null; });
  assert.equal(await pickedPaused(644), false);
  // Paused by the viewer: stays paused.
  assert.equal(await pickedPaused(null), true);

  const { player, calls } = gatedPlayer(t, { playbackStartPaused: false });
  player.setStartupAudioGate(false);
  assert.deepEqual(calls, ["play"]);
  assert.ok(player.progressSaveTimer);
});

test("the last of Play and Pause counts while the next copy still loads", async (t) => {
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const run = async (presses) => {
    const { player, calls } = gatedPlayer(t, { playbackStartPaused: true });
    const mocks = ["resume", "pause"].map((name) => {
      const original = PlayerController[name];
      return t.mock.method(PlayerController, name, () => original.call(player));
    });
    mocks.push(t.mock.method(PlayerController, "finishProgressRestore", () => {}));
    const restore = { timeSeconds: 620, paused: true };
    const screen = createScreen({
      paused: true,
      pendingPlaybackRestore: restore,
      getPlaybackCurrentSeconds: () => 620,
      dismissPauseOverlay() {}, schedulePauseOverlay() {}, updateMediaSessionPlaybackState() {}, renderControlButtons() {}
    });
    for (let press = 0; press < presses; press += 1) screen.togglePause();
    await settle();
    screen.finalizePendingPlaybackRestore(restore);
    player.setStartupAudioGate(false);
    await settle();
    mocks.forEach((mock) => mock.mock.restore());
    return { shown: screen.paused, film: player.video.paused, last: calls.at(-1) };
  };
  assert.deepEqual(await run(1), { shown: false, film: false, last: "play" });
  assert.deepEqual(await run(2), { shown: true, film: true, last: "pause" });
  assert.deepEqual(await run(3), { shown: false, film: false, last: "play" });
});

test("presses while nothing has loaded never end the restore of the place", (t) => {
  // As a browser does: an empty element answers with the time it was given.
  const video = { currentTime: 0, readyState: 0 };
  const oldVideo = PlayerController.video;
  PlayerController.video = video;
  t.after(() => { PlayerController.video = oldVideo; });
  t.mock.method(PlayerController, "getCurrentTimeSeconds", () => video.currentTime);
  t.mock.method(PlayerController, "getDurationSeconds", () => 0);
  t.mock.method(PlayerController, "finishProgressRestore", () => {});
  const restore = { timeSeconds: 620, paused: false };
  const screen = createScreen({
    paused: false,
    pendingPlaybackRestore: restore,
    seekPlaybackSeconds(seconds) { video.currentTime = seconds; return true; },
    updateMediaSessionPlaybackState() {}
  });
  for (let press = 0; press < 3; press += 1) screen.attemptPendingPlaybackRestore({ force: true });
  assert.equal(screen.pendingPlaybackRestore, restore);
  // The film arrives and starts at the front: the place is still asked for.
  video.currentTime = 0;
  video.readyState = 4;
  screen.attemptPendingPlaybackRestore({ force: true });
  assert.equal(video.currentTime, 620);
  screen.attemptPendingPlaybackRestore({ force: true });
  assert.equal(screen.pendingPlaybackRestore, null);
});

test("the player gives up after its copy budget even if 12 alternatives fail", { timeout: 5000 }, async (t) => {
  t.mock.method(PlayerSettingsStore, "get", () => ({ webStartsByItself: true, defaultPlayer: "internal" }));
  t.mock.method(LocalStore, "get", (_key, fallback) => fallback);
  t.mock.method(LocalStore, "set", () => {});
  t.mock.method(PlayerController, "beginPlaybackRecovery", () => new AbortController().signal);
  enableMediaSource(t);
  const alternatives = Array.from({ length: 12 }, (_, index) => ({
    title: "Usenet 1080p AAC",
    url: `https://example.invalid/failing-copy-${index}.mkv`
  }));
  const probes = new Set();
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url === "./nuvio.env.js") return new Response("fixture");
    probes.add(String(url));
    return new Response(null, { status: 404 });
  });
  const gaveUp = Promise.withResolvers();
  const screen = createScreen({ copiesTried: 0, streamCandidates: [copies[0], ...alternatives] });
  const play = t.mock.method(screen, "playStreamCandidate", () => { gaveUp.resolve("played"); });

  assert.equal(screen.tryNextCopy(() => gaveUp.resolve("failed")), true);
  assert.equal(await gaveUp.promise, "failed");
  assert.equal(screen.copiesTried, MAX_OTHER_SOURCES);
  assert.equal(probes.size, MAX_OTHER_SOURCES);
  assert.equal(play.mock.callCount(), 0);
  assert.equal(screen.tryNextCopy(), false);
});
