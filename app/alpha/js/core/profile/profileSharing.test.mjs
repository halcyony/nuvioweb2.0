import assert from "node:assert/strict";
import test from "node:test";

globalThis.__NUVIO_INCLUDE_TRAKT_CLIENT_SECRET__ = false;
const { AuthManager } = await import("../auth/authManager.js");
const { SupabaseApi } = await import("../../data/remote/supabase/supabaseApi.js");
const { ProfileManager } = await import("./profileManager.js");
const { CollectionsStore } = await import("../../data/local/collectionsStore.js");
const { HomeCatalogStore } = await import("../../data/local/homeCatalogStore.js");
const { PluginRuntime } = await import("../player/pluginRuntime.js");
const { addonRepository } = await import("../../data/repository/addonRepository.js");
const PLATFORM = "web_profile_sharing";
const PULL = "sync_pull_profile_settings_blob";
const SAVE = "sync_push_profile_settings_blob_guarded";
const STAMP = "2026-12-28T11:40:01.123456+00:00";
const CHOICE = { version: 1, mode: "all", changeId: "chosen", previousFlags: { addons: true, plugins: false } };

async function fixture(t, { record = null } = {}) {
  const { ProfileSharing } = await import("./profileSharing.js");
  const storage = new Map();
  t.mock.method(AuthManager, "isSessionCurrent", (generation) => generation === AuthManager.getSessionGeneration());
  t.mock.getter(AuthManager, "isAuthenticated", () => true);
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key)
  } });
  const profiles = [
    { id: "1", name: "Main" },
    { id: "2", name: "Example", usesPrimaryAddons: true, usesPrimaryPlugins: false }
  ];
  await ProfileManager.replaceProfiles(profiles);
  const rows = new Map();
  if (record) rows.set(`${PLATFORM}:2`, { settings_json: record, updated_at: STAMP });
  const calls = [];
  const f = { rows, calls, sharing: ProfileSharing, hooks: {} };
  t.mock.method(SupabaseApi, "rpc", async (name, args, authenticated, { expectedSessionGeneration }) => {
    assert.equal(authenticated, true);
    assert.equal(expectedSessionGeneration, AuthManager.getSessionGeneration());
    calls.push([name, args]);
    const key = `${args.p_platform}:${args.p_profile_id}`;
    if (name === PULL) {
      const answer = rows.has(key) ? [structuredClone(rows.get(key))] : [];
      await f.hooks.read?.();
      return answer;
    }
    if (name === SAVE) {
      await f.hooks.beforeSave?.(key);
      assert.equal(args.p_platform, PLATFORM);
      assert.equal(args.p_expected_updated_at, rows.get(key)?.updated_at ?? null);
      rows.set(key, { settings_json: structuredClone(args.p_settings_json), updated_at: STAMP });
      await f.hooks.afterSave?.(key);
      return STAMP;
    }
    assert.equal(name, "sync_patch_profile");
    assert.equal(args.p_profile_id, 2);
    await f.hooks.patch?.();
    return [{ profile_index: 2, uses_primary_addons: args.p_uses_primary_addons, uses_primary_plugins: args.p_uses_primary_plugins }];
  });
  return f;
}

test("guarded save uses the exact stamp and confirms before patching flags", async (t) => {
  const f = await fixture(t, { record: CHOICE });
  const before = await f.sharing.pull(2);
  const result = await f.sharing.save(2, "off", before);
  assert.equal(result.status, "saved");
  assert.equal(result.state.record.mode, "off");
  assert.deepEqual(f.calls.map(([name]) => name), [PULL, SAVE, PULL, "sync_patch_profile"]);
  assert.equal(f.calls[1][1].p_expected_updated_at, STAMP);
  assert.deepEqual(f.calls.at(-1)[1], { p_profile_id: 2, p_uses_primary_addons: true, p_uses_primary_plugins: false });
});

for (const error of [{ status: 409, code: "PT409" }, { status: 500, code: "40001" }, { status: 409 }]) {
  test(`conflict ${error.code ?? error.status} loads the winner and never retries`, async (t) => {
    const f = await fixture(t);
    const before = await f.sharing.pull(2);
    f.hooks.beforeSave = (key) => {
      f.rows.set(key, { settings_json: CHOICE, updated_at: STAMP });
      throw error;
    };
    const result = await f.sharing.save(2, "off", before);
    assert.equal(result.status, "conflict");
    assert.deepEqual(result.state.record, CHOICE);
    assert.deepEqual(f.calls.map(([name]) => name), [PULL, SAVE, PULL]);
  });
}

