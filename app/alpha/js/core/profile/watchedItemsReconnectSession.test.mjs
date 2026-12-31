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

test("a mark pulled in during a save still disappears when another device removes it", async () => {
  switchAccount();
  const { watchedItemsRepository } = await import("../../data/repository/watchedItemsRepository.js");
  const saved = new Map([[watchedRow.content_id, watchedRow]]);
  const saveStarted = Promise.withResolvers();
  const finishSave = Promise.withResolvers();
  installCloud(async (procedure, body) => {
    if (procedure === "sync_pull_watched_items") return [...saved.values()];
    if (procedure === "sync_push_watched_items") {
      saveStarted.resolve();
      await finishSave.promise;
      body.p_items.forEach((item) => saved.set(item.content_id, item));
    }
    return [];
  });
  const fromOtherDevice = { ...watchedRow, content_id: "tt-elsewhere", watched_at: Date.now() + 60_000 };
  await watchedItemsRepository.replaceAll([{ contentId: "tt-here", contentType: "movie" }]);
  const saving = WatchedItemsSyncService.push();
  await saveStarted.promise;
  saved.set(fromOtherDevice.content_id, fromOtherDevice);
  const pulled = await WatchedItemsSyncService.pull({ requireFresh: true });
  assert.ok(pulled.some((item) => item.contentId === fromOtherDevice.content_id));
  finishSave.resolve();
  assert.equal(await saving, true);

  saved.delete(fromOtherDevice.content_id);
  const afterRemoval = await WatchedItemsSyncService.pull({ requireFresh: true });
  assert.deepEqual(afterRemoval.map((item) => item.contentId).sort(), ["tt-here", watchedRow.content_id]);
  assert.equal(await WatchedItemsSyncService.hasUnsyncedItems(), false);
});

test("an old save cannot acknowledge a mark removed and set again at the same time", async (t) => {
  switchAccount();
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_790_000_000_000 });
  const { watchedItemsRepository } = await import("../../data/repository/watchedItemsRepository.js");
  const saveStarted = Promise.withResolvers();
  const finishSave = Promise.withResolvers();
  const finishedDelete = Promise.withResolvers();
  installCloud(async (procedure) => {
    if (procedure === "sync_push_watched_items") {
      saveStarted.resolve();
      await finishSave.promise;
    }
    if (procedure === "sync_delete_watched_items") finishedDelete.resolve();
    if (procedure === "sync_pull_watched_items") return [watchedRow];
    return [];
  });
  const item = { contentId: "tt-marked-again", contentType: "movie" };
  await watchedItemsRepository.mark(item, { skipTrackingWrite: true });
  const saving = WatchedItemsSyncService.push();
  await saveStarted.promise;
  await watchedItemsRepository.unmark(item.contentId, { skipTrackingWrite: true });
  await watchedItemsRepository.mark(item, { skipTrackingWrite: true });
  finishSave.resolve();
  assert.equal(await saving, true);
  await finishedDelete.promise;
  const pulled = await WatchedItemsSyncService.pull({ requireFresh: true });
  assert.ok(pulled.some((entry) => entry.contentId === item.contentId));
  assert.equal(await WatchedItemsSyncService.hasUnsyncedItems(), true);
});

test("an offline mark survives a restart and a successful delete of another mark", async (t) => {
  switchAccount();
  t.mock.method(console, "warn", () => {});
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_790_000_000_000 });
  const { watchedItemsRepository } = await import("../../data/repository/watchedItemsRepository.js");
  const saved = new Map([[watchedRow.content_id, watchedRow], ["tt-remove", { ...watchedRow, content_id: "tt-remove" }]]);
  installCloud((procedure, body) => {
    if (procedure === "sync_push_watched_items") throw new Error("offline");
    if (procedure === "sync_delete_watched_items") body.p_keys.forEach((item) => saved.delete(item.content_id));
    if (procedure === "sync_pull_watched_items") return [...saved.values()];
    return [];
  });
  await WatchedItemsSyncService.pull({ requireFresh: true });
  await watchedItemsRepository.mark({ contentId: "tt-offline", watchedAt: watchedRow.watched_at }, { skipTrackingWrite: true });
  assert.equal(await WatchedItemsSyncService.push(), false);
  await watchedItemsRepository.unmark("tt-remove", { skipTrackingWrite: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(saved.has("tt-remove"), false);
  const { WatchedItemsSyncService: reopened } = await import("./watchedItemsSyncService.js?reopened");
  for (let read = 0; read < 4; read += 1) {
    t.mock.timers.tick(120_000);
    const pulled = await reopened.pull({ requireFresh: true });
    assert.deepEqual(pulled.map((item) => item.contentId).sort(), ["tt-offline", watchedRow.content_id]);
    assert.equal(await reopened.hasUnsyncedItems(), true);
  }
});

