import assert from "node:assert/strict";
import test from "node:test";
import { AuthManager } from "../auth/authManager.js";
import { LocalStore } from "../storage/localStore.js";
import { PersonalPicks } from "../recommend/personalPicksService.js";
import { PlayerSettingsStore } from "../../data/local/playerSettingsStore.js";
import { ThemeStore, accentColorForTheme } from "../../data/local/themeStore.js";
import { TmdbSettingsStore } from "../../data/local/tmdbSettingsStore.js";
import { addonRepository } from "../../data/repository/addonRepository.js";
import { watchProgressRepository } from "../../data/repository/watchProgressRepository.js";
import { SupabaseApi } from "../../data/remote/supabase/supabaseApi.js";
import { ProfileManager } from "./profileManager.js";
import { ProfileSettingsSyncService } from "./profileSettingsSyncService.js";
import { StartupSyncService } from "./startupSyncService.js";
import { SyncHydrationState } from "./syncHydrationState.js";
import { WatchProgressSyncService } from "./watchProgressSyncService.js";

let nextFixtureSession = 0;

function fakeProfiles(t) {
  const storage = new Map();
  let profile = "1";
  let session = ++nextFixtureSession;
  t.mock.method(LocalStore, "get", (key, fallback) => structuredClone(storage.get(key) ?? fallback));
  t.mock.method(LocalStore, "set", (key, data) => storage.set(key, structuredClone(data)));
  t.mock.getter(AuthManager, "isAuthenticated", () => true);
  t.mock.method(AuthManager, "getEffectiveUserId", async () => `fixture-${session}`);
  t.mock.method(AuthManager, "getSessionGeneration", () => session);
  t.mock.method(AuthManager, "isSessionCurrent", (generation) => generation === session);
  t.mock.method(ProfileManager, "getActiveProfileId", () => profile);
  t.mock.method(ProfileManager, "getSetupSharing", () => ({ mode: "off", addons: false }));
  t.after(() => SyncHydrationState.invalidate());
  return {
    storage,
    active: () => profile,
    switchTo(id) {
      profile = id;
      StartupSyncService.enableProfileScopedSync();
    },
    nextAccount() { session = ++nextFixtureSession; }
  };
}

test("a queued add-on save cannot publish another profile's list", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const profiles = fakeProfiles(t);
  const addonA = "https://a.example.invalid/manifest.json";
  const addonB = "https://b.example.invalid/manifest.json";
  let onChange;
  const snapshot = () => ({ urls: [profiles.active() === "1" ? addonA : addonB], enabled: {}, names: {} });
  t.mock.method(addonRepository, "onInstalledAddonsChanged", (callback) => {
    onChange = callback;
    return () => {};
  });
  t.mock.method(addonRepository, "getSyncSnapshot", snapshot);
  t.mock.method(addonRepository, "isAddonEnabled", () => true);
  t.mock.method(addonRepository, "getAddonDisplayNameOverride", () => null);
  const requests = [];
  t.mock.method(SupabaseApi, "rpc", async (name, { p_profile_id, p_addons }) => {
    requests.push([name, p_profile_id, p_addons.map(({ url }) => url)]);
  });
  await StartupSyncService.start({ profileScopedSyncEnabled: true, runInitialPull: false });
  t.after(() => StartupSyncService.stop());
  const hydrate = async () => {
    const context = await SyncHydrationState.capture(profiles.active());
    SyncHydrationState.set(context, "addons", "hydrated");
  };
  await hydrate();
  onChange("install", { before: { urls: [], names: {}, enabled: {} }, after: snapshot() });
  const pending = StartupSyncService.requestAddonSync();
  profiles.switchTo("2");
  await hydrate();
  t.mock.timers.tick(1000);
  assert.equal(await pending, false);
  assert.deepEqual(requests, []);

  profiles.switchTo("1");
  await hydrate();
  const retried = StartupSyncService.requestAddonSync();
  t.mock.timers.tick(1000);
  assert.equal(await retried, true);
  assert.deepEqual(requests, [["sync_push_addons", 1, [addonA]]]);
});

test("settings edits survive switching profiles without carrying hydration permission", async (t) => {
  const profiles = fakeProfiles(t);
  const before = await SyncHydrationState.capture();
  SyncHydrationState.set(before, "profile-settings", "hydrated");
  const edits = [
    { storeKey: "theme", source: "user", patch: { theme: "dark" } },
    { storeKey: "playerSettings", source: "user", patch: { subtitleLanguage: "eng" } }
  ];
  edits.forEach((edit) => SyncHydrationState.recordPendingSettingsMutation("1", edit));
  profiles.switchTo("2");
  assert.deepEqual(SyncHydrationState.getPendingSettingsMutations(await SyncHydrationState.capture()), []);
  assert.equal(await SyncHydrationState.allowsAutomaticPush(before, "profile-settings"), false);
  profiles.switchTo("1");
  const returned = await SyncHydrationState.capture();
  assert.equal(await SyncHydrationState.allowsAutomaticPush(returned, "profile-settings"), false);
  assert.deepEqual(SyncHydrationState.getPendingSettingsMutations(returned), edits);
  profiles.nextAccount();
  assert.deepEqual(SyncHydrationState.getPendingSettingsMutations(await SyncHydrationState.capture()), []);
});

