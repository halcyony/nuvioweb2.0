import test from "node:test";
import assert from "node:assert/strict";
import { addonRepository } from "./addonRepository.js";

const addon = (baseUrl) => ({ status: "success", data: { baseUrl, id: baseUrl, name: baseUrl, catalogs: [] } });
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("a slow add-on is left out at first, joins when it answers, and is waited for by whoever saves the list", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const slow = "https://slow.example";
  t.mock.method(addonRepository, "getInstalledAddonUrls", () => ["https://good.example", slow]);
  let answers = [];
  t.mock.method(addonRepository, "fetchAddon", (url) => {
    const known = addonRepository.manifestCache.get(url);
    if (url !== slow || known) return Promise.resolve(addon(url));
    return new Promise((resolve) => answers.push(() => {
      addonRepository.manifestCache.set(url, addon(url).data);
      resolve(addon(url));
    }));
  });
  const names = (list) => list.map((entry) => entry.baseUrl);

  const first = addonRepository.getInstalledAddons();
  await settle();
  t.mock.timers.tick(5000);
  assert.deepEqual(names(await first), ["https://good.example"]);

  const saving = addonRepository.getInstalledAddons({ patient: true });
  await settle();
  t.mock.timers.tick(5000);
  let done = false;
  void saving.then(() => { done = true; });
  await settle();
  assert.equal(done, false);

  answers.forEach((answer) => answer());
  assert.deepEqual(names(await saving), ["https://good.example", slow]);
  assert.deepEqual(names(await addonRepository.getInstalledAddons()), ["https://good.example", slow]);
});

test("a late answer alone makes the next list complete", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  addonRepository.invalidateInstalledAddonsCache();
  addonRepository.manifestCache.clear();
  const slow = "https://slow.example";
  t.mock.method(addonRepository, "getInstalledAddonUrls", () => [slow]);
  let answer;
  t.mock.method(addonRepository, "fetchAddon", (url) => answer ? Promise.resolve(addon(url)) : new Promise((resolve) => { answer = () => resolve(addon(url)); }));
  const first = addonRepository.getInstalledAddons();
  await settle();
  t.mock.timers.tick(5000);
  assert.deepEqual(await first, []);
  answer();
  await settle();
  assert.equal((await addonRepository.getInstalledAddons()).length, 1);
});
