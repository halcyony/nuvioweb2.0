// The link that sets up another phone: `<origin>/#setup=<data>`.
//
// Everything after # stays in the browser, so the data never reaches a server.
// It is a small versioned JSON object, compressed and base64url encoded.
//
// This file is the whole format: writing it, and reading it back as something
// a stranger may have made. Reading rebuilds every value from a fixed list of
// known fields, so a field nobody listed here can neither leave a phone nor
// enter one. Sign-ins, e-mail, profiles, PINs, watch history, the watchlist
// and Trakt, SIMKL or debrid accounts are not on the list.

import { normalizeCollection } from "../../data/local/collectionsStore.js";

export const SETUP_HASH_PREFIX = "#setup=";
export const SETUP_LINK_VERSION = 1;

// Tiles that are also published as a file. An account whose tiles are exactly
// that file sends the address, which keeps the QR code small. Reading a link
// accepts these addresses and no others.
export const PUBLISHED_COLLECTION_FILES = Object.freeze([
  "https://halcyony.github.io/chinese-cinema/mypicks/collections.json"
]);

export const SETUP_LIMITS = Object.freeze({
  dataLength: 200000,
  jsonLength: 1500000,
  addons: 60,
  addonUrlLength: 6000,
  nameLength: 200,
  homeRows: 1500,
  homeKeyLength: 400,
  collections: 200,
  foldersPerCollection: 200,
  sourcesPerFolder: 60,
  settingTextLength: 500,
  settingListItems: 100
});

// A QR code of this many characters is 117 dots wide: about 0.4 mm a dot when
// it fills a phone screen, which another phone's camera still reads easily.
// The format itself goes on to 2953, but in dots too fine to rely on.
export const COMFORTABLE_QR_LENGTH = 1200;

export class SetupLinkError extends Error {
  constructor(code) {
    super(`Setup link: ${code}`);
    this.name = "SetupLinkError";
    this.code = code;
  }
}

// Every setting that travels, in the order it is written. Links carry the
// values only, so this list is part of the format: add to the end, never
// reorder or remove. "web_look" is what this app keeps outside Nuvio's own
// settings sync.
const BOOL = "bool";
const NUMBER = "number";
const TEXT = "text";
const LIST = "list";
const fields = (feature, type, keys) => keys.map((key) => Object.freeze({ feature, key, type }));

