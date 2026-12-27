// "Set up another phone": gathers this account's add-ons, tiles, home rows and
// look for a setup link, and puts the contents of one into another account.
//
// Applying goes through the same stores and sync services as changes made by
// hand, so Nuvio's own sync carries the result to every device of the account.

import { SupabaseApi } from "../../data/remote/supabase/supabaseApi.js";
import { addonRepository, DEFAULT_ADDON_URLS } from "../../data/repository/addonRepository.js";
import { CollectionsStore } from "../../data/local/collectionsStore.js";
import { ExperienceModeStore } from "../../data/local/experienceModeStore.js";
import { HomeCatalogStore } from "../../data/local/homeCatalogStore.js";
import { LayoutPreferences } from "../../data/local/layoutPreferences.js";
import { ThemeStore } from "../../data/local/themeStore.js";
import { TmdbSettingsStore } from "../../data/local/tmdbSettingsStore.js";
import {
  buildCatalogOrderKey,
  buildCollectionOrderKey,
  buildOrderedHomeCatalogItems
} from "../addons/homeCatalogs.js";
import { CollectionSyncService } from "../profile/collectionSyncService.js";
import { HomeCatalogSettingsSyncService } from "../profile/homeCatalogSettingsSyncService.js";
import { LibrarySyncService, resolveAddonProfileId } from "../profile/librarySyncService.js";
import { ProfileManager } from "../profile/profileManager.js";
import {
  exportProfileSettingsFeatures,
  importProfileSettingsFeatures,
  ProfileSettingsSyncService
} from "../profile/profileSettingsSyncService.js";
import { ProviderCredentialSyncService } from "../profile/providerCredentialSyncService.js";
import { StartupSyncService } from "../profile/startupSyncService.js";
import { SyncHydrationState, SyncPullResult } from "../profile/syncHydrationState.js";
import {
  decodeSetupData,
  encodeSetupData,
  fetchPublishedCollections,
  findPublishedCollections,
  isShareableAddonUrl,
  SETUP_SETTING_FIELDS
} from "./setupLink.js";

const WEB_LOOK = "web_look";
const SYNCED_FEATURES = [...new Set(SETUP_SETTING_FIELDS.map((field) => field.feature))].filter(
  (feature) => feature !== WEB_LOOK
);
const BACKGROUND_SYNC_WAIT_MS = 20000;

export class SetupApplyError extends Error {
  constructor(step, cause) {
    super(`Setup failed at ${step}`, { cause });
    this.name = "SetupApplyError";
    this.step = step;
  }
}

function activeProfileId() {
  return Number(ProfileManager.getActiveProfileId() || 1) || 1;
}

function sameJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

/** Some add-ons learn one person's taste under one address. */
export function isPersonalRecommendationAddon(name) {
  return /bingecat/i.test(String(name || ""));
}

// ---- This account, as it can be shared ----

function readSettings(profileId) {
  const layout = LayoutPreferences.getForProfile(profileId);
  return {
    ...exportProfileSettingsFeatures(profileId, SYNCED_FEATURES),
    [WEB_LOOK]: {
      language: ThemeStore.getForProfile(profileId).language || "",
      card_orientation: layout.catalogCardOrientation || "",
      navigation_placement: layout.browserNavigationPlacement || "",
      navigation_corner: layout.browserNavigationRailCorner || ""
    }
  };
}

/** The add-ons a link could carry, for the list shown before sharing. */
export async function listShareableAddons() {
  const loaded = await addonRepository.getInstalledAddons({ includeDisabled: true }).catch(() => []);
  const byUrl = new Map(loaded.map((addon) => [addon.baseUrl, addon]));
  return addonRepository.getInstalledAddonUrls().map((url) => {
    const addon = byUrl.get(url);
    const customName = addonRepository.getAddonDisplayNameOverride(url);
    const manifestName = addon?.name || "";
    return {
      url,
      name: customName || addon?.displayName || hostOf(url),
      customName,
      manifestId: addon?.id || "",
      catalogs: addon?.catalogs || [],
      enabled: addonRepository.isAddonEnabled(url),
      shareable: isShareableAddonUrl(url),
      personal: [customName, manifestName].some(isPersonalRecommendationAddon)
    };
  });
}

/**
 * Gathers the setup, leaving out every trace of add-ons that were switched
 * off in the list: their address, their home rows and their address inside
 * tiles that use them.
 */
