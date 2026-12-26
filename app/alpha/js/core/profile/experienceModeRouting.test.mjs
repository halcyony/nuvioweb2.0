import assert from "node:assert/strict";
import test from "node:test";

const stored = new Map();
globalThis.localStorage = {
  getItem: (key) => stored.get(key) ?? null,
  setItem: (key, value) => stored.set(key, String(value)),
  removeItem: (key) => stored.delete(key)
};
const { resolveExperienceRoute } = await import("./experienceModeRouting.js");
const { ExperienceModeStore } = await import("../../data/local/experienceModeStore.js");
const { addonRepository } = await import("../../data/repository/addonRepository.js");

const route = (profileId) => resolveExperienceRoute(profileId, { pullRemoteSettings: false });

test("in a browser a new profile goes straight to Home, with no Quick Setup", async () => {
  assert.equal(ExperienceModeStore.needsQuickSetup("7"), true);
  assert.equal(await route("7"), "home");
});

test("in a browser an Essential account without add-ons is not sent to the TV's QR page", async (t) => {
  t.mock.method(addonRepository, "getInstalledAddons", async () => []);
  ExperienceModeStore.setForProfile("8", { mode: "ESSENTIAL" }, { syncSource: "bootstrap" });
  assert.equal(await route("8"), "home");
});