test("a lost acknowledgement is resolved by readback and an overtaken success is rejected", async (t) => {
  const f = await fixture(t);
  let before = await f.sharing.pull(2);
  f.hooks.afterSave = () => { throw new Error("response lost"); };
  const result = await f.sharing.save(2, "all", before);
  assert.equal(result.status, "saved");
  before = result.state;
  f.hooks.afterSave = (key) => f.rows.set(key, { settings_json: CHOICE, updated_at: STAMP });
  const later = await f.sharing.save(2, "off", before);
  assert.equal(later.status, "conflict");
  assert.deepEqual(later.state.record, CHOICE);
});

test("missing, unavailable and future records are distinct", async (t) => {
  const f = await fixture(t);
  f.hooks.read = () => { throw new Error("offline"); };
  const unread = await f.sharing.pull(2);
  assert.equal(unread.status, "unavailable");
  assert.equal((await f.sharing.save(2, "all", unread)).status, "unavailable");
  f.hooks.read = null;
  assert.equal((await f.sharing.pull(2)).status, "missing");
  f.rows.set(`${PLATFORM}:2`, { settings_json: CHOICE, updated_at: STAMP });
  await f.sharing.pull(2);
  f.rows.delete(`${PLATFORM}:2`);
  const vanished = await f.sharing.pull(2);
  assert.equal(vanished.status, "vanished");
  assert.deepEqual(vanished.record, CHOICE);
  assert.equal((await f.sharing.save(2, "all", vanished)).status, "saved");
  for (const record of [{ ...CHOICE, version: 2 }, { ...CHOICE, mode: "custom" }]) {
    f.rows.set(`${PLATFORM}:2`, { settings_json: record, updated_at: STAMP });
    const future = await f.sharing.pull(2);
    assert.equal(future.status, "newer");
    assert.equal((await f.sharing.save(2, "all", future)).status, "unavailable");
  }
  assert.equal(f.calls.filter(([name]) => name === SAVE).length, 1);
});

test("failed compatibility flags are retried from the account choice", async (t) => {
  const f = await fixture(t);
  const before = await f.sharing.pull(2);
  f.hooks.patch = () => { throw new Error("offline"); };
  const result = await f.sharing.save(2, "all", before);
  assert.equal(result.status, "flagsPending");
  assert.equal(ProfileManager.getSetupSharing(2).mode, "all");
  f.hooks.patch = null;
  await f.sharing.pull(2, { reconcile: true });
  assert.equal(f.calls.filter(([name]) => name === SAVE).length, 1);
  assert.equal(f.calls.filter(([name]) => name === "sync_patch_profile").length, 2);
});

test("sharing uses a read-only overlay and off restores the underlying stores exactly", async (t) => {
  const f = await fixture(t);
  CollectionsStore.replaceForProfile(1, [{ id: "main", title: "Main" }], { silentSync: true });
  CollectionsStore.replaceForProfile(2, [{ id: "own", title: "Own" }], { silentSync: true });
  await HomeCatalogStore.setForProfile(1, { order: ["main"] }, { silentSync: true });
  await HomeCatalogStore.setForProfile(2, { order: ["one", "two"], disabled: ["two"] }, { silentSync: true });
  const ownPlugins = [{ id: "own-repo", name: "Own", url: "https://plugins.example.invalid/own/manifest.json" }];
  const mainPlugins = [{ id: "main-repo", name: "Main", url: "https://plugins.example.invalid/main/manifest.json" }];
  await ProfileManager.setActiveProfile("2");
  PluginRuntime.saveSources(ownPlugins);
  const storeKeys = ["collectionsState", "homeCatalogPrefs", "pluginSources"];
  const original = storeKeys.map((key) => localStorage.getItem(key));
  const initial = await f.sharing.pull(2);
  assert.equal(CollectionsStore.getHomeProfileId(), "2");
  const enabled = await f.sharing.save(2, "all", initial);
  PluginRuntime.saveSources(mainPlugins, { shared: true });
  assert.equal(CollectionsStore.getHomeProfileId(), "1");
  assert.deepEqual(HomeCatalogStore.get().order, ["main"]);
  assert.deepEqual(PluginRuntime.listSources().map(({ id }) => id), ["main-repo"]);
  assert.equal(await HomeCatalogStore.set({ order: ["attempted edit"] }), false);
  assert.equal(CollectionsStore.replace([{ id: "attempted-edit", title: "Blocked" }])[0].id, "own");
  PluginRuntime.saveSources([]);
  assert.deepEqual(PluginRuntime.listSources().map(({ id }) => id), ["main-repo"]);
  CollectionsStore.replaceForProfile(1, [{ id: "updated", title: "Updated Main" }], { silentSync: true });
  assert.deepEqual(CollectionsStore.get().map(({ id }) => id), ["updated"]);
  const disabled = await f.sharing.save(2, "off", enabled.state);
  assert.equal(disabled.status, "saved");
  assert.deepEqual(CollectionsStore.get().map(({ id }) => id), ["own"]);
  assert.deepEqual(HomeCatalogStore.get().disabled, ["two"]);
  assert.deepEqual(PluginRuntime.listSources().map(({ id }) => id), ["own-repo"]);
  assert.deepEqual(storeKeys.slice(1).map((key) => localStorage.getItem(key)), original.slice(1));
  assert.equal(await addonRepository.setAddonOrder([]), false, "restored legacy add-ons remain read-only");
});

