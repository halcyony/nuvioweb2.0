import assert from "node:assert/strict";
import test from "node:test";

// A reconnect sync retries pull-then-push for about half a minute. Signing out
// and in as another account inside that window used to let the old run's push go
// out under the new session, carrying the new account's freshly reset, empty
// watched store -- which replaced that account's cloud history with nothing.

function createStorage() {
  const values = new Map();
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear()
  };
}

globalThis.localStorage = createStorage();

const { WatchProgressSyncService } = await import("./watchProgressSyncService.js");
const { WatchedItemsSyncService } = await import("./watchedItemsSyncService.js");
const { AuthManager } = await import("../auth/authManager.js");
const { AuthState } = await import("../auth/authState.js");
const { ProfileManager } = await import("./profileManager.js");

const watchedRow = {
  content_id: "tt-watched",
  content_type: "movie",
  title: "Watched",
  season: null,
  episode: null,
  watched_at: 1700000000000
};

function installCloud(onRequest) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const procedure = String(url).split("/rpc/")[1] || "";
    const body = init?.body ? JSON.parse(init.body) : {};
    calls.push({ procedure, body, generation: AuthManager.getSessionGeneration() });
    const result = (await onRequest?.(procedure, body)) ?? [];
    return {
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => result,
      text: async () => JSON.stringify(result)
    };
  };
  return calls;
}

// What a sign-out followed by another account's sign-in leaves behind: a new
// session generation, still authenticated, with this device's account data gone.
function switchAccount() {
  AuthManager.sessionGeneration += 1;
  globalThis.localStorage.clear();
  AuthManager.setState(AuthState.AUTHENTICATED);
}

test("a reconnect run that outlives its session pushes nothing under the next one", async () => {
  globalThis.localStorage.clear();
  AuthManager.setState(AuthState.AUTHENTICATED);
  let switched = false;
  const calls = installCloud((procedure) => {
    if (procedure === "sync_pull_watched_items" && !switched) {
      switched = true;
      switchAccount();
      return [watchedRow];
    }
    return [];
  });

  await WatchProgressSyncService.syncAfterReconnect("test");

  assert.equal(switched, true, "the watched pull reached the cloud");
  const afterSwitch = calls.filter((call) => call.generation !== calls[0].generation);
  assert.deepEqual(
    afterSwitch.filter((call) => call.procedure.startsWith("sync_push_")).map((call) => call.procedure),
    []
  );
});

test("a reconnect run whose profile changes mid-pull pushes nothing for the new profile", async () => {
  globalThis.localStorage.clear();
  AuthManager.setState(AuthState.AUTHENTICATED);
  await ProfileManager.setActiveProfile("1");
  let switched = false;
  const calls = installCloud(async (procedure) => {
    if (procedure === "sync_pull_watched_items" && !switched) {
      switched = true;
      await ProfileManager.setActiveProfile("2");
      return [watchedRow];
    }
    return [];
  });

  await WatchProgressSyncService.syncAfterReconnect("test");

  assert.equal(switched, true, "the watched pull reached the cloud");
  const pullIndex = calls.findIndex((call) => call.procedure === "sync_pull_watched_items");
  assert.deepEqual(
    calls.slice(pullIndex + 1).filter((call) => call.procedure.startsWith("sync_push_")).map((call) => call.procedure),
    []
  );
  await ProfileManager.setActiveProfile("1");
});

test("a watched push pinned to an earlier session is refused before it is sent", async () => {
  globalThis.localStorage.clear();
  AuthManager.setState(AuthState.AUTHENTICATED);
  const calls = installCloud();
  const sessionGeneration = AuthManager.getSessionGeneration();
  switchAccount();

  assert.equal(await WatchedItemsSyncService.push({ sessionGeneration, profileId: 1 }), false);
  assert.deepEqual(calls, []);
});

test("a watched push pinned to another profile is refused", async () => {
  globalThis.localStorage.clear();
  AuthManager.setState(AuthState.AUTHENTICATED);
  const calls = installCloud();

  assert.equal(
    await WatchedItemsSyncService.push({
      sessionGeneration: AuthManager.getSessionGeneration(),
      profileId: 2
    }),
    false
  );
  assert.deepEqual(calls, []);
});