export const SETUP_SETTING_FIELDS = Object.freeze([
  ...fields("theme_settings", TEXT, ["selected_theme", "selected_font", "settings_ui_style"]),
  ...fields("theme_settings", BOOL, ["amoled_mode", "amoled_surfaces_mode"]),
  ...fields("layout_settings", TEXT, [
    "selected_layout",
    "discover_location",
    "focused_poster_backdrop_trailer_playback_target",
    "continue_watching_card_style",
    "continue_watching_sort_mode"
  ]),
  ...fields("layout_settings", LIST, ["hero_catalog_keys"]),
  ...fields("layout_settings", NUMBER, [
    "focused_poster_backdrop_expand_delay_seconds",
    "poster_card_width_dp",
    "poster_card_height_dp",
    "poster_card_corner_radius_dp",
    "card_depth_edge_strength",
    "card_depth_sheen_strength",
    "card_depth_edge_coverage"
  ]),
  ...fields("layout_settings", BOOL, [
    "has_chosen_layout",
    "sidebar_collapsed_by_default",
    "modern_sidebar_enabled",
    "modern_sidebar_blur_enabled",
    "modern_landscape_posters_enabled",
    "modern_hero_full_screen_backdrop",
    "hero_section_enabled",
    "poster_labels_enabled",
    "catalog_addon_name_enabled",
    "catalog_type_suffix_enabled",
    "classic_focus_gradient_enabled",
    "focused_poster_backdrop_expand_enabled",
    "focused_poster_backdrop_trailer_enabled",
    "focused_poster_backdrop_trailer_muted",
    "card_depth_enabled",
    "card_depth_posters_enabled",
    "card_depth_continue_watching_enabled",
    "card_depth_episode_cards_enabled",
    "card_depth_cast_enabled",
    "card_depth_trailers_enabled",
    "detail_page_trailer_button_enabled",
    "prefer_external_meta_addon_detail",
    "show_full_release_date",
    "blur_unwatched_episodes",
    "hide_unreleased_content",
    "use_episode_thumbnails_in_cw",
    "blur_continue_watching_next_up",
    "show_unaired_next_up",
    "next_up_from_furthest_episode",
    "fast_horizontal_navigation_enabled"
  ]),
  ...fields("player_settings", TEXT, [
    "preferred_audio_language",
    "secondary_preferred_audio_language",
    "subtitle_preferred_language",
    "subtitle_secondary_language",
    "addon_subtitle_startup_mode",
    "next_episode_threshold_mode",
    "stream_auto_play_mode",
    "stream_auto_play_source",
    "stream_auto_play_regex"
  ]),
  ...fields("player_settings", LIST, ["auto_skip_segment_types", "stream_auto_play_selected_addons"]),
  ...fields("player_settings", NUMBER, [
    "subtitle_size",
    "subtitle_vertical_offset",
    "subtitle_text_color",
    "subtitle_background_color",
    "subtitle_outline_color",
    "stream_reuse_last_link_cache_hours",
    "still_watching_episode_threshold",
    "next_episode_threshold_percent_v2",
    "next_episode_threshold_minutes_before_end_v2",
    "stream_auto_play_timeout_seconds"
  ]),
  ...fields("player_settings", BOOL, [
    "subtitle_use_forced_subtitles",
    "subtitle_bold",
    "subtitle_outline_enabled",
    "loading_overlay_enabled",
    "show_player_loading_status",
    "pause_overlay_enabled",
    "parental_guide_enabled",
    "osd_clock_enabled",
    "subtitle_show_only_preferred_languages",
    "skip_intro_enabled",
    "stream_auto_play_next_episode_enabled",
    "stream_auto_play_prefer_bingegroup_next_episode",
    "stream_auto_play_reuse_binge_group",
    "stream_reuse_last_link_enabled",
    "still_watching_enabled"
  ]),
  ...fields("trailer_settings", BOOL, ["trailer_enabled"]),
  ...fields("trailer_settings", NUMBER, ["trailer_delay_seconds"]),
  ...fields("tmdb_settings", TEXT, ["tmdb_language"]),
  ...fields("tmdb_settings", BOOL, [
    "tmdb_enabled",
    "tmdb_modern_home_enabled",
    "tmdb_enrich_continue_watching",
    "tmdb_use_artwork",
    "tmdb_use_basic_info",
    "tmdb_use_details",
    "tmdb_use_release_dates",
    "tmdb_use_credits",
    "tmdb_use_productions",
    "tmdb_use_networks",
    "tmdb_use_episodes",
    "tmdb_use_trailers",
    "tmdb_use_more_like_this",
    "tmdb_use_collections"
  ]),
  ...fields("stream_badge_settings", BOOL, ["show_file_size_badges", "show_addon_logo"]),
  ...fields("stream_badge_settings", TEXT, ["stream_badge_placement"]),
  ...fields("web_look", TEXT, ["language", "card_orientation", "navigation_placement", "navigation_corner"])
]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function hasControlCharacters(value) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function isCleanText(value, maxLength) {
  return typeof value === "string" && value.length <= maxLength && !hasControlCharacters(value);
}

// https only. Plain http is let through for a server on the same device, the
// one place a browser allows it from a secure page.
export function isShareableAddonUrl(value) {
  if (!isCleanText(value, SETUP_LIMITS.addonUrlLength) || /\s/.test(value)) return false;
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (!url.hostname || url.username || url.password || url.hash) return false;
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
}

function isSafeArtworkUrl(value) {
  return /^https?:\/\//i.test(value) || /^data:image\//i.test(value);
}

// ---- Tiles ----

const FOLDER_ARTWORK_KEYS = ["coverImageUrl", "focusGifUrl", "heroBackdropUrl", "heroVideoUrl", "titleLogoUrl"];

function withoutEmptyValues(value) {
  if (Array.isArray(value)) return value.map(withoutEmptyValues);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, entry]) => entry != null && entry !== "")
      .map(([key, entry]) => [key, withoutEmptyValues(entry)])
  );
}