test("unavailable guarded RPC cannot fall back to plain save", async (t) => {
  const f = await fixture(t);
  const before = await f.sharing.pull(2);
  f.hooks.beforeSave = () => { throw { status: 404, code: "PGRST202" }; };
  assert.equal((await f.sharing.save(2, "all", before)).status, "unavailable");
  assert.deepEqual(f.calls.map(([name]) => name), [PULL, SAVE, PULL]);
  assert.equal(f.rows.size, 0);
});

test("a new profile with a deleted one's number starts without its choice", async (t) => {
  const f = await fixture(t, { record: CHOICE });
  await f.sharing.pull(2);
  assert.equal(f.sharing.choice(2)?.mode, "all");
  await ProfileManager.deleteProfile("2");
  f.rows.clear();
  await ProfileManager.replaceProfiles([{ id: "1", name: "Main" }, { id: "2", name: "New" }]);
  assert.equal(f.sharing.choice(2), null);
  const before = await f.sharing.pull(2);
  assert.equal(before.status, "missing");
  const { state } = await f.sharing.save(2, "off", before);
  assert.deepEqual(state.record.previousFlags, { addons: false, plugins: false });
});

test("a profile deleted on another device takes its cached choice along", async (t) => {
  const f = await fixture(t, { record: CHOICE });
  await f.sharing.pull(2);
  await ProfileManager.replaceProfiles([{ id: "1", name: "Main" }]);
  assert.equal(f.sharing.choice(2), null);
});

for (const crossing of ["a newer reply", "an account change"]) {
  test(`a pending sharing reply is stale after ${crossing}`, async (t) => {
    const f = await fixture(t, { record: CHOICE });
    let generation = AuthManager.getSessionGeneration();
    t.mock.method(AuthManager, "getSessionGeneration", () => generation);
    const requested = Promise.withResolvers();
    const reply = Promise.withResolvers();
    f.hooks.read = () => {
      requested.resolve();
      return reply.promise;
    };
    const pending = f.sharing.pull(2);
    await requested.promise;
    f.hooks.read = null;
    const winner = { ...CHOICE, mode: "off", changeId: "winner" };
    const sameAccount = crossing === "a newer reply";
    if (sameAccount) {
      f.rows.set(`${PLATFORM}:2`, { settings_json: winner, updated_at: "2026-12-28T11:40:02.123456+00:00" });
      assert.deepEqual((await f.sharing.pull(2)).record, winner);
    } else {
      generation += 1;
    }
    reply.resolve();
    assert.equal((await pending).status, "stale");
    assert.deepEqual(f.sharing.choice(2), sameAccount ? winner : null);
  });
}

test("deleting the active profile persists the surviving list and selects the main profile", async (t) => {
  await fixture(t);
  await ProfileManager.replaceProfiles([
    { id: "1", name: "Main" }, { id: "2", name: "Delete me" }, { id: "3", name: "Keep me" }
  ]);
  await ProfileManager.setActiveProfile("2");

  assert.equal(await ProfileManager.deleteProfile("2"), true);
  assert.deepEqual(JSON.parse(localStorage.getItem("profiles")).map(({ id }) => id), ["1", "3"]);
  assert.deepEqual((await ProfileManager.getProfiles()).map(({ id, name }) => [id, name]), [
    ["1", "Main"], ["3", "Keep me"]
  ]);
  assert.equal(ProfileManager.getActiveProfileId(), "1");
});
