import test from "node:test";
import assert from "node:assert/strict";

test("a failed download is asked for again, also right after a switch of profile", async (t) => {
  const store = new Map();
  globalThis.localStorage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)), removeItem: (key) => store.delete(key), key: (i) => [...store.keys()][i], get length() { return store.size; } };
  const { AuthManager } = await import("../auth/authManager.js");
  const { ProfileManager } = await import("./profileManager.js");
  const { SupabaseApi } = await import("../../data/remote/supabase/supabaseApi.js");
  const { WatchProgressSyncService } = await import("./watchProgressSyncService.js");
  const { getWatchProgressPullState } = await import("./watchProgressPullState.js");
  let profile = "1";
  const asked = [];
  const others = new Set();
  t.mock.getter(AuthManager, "isAuthenticated", () => true);
  t.mock.method(AuthManager, "isSessionCurrent", () => true);
  t.mock.method(AuthManager, "getSessionGeneration", () => 1);
  t.mock.method(ProfileManager, "getActiveProfileId", () => profile);
  let works = false;
  t.mock.method(SupabaseApi, "rpc", async (name, body) => {
    if (name !== "sync_pull_watch_progress") {
      others.add(name);
      return [];
    }
    asked.push(body.p_profile_id);
    if (!works) throw Object.assign(new Error("down"), { status: 503 });
    return [];
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const settle = async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); await new Promise((resolve) => setImmediate(resolve)); };

  await WatchProgressSyncService.pull({ requireFresh: true });
  assert.equal(getWatchProgressPullState().reason, "HTTP 503");
  profile = "2";
  await WatchProgressSyncService.pull({ requireFresh: true });
  works = true;
  t.mock.timers.tick(5000);
  await settle();
  assert.deepEqual(asked, [1, 2, 2]);
  assert.ok(others.has("sync_pull_watched_items"));
  assert.equal(getWatchProgressPullState().status, "ok");
});