test("a mark whose save failed outlives any number of reads, and an un-mark elsewhere still counts", async (t) => {
  switchAccount();
  const { watchedItemsRepository } = await import("../../data/repository/watchedItemsRepository.js");
  t.mock.method(console, "warn", () => {});
  t.mock.timers.enable({ apis: ["Date"], now: 1_790_000_000_000 });
  const profileId = Number(ProfileManager.getActiveProfileId()) || 1;
  const saved = new Map([[watchedRow.content_id, watchedRow]]);
  let failing = true;
  installCloud((procedure, body) => {
    if (procedure === "sync_pull_watched_items") return [...saved.values()];
    if (procedure === "sync_push_watched_items") {
      if (failing) throw new Error("offline");
      body.p_items.forEach((item) => saved.set(item.content_id, item));
    }
    return [];
  });
  const marked = async () => (await watchedItemsRepository.listLocal()).some((item) => item.contentId === "tt-new");
  await watchedItemsRepository.replaceAll([{ contentId: "tt-new", contentType: "movie", watchedAt: Date.now() }], profileId);
  for (let sync = 0; sync < 4; sync += 1) {
    t.mock.timers.tick(120_000);
    await WatchedItemsSyncService.pull({ requireFresh: true });
    assert.equal(await marked(), true, `read ${sync + 1}`);
    assert.equal(await WatchedItemsSyncService.hasUnsyncedItems(), true);
    assert.equal(await WatchedItemsSyncService.push(), false);
  }
  failing = false;
  assert.equal(await WatchedItemsSyncService.push(), true);
  assert.equal(await WatchedItemsSyncService.hasUnsyncedItems(), false);
  t.mock.timers.tick(120_000);
  await WatchedItemsSyncService.pull({ requireFresh: true });
  assert.equal(await marked(), true);
  saved.delete("tt-new");
  t.mock.timers.tick(120_000);
  await WatchedItemsSyncService.pull({ requireFresh: true });
  assert.equal(await marked(), false);
});

test("a mark made after an overlapping save is still waiting, not agreed", async (t) => {
  switchAccount();
  const { watchedItemsRepository } = await import("../../data/repository/watchedItemsRepository.js");
  t.mock.timers.enable({ apis: ["Date"], now: 1_790_000_000_000 });
  const profileId = Number(ProfileManager.getActiveProfileId()) || 1;
  const saved = new Map([[watchedRow.content_id, watchedRow]]);
  let holding = null;
  installCloud(async (procedure, body) => {
    if (procedure === "sync_pull_watched_items") {
      const rows = [...saved.values()];
      if (holding) await holding;
      return rows;
    }
    if (procedure === "sync_push_watched_items") body.p_items.forEach((item) => saved.set(item.content_id, item));
    return [];
  });
  const ids = async () => (await watchedItemsRepository.listLocal()).map((item) => item.contentId).sort();
  const mark = async (contentId) =>
    watchedItemsRepository.replaceAll(
      [...(await watchedItemsRepository.listLocal()), { contentId, contentType: "movie", watchedAt: Date.now() }],
      profileId
    );
  await watchedItemsRepository.replaceAll([], profileId);
  await WatchedItemsSyncService.pull({ requireFresh: true });
  t.mock.timers.tick(1000);
  await mark("tt-first");
  let release;
  holding = new Promise((resolve) => (release = resolve));
  const overlapped = WatchedItemsSyncService.pull({ requireFresh: true });
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(1000);
  assert.equal(await WatchedItemsSyncService.push(), true);
  t.mock.timers.tick(1000);
  await mark("tt-second");
  t.mock.timers.tick(1000);
  release();
  await overlapped;
  holding = null;
  t.mock.timers.tick(120_000);
  await WatchedItemsSyncService.pull({ requireFresh: true });
  assert.ok((await ids()).includes("tt-second"));
  // The one that was saved is agreed: un-marked elsewhere, it goes.
  saved.delete("tt-first");
  t.mock.timers.tick(120_000);
  await WatchedItemsSyncService.pull({ requireFresh: true });
  assert.deepEqual((await ids()).filter((id) => id !== watchedRow.content_id), ["tt-second"]);
});