export async function collectSetup({ includedUrls }) {
  const profileId = activeProfileId();
  const addons = await listShareableAddons();
  const included = addons.filter((addon) => addon.shareable && includedUrls.includes(addon.url));
  const excluded = addons.filter((addon) => !included.includes(addon));

  const collections = CollectionsStore.getForProfile(profileId);
  const collectionsUrl = await findPublishedCollections(collections);

  const loadedAddons = await addonRepository.getInstalledAddons({ includeDisabled: true }).catch(() => []);
  const prefs = HomeCatalogStore.getForProfile(profileId);
  const rows = buildOrderedHomeCatalogItems(
    loadedAddons,
    collections,
    prefs.order,
    prefs.disabled,
    prefs.customTitles
  );
  const rowKeys = (list) =>
    list.flatMap((addon) =>
      addon.catalogs.map((catalog) => buildCatalogOrderKey(addon.manifestId, catalog.apiType, catalog.id))
    );
  const includedRows = new Set(rowKeys(included));
  const excludedRows = new Set(rowKeys(excluded).filter((key) => !includedRows.has(key)));
  const isExcludedRow = (key) =>
    excludedRows.has(key) || excluded.some((addon) => key.includes(addon.url));
  const order = rows.map((row) => row.key);
  // An add-on that cannot be reached right now has rows this phone knows only
  // from the saved order.
  if (addons.some((addon) => !addon.manifestId)) {
    order.push(...prefs.order.filter((key) => !order.includes(key)));
  }
  const hidden = new Set([...rows.filter((row) => row.isDisabled).map((row) => row.key), ...prefs.disabled]);

  const settings = readSettings(profileId);
  const { layout_settings: layout, player_settings: player } = settings;
  layout.hero_catalog_keys = layout.hero_catalog_keys.filter((key) => !isExcludedRow(key));
  player.stream_auto_play_selected_addons = player.stream_auto_play_selected_addons.filter(
    (name) => !excluded.some((addon) => addon.name === name)
  );

  // An add-on's address can hold its owner's keys, so only the addresses of
  // the add-ons being shared may leave: not those of tiles that still point at
  // an add-on removed or changed since.
  const includedUrlSet = new Set(included.map((addon) => addon.url));
  const isSharedUrl = (url) => includedUrlSet.has(addonRepository.canonicalizeUrl(url));
  const isUrl = (value) => /^[a-z][a-z0-9+.-]*:\/\//i.test(String(value || ""));
  const hasPrivateAddress = (key) =>
    String(key).includes("://") && !included.some((addon) => key.includes(addon.url));
  collections.forEach((collection) =>
    collection.folders.forEach((folder) =>
      [...folder.sources, ...folder.catalogSources].forEach((source) => {
        if (source.addonBaseUrl && !isSharedUrl(source.addonBaseUrl)) source.addonBaseUrl = null;
        // A source saved without an id carries the address there as well.
        if (isUrl(source.addonId) && !isSharedUrl(source.addonId)) source.addonId = "";
      })
    )
  );

  return {
    addons: included.map(({ url, enabled, customName, name }) => ({ url, enabled, name: customName, label: name })),
    collections,
    collectionsUrl,
    home: {
      order: order.filter((key) => !isExcludedRow(key) && !hasPrivateAddress(key)),
      disabled: [...hidden].filter((key) => !hasPrivateAddress(key)),
      customTitles: Object.fromEntries(
        Object.entries(prefs.customTitles || {}).filter(([key]) => !hasPrivateAddress(key))
      )
    },
    settings,
    tmdbKey: TmdbSettingsStore.getForProfile(profileId).apiKey
  };
}

/** The data for a link, read back once to be sure the other phone can use it. */
export async function createSetupData(options) {
  const data = await encodeSetupData(await collectSetup(options));
  await decodeSetupData(data);
  return data;
}

export function describeOwnSetup() {
  const profileId = activeProfileId();
  return {
    collectionCount: CollectionsStore.getForProfile(profileId).length,
    hasTmdbKey: Boolean(TmdbSettingsStore.getForProfile(profileId).apiKey)
  };
}

// ---- Another phone's setup, put into this account ----

