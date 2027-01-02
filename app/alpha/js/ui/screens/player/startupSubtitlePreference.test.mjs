import assert from "node:assert/strict";
import test from "node:test";
import "../../navigation/router.js";
import { PlayerController } from "../../../core/player/playerController.js";
import { PlayerScreen } from "./playerScreen.js";

globalThis.localStorage = { getItem: () => null, setItem() {} };

function option(languageKey, { title = languageKey, sourceType = "internal" } = {}) {
  return { id: languageKey, languageKey, title, sourceType, entry: { id: languageKey } };
}

function screenForStartup() {
  const selections = [];
  const screen = Object.assign(Object.create(PlayerScreen), {
    options: [],
    discoveryPending: true,
    selectedLanguage: null,
    getStartupSubtitlePreferenceMode: () => "language",
    getStartupAutoSelectSubtitleLanguageTargets: () => ["en", "es"],
    isAudioPreferenceDiscoveryPending: () => false,
    shouldUseStartupForcedSubtitles: () => false,
    isSubtitlePreferenceDiscoveryPending() { return this.discoveryPending; },
    collectSubtitleOptionItems() {
      return this.options.map((item) => ({ ...item, selected: item.id === this.selectedLanguage }));
    },
    getSubtitleEntries: () => [{ id: "subtitle-off", trackIndex: -1 }],
    getSubtitleLanguageRailItems: () => [],
    getSubtitleOptionsForLanguage: () => [],
    applySubtitleEntry(entry) {
      this.selectedLanguage = entry.trackIndex === -1 ? null : entry.id;
      selections.push(this.selectedLanguage);
    }
  });
  return { screen, selections };
}

test("hide an unpreferred file default while waiting for preferred subtitles", () => {
  const { screen } = screenForStartup();
  screen.options = [option("pt")];
  screen.selectedLanguage = "pt";
  screen.applyStartupSubtitlePreference();
  assert.equal(screen.selectedLanguage, null);
});

test("a track found after discovery still starts in English once", () => {
  const { screen, selections } = screenForStartup();
  screen.discoveryPending = false;
  screen.options = [option("pt")];
  screen.selectedLanguage = "pt";
  screen.applyStartupSubtitlePreference();
  screen.options.push(option("en", { sourceType: "addon" }));
  screen.applyStartupSubtitlePreference();
  screen.applyStartupSubtitlePreference();
  assert.deepEqual(selections, [null, "en"]);
});

test("late English takes precedence over the second preferred language once", () => {
  const { screen, selections } = screenForStartup();
  screen.options = [option("es")];
  screen.applyStartupSubtitlePreference();
  screen.options.push(option("en"));
  screen.applyStartupSubtitlePreference();
  screen.applyStartupSubtitlePreference();
  assert.deepEqual(selections, ["es", "en"]);
});

test("opening the subtitle menu leaves subsequent selection to the viewer", () => {
  const { screen, selections } = screenForStartup();
  for (const method of [
    "cancelSeekPreview", "syncTrackState", "syncSubtitleOptionIndexForFocusedLanguage",
    "setControlsVisible", "renderSubtitleDialog", "renderAudioDialog", "renderSpeedDialog",
    "renderSourcesPanel", "updateModalBackdrop"
  ]) screen[method] = () => {};
  screen.openSubtitleDialog();
  screen.options.push(option("en", { sourceType: "addon" }));
  screen.applyStartupSubtitlePreference();
  assert.deepEqual(selections, []);
});

test("an English title cannot override a known Portuguese language tag", () => {
  const { screen } = screenForStartup();
  screen.options = [option("pt", { title: "English" }), option("en")];
  screen.applyStartupSubtitlePreference();
  assert.equal(screen.selectedLanguage, "en");
});

test("a forced track matching the audio stays enabled in forced-only mode", () => {
  const { screen, selections } = screenForStartup();
  screen.getStartupSubtitlePreferenceMode = () => "audio-forced";
  screen.getStartupAutoSelectSubtitleLanguageTargets = () => [];
  screen.getStartupForcedSubtitleLanguageTarget = () => "en";
  screen.options = [{ ...option("en"), isForced: true }];
  screen.applyStartupSubtitlePreference();
  screen.applyStartupSubtitlePreference();
  assert.deepEqual(selections, ["en"]);
});

test("a pending Portuguese add-on track cannot mount on the next copy", async (t) => {
  const { screen } = screenForStartup();
  const originalVideo = PlayerController.video;
  const originalDocument = globalThis.document;
  let mounted = 0;
  t.after(() => {
    PlayerController.video = originalVideo;
    globalThis.document = originalDocument;
    clearTimeout(screen.subtitleSelectionTimer);
  });
  PlayerController.video = { appendChild: () => { mounted++; } };
  globalThis.document = { createElement: () => ({ setAttribute() {}, addEventListener() {} }) };
  let deliverSubtitle;
  const pendingFile = new Promise((resolve) => { deliverSubtitle = resolve; });
  t.mock.method(globalThis, "fetch", () => pendingFile);
  Object.assign(screen, {
    activePlaybackUrl: "fixture:test-first",
    subtitleSelectionToken: 1,
    subtitles: [{ id: "old-portuguese", lang: "pt", url: "fixture:subtitle" }],
    externalTrackNodes: [],
    getTextTracks: () => [],
    clearMountedExternalSubtitleTracks() {},
    getSubtitleRequestHeaders: () => ({}),
    settleSubtitlePointerScrollTransaction() {},
    renderControlButtons() {},
    renderSubtitleDialog() {}
  });
  const mounting = screen.applyFallbackAddonSubtitle(0);
  screen.activePlaybackUrl = "fixture:test-second";
  deliverSubtitle(new Response("1\n00:00:01,000 --> 00:00:02,000\nA line\n"));
  await mounting;
  assert.equal(mounted, 0);
  assert.equal(screen.selectedAddonSubtitleId, undefined);
});
