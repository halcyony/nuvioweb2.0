import assert from "node:assert/strict";
import test from "node:test";
import "../../ui/navigation/router.js";
import { AuthState } from "../auth/authState.js";
import { AuthManager } from "../auth/authManager.js";
import { LocalStore } from "../storage/localStore.js";
import { SupabaseApi } from "../../data/remote/supabase/supabaseApi.js";
import { addonRepository } from "../../data/repository/addonRepository.js";
import { HomeCatalogStore } from "../../data/local/homeCatalogStore.js";
import { HomeCatalogSettingsSyncService } from "./homeCatalogSettingsSyncService.js";
import { LibrarySyncService } from "./librarySyncService.js";
import { SyncHydrationState, SyncPullResult } from "./syncHydrationState.js";

function installAccount(t) {
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key)
  };
  AuthManager.setState(AuthState.AUTHENTICATED);
  t.mock.method(AuthManager, "getEffectiveUserId", async () => "fixture");
  LocalStore.set("activeProfileId", "2");
  LocalStore.set("profiles", [
    { id: "1", name: "Main" },
    { id: "2", name: "Second", usesPrimaryAddons: false, usesPrimaryPlugins: false }
  ]);
  SyncHydrationState.invalidate();
}

const catalogKey = (id) => `fixture_movie_${id}`;

test("a failed first order read cannot push, and a queued hide preserves the profile's other rows", async (t) => {
  installAccount(t);
  t.mock.method(addonRepository, "getInstalledAddons", async () => [{
    id: "fixture", baseUrl: "https://catalog.example.invalid",
    catalogs: ["a", "b", "c"].map((id) => ({ apiType: "movie", id, name: id }))
  }]);
  await HomeCatalogStore.setForProfile("1", {
    order: [catalogKey("main")], disabled: [catalogKey("main")]
  }, { silentSync: true });

  let offline = true;
  let pushes = 0;
  let items = ["c", "a", "b"].map((id, order) => ({
    addon_id: "fixture", type: "movie", catalog_id: id, order,
    enabled: id !== "b", custom_title: id === "c" ? "Custom title" : ""
  }));
  t.mock.method(SupabaseApi, "rpc", async (name, args) => {
    if (name === "sync_push_home_catalog_settings") {
      pushes += 1;
      items = args.p_settings_json.items;
      return null;
    }
    if (args.p_platform !== "home_catalog_shared") return [];
    if (offline) throw new Error("unavailable");
    return [{ settings_json: { items } }];
  });
  assert.equal(await HomeCatalogSettingsSyncService.pull(2), false);
  const hide = HomeCatalogStore.toggleDisabled(catalogKey("a"));
  const move = HomeCatalogStore.setOrder(["main", "b", "a", "c"].map(catalogKey), {
    move: { key: catalogKey("a"), anchorKey: catalogKey("b"), after: true }
  });
  assert.equal(await HomeCatalogSettingsSyncService.push(2), false);
  assert.equal(pushes, 0);
  offline = false;
  await HomeCatalogSettingsSyncService.pull(2);
  assert.deepEqual(await Promise.all([hide, move]), [true, true]);
  assert.deepEqual(items
    .map(({ catalog_id, enabled, custom_title }) => [catalog_id, enabled, custom_title]), [
    ["c", true, "Custom title"], ["b", false, ""], ["a", false, ""]
  ]);
  assert.deepEqual(HomeCatalogStore.getForProfile("1").disabled, [catalogKey("main")]);
});

test("a first edit keeps the rows of this device when the account has none saved", async (t) => {
  for (const saved of [[], [{ settings_json: { items: [] } }]]) {
    installAccount(t);
    t.mock.method(addonRepository, "getInstalledAddons", async () => [{
      id: "fixture", baseUrl: "https://catalog.example.invalid",
      catalogs: ["a", "b", "c"].map((id) => ({ apiType: "movie", id, name: id }))
    }]);
    await HomeCatalogStore.setForProfile("2", {
      order: ["c", "b", "a"].map(catalogKey), disabled: [catalogKey("b")],
      customTitles: { [catalogKey("c")]: "Custom title" }
    }, { silentSync: true });
    let items;
    t.mock.method(SupabaseApi, "rpc", async (name, args) => {
      if (name !== "sync_push_home_catalog_settings") return saved;
      items = args.p_settings_json.items;
      return null;
    });
    const hide = HomeCatalogStore.toggleDisabled(catalogKey("a"));
    await HomeCatalogSettingsSyncService.pull(2);
    assert.equal(await hide, true);
    assert.deepEqual(items
      .map(({ catalog_id, enabled, custom_title }) => [catalog_id, enabled, custom_title]), [
      ["c", true, "Custom title"], ["b", false, ""], ["a", false, ""]
    ]);
    assert.equal(LocalStore.get("homeCatalogSettingsPendingPushTokens", null), null);
  }
});

test("an unavailable add-ons table cannot hydrate from an empty legacy table", async (t) => {
  installAccount(t);
  const a = "https://a.example.invalid";
  const b = "https://b.example.invalid";
  let offline = true;
  let sent;
  t.mock.method(SupabaseApi, "select", async (table) => {
    if (table !== "addons") return [];
    if (offline) throw Object.assign(new Error("unavailable"), { status: 503 });
    return [{ url: a, enabled: true }, { url: b, enabled: false }];
  });
  t.mock.method(SupabaseApi, "rpc", async (name, args) => {
    assert.equal(name, "sync_push_addons");
    sent = args.p_addons;
  });
  const stop = addonRepository.onInstalledAddonsChanged((reason, mutation) => {
    if (reason === "toggle") LibrarySyncService.markLocalMutation(null, mutation);
  });
  t.after(stop);
  assert.equal((await LibrarySyncService.pull()).result, SyncPullResult.FAILED);
  addonRepository.setAddonEnabled(a, false);
  assert.equal(await LibrarySyncService.push({ automatic: true }), false);
  offline = false;
  await LibrarySyncService.pull();
  assert.equal(await LibrarySyncService.push({ automatic: true }), true);
  assert.deepEqual(sent.map(({ url, enabled }) => [url, enabled]), [[a, false], [b, false]]);
});
