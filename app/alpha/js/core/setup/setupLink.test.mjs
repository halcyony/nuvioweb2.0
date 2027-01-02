import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { deflateSync, inflateSync } from "node:zlib";

import { normalizeCollection } from "../../data/local/collectionsStore.js";
import {
  exportProfileSettingsFeatures,
  importProfileSettingsFeatures
} from "../profile/profileSettingsSyncService.js";
import {
  buildSetupLink,
  COMFORTABLE_QR_LENGTH,
  decodeSetupData,
  encodeSetupData,
  fetchPublishedCollections,
  findPublishedCollections,
  findSetupData,
  isShareableAddonUrl,
  PUBLISHED_COLLECTION_FILES,
  readSetupPayload,
  SETUP_LIMITS,
  SETUP_SETTING_FIELDS,
  writeSetupPayload
} from "./setupLink.js";

const values = new Map();
globalThis.localStorage = {
  getItem: (key) => values.get(key) ?? null,
  setItem: (key, value) => values.set(key, String(value)),
  removeItem: (key) => values.delete(key)
};

const collection = normalizeCollection({
  id: "moods",
  title: "Moods",
  folders: [
    {
      id: "calm",
      title: "Calm",
      coverImageUrl: "https://art.example.invalid/calm.jpg",
      tileShape: "LANDSCAPE",
      sources: [
        { provider: "addon", addonId: "org.a", addonBaseUrl: "https://a.example.invalid", type: "movie", catalogId: "top" },
        { provider: "tmdb", tmdbSourceType: "DISCOVER", mediaType: "TV", filters: { withGenres: "18" } }
      ]
    }
  ]
});
const setup = {
  addons: [
    { url: "https://a.example.invalid/config", enabled: true, name: "Mine", label: "Mine" },
    { url: "http://localhost:7000", enabled: false, name: "", label: "Local" }
  ],
  collections: [collection],
  home: { order: ["collection_moods", "org.a_movie_top"], disabled: ["org.a_movie_top"], customTitles: { collection_moods: "Feelings" } },
  settings: {
    theme_settings: { selected_theme: "OCEAN", amoled_mode: true },
    layout_settings: { hero_catalog_keys: ["org.a_movie_top"], poster_card_width_dp: 140 },
    player_settings: { subtitle_text_color: -1 }
  },
  tmdbKey: "0123456789abcdef0123456789abcdef"
};
const packed = (payload) => `z${deflateSync(JSON.stringify(payload)).toString("base64url")}`;
const valid = () => writeSetupPayload(setup);
const rejects = (data, code = "broken") => assert.rejects(decodeSetupData(data), { name: "SetupLinkError", code });

test("a setup comes out of its link as it went in", async () => {
  const data = await encodeSetupData(setup);
  assert.match(data, /^z[A-Za-z0-9_-]+$/);
  assert.deepEqual(await decodeSetupData(data), { ...setup, collectionsUrl: null });
  assert.equal(findSetupData(`Try this: ${buildSetupLink("https://tv.example.invalid", data)}\nthanks`), data);
  assert.equal(findSetupData("https://tv.example.invalid/#/settings"), "");
});

test("pasted setup data ends at punctuation", () => {
  const data = "zAb019-_";
  const link = buildSetupLink("https://tv.example.invalid", data);
  for (const suffix of ['.', ')', ']', '"', "'"]) {
    assert.equal(findSetupData(`Try this: ${link}${suffix}`), data);
  }
});

test("browsers without built-in compression write and read the same links", async () => {
  const modern = await encodeSetupData(setup);
  const { CompressionStream: Compress, DecompressionStream: Decompress } = globalThis;
  delete globalThis.CompressionStream;
  delete globalThis.DecompressionStream;
  try {
    const old = await encodeSetupData(setup);
    assert.match(old, /^z/);
    assert.deepEqual(await decodeSetupData(modern), await decodeSetupData(old));
    await rejects(`z${deflateSync(Buffer.alloc(SETUP_LIMITS.jsonLength + 1)).toString("base64url")}`, "too-large");
    await rejects(modern.slice(0, -20));
  } finally {
    Object.assign(globalThis, { CompressionStream: Compress, DecompressionStream: Decompress });
  }
});

test("anything not on the list is left out when a link is made", async () => {
  const data = await encodeSetupData({
    ...setup,
    session: "SECRET",
    email: "SECRET",
    watchProgress: ["SECRET"],
    settings: {
      ...setup.settings,
      debrid_settings: { real_debrid_api_key: "SECRET" },
      mdblist_settings: { mdblist_api_key: "SECRET" },
      trakt_settings: { dismissed_next_up_keys: ["SECRET"] },
      track_preference: { a: "SECRET" }
    }
  });
  assert.doesNotMatch(inflateSync(Buffer.from(data.slice(1), "base64url")).toString(), /SECRET/);
});

