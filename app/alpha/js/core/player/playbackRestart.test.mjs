import test from "node:test";
import assert from "node:assert/strict";
import { createRestartJournal, chooseRestartPosition, findRestartCopy, restartProfileAction } from "./playbackRestart.js";

const title = { itemId: "tt001", itemType: "series", videoId: "tt001:1:2", season: 1, episode: 2 };
const copyKey = "a".repeat(64);
const record = { ...title, copyKey, userId: "owner-a", accountId: "account-a", profileId: "2", positionMs: 42_000, activityAt: 900, state: "paused" };

function tabs() {
  const data = new Map();
  const storage = {
    getItem: (key) => data.get(key),
    setItem: (key, value) => data.set(key, value),
    removeItem: (key) => data.delete(key)
  };
  let now = 1000;
  return { open: () => createRestartJournal(storage, () => now), advance: (ms) => { now += ms; } };
}

test("only a recent background interruption can be consumed, and only once", () => {
  const tab = tabs();
  tab.open().hide(record);
  tab.advance(30_000);
  assert.deepEqual(tab.open().consume(), { ...record, hiddenAt: 1000 });
  assert.equal(tab.open().consume(), null);
  tab.open().hide(record);
  tab.advance(30 * 60_000 + 1);
  assert.equal(tab.open().consume(), null);
});

test("foreground return, intentional exit and completed playback retire the checkpoint", () => {
  for (const end of ["show", "clear"]) {
    const tab = tabs();
    const page = tab.open();
    page.hide(record);
    page[end]();
    assert.equal(tab.open().consume(), null);
  }
});

test("another account, a missing profile or unknown PIN status cannot recover", () => {
  const context = { userId: "owner-a", accountId: "account-a", activeProfileId: "2", profiles: [{ id: "2" }], pins: {} };
  assert.equal(restartProfileAction(record, context), "resume");
  assert.equal(restartProfileAction(record, { ...context, pins: { 2: true } }), "pin");
  assert.equal(restartProfileAction(record, { ...context, pins: null }), null);
  assert.equal(restartProfileAction(record, { ...context, accountId: "account-b" }), null);
  assert.equal(restartProfileAction(record, { ...context, userId: "owner-b" }), null);
  assert.equal(restartProfileAction(record, { ...context, activeProfileId: "1" }), null);
  assert.equal(restartProfileAction(record, { ...context, profiles: [] }), null);
});

test("preserves newer progress, including rewinds, and stands down for newer completions", () => {
  const progress = (positionMs, updatedAt, videoId = title.videoId) => ({
    contentId: title.itemId, season: 1, episode: videoId === title.videoId ? 2 : 3, videoId, positionMs, updatedAt
  });
  assert.equal(chooseRestartPosition(record, [progress(21_000, 950)], []), 21_000);
  assert.equal(chooseRestartPosition(record, [progress(52_000, 850)], []), 42_000);
  assert.equal(chooseRestartPosition(record, [progress(52_000, 950, "tt001:1:3")], []), 42_000);
  assert.equal(chooseRestartPosition(record, [], [{ contentId: "tt001", season: 1, episode: 2, watchedAt: 950 }]), null);
  assert.equal(chooseRestartPosition(record, null, []), null);
  assert.equal(chooseRestartPosition(record, [], null), null);
});

test("only a unique match for the interrupted copy can resume", async () => {
  const exact = { id: "copy", url: "https://files.invalid/movie" };
  const other = { id: "other", url: "https://files.invalid/other" };
  const fingerprint = async (stream) => stream.id === "copy" ? copyKey : "b".repeat(64);
  assert.equal(await findRestartCopy([other, exact], copyKey, fingerprint), exact);
  assert.equal(await findRestartCopy([other], copyKey, fingerprint), null);
  assert.equal(await findRestartCopy([exact, { ...exact }], copyKey, fingerprint), null);
});