test("a pull during a cloud delete cannot restore the locally removed mark", async (t) => {
  switchAccount();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { watchedItemsRepository } = await import("../../data/repository/watchedItemsRepository.js");
  const deleteStarted = Promise.withResolvers();
  const finishDelete = Promise.withResolvers();
  let saved = [watchedRow];
  installCloud(async (procedure) => {
    if (procedure === "sync_delete_watched_items") {
      deleteStarted.resolve();
      await finishDelete.promise;
      saved = [];
    }
    if (procedure === "sync_pull_watched_items") return saved;
    return [];
  });
  await WatchedItemsSyncService.pull({ requireFresh: true });
  await watchedItemsRepository.unmark(watchedRow.content_id, { skipTrackingWrite: true });
  await deleteStarted.promise;
  const pulling = WatchedItemsSyncService.pull({ requireFresh: true });
  await new Promise((resolve) => setImmediate(resolve));
  finishDelete.resolve();
  assert.deepEqual(await pulling, []);
  assert.deepEqual(await watchedItemsRepository.listLocal(), []);
});

test("an empty answer from the cloud never clears the marks on this device", async () => {
  switchAccount();
  const { watchedItemsRepository } = await import("../../data/repository/watchedItemsRepository.js");
  const profileId = Number(ProfileManager.getActiveProfileId()) || 1;
  let rows = [watchedRow, { ...watchedRow, content_id: "tt-other" }];
  installCloud((procedure) => (procedure === "sync_pull_watched_items" ? rows : []));
  await watchedItemsRepository.replaceAll([], profileId);
  await WatchedItemsSyncService.pull({ requireFresh: true });
  assert.equal((await watchedItemsRepository.listLocal()).length, 2);
  rows = [];
  assert.equal((await WatchedItemsSyncService.pull({ requireFresh: true })).length, 2);
  assert.equal((await watchedItemsRepository.listLocal()).length, 2);
  // One left in the cloud is an answer: the other was removed elsewhere.
  rows = [watchedRow];
  await WatchedItemsSyncService.pull({ requireFresh: true });
  assert.equal((await watchedItemsRepository.listLocal()).length, 1);
});

