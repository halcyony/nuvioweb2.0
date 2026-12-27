import assert from "node:assert/strict";
import test from "node:test";
import "../../ui/navigation/router.js";
import { AuthManager } from "../auth/authManager.js";
import { AuthState } from "../auth/authState.js";
import { SupabaseApi } from "../../data/remote/supabase/supabaseApi.js";
import { addonRepository } from "../../data/repository/addonRepository.js";
import { CollectionsStore } from "../../data/local/collectionsStore.js";
import { HomeCatalogStore } from "../../data/local/homeCatalogStore.js";
import { PlayerSettingsStore } from "../../data/local/playerSettingsStore.js";
import { MdbListSettingsStore } from "../../data/local/mdbListSettingsStore.js";
import { TmdbSettingsStore } from "../../data/local/tmdbSettingsStore.js";
import { TraktAuthStore } from "../../data/local/traktAuthStore.js";
import { SimklAuthStore } from "../../data/local/simklAuthStore.js";
import { WatchProgressStore } from "../../data/local/watchProgressStore.js";
import { ProfileManager } from "./profileManager.js";
import { ProfileSyncService } from "./profileSyncService.js";
import { StartupSyncService } from "./startupSyncService.js";
import { LibrarySyncService } from "./librarySyncService.js";
import { ProfileSelectionScreen } from "./profileSelectionScreen.js";
import { ThemeManager } from "../../ui/theme/themeManager.js";

async function installAccount(t) {
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key)
  };
  t.mock.getter(AuthManager, "isAuthenticated", () => true);
  AuthManager.setState(AuthState.AUTHENTICATED);
  t.mock.method(AuthManager, "getEffectiveUserId", async () => "fixture");
  t.mock.method(addonRepository, "getInstalledAddons", async () => []);
  t.mock.method(ThemeManager, "apply", () => {});
  await ProfileManager.replaceProfiles([
    { id: "1", name: "Main" },
    { id: "2", name: "Second", usesPrimaryAddons: true, usesPrimaryPlugins: true }
  ]);
  await ProfileManager.setActiveProfile("2");
}

test("first Home waits for the borrowed tiles and order, retries a failed read, and refreshes both", async (t) => {
  await installAccount(t);
  let mainCollection = "main";
  let failures = 1;
  let releaseMain;
  const mainReady = new Promise((resolve) => { releaseMain = resolve; });
  let mainReadStarted;
  const started = new Promise((resolve) => { mainReadStarted = resolve; });
  t.mock.method(SupabaseApi, "select", async () => []);
  t.mock.method(SupabaseApi, "rpc", async (name, args) => {
    if (name === "sync_pull_collections" && Number(args.p_profile_id) === 1) {
      if (failures-- > 0) throw Object.assign(new Error("temporary"), { status: 503 });
      mainReadStarted();
      await mainReady;
      return [{ collections_json: [{ id: mainCollection, title: "Main collection", folders: [] }] }];
    }
    if (name === "sync_pull_home_catalog_settings" && Number(args.p_profile_id) === 1) {
      return [{ settings_json: { items: [
        { is_collection: true, collection_id: mainCollection, enabled: false, order: 0 }
      ] } }];
    }
    return [];
  });
  let hydrated = false;
  const first = StartupSyncService.hydrateCriticalHome("2").then(() => { hydrated = true; });
  try {
    await Promise.race([first, started]);
    assert.equal(hydrated, false);
  } finally {
    releaseMain();
  }
  await first;
  assert.deepEqual(CollectionsStore.get().map(({ id }) => id), ["main"]);
  assert.deepEqual(HomeCatalogStore.get().order, ["collection_main"]);
  assert.deepEqual(HomeCatalogStore.get().disabled, ["collection_main"]);

  mainCollection = "updated";
  await StartupSyncService.hydrateCriticalHome("2");
  assert.deepEqual(CollectionsStore.get().map(({ id }) => id), ["updated"]);
  assert.deepEqual(HomeCatalogStore.get().order, ["collection_updated"]);
});