// Normalizing fills in what is left out here: empty values, and the older copy
// of every folder's sources.
function compactCollections(collections) {
  return withoutEmptyValues(collections).map((collection) => ({
    ...collection,
    folders: (collection.folders || []).map(({ catalogSources: _older, ...folder }) => folder)
  }));
}

function readCollections(raw) {
  if (!Array.isArray(raw) || raw.length > SETUP_LIMITS.collections) throw new SetupLinkError("broken");
  const seen = new Set();
  return raw.map((entry) => {
    const rawFolders = entry?.folders;
    if (Array.isArray(rawFolders) && rawFolders.length > SETUP_LIMITS.foldersPerCollection) {
      throw new SetupLinkError("broken");
    }
    const collection = isPlainObject(entry) ? normalizeCollection(entry) : null;
    if (!collection || seen.has(collection.id)) throw new SetupLinkError("broken");
    seen.add(collection.id);
    if (collection.backdropImageUrl && !isSafeArtworkUrl(collection.backdropImageUrl)) {
      collection.backdropImageUrl = null;
    }
    collection.folders.forEach((folder) => {
      if (folder.sources.length > SETUP_LIMITS.sourcesPerFolder) throw new SetupLinkError("broken");
      FOLDER_ARTWORK_KEYS.forEach((key) => {
        if (folder[key] && !isSafeArtworkUrl(folder[key])) folder[key] = null;
      });
      [...folder.sources, ...folder.catalogSources].forEach((source) => {
        if (source.addonBaseUrl && !isShareableAddonUrl(source.addonBaseUrl)) source.addonBaseUrl = null;
      });
    });
    return collection;
  });
}

// ---- Settings ----

function readSettingValue(value, type) {
  if (type === BOOL) return value === 0 || value === 1 ? Boolean(value) : undefined;
  if (type === NUMBER) return typeof value === "number" && Number.isFinite(value) ? value : undefined;
  if (type === TEXT) return isCleanText(value, SETUP_LIMITS.settingTextLength) ? value : undefined;
  if (!Array.isArray(value) || value.length > SETUP_LIMITS.settingListItems) return undefined;
  return value.every((entry) => isCleanText(entry, SETUP_LIMITS.homeKeyLength)) ? [...value] : undefined;
}

function writeSettings(settings = {}) {
  const values = SETUP_SETTING_FIELDS.map(({ feature, key, type }) => {
    const value = settings?.[feature]?.[key];
    const written = type === BOOL && typeof value === "boolean" ? Number(value) : value;
    return readSettingValue(written, type) === undefined ? null : written;
  });
  while (values.length && values.at(-1) === null) values.pop();
  return values;
}

function readSettings(raw) {
  // A newer app may send more settings than this one knows. The extra ones
  // are at the end and are left out.
  if (!Array.isArray(raw) || raw.length > 1000) throw new SetupLinkError("broken");
  const settings = {};
  SETUP_SETTING_FIELDS.forEach(({ feature, key, type }, index) => {
    const value = raw[index];
    if (value == null) return;
    const read = readSettingValue(value, type);
    if (read === undefined) throw new SetupLinkError("broken");
    (settings[feature] ||= {})[key] = read;
  });
  return settings;
}

// ---- Home rows ----

function readHome(raw) {
  const { o: order = [], d: hidden = [], n: names = {} } = isPlainObject(raw) ? raw : {};
  if (!isPlainObject(raw) || !Array.isArray(order) || !Array.isArray(hidden) || !isPlainObject(names)) {
    throw new SetupLinkError("broken");
  }
  const isRow = (index) => Number.isInteger(index) && index >= 0 && index < order.length;
  const valid =
    order.length <= SETUP_LIMITS.homeRows &&
    order.every((key) => key && isCleanText(key, SETUP_LIMITS.homeKeyLength)) &&
    hidden.every(isRow) &&
    Object.entries(names).every(
      ([index, name]) => isRow(Number(index)) && isCleanText(name, SETUP_LIMITS.nameLength)
    );
  if (!valid) throw new SetupLinkError("broken");
  return {
    order: [...new Set(order)],
    disabled: [...new Set(hidden.map((index) => order[index]))],
    customTitles: Object.fromEntries(
      Object.entries(names).map(([index, name]) => [order[Number(index)], name])
    )
  };
}

