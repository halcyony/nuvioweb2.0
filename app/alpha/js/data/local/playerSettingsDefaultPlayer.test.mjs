import test from "node:test";
import assert from "node:assert/strict";

const values = new Map();
globalThis.localStorage = {
  getItem: (k) => values.get(k) ?? null,
  setItem: (k, v) => values.set(k, String(v)),
  removeItem: (k) => values.delete(k)
};
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)", platform: "iPhone", maxTouchPoints: 5 }
});
const { PlayerSettingsStore } = await import("./playerSettingsStore.js");

test("an iPhone that never chose a player starts with Outplayer, and turning it off sticks", () => {
  assert.equal(PlayerSettingsStore.get().browserExternalPlayer, "outplayer");
  PlayerSettingsStore.set({ browserExternalPlayer: "disabled" });
  assert.equal(PlayerSettingsStore.get().browserExternalPlayer, "disabled");
});