async function waitForBackgroundSync() {
  const deadline = Date.now() + BACKGROUND_SYNC_WAIT_MS;
  while (StartupSyncService.inFlight && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

async function step(name, task) {
  try {
    const result = await task();
    if (result === false) throw new Error("not saved");
    return result;
  } catch (error) {
    throw error instanceof SetupApplyError ? error : new SetupApplyError(name, error);
  }
}

function hasRemoteRow(rows) {
  return Boolean(Array.isArray(rows) ? rows[0] : rows);
}

// Reads what the account holds before anything is changed. Writing over an
// account that could not be read would delete whatever it already had.
async function pullAccount(profileId) {
  await StartupSyncService.hydrateCriticalHome(profileId);
  await waitForBackgroundSync();
  const context = await SyncHydrationState.capture(profileId);
  const addons = await LibrarySyncService.pull();
  if (addons?.result === SyncPullResult.FAILED) throw new Error("add-ons unreadable");
  // An account without tiles and an unreachable one look the same to the
  // collection pull, so the plain read tells them apart: it throws.
  const rows = await SupabaseApi.rpc("sync_pull_collections", { p_profile_id: profileId }, true);
  const collections = await CollectionSyncService.pull(profileId);
  if (hasRemoteRow(rows) && collections?.result === SyncPullResult.FAILED) throw new Error("tiles unreadable");
  await ProfileSettingsSyncService.pull(profileId);
  if (!(await SyncHydrationState.allowsAutomaticPush(context, "profile-settings"))) {
    throw new Error("settings unreadable");
  }
  await SupabaseApi.rpc("sync_pull_provider_credentials", { p_profile_id: profileId }, true);
  await ProviderCredentialSyncService.syncFromRemote(profileId);
  await HomeCatalogSettingsSyncService.pull(profileId);
}

/**
 * What is already in the account this link was opened in. The two add-ons a
 * new account starts with do not count as someone's own.
 */
export async function inspectAccount(setup) {
  const profileId = activeProfileId();
  await step("read", () => pullAccount(profileId));
  return describeAccount(setup, profileId);
}

function describeAccount(setup, profileId) {
  const known = new Set([...DEFAULT_ADDON_URLS, ...setup.addons.map((addon) => addon.url)]);
  const ownAddons = addonRepository.getInstalledAddonUrls().filter((url) => !known.has(url));
  return {
    ownAddonCount: ownAddons.length,
    ownCollectionCount: CollectionsStore.getForProfile(profileId).length,
    hasOwnContent: Boolean(ownAddons.length || CollectionsStore.getForProfile(profileId).length)
  };
}

// The link's entries first and in its order, then whatever only this account
// has. Applying the same link twice therefore changes nothing.
function mergeByKey(incoming, existing, keyOf) {
  const keys = new Set(incoming.map(keyOf));
  return [...incoming, ...existing.filter((entry) => !keys.has(keyOf(entry)))];
}

async function saveAddons(setup, replace) {
  const before = addonRepository.getSyncSnapshot();
  const urls = setup.addons.map((addon) => addon.url);
  await addonRepository.setAddonOrder(replace ? urls : mergeByKey(urls, before.urls, (url) => url), {
    silent: true
  });
  addonRepository.setAddonEnabledStates(setup.addons, { replace: false });
  addonRepository.setAddonDisplayNameOverrides(setup.addons, { replace });
  addonRepository.notifyAddonsChanged("setup", { before, after: addonRepository.getSyncSnapshot() });
  return LibrarySyncService.push();
}

async function saveCollections(profileId, incoming, replace) {
  const existing = replace ? [] : CollectionsStore.getForProfile(profileId);
  const next = mergeByKey(incoming, existing, (collection) => collection.id);
  CollectionsStore.replaceForProfile(profileId, next, { silentSync: true });
  return CollectionSyncService.push(profileId);
}

function applyLookSettings(profileId, settings) {
  const { [WEB_LOOK]: look = {}, ...features } = settings;
  importProfileSettingsFeatures(profileId, features);
  const silent = { silentSync: true };
  if (look.language !== undefined) {
    ThemeStore.setForProfile(profileId, { language: look.language || null }, silent);
  }
  LayoutPreferences.setForProfile(
    profileId,
    {
      ...(look.card_orientation ? { catalogCardOrientation: look.card_orientation } : {}),
      ...(look.navigation_placement ? { browserNavigationPlacement: look.navigation_placement } : {}),
      ...(look.navigation_corner ? { browserNavigationRailCorner: look.navigation_corner } : {})
    },
    silent
  );
}

async function saveSettings(profileId, settings) {
  applyLookSettings(profileId, settings);
  // Quick Setup asks what the other phone has already answered.
  ExperienceModeStore.setForProfile(profileId, { addonSetupSkipped: true }, { silentSync: true });
  ExperienceModeStore.markQuickSetupSeen(profileId, { silentSync: true });
  return ProfileSettingsSyncService.push(profileId, { migration: true });
}

export async function copyPrimaryProfileSettings(profileId) {
  const context = await SyncHydrationState.capture(profileId);
  const [key] = await Promise.all([
    ProviderCredentialSyncService.readTmdbKey(1).catch(() => TmdbSettingsStore.getForProfile(1).apiKey),
    ProfileSettingsSyncService.pull(1, { readOnly: true }),
    ProfileSettingsSyncService.pull(profileId, { readOnly: true })
  ]);
  if (!(await SyncHydrationState.isCurrent(context))) return;
  const source = readSettings(1);
  const settings = { [WEB_LOOK]: source[WEB_LOOK] };
  for (const { feature, key: field } of SETUP_SETTING_FIELDS) {
    if (feature === WEB_LOOK || source[feature]?.[field] === undefined) continue;
    (settings[feature] ??= {})[field] = source[feature][field];
  }
  applyLookSettings(profileId, settings);
  await Promise.all([
    ProfileSettingsSyncService.push(profileId, { migration: true }),
    saveTmdbKey(profileId, key, true)
  ]);
}

async function saveTmdbKey(profileId, key, replace) {
  if (!key || (!replace && TmdbSettingsStore.getForProfile(profileId).apiKey)) return true;
  TmdbSettingsStore.setApiKeyForProfile(profileId, key, { silentCredentialSync: true });
  return ProviderCredentialSyncService.pushCurrentToRemote(profileId);
}

async function saveHome(profileId, home, replace) {
  const current = HomeCatalogStore.getForProfile(profileId);
  const linked = new Set(home.order);
  const next = replace
    ? home
    : {
        order: mergeByKey(home.order, current.order, (key) => key),
        disabled: [...home.disabled, ...current.disabled.filter((key) => !linked.has(key))],
        customTitles: { ...current.customTitles, ...home.customTitles }
      };
  await HomeCatalogStore.setForProfile(profileId, next, { silentSync: true });
  return HomeCatalogSettingsSyncService.push(profileId);
}

function readBackState(profileId) {
  return {
    addons: addonRepository.getInstalledAddonUrls().map((url) => [url, addonRepository.isAddonEnabled(url)]),
    collections: CollectionsStore.getForProfile(profileId),
    home: HomeCatalogStore.getForProfile(profileId),
    settings: readSettings(profileId),
    tmdbKey: TmdbSettingsStore.getForProfile(profileId).apiKey
  };
}

function remoteHomeKeys(rows) {
  const row = Array.isArray(rows) ? rows[0] : rows;
  const items = row?.settings_json?.items ?? row?.settingsJson?.items ?? [];
  return [...items]
    .sort((left, right) => left.order - right.order)
    .map((item) =>
      item.is_collection
        ? buildCollectionOrderKey(item.collection_id)
        : buildCatalogOrderKey(item.addon_id, item.type, item.catalog_id)
    );
}

// Asks the account for everything again. If that changes anything on this
// phone, the account does not hold what was just sent.
async function verifySaved(profileId) {
  const expected = readBackState(profileId);
  await pullAccount(profileId);
  const actual = readBackState(profileId);
  const changed = Object.keys(expected).filter((key) => !sameJson(expected[key], actual[key]));
  if (changed.length) throw new Error(`account differs in ${changed.join(", ")}`);
  const rows = await SupabaseApi.rpc(
    "sync_pull_home_catalog_settings",
    { p_profile_id: profileId, p_platform: "home_catalog_shared" },
    true
  );
  const saved = new Set(remoteHomeKeys(rows));
  const savedOrder = [...saved];
  const expectedOrder = expected.home.order.filter((key) => saved.has(key));
  if (expected.home.order.length && !savedOrder.length) throw new Error("home rows missing");
  if (!sameJson(savedOrder.filter((key) => expectedOrder.includes(key)), expectedOrder)) {
    throw new Error("home rows differ");
  }
}

/**
 * Applies a setup and resolves once the account is known to hold it.
 * Every step can be repeated, so a failed run is simply run again.
 *
 * @param {(step: "read"|"addons"|"tiles"|"look"|"check") => void} onStep
 * @returns {Promise<{ unreachableAddons: string[] }>}
 */
export async function applySetup(setup, { replace = false, onStep = () => {} } = {}) {
  const profileId = activeProfileId();
  onStep("read");
  await step("read", () => pullAccount(profileId));
  // Judged on what was just read: the account may have changed since the
  // question was shown. With nothing of its own there is nothing to add to.
  const startsFresh = replace || !describeAccount(setup, profileId).hasOwnContent;
  const ownsAddons = Number(await resolveAddonProfileId()) === profileId;
  const collections = await step("tiles-download", () =>
    setup.collectionsUrl
      ? fetchPublishedCollections(setup.collectionsUrl, { timeoutMs: 15000 })
      : setup.collections
  );
  onStep("addons");
  await step("addons", () => saveAddons(setup, startsFresh && ownsAddons));
  onStep("tiles");
  await step("tiles", () => saveCollections(profileId, collections, startsFresh));
  onStep("look");
  await step("look", () => saveSettings(profileId, setup.settings));
  await step("look", () => saveTmdbKey(profileId, setup.tmdbKey, replace));
  // Last: the rows it saves are the ones the add-ons and tiles above provide.
  await step("look", () => saveHome(profileId, setup.home, startsFresh));
  onStep("check");
  await step("check", () => verifySaved(profileId));

  const reachable = new Set(
    (await addonRepository.getInstalledAddons().catch(() => [])).map((addon) => addon.baseUrl)
  );
  return {
    unreachableAddons: setup.addons
      .filter((addon) => addon.enabled && !reachable.has(addon.url))
      .map((addon) => addon.label)
  };
}