test("a refused removal stays hidden after reopening and retries for its own profile", async (t) => {
  switchAccount();
  t.mock.method(console, "warn", () => {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { watchedItemsRepository } = await import("../../data/repository/watchedItemsRepository.js");
  const other = { ...watchedRow, content_id: "tt-other" };
  let rows = [watchedRow, other];
  let refusing = true;
  const calls = installCloud((procedure, body) => {
    if (procedure === "sync_pull_watched_items") return rows;
    if (procedure === "sync_delete_watched_items") {
      if (refusing) throw new Error("offline");
      assert.equal(body.p_profile_id, 1);
      rows = rows.filter((row) => !body.p_keys.some((key) => key.content_id === row.content_id));
    }
    return [];
  });
  await WatchedItemsSyncService.pull({ requireFresh: true });
  await watchedItemsRepository.unmark(watchedRow.content_id, { skipTrackingWrite: true });
  await new Promise(setImmediate);
  const { WatchedItemsSyncService: reopened } = await import("./watchedItemsSyncService.js?removal-reopened");

  await ProfileManager.setActiveProfile("2");
  assert.equal((await reopened.pull({ requireFresh: true })).length, 2);
  await ProfileManager.setActiveProfile("1");
  assert.deepEqual((await reopened.pull({ requireFresh: true })).map((row) => row.contentId), [other.content_id]);
  assert.equal(await reopened.hasUnsyncedItems(), true);
  await new Promise(setImmediate);

  refusing = false;
  await reopened.pull({ requireFresh: true });
  await new Promise(setImmediate);
  assert.deepEqual(rows.map((row) => row.content_id), [other.content_id]);
  assert.equal(await reopened.hasUnsyncedItems(), false);
  const deleteCount = calls.filter(({ procedure }) => procedure === "sync_delete_watched_items").length;
  await reopened.pull({ requireFresh: true });
  await new Promise(setImmediate);
  assert.equal(calls.filter(({ procedure }) => procedure === "sync_delete_watched_items").length, deleteCount);
});

test("a mark made again cancels a refused removal", async (t) => {
  switchAccount();
  t.mock.method(console, "warn", () => {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { watchedItemsRepository } = await import("../../data/repository/watchedItemsRepository.js");
  let rows = [watchedRow];
  const calls = installCloud((procedure, body) => {
    if (procedure === "sync_pull_watched_items") return rows;
    if (procedure === "sync_delete_watched_items") throw new Error("offline");
    if (procedure === "sync_push_watched_items") rows = body.p_items;
    return [];
  });
  await WatchedItemsSyncService.pull({ requireFresh: true });
  await watchedItemsRepository.unmark(watchedRow.content_id, { skipTrackingWrite: true });
  await new Promise(setImmediate);
  await watchedItemsRepository.mark({ contentId: watchedRow.content_id }, { skipTrackingWrite: true });
  assert.equal(await WatchedItemsSyncService.push(), true);
  assert.equal((await WatchedItemsSyncService.pull({ requireFresh: true }))[0].contentId, watchedRow.content_id);
  await new Promise(setImmediate);
  assert.equal(calls.filter(({ procedure }) => procedure === "sync_delete_watched_items").length, 1);
  assert.equal(await WatchedItemsSyncService.hasUnsyncedItems(), false);
});

test("an unanswered watched read times out and aborts without clearing the local marks", async (t) => {
  switchAccount();
  t.mock.method(console, "warn", () => {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { watchedItemsRepository } = await import("../../data/repository/watchedItemsRepository.js");
  await watchedItemsRepository.replaceAll([{ contentId: watchedRow.content_id }]);
  let signal;
  t.mock.method(globalThis, "fetch", (_url, init) => {
    signal = init.signal;
    return new Promise(() => {});
  });
  const pull = WatchedItemsSyncService.pull({ requireFresh: true });
  await new Promise(setImmediate);
  t.mock.timers.tick(10_000);
  await new Promise(setImmediate);
  assert.equal(signal?.aborted, true);
  assert.equal(await pull, null);
  assert.deepEqual((await watchedItemsRepository.listLocal()).map((row) => row.contentId), [watchedRow.content_id]);
});

test("an unanswered save and delete stay pending while a watched read can finish", async (t) => {
  switchAccount();
  t.mock.method(console, "warn", () => {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { watchedItemsRepository } = await import("../../data/repository/watchedItemsRepository.js");
  const other = { ...watchedRow, content_id: "tt-other" };
  const calls = installCloud((procedure) => {
    if (procedure === "sync_pull_watched_items") return [watchedRow, other];
    return new Promise(() => {});
  });
  await WatchedItemsSyncService.pull({ requireFresh: true });
  await watchedItemsRepository.mark({ contentId: "tt-pending" }, { skipTrackingWrite: true });
  const saving = WatchedItemsSyncService.push();
  await new Promise(setImmediate);
  await watchedItemsRepository.unmark(watchedRow.content_id, { skipTrackingWrite: true });
  t.mock.timers.tick(60_000);
  await new Promise(setImmediate);
  assert.ok(calls.some(({ procedure }) => procedure === "sync_delete_watched_items"));
  assert.equal(await saving, false);
  const reading = WatchedItemsSyncService.pull({ requireFresh: true });
  assert.deepEqual(await Promise.race([reading, new Promise((resolve) => setImmediate(() => resolve(null)))
  ]).then((rows) => rows?.map((row) => row.contentId).sort()), ["tt-other", "tt-pending"]);
  t.mock.timers.tick(10_000);
  await new Promise(setImmediate);
  assert.equal(await WatchedItemsSyncService.hasUnsyncedItems(), true);
});

test("a save on a slow connection still counts after 20 seconds", async (t) => {
  switchAccount();
  t.mock.method(console, "warn", () => {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { watchedItemsRepository } = await import("../../data/repository/watchedItemsRepository.js");
  let answer;
  installCloud((procedure) => procedure === "sync_push_watched_items"
    ? new Promise((resolve) => { answer = resolve; })
    : [watchedRow]);
  await WatchedItemsSyncService.pull({ requireFresh: true });
  await watchedItemsRepository.mark({ contentId: "tt-slow" }, { skipTrackingWrite: true });
  const saving = WatchedItemsSyncService.push();
  await new Promise(setImmediate);
  t.mock.timers.tick(20_000);
  await new Promise(setImmediate);
  answer([]);
  assert.equal(await saving, true);
  assert.equal(await WatchedItemsSyncService.hasUnsyncedItems(), false);
});
