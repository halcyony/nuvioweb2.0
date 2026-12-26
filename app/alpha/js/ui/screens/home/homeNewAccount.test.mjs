import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { focusHomeNotice } from "./homeNotice.js";

globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const { Router } = await import("../../navigation/router.js");
const { HomeScreen } = await import("./homeScreen.js");
const { watchProgressRepository } = await import("../../../data/repository/watchProgressRepository.js");
const { watchedItemsRepository } = await import("../../../data/repository/watchedItemsRepository.js");

test("a new account's grey cards are cleared once its empty history is read", async (t) => {
  t.mock.method(watchProgressRepository, "getAllForContinueWatching", async () => []);
  t.mock.method(watchProgressRepository, "getRecent", async () => []);
  t.mock.method(watchedItemsRepository, "getAll", async () => []);
  const current = Router.current;
  Router.current = "home";
  t.after(() => (Router.current = current));
  let redraws = 0;
  const home = Object.assign(Object.create(HomeScreen), {
    continueWatchingLoading: true,
    continueWatchingDisplay: [],
    traceContinueWatching() {},
    selectNextUpProgressCandidates: () => [],
    getContinueWatchingWatchedItems: () => [],
    requestBackgroundRender: () => (redraws += 1)
  });
  const { ProfileManager } = await import("../../../core/profile/profileManager.js");
  await home.refreshContinueWatchingFromStore(ProfileManager.getActiveProfileId());
  assert.equal(home.continueWatchingLoading, false);
  assert.equal(redraws, 1);
});

test("the notice's two buttons are reached with the arrows", () => {
  const buttons = [0, 1].map(() => {
    const classes = new Set();
    return {
      classList: {
        contains: (name) => classes.has(name),
        toggle: (name, on) => (on ? classes.add(name) : classes.delete(name))
      },
      focus() {}
    };
  });
  const container = { querySelector: () => ({ querySelectorAll: () => buttons }) };
  assert.equal(focusHomeNotice(container), buttons[0]);
  assert.equal(focusHomeNotice(container, 1), buttons[1]);
  assert.equal(focusHomeNotice(container, 1), buttons[1]);
  assert.equal(focusHomeNotice(container, -1), buttons[0]);
  assert.equal(focusHomeNotice({ querySelector: () => null }), null);
  assert.match(readFileSync(new URL("./homeScreen.js", import.meta.url), "utf8"), /focusHomeNotice\(this\.container, code/);
});

test("Use a setup link comes first and opens the paste box", (t) => {
  const navigate = t.mock.method(Router, "navigate", async () => {});
  HomeScreen.runHomeNoticeAction("openSetupLink");
  assert.deepEqual(navigate.mock.calls[0].arguments, ["phoneSetup", { paste: true }]);
});
