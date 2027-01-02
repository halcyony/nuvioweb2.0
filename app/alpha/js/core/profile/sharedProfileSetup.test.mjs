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
import { ProfileSharing } from "./profileSharing.js";
import { ProfileSelectionScreen } from "./profileSelectionScreen.js";
import { ThemeManager } from "../../ui/theme/themeManager.js";

const accountProfiles = [
  { profile_index: 1, name: "Main" },
  { profile_index: 2, name: "Second", uses_primary_addons: true, uses_primary_plugins: true }
];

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

test("Home refresh follows the main profile with a confirmed choice despite own collections, including a failed refresh", async (t) => {
  await installAccount(t);
  CollectionsStore.replaceForProfile("2", [{ id: "own", title: "Own" }], { silentSync: true });
  await HomeCatalogStore.setForProfile("2", { order: ["collection_own"], disabled: ["collection_own"] }, { silentSync: true });
  const original = ["collectionsState", "homeCatalogPrefs"].map((key) => JSON.parse(localStorage.getItem(key)).profiles["2"]);
  const record = { version: 1, mode: "all", changeId: "saved-choice", previousFlags: { addons: true, plugins: true } };
  let main = "current";
  let offline = false;
  const reads = [];
  t.mock.method(SupabaseApi, "select", async (table, filter) => {
    if (table === "addons") reads.push(filter);
    return [];
  });
  t.mock.method(SupabaseApi, "rpc", async (name, args) => {
    if (args.p_platform === "web_profile_sharing") return [{ updated_at: "2026-12-28T00:00:00.123456+00:00", settings_json: record }];
    if (name === "sync_pull_collections" && Number(args.p_profile_id) === 1) {
      if (offline) throw new Error("offline");
      return [{ collections_json: [{ id: main, title: main }] }];
    }
    if (name === "sync_pull_home_catalog_settings" && Number(args.p_profile_id) === 1 && !offline) {
      return [{ settings_json: { items: [{ is_collection: true, collection_id: main, enabled: false, order: 0 }] } }];
    }
    return [];
  });
  await StartupSyncService.hydrateCriticalHome("2");
  assert.equal(CollectionsStore.get()[0].id, "current");
  assert.deepEqual(HomeCatalogStore.get().order, ["collection_current"]);
  assert.ok(reads.some((filter) => filter.includes("profile_id=eq.1")));
  main = "updated";
  await StartupSyncService.hydrateCriticalHome("2");
  assert.equal(CollectionsStore.get()[0].id, "updated");
  assert.deepEqual(HomeCatalogStore.get().disabled, ["collection_updated"]);
  offline = true;
  await StartupSyncService.hydrateCriticalHome("2");
  assert.equal(CollectionsStore.get()[0].id, "updated");
  assert.deepEqual(HomeCatalogStore.get().disabled, ["collection_updated"]);
  assert.deepEqual(["collectionsState", "homeCatalogPrefs"].map((key) => JSON.parse(localStorage.getItem(key)).profiles["2"]), original);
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

test("creating a profile with sharing stores the choice and copies look, player and subtitle settings once", async (t) => {
  await installAccount(t);
  let saved;
  const rpc = t.mock.method(SupabaseApi, "rpc", async (name, args) => {
    if (name === "sync_pull_profiles") return accountProfiles;
    if (name === "sync_push_profile_settings_blob_guarded") {
      assert.equal(args.p_profile_id, 3);
      assert.equal(args.p_platform, "web_profile_sharing");
      assert.equal(args.p_expected_updated_at, null);
      saved = args.p_settings_json;
    }
    if (name === "sync_pull_profile_settings_blob" && saved) {
      return [{ settings_json: saved, updated_at: "2026-12-28T00:00:00.123456+00:00" }];
    }
    if (name === "sync_patch_profile") {
      return [{ uses_primary_addons: args.p_uses_primary_addons, uses_primary_plugins: args.p_uses_primary_plugins }];
    }
    return [];
  });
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
  assert.equal(screen.editorState.shareSetup, false);
  await screen.activateFocusedNode({ dataset: { action: "toggle-share-setup" } });
  await screen.submitEditor();
  const profile = (await ProfileManager.getProfiles()).find(({ id }) => id === "3");
  assert.equal(profile.usesPrimaryAddons, true);
  assert.equal(profile.usesPrimaryPlugins, true);
  assert.deepEqual(Object.keys(saved).sort(), ["changeId", "mode", "previousFlags", "version"]);
  assert.equal(saved.mode, "all");
  assert.equal(TmdbSettingsStore.getForProfile("3").apiKey, "test-main-tmdb");
  assert.equal(MdbListSettingsStore.getForProfile("3").apiKey, "");
  assert.equal(PlayerSettingsStore.getForProfile("3").subtitleLanguage, "fr");
  assert.equal(TraktAuthStore.isAuthenticated("3"), false);
  assert.equal(SimklAuthStore.isAuthenticated("3"), false);
  assert.deepEqual(rpc.mock.calls.map(({ arguments: [name] }) => name).slice(0, 6), [
    "sync_pull_profiles", "sync_push_profiles", "sync_pull_profile_settings_blob", "sync_push_profile_settings_blob_guarded",
    "sync_pull_profile_settings_blob", "sync_patch_profile"
  ]);
  PlayerSettingsStore.setForProfile("3", { subtitleStyle: { preferredLanguage: "de" } }, { silentSync: true });
  await screen.submitEditor();
  assert.equal(PlayerSettingsStore.getForProfile("3").subtitleLanguage, "de");
});

test("editing profile details or saving again leaves the sharing choice alone", async (t) => {
  await installAccount(t);
  t.mock.method(SupabaseApi, "rpc", async () => []);
  const patch = t.mock.method(ProfileSyncService, "patchEditorProfile", async () => true);
  const save = t.mock.method(ProfileSharing, "save", async () => ({
    status: "saved", state: { status: "ready", record: { mode: "off", previousFlags: {} } }
  }));

  const screen = {
    ...ProfileSelectionScreen,
    render() {},
    profiles: await ProfileManager.getProfiles(),
    async readEditorSharing(editor) { this.applyEditorSharing(editor, { status: "missing" }); }
  };
  const profile = screen.getProfileById("2");
  screen.openEditEditor(profile);
  assert.equal(screen.editorState.shareSetup, true);
  screen.editorState.name = "Renamed";
  await screen.submitEditor();
  assert.equal(patch.mock.callCount(), 1);
  assert.equal(save.mock.callCount(), 0);

  const record = { mode: "all", previousFlags: {} };
  screen.applyEditorSharing(screen.editorState, { status: "vanished", record });
  await screen.submitEditor();
  assert.equal(save.mock.callCount(), 0);
  await screen.activateFocusedNode({ dataset: { action: "retry-sharing" } });
  assert.equal(save.mock.callCount(), 1);
  assert.equal(save.mock.calls[0].arguments[1], "all");
});

test("creating a profile with sharing off leaves its sharing choice unset", async (t) => {
  await installAccount(t);
  t.mock.method(SupabaseApi, "rpc", async (name) => name === "sync_pull_profiles" ? accountProfiles : []);
  t.mock.method(ProfileSharing, "pull", async () => ({ status: "missing" }));
  const save = t.mock.method(ProfileSharing, "save", async () => ({ status: "saved" }));
  t.mock.method(ProfileSyncService, "push", async () => true);

  const screen = { ...ProfileSelectionScreen, render() {}, profiles: await ProfileManager.getProfiles() };
  screen.openCreateEditor();
  screen.editorState.name = "Third";
  const toggle = { dataset: { action: "toggle-share-setup" } };
  await screen.activateFocusedNode(toggle);
  await screen.activateFocusedNode(toggle);
  await screen.submitEditor();
  assert.ok((await ProfileManager.getProfiles()).some(({ name }) => name === "Third"));
  assert.equal(save.mock.callCount(), 0);
});