test("an existing customized profile keeps its collections and order, with progress scoped to the viewer", async (t) => {
  await installAccount(t);
  CollectionsStore.replaceForProfile("1", [{ id: "main", title: "Main" }], { silentSync: true });
  CollectionsStore.replaceForProfile("2", [{ id: "own", title: "Own" }], { silentSync: true });
  await HomeCatalogStore.setForProfile("1", { order: ["collection_main"] }, { silentSync: true });
  await HomeCatalogStore.setForProfile("2", { order: ["collection_own"] }, { silentSync: true });
  WatchProgressStore.upsert({ contentId: "main-only", positionMs: 20_000 }, "1");
  WatchProgressStore.upsert({ contentId: "second-only", positionMs: 30_000 }, "2");
  assert.deepEqual(CollectionsStore.get().map(({ id }) => id), ["own"]);
  assert.deepEqual(HomeCatalogStore.get().order, ["collection_own"]);
  assert.deepEqual(WatchProgressStore.listForProfile(ProfileManager.getActiveProfileId()).map(({ contentId }) => contentId), ["second-only"]);
  t.mock.method(SupabaseApi, "select", async () => []);
  t.mock.method(SupabaseApi, "rpc", async () => []);
  const push = t.mock.method(SupabaseApi, "upsert", async () => []);
  assert.equal(await LibrarySyncService.push(), false);
  assert.equal(push.mock.callCount(), 0);
});

test("a server that omits sharing flags preserves the existing choice", async (t) => {
  await installAccount(t);
  t.mock.method(SupabaseApi, "rpc", async () => [{ profile_index: 2, name: "Renamed" }]);
  await ProfileSyncService.pull();
  const [profile] = await ProfileManager.getProfiles();
  assert.equal(profile.name, "Renamed");
  assert.equal(profile.usesPrimaryAddons, true);
  assert.equal(profile.usesPrimaryPlugins, true);
});

test("the profile editor enables sharing by default and copies subtitle preferences only on creation", async (t) => {
  await installAccount(t);
  t.mock.method(SupabaseApi, "rpc", async () => []);
  PlayerSettingsStore.setForProfile("1", { subtitleStyle: { preferredLanguage: "fr" } }, { silentSync: true });
  MdbListSettingsStore.setForProfile("1", { apiKey: "test-main-mdb" }, { silentCredentialSync: true, silentSync: true });
  TmdbSettingsStore.setApiKeyForProfile("1", "test-main-tmdb", { silentCredentialSync: true });
  TraktAuthStore.saveToken({ accessToken: "test-main-trakt", refreshToken: "test-main-refresh" }, "1");
  SimklAuthStore.saveToken("test-main-simkl", "1");
  const screen = {
    ...ProfileSelectionScreen, render() {}, async refreshProfilePinStates() {}, async reloadProfiles() {},
    profiles: await ProfileManager.getProfiles()
  };
  screen.openCreateEditor();
  screen.editorState.name = "Third";
  await screen.submitEditor();
  const profile = (await ProfileManager.getProfiles()).find(({ id }) => id === "3");
  assert.equal(profile.usesPrimaryAddons, true);
  assert.equal(profile.usesPrimaryPlugins, true);
  assert.equal(TmdbSettingsStore.getForProfile("3").apiKey, "test-main-tmdb");
  assert.equal(MdbListSettingsStore.getForProfile("3").apiKey, "");
  assert.equal(TraktAuthStore.isAuthenticated("3"), false);
  assert.equal(SimklAuthStore.isAuthenticated("3"), false);
  PlayerSettingsStore.setForProfile("1", { subtitleStyle: { preferredLanguage: "de" } }, { silentSync: true });
  assert.equal(PlayerSettingsStore.getForProfile("3").subtitleLanguage, "fr");
});