function writeHome({ order = [], disabled = [], customTitles = {} } = {}) {
  const hidden = new Set(disabled);
  const names = {};
  order.forEach((key, index) => {
    if (customTitles[key]) names[index] = String(customTitles[key]).slice(0, SETUP_LIMITS.nameLength);
  });
  return {
    o: order,
    d: order.flatMap((key, index) => (hidden.has(key) ? [index] : [])),
    n: names
  };
}

// ---- The whole setup ----

const TMDB_KEY_PATTERN = /^[A-Za-z0-9._-]{16,600}$/;
const PAYLOAD_KEYS = new Set(["v", "a", "c", "u", "h", "s", "k"]);

/**
 * @param {object} setup
 *   addons: [{ url, enabled, name, label }] in order. `name` is a name the person
 *     gave it; `label` is only what the new phone shows before setting up.
 *   collections: the tiles, or collectionsUrl: a PUBLISHED_COLLECTION_FILES entry
 *   home: { order, disabled, customTitles }
 *   settings: { feature: { key: value } }
 *   tmdbKey: the person's own TMDB key, if any
 */
export function writeSetupPayload(setup = {}) {
  return {
    v: SETUP_LINK_VERSION,
    a: (setup.addons || []).map(({ url, enabled, name = "", label = "" }) => [
      url,
      enabled === false ? 0 : 1,
      ...[name, label === name ? "" : label].map((text) => String(text).slice(0, SETUP_LIMITS.nameLength))
    ]),
    ...(setup.collectionsUrl
      ? { u: setup.collectionsUrl }
      : { c: compactCollections(setup.collections || []) }),
    h: writeHome(setup.home),
    s: writeSettings(setup.settings),
    ...(TMDB_KEY_PATTERN.test(setup.tmdbKey || "") ? { k: setup.tmdbKey } : {})
  };
}

export function readSetupPayload(raw) {
  if (!isPlainObject(raw)) throw new SetupLinkError("broken");
  if (raw.v !== SETUP_LINK_VERSION) {
    throw new SetupLinkError(Number.isInteger(raw.v) && raw.v > SETUP_LINK_VERSION ? "newer" : "broken");
  }
  if (Object.keys(raw).some((key) => !PAYLOAD_KEYS.has(key))) throw new SetupLinkError("broken");
  if (!Array.isArray(raw.a) || raw.a.length > SETUP_LIMITS.addons) throw new SetupLinkError("broken");
  const addons = raw.a.map((entry) => {
    const [url, enabled, name = "", label = "", ...rest] = Array.isArray(entry) ? entry : [];
    const valid =
      isShareableAddonUrl(url) &&
      (enabled === 0 || enabled === 1) &&
      isCleanText(name, SETUP_LIMITS.nameLength) &&
      isCleanText(label, SETUP_LIMITS.nameLength) &&
      !rest.length;
    if (!valid) throw new SetupLinkError("broken");
    return { url, enabled: enabled === 1, name, label: label || name || new URL(url).hostname };
  });
  if (new Set(addons.map((addon) => addon.url)).size !== addons.length) throw new SetupLinkError("broken");
  const published = raw.u !== undefined;
  if (published && (raw.c !== undefined || !PUBLISHED_COLLECTION_FILES.includes(raw.u))) {
    throw new SetupLinkError("broken");
  }
  if (raw.k !== undefined && !(typeof raw.k === "string" && TMDB_KEY_PATTERN.test(raw.k))) {
    throw new SetupLinkError("broken");
  }
  return {
    addons,
    collectionsUrl: published ? raw.u : null,
    collections: published ? null : readCollections(raw.c),
    home: readHome(raw.h),
    settings: readSettings(raw.s),
    tmdbKey: raw.k || ""
  };
}

// ---- Text form ----
// One letter says how the rest is packed: "z" compressed, "j" plain, for a
// browser that could do neither.

function toBase64Url(bytes) {
  let binary = "";
  for (let start = 0; start < bytes.length; start += 8192) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text) {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) throw new SetupLinkError("broken");
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

// Reads a stream up to a limit, so a tiny link cannot unpack into gigabytes.
async function readLimited(stream, limit) {
  const reader = stream.getReader();
  const chunks = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > limit) {
      await reader.cancel().catch(() => {});
      throw new SetupLinkError("too-large");
    }
    chunks.push(value);
  }
  return joinChunks(chunks, length);
}

