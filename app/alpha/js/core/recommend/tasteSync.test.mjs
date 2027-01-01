import assert from "node:assert/strict";
import test from "node:test";

globalThis.__NUVIO_INCLUDE_TRAKT_CLIENT_SECRET__ = false;
await import("../../ui/navigation/router.js");
const { AuthManager } = await import("../auth/authManager.js");
const { SupabaseApi } = await import("../../data/remote/supabase/supabaseApi.js");
const { changeTitles, cleanTitles, keepTasteOnly, mergeTitles, sameTitles, tasteOf, titlesOf } = await import("./taste.js");
const { syncTaste } = await import("./tasteSync.js");

const title = (id, which, at, name = `Film ${id}`) => ({ key: `movie:${id}`, which, at, ...(which ? { name } : {}) });

/** The server's guarded save, and any number of devices. */
function account(t, record = null) {
  let count = 0;
  const f = { row: record && { settings_json: record, updated_at: "2026-12-31T05:00:00.000001+00:00" }, saves: 0, hooks: {} };
  t.mock.getter(AuthManager, "isAuthenticated", () => !f.signedOut);
  t.mock.method(AuthManager, "isSessionCurrent", (session) => session === AuthManager.getSessionGeneration() && !f.sessionOver);
  t.mock.method(SupabaseApi, "rpc", async (name, args, signedIn, { expectedSessionGeneration }) => {
    assert.equal(signedIn, true);
    assert.equal(expectedSessionGeneration, AuthManager.getSessionGeneration());
    assert.equal(args.p_platform, "web_taste");
    if (name === "sync_pull_profile_settings_blob") {
      await f.hooks.read?.();
      return f.row ? [structuredClone(f.row)] : [];
    }
    assert.equal(name, "sync_push_profile_settings_blob_guarded");
    await f.hooks.beforeSave?.();
    if ((f.row?.updated_at ?? null) !== args.p_expected_updated_at) throw Object.assign(new Error("changed"), { status: 409, code: "PT409" });
    count += 1;
    f.saves += 1;
    f.row = { settings_json: structuredClone(args.p_settings_json), updated_at: `2026-12-31T05:00:01.${String(count).padStart(6, "0")}+00:00` };
    await f.hooks.afterSave?.();
    return f.row.updated_at;
  });
  f.device = (titles = []) => {
    const device = { titles };
    device.sync = () => syncTaste("1", { local: () => device.titles, keep: (next) => (device.titles = next) });
    return device;
  };
  return f;
}
const says = (device) => Object.fromEntries(device.titles.filter(({ which }) => which).map(({ key, which }) => [key.split(":")[1], which]));

test("hearts given on two devices both arrive on both", async (t) => {
  const f = account(t);
  const phone = f.device([title(1, "favourites", 100)]);
  const pc = f.device([title(2, "loved", 200), title(3, "notForMe", 300)]);
  assert.equal(await phone.sync(), true);
  assert.equal(await pc.sync(), true);
  assert.equal(await phone.sync(), true);
  assert.deepEqual(says(phone), { 1: "favourites", 2: "loved", 3: "notForMe" });
  assert.deepEqual(says(pc), says(phone));
});

test("a heart taken away stays away, and nothing is saved twice", async (t) => {
  const f = account(t);
  const phone = f.device([title(1, "favourites", 100)]);
  const pc = f.device();
  await phone.sync();
  await pc.sync();
  assert.deepEqual(says(pc), { 1: "favourites" });
  pc.titles = changeTitles(pc.titles, [], 500);
  await pc.sync();
  await phone.sync();
  assert.deepEqual(says(phone), {});
  const { saves } = f;
  await phone.sync();
  await pc.sync();
  assert.equal(f.saves, saves);
});

test("when the other device is faster, both changes are kept", async (t) => {
  const f = account(t);
  const phone = f.device([title(1, "favourites", 100)]);
  const pc = f.device([title(2, "loved", 200)]);
  let once = true;
  f.hooks.beforeSave = async () => {
    if (!once) return;
    once = false;
    f.hooks.beforeSave = null;
    await pc.sync();
  };
  assert.equal(await phone.sync(), true);
  assert.deepEqual(says(phone), { 1: "favourites", 2: "loved" });
  assert.equal(f.row.settings_json.titles.length, 2);
});