test("switching back replays theme and subtitle edits after a rejected sync", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const profiles = fakeProfiles(t);
  const originals = new Map([
    [1, { features: { theme_settings: { selected_theme: "WHITE" }, player_settings: { subtitle_preferred_language: "en" } } }],
    [2, { features: { theme_settings: { selected_theme: "VIOLET" }, player_settings: { subtitle_preferred_language: "en" } } }]
  ]);
  let reject = true;
  const writes = [];
  t.mock.method(SupabaseApi, "rpc", async (name, { p_profile_id, p_settings_json }) => {
    if (name === "sync_pull_profile_settings_blob") return { settings_json: structuredClone(originals.get(p_profile_id)) };
    assert.equal(name, "sync_push_profile_settings_blob");
    writes.push(p_profile_id);
    if (reject) throw new Error("fixture offline");
    originals.set(p_profile_id, p_settings_json);
  });
  await ProfileSettingsSyncService.pull("1");
  ThemeStore.setForProfile("1", { themeName: "OCEAN", accentColor: accentColorForTheme("OCEAN") });
  PlayerSettingsStore.setForProfile("1", { subtitleStyle: { preferredLanguage: "fr" } });
  assert.equal(await ProfileSettingsSyncService.push("1"), false);
  profiles.switchTo("2");
  await ProfileSettingsSyncService.pull("2");
  assert.equal(ThemeStore.getForProfile("2").themeName, "VIOLET");
  assert.equal(PlayerSettingsStore.getForProfile("2").subtitleStyle.preferredLanguage, "en");
  assert.deepEqual(writes, [1]);
  profiles.switchTo("1");
  reject = false;
  await ProfileSettingsSyncService.pull("1");
  assert.deepEqual(writes, [1, 1]);
  assert.equal(ThemeStore.getForProfile("1").themeName, "OCEAN");
  assert.equal(PlayerSettingsStore.getForProfile("1").subtitleStyle.preferredLanguage, "fr");
});

test("a delayed heart and thumb write only the profile that made them", async (t) => {
  const profiles = fakeProfiles(t);
  const tasteB = { favourites: [{ key: "movie:30", type: "movie", id: 30, name: "Keep B" }], rows: [] };
  profiles.storage.set("personalPicks", { "1": { rows: [] }, "2": tasteB });
  let loadTitles;
  t.mock.method(globalThis, "fetch", () => new Promise((resolve) => { loadTitles = resolve; }));
  const heart = PersonalPicks.setThumb("favourites", { type: "movie", id: "tmdb:10", name: "A Heart" });
  const thumb = PersonalPicks.setThumb("loved", { type: "movie", id: "tmdb:20", name: "A Thumb" });
  profiles.switchTo("2");
  loadTitles(new Response(JSON.stringify({ lists: [], titles: [] })));
  assert.deepEqual(await Promise.all([heart, thumb]), [true, true]);
  assert.deepEqual(profiles.storage.get("personalPicks")["2"], tasteB);
  const tasteA = profiles.storage.get("personalPicks")["1"];
  assert.equal(tasteA.favourites[0].name, "A Heart");
  assert.equal(tasteA.loved[0].name, "A Thumb");
});

test("a rating lookup that completes after sign-out cannot restore old account data", async (t) => {
  const profiles = fakeProfiles(t);
  t.mock.method(TmdbSettingsStore, "get", () => ({ apiKey: "fixture" }));
  let finishLookup;
  let beginLookup;
  const started = new Promise((resolve) => { beginLookup = resolve; });
  t.mock.method(globalThis, "fetch", (url) => {
    if (url === "./assets/data/pick-lists.json") return Promise.resolve(new Response("{}"));
    assert.match(String(url), /find\/tt9000020/);
    return new Promise((resolve) => { finishLookup = resolve; beginLookup(); });
  });
  const rating = PersonalPicks.setThumb("favourites", { type: "movie", id: "tt9000020", name: "Fixture" });
  await started;
  profiles.nextAccount();
  finishLookup(new Response(JSON.stringify({ movie_results: [{ id: 42 }] })));
  assert.equal(await rating, false);
  assert.equal(profiles.storage.has("personalPicks"), false);
  assert.equal(profiles.storage.has("personalPicksIds"), false);
});

test("a watch progress push awaiting its snapshot cannot send A's positions to B", async (t) => {
  const profiles = fakeProfiles(t);
  let completeSnapshot;
  t.mock.method(watchProgressRepository, "getAll", () => new Promise((resolve) => { completeSnapshot = resolve; }));
  const writes = [];
  t.mock.method(SupabaseApi, "rpc", async (name, data) => { writes.push([name, data]); });
  const push = WatchProgressSyncService.push();
  profiles.switchTo("2");
  completeSnapshot([{ contentId: "tt9000040", contentType: "movie", positionMs: 240_000, durationMs: 500_000 }]);
  await push;
  assert.equal(writes.some(([, data]) => data.p_profile_id === 2), false);
});