function joinChunks(chunks, length) {
  const bytes = new Uint8Array(length);
  let offset = 0;
  chunks.forEach((chunk) => {
    bytes.set(chunk, offset);
    offset += chunk.length;
  });
  return bytes;
}

async function compress(bytes) {
  if (typeof CompressionStream === "function") {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"));
    return readLimited(stream, SETUP_LIMITS.jsonLength);
  }
  const { default: pako } = await import("pako");
  return pako.deflate(bytes);
}

async function decompress(bytes) {
  if (typeof DecompressionStream === "function") {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
    return readLimited(stream, SETUP_LIMITS.jsonLength);
  }
  const { default: pako } = await import("pako");
  const inflater = new pako.Inflate();
  const chunks = [];
  let length = 0;
  inflater.onData = (chunk) => {
    length += chunk.length;
    if (length > SETUP_LIMITS.jsonLength) throw new SetupLinkError("too-large");
    chunks.push(chunk);
  };
  inflater.push(bytes, true);
  if (inflater.err || !inflater.ended) throw new SetupLinkError("broken");
  return joinChunks(chunks, length);
}

export async function encodeSetupData(setup) {
  const bytes = new TextEncoder().encode(JSON.stringify(writeSetupPayload(setup)));
  if (bytes.length > SETUP_LIMITS.jsonLength) throw new SetupLinkError("too-large");
  let data;
  try {
    data = `z${toBase64Url(await compress(bytes))}`;
  } catch {
    data = `j${toBase64Url(bytes)}`;
  }
  if (data.length > SETUP_LIMITS.dataLength) throw new SetupLinkError("too-large");
  return data;
}

/** Reads and checks link data. Throws SetupLinkError and nothing else. */
export async function decodeSetupData(data) {
  const text = String(data || "");
  if (text.length > SETUP_LIMITS.dataLength) throw new SetupLinkError("too-large");
  if (!/^[zj]/.test(text)) throw new SetupLinkError("broken");
  try {
    const packed = fromBase64Url(text.slice(1));
    const bytes = text[0] === "z" ? await decompress(packed) : packed;
    return readSetupPayload(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  } catch (error) {
    if (error instanceof SetupLinkError) throw error;
    throw new SetupLinkError("broken");
  }
}

export function buildSetupLink(origin, data) {
  return `${String(origin).replace(/\/+$/, "")}/${SETUP_HASH_PREFIX}${data}`;
}

/** The data in a pasted link (or in a bare address hash), or "" when it has none. */
export function findSetupData(text) {
  const value = String(text || "").trim();
  const start = value.indexOf(SETUP_HASH_PREFIX);
  return start < 0 ? "" : value.slice(start + SETUP_HASH_PREFIX.length).match(/^[A-Za-z0-9_-]+/)?.[0] || "";
}

// Fetches a published tiles file and reads it with the same checks as tiles
// that arrive inside a link.
export async function fetchPublishedCollections(url, { timeoutMs = 6000, fetchFile = globalThis.fetch } = {}) {
  if (!PUBLISHED_COLLECTION_FILES.includes(url)) throw new SetupLinkError("broken");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFile(url, { signal: controller.signal, cache: "no-cache", credentials: "omit" });
    if (!response.ok) throw new Error(`status ${response.status}`);
    const text = await response.text();
    if (text.length > SETUP_LIMITS.jsonLength * 2) throw new Error("too large");
    const parsed = JSON.parse(text);
    return readCollections(Array.isArray(parsed) ? parsed : parsed?.collections);
  } finally {
    clearTimeout(timer);
  }
}

// The published file these tiles are, or null when they are the person's own
// or no file could be read in time.
export async function findPublishedCollections(collections, options = {}) {
  if (!collections?.length) return null;
  const own = JSON.stringify(collections.map(normalizeCollection));
  const matches = await Promise.all(
    PUBLISHED_COLLECTION_FILES.map((url) =>
      fetchPublishedCollections(url, options)
        .then((published) => (JSON.stringify(published) === own ? url : null))
        .catch(() => null)
    )
  );
  return matches.find(Boolean) || null;
}