test("a heart given while the answer is on its way is not lost", async (t) => {
  const f = account(t, { version: 1, titles: [title(1, "favourites", 100)] });
  const phone = f.device();
  f.hooks.read = () => { if (!phone.titles.length) phone.titles = [title(9, "loved", 900)]; };
  await phone.sync();
  assert.deepEqual(says(phone), { 1: "favourites", 9: "loved" });
});

test("a record that vanished is written again from the device", async (t) => {
  const f = account(t);
  const phone = f.device([title(1, "favourites", 100)]);
  await phone.sync();
  f.row = null;
  await phone.sync();
  assert.deepEqual(says(phone), { 1: "favourites" });
  assert.equal(f.row.settings_json.titles.length, 1);
});

test("a newer version's record, no connection and a changed session touch nothing", async (t) => {
  const f = account(t, { version: 2, titles: "different" });
  const phone = f.device([title(1, "favourites", 100)]);
  assert.equal(await phone.sync(), false);
  assert.equal(f.saves, 0);
  f.row = null;
  f.hooks.read = () => { throw new Error("offline"); };
  assert.equal(await phone.sync(), false);
  assert.deepEqual(says(phone), { 1: "favourites" });
  f.hooks.read = () => { f.sessionOver = true; f.row = { settings_json: { version: 1, titles: [title(5, "loved", 5)] }, updated_at: "x" }; };
  assert.equal(await phone.sync(), false);
  assert.deepEqual(says(phone), { 1: "favourites" });
  assert.equal(f.saves, 0);
  f.signedOut = true;
  assert.equal(await phone.sync(), false);
});

test("putting lists together gives the same in any order", () => {
  const lists = [
    [title(1, "favourites", 5), title(2, "loved", 5), title(3, "", 9)],
    [title(1, "notForMe", 5), title(3, "loved", 8)],
    [title(2, "loved", 5, "Another name"), title(1, "", 5), title(4, "loved", 1)]
  ];
  const [a, b, c] = lists;
  const all = mergeTitles(a, b, c);
  for (const order of [[a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]]) {
    assert.deepEqual(order.reduce((x, y) => mergeTitles(x, y)), all);
  }
  assert.ok(sameTitles(mergeTitles(all, all), all));
  assert.deepEqual(all.find(({ key }) => key === "movie:3").which, "");
});

test("hearts from before there were times lose against any change since", () => {
  const old = titlesOf({ favourites: [{ key: "movie:1", name: "Old", tags: [] }], loved: [{ key: "movie:2", name: "Two" }] });
  assert.deepEqual(old.map(({ at }) => at), [1, 2]);
  assert.equal(mergeTitles(old, [title(1, "", 1000)])[1].which, "");
  const back = tasteOf(old);
  assert.deepEqual(back.favourites[0], { key: "movie:1", at: 1, name: "Old", type: "movie", id: 1, tags: [] });
  assert.ok(sameTitles(titlesOf(back), old));
});

test("a device with a slow clock can still change its mind", () => {
  const before = [title(1, "favourites", 5000)];
  const after = changeTitles(before, [], 100);
  assert.deepEqual(mergeTitles(before, after)[0].which, "");
  const again = changeTitles(after, [title(1, "loved", 0)], 100);
  assert.equal(mergeTitles(before, after, again)[0].which, "loved");
});

test("odd entries from the account are left out", () => {
  assert.deepEqual(cleanTitles([null, { key: "x", which: "loved", at: 1 }, { key: "movie:1", which: "love", at: 1 }, { key: "movie:1", which: "loved", at: "1" }]), []);
  assert.deepEqual(cleanTitles("text"), []);
  assert.deepEqual(Object.keys(cleanTitles([{ ...title(1, "loved", 1), html: "<b>" }])[0]), ["key", "which", "at", "name"]);
});

test("a deleted profile takes its hearts along", () => {
  const storage = new Map([["personalPicks", JSON.stringify({ 1: { loved: [] }, 4: { loved: [1] } })]]);
  globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) };
  keepTasteOnly([1, 2]);
  assert.deepEqual(Object.keys(JSON.parse(storage.get("personalPicks"))), ["1"]);
});
