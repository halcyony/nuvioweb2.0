import test from "node:test";
import assert from "node:assert/strict";
import { WatchProgressStore } from "../../data/local/watchProgressStore.js";
import { WatchedItemsStore } from "../../data/local/watchedItemsStore.js";
import { setWatchProgressPullState } from "../profile/watchProgressPullState.js";
import { isReportOutdated } from "./lateReturnReport.js";

const HOUR = 3600;
const report = (ageSeconds) => ({ ageSeconds, handoff: { progressContext: { itemId: "tt1", season: 1, episode: 2 } } });
const hoursAgo = (hours) => Date.now() - hours * HOUR * 1000;

test("a late report gives way to what was watched or finished since", async (t) => {
  let progress = [];
  let watched = [];
  t.mock.method(WatchProgressStore, "listForProfile", () => progress);
  t.mock.method(WatchedItemsStore, "listForProfile", () => watched);
  const late = () => isReportOutdated(report(9 * HOUR), { profileId: "1" });
  assert.equal(await late(), false);
  progress = [{ contentId: "tt1", season: 1, episode: 2, updatedAt: hoursAgo(12) }, { contentId: "tt1", season: 1, episode: 3, updatedAt: hoursAgo(1) }];
  assert.equal(await late(), false);
  progress.push({ contentId: "tt1", season: 1, episode: 2, updatedAt: hoursAgo(2) });
  assert.equal(await late(), true);
  assert.equal(await isReportOutdated(report(5), { profileId: "1" }), false);
  progress = [];
  watched = [{ contentId: "tt1", season: 1, episode: 2, watchedAt: hoursAgo(2) }];
  assert.equal(await late(), true);
});

test("a late report waits until the account was read, and not for ever", async (t) => {
  setWatchProgressPullState(null);
  let progress = [];
  t.mock.method(WatchProgressStore, "listForProfile", () => progress);
  t.mock.method(WatchedItemsStore, "listForProfile", () => []);
  const waiting = isReportOutdated(report(9 * HOUR), { profileId: "1", signedIn: true });
  await new Promise((resolve) => setTimeout(resolve, 20));
  progress = [{ contentId: "tt1", season: 1, episode: 2, updatedAt: hoursAgo(2) }];
  setWatchProgressPullState({ status: "ok" });
  assert.equal(await waiting, true);
  setWatchProgressPullState(null);
  progress = [];
  assert.equal(await isReportOutdated(report(9 * HOUR), { profileId: "1", signedIn: true, waitMs: 20 }), false);
});