test("broken, foreign and oversized links are refused", async () => {
  for (const data of ["", "z", "zAAAA", "j", "qabc", "z%%%", (await encodeSetupData(setup)).slice(0, -12)]) await rejects(data);
  await rejects(packed(null));
  await rejects(packed({ ...valid(), v: 0 }));
  await rejects(packed({ ...valid(), v: 2 }), "newer");
  await rejects(packed({ ...valid(), session: "x" }));
  await rejects(packed({ ...valid(), s: ["OCEAN", 5] }));
  await rejects(packed({ ...valid(), k: "short" }));
  await rejects(packed({ ...valid(), h: { o: ["a"], d: [3], n: {} } }));
  await rejects(packed({ ...valid(), c: undefined, u: "https://elsewhere.example.invalid/collections.json" }));
  await rejects(packed({ ...valid(), a: Array.from({ length: SETUP_LIMITS.addons + 1 }, (_, i) => [`https://a${i}.example.invalid`, 1]) }));
  await rejects(packed({ ...valid(), a: [["https://a.example.invalid", 1], ["https://a.example.invalid", 1]] }));
  await rejects(`z${"A".repeat(SETUP_LIMITS.dataLength)}`, "too-large");
  await rejects(`z${deflateSync(Buffer.alloc(SETUP_LIMITS.jsonLength + 1)).toString("base64url")}`, "too-large");
});

test("add-on addresses must be https, or on this device", async () => {
  assert.equal(isShareableAddonUrl("https://a.example.invalid/x?y=1"), true);
  assert.equal(isShareableAddonUrl("http://127.0.0.1:7000"), true);
  for (const url of [
    "http://a.example.invalid", "http://localhost.example.invalid", "javascript:alert(1)", "stremio://a.example.invalid",
    "https://user:pass@a.example.invalid", "https://a.example.invalid/ x", "", null, 5
  ]) {
    assert.equal(isShareableAddonUrl(url), false, String(url));
    await rejects(packed({ ...valid(), a: [[url, 1]] }));
  }
});

test("addresses inside tiles are cleaned too", () => {
  const raw = structuredClone(collection);
  raw.folders[0].coverImageUrl = "javascript:alert(1)";
  raw.folders[0].sources[0].addonBaseUrl = "http://a.example.invalid";
  const [read] = readSetupPayload({ ...valid(), c: [raw] }).collections;
  assert.equal(read.folders[0].coverImageUrl, null);
  assert.equal(read.folders[0].sources[0].addonBaseUrl, null);
});

test("tiles that match a published file travel as its address", async () => {
  const serve = async () => new Response(JSON.stringify([collection]));
  const [url] = PUBLISHED_COLLECTION_FILES;
  assert.equal(await findPublishedCollections([collection], { fetchFile: serve }), url);
  assert.equal(await findPublishedCollections([{ ...collection, title: "Mine" }], { fetchFile: serve }), null);
  assert.equal(await findPublishedCollections([collection], { fetchFile: async () => { throw new Error("offline"); } }), null);
  const never = (_url, { signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("late"))));
  assert.equal(await findPublishedCollections([collection], { fetchFile: never, timeoutMs: 5 }), null);
  await assert.rejects(fetchPublishedCollections("https://elsewhere.example.invalid/c.json", { fetchFile: serve }));
  const read = await decodeSetupData(await encodeSetupData({ ...setup, collectionsUrl: url }));
  assert.equal(read.collectionsUrl, url);
  assert.equal(read.collections, null);
});

// A setting added to the app later has to be put on one list or the other.
const STAYS_BEHIND = {
  // Plugins do not go along, so neither does the choice between them.
  player_settings: ["stream_auto_play_selected_plugins"],
  // Rule sets can be large; they are imported from their own address.
  stream_badge_settings: ["stream_badge_rules"]
};

test("every synced look and playback setting is either sent or knowingly left behind", () => {
  const features = [...new Set(SETUP_SETTING_FIELDS.map((field) => field.feature))].filter((name) => name !== "web_look");
  assert.deepEqual(features.sort(), [
    "layout_settings", "player_settings", "stream_badge_settings", "theme_settings", "tmdb_settings", "trailer_settings"
  ]);
  const exported = exportProfileSettingsFeatures("1", features);
  for (const feature of features) {
    const sent = SETUP_SETTING_FIELDS.filter((field) => field.feature === feature).map((field) => field.key);
    assert.deepEqual([...sent, ...(STAYS_BEHIND[feature] || [])].sort(), Object.keys(exported[feature]).sort(), feature);
  }
  assert.equal(new Set(SETUP_SETTING_FIELDS.map((field) => `${field.feature}.${field.key}`)).size, SETUP_SETTING_FIELDS.length);
});

test("settings land in the stores they came from", async () => {
  importProfileSettingsFeatures("1", {
    theme_settings: { selected_theme: "EMERALD" },
    player_settings: { subtitle_size: 150, still_watching_enabled: true }
  });
  const features = ["theme_settings", "layout_settings", "player_settings", "tmdb_settings", "trailer_settings"];
  const before = exportProfileSettingsFeatures("1", features);
  assert.equal(before.theme_settings.selected_theme, "EMERALD");
  const { settings } = await decodeSetupData(await encodeSetupData({ ...setup, settings: before }));
  values.clear();
  assert.notDeepEqual(exportProfileSettingsFeatures("1", features), before);
  importProfileSettingsFeatures("1", settings);
  assert.deepEqual(exportProfileSettingsFeatures("1", features), before);
});

test("the longest link that gets a QR code still has dots a phone can read", async () => {
  const source = await readFile(new URL("../../../assets/libs/qrcode-generator.js", import.meta.url), "utf8");
  const context = vm.createContext({});
  vm.runInContext(`${source}\nglobalThis.qrcode = qrcode;`, context);
  const code = context.qrcode(0, "L");
  code.addData("a".repeat(COMFORTABLE_QR_LENGTH));
  code.make();
  assert.ok(code.getModuleCount() <= 117, `${code.getModuleCount()} dots`);
});
