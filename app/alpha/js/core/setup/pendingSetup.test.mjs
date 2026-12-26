import assert from "node:assert/strict";
import test from "node:test";

import { clearAccountLocalData } from "../auth/accountLocalDataReset.js";
import { encodeSetupData } from "./setupLink.js";
import {
  capturePendingSetup,
  clearPendingSetup,
  getPendingSetupErrorCode,
  getPendingSetupStatus,
  PENDING_SETUP_MAX_AGE_MS,
  readPendingSetup,
  watchForSetupLinks
} from "./pendingSetup.js";

const values = new Map();
globalThis.localStorage = {
  getItem: (key) => values.get(key) ?? null,
  setItem: (key, value) => values.set(key, String(value)),
  removeItem: (key) => values.delete(key),
  key: (index) => [...values.keys()][index] ?? null,
  get length() {
    return values.size;
  }
};

function openAt(hash) {
  const location = { hash, pathname: "/", search: "" };
  const history = {
    state: null,
    replaceState(_state, _title, url) {
      this.url = url;
      location.hash = "";
    }
  };
  return { location, history };
}

const data = await encodeSetupData({ addons: [{ url: "https://a.example.invalid", enabled: true }] });

test.beforeEach(() => {
  clearPendingSetup();
  values.clear();
});

test("a link leaves the address bar at once and survives a reload and the sign-in reset", async () => {
  const page = openAt(`#setup=${data}`);
  const captured = capturePendingSetup(page);
  assert.equal(page.history.url, "/");
  await captured;
  clearAccountLocalData(globalThis.localStorage, null);
  await capturePendingSetup(openAt(""));
  assert.equal(getPendingSetupStatus(), "ready");
  assert.equal((await readPendingSetup()).addons[0].url, "https://a.example.invalid");
  clearPendingSetup();
  assert.equal(values.size, 0);
  assert.equal(getPendingSetupStatus(), null);
});

test("a waiting link is dropped after a day", async () => {
  await capturePendingSetup(openAt(`#setup=${data}`));
  const [[key, stored]] = values;
  values.set(key, JSON.stringify({ ...JSON.parse(stored), savedAt: Date.now() - PENDING_SETUP_MAX_AGE_MS }));
  await capturePendingSetup(openAt(""));
  assert.equal(getPendingSetupStatus(), null);
  assert.equal(values.size, 0);
});

test("a broken link is remembered as broken, without its data", async () => {
  await capturePendingSetup(openAt("#setup=zBroken"));
  assert.equal(getPendingSetupStatus(), "broken");
  assert.equal(getPendingSetupErrorCode(), "broken");
  assert.equal(await readPendingSetup(), null);
  assert.doesNotMatch([...values.values()].join(), /zBroken/);
});

test("other addresses are left alone", async () => {
  const page = openAt("#/settings");
  await capturePendingSetup(page);
  assert.equal(page.history.url, undefined);
  assert.equal(getPendingSetupStatus(), null);
});

test("a link opened while the app runs starts the app again before the router sees it", async () => {
  const listeners = {};
  const page = openAt(`#setup=${data}`);
  const reloaded = new Promise((resolve) => { page.location.reload = resolve; });
  watchForSetupLinks({ ...page, addEventListener: (type, listener) => { listeners[type] = listener; } });
  let stopped = false;
  listeners.popstate({ stopImmediatePropagation: () => { stopped = true; } });
  assert.equal(stopped, true);
  await reloaded;
  assert.equal(getPendingSetupStatus(), "ready");
});
