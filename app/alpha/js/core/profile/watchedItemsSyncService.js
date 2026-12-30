import { AuthManager } from "../auth/authManager.js";
import { SupabaseApi } from "../../data/remote/supabase/supabaseApi.js";
import { WatchedItemsStore, watchedItemKey } from "../../data/local/watchedItemsStore.js";
import { isNuvioSyncOwnedProgress } from "../../data/repository/watchProgressProvenance.js";
import { ProfileManager } from "./profileManager.js";
import { LocalStore } from "../storage/localStore.js";
import { TraktAuthStore } from "../../data/local/traktAuthStore.js";
import { SimklAuthStore } from "../../data/local/simklAuthStore.js";
import { MdbListTracking } from "../../data/repository/mdbListApi.js";
import { TraktSettingsStore, WatchProgressSource } from "../../data/local/traktSettingsStore.js";

const PULL_RPC = "sync_pull_watched_items";
const PUSH_RPC = "sync_push_watched_items";
const DELETE_RPC = "sync_delete_watched_items";
const SYNC_STATE_KEY = "watchedItemsSyncState";
const WATCHED_ITEMS_PAGE_SIZE = 900;
// Give a slow connection time to answer while bounding the wait for the next sync.
const WATCHED_REQUEST_TIMEOUT_MS = 10_000;
// A save sends the whole list: 10,000 marks are over 1 MB. Too short a limit
// would stop a device on a slow connection from ever saving again.
const WATCHED_SAVE_TIMEOUT_MS = 60_000;

async function watchedRpc(name, args, expectedSessionGeneration, limit = WATCHED_REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new DOMException("Watched items request timed out", "TimeoutError");
      reject(error);
      controller.abort(error);
    }, limit);
  });
  try {
    // Bound the whole RPC, including session refresh and reading the response.
    return await Promise.race([
      SupabaseApi.rpc(name, args, true, { expectedSessionGeneration, signal: controller.signal }),
      deadline
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function resolveProfileId() {
  const raw = Number(ProfileManager.getActiveProfileId() || 1);
  return Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 1;
}

function shouldUseSupabaseWatchProgressSync() {
  const source = TraktSettingsStore.get().watchProgressSource || WatchProgressSource.TRAKT;
  const providerSelected =
    (TraktAuthStore.isAuthenticated() && source === WatchProgressSource.TRAKT) ||
    (SimklAuthStore.isAuthenticated() && source === WatchProgressSource.SIMKL) ||
    (MdbListTracking.isAuthenticated() && source === WatchProgressSource.MDBLIST);
  return !providerSelected;
}

function mapRemoteItem(row = {}) {
  const watchedAtRaw = row.watched_at || row.watchedAt || null;
  const numeric = Number(watchedAtRaw);
  const parsedDate = Number.isFinite(numeric) ? numeric : new Date(watchedAtRaw).getTime();
  return {
    contentId: row.content_id || row.contentId || "",
    contentType: row.content_type || row.contentType || "movie",
    title: row.title || row.name || "",
    season: row.season == null ? null : Number(row.season),
    episode: row.episode == null ? null : Number(row.episode),
    watchedAt: Number.isFinite(parsedDate) ? parsedDate : Date.now()
  };
}

function pendingRemovals(profileId) {
  return new Map(Object.entries(LocalStore.get(SYNC_STATE_KEY, {})?.[profileId]?.pendingRemovals || {}));
}

function saveRemovals(profileId, removals) {
  const state = LocalStore.get(SYNC_STATE_KEY, {}) || {};
  const profile = { ...state[profileId] };
  if (removals.size) profile.pendingRemovals = Object.fromEntries(removals);
  else delete profile.pendingRemovals;
  LocalStore.set(SYNC_STATE_KEY, { ...state, [profileId]: profile });
}

function localItemsForSync(profileId) {
  const state = LocalStore.get(SYNC_STATE_KEY, {})?.[profileId] || {};
  const reconciledAt = Math.max(Number(state.lastSuccessfulPushAt || 0), Number(state.lastSuccessfulPullAt || 0));
  const legacyUnsent = new Set(state.unsentKeys);
  const removals = pendingRemovals(profileId);
  return WatchedItemsStore.listForSync(profileId).filter((item) => !removals.has(watchedItemKey(item))).map((item) => {
    // Only rows from older versions need the timestamp heuristic. The next
    // successful sync persists their explicit status with the watched rows.
    if (item.syncVersion !== undefined) return item;
    const legacyKey = watchedItemKey(item).replace(/::/g, ":");
    const pending = isNuvioSyncOwnedProgress(item) &&
      (item.watchedAt > reconciledAt || legacyUnsent.has(legacyKey));
    return { ...item, syncVersion: pending ? `legacy:${item.watchedAt}` : null };
  });
}

let currentSessionGeneration;
const profileOperations = new Map();

function operationsFor(sessionGeneration, profileId) {
  if (currentSessionGeneration !== sessionGeneration) {
    profileOperations.clear();
    currentSessionGeneration = sessionGeneration;
  }
  if (!profileOperations.has(profileId)) {
    profileOperations.set(profileId, { revision: 0, write: null, deleting: null });
  }
  return profileOperations.get(profileId);
}

function enqueueWrite(operations, write) {
  const task = Promise.resolve(operations.write).then(write);
  operations.write = task.then(() => undefined, () => undefined);
  return task;
}

// A pending local row survives until the cloud has seen that version. The
// timestamp fallback is for callers supplying legacy rows without sync status.
export function mergeWatchedItems(localItems = [], remoteItems = [], reconciledAt = 0, versionsAtPull = new Map()) {
  const byKey = new Map();
  for (const item of remoteItems) {
    const key = watchedItemKey(item);
    const existing = byKey.get(key);
    if (item.contentId && (!existing || item.watchedAt >= existing.watchedAt)) byKey.set(key, item);
  }
  for (const item of localItems) {
    if (!item.contentId) continue;
    const key = watchedItemKey(item);
    const remote = byKey.get(key);
    if (item.syncVersion) {
      if (!remote || versionsAtPull.get(key) !== item.syncVersion || remote.watchedAt < item.watchedAt) {
        byKey.set(key, item);
      }
    } else if (!remote && (
      !isNuvioSyncOwnedProgress(item) ||
      (item.syncVersion === undefined && item.watchedAt > reconciledAt)
    )) {
      byKey.set(key, item);
    }
  }
  return [...byKey.values()].sort((left, right) => right.watchedAt - left.watchedAt);
}

function toRemoteItem(item = {}) {
  return {
    content_id: item.contentId,
    content_type: item.contentType || "movie",
    title: item.title || "",
    season: item.season == null ? null : Number(item.season),
    episode: item.episode == null ? null : Number(item.episode),
    watched_at: Number(item.watchedAt || Date.now())
  };
}

function toDeleteKey(item = {}) {
  const key = {
    content_id: item.contentId
  };
  if (item.season != null) {
    key.season = Number(item.season);
  }
  if (item.episode != null) {
    key.episode = Number(item.episode);
  }
  return key;
}

async function pullRemoteWatchedItems(profileId, sessionGeneration) {
  const allRows = [];
  let page = 1;
  while (true) {
    const rows = await watchedRpc(
      PULL_RPC,
      {
        p_profile_id: profileId,
        p_page: page,
        p_page_size: WATCHED_ITEMS_PAGE_SIZE
      },
      sessionGeneration
    );
    if (!Array.isArray(rows)) return null;
    const pageRows = rows;
    allRows.push(...pageRows);
    if (pageRows.length < WATCHED_ITEMS_PAGE_SIZE) {
      return allRows;
    }
    page += 1;
  }
}

function ownsScope(sessionGeneration, profileId) {
  return AuthManager.isAuthenticated &&
    AuthManager.isSessionCurrent(sessionGeneration) && resolveProfileId() === profileId;
}

function sendRemovals(operations, sessionGeneration, profileId, firstAttempt = null) {
  const task = enqueueWrite(operations, async () => {
    if (!ownsScope(sessionGeneration, profileId) || !shouldUseSupabaseWatchProgressSync()) return false;
    const sent = firstAttempt ?? pendingRemovals(profileId);
    if (!sent.size) return true;
    await watchedRpc(DELETE_RPC, {
      p_profile_id: profileId,
      p_keys: Array.from(sent.values(), ({ key }) => key)
    }, sessionGeneration);
    if (!AuthManager.isSessionCurrent(sessionGeneration)) return false;
    operations.revision += 1;

    const pending = pendingRemovals(profileId);
    for (const [key, removal] of sent) {
      if (pending.get(key)?.version === removal.version) pending.delete(key);
    }
    saveRemovals(profileId, pending);
    return true;
  }).catch((error) => {
    console.warn("Watched items sync delete failed", error);
    return false;
  }).finally(() => {
    if (operations.deleting === task) operations.deleting = null;
  });
  operations.deleting = task;
  return task;
}

function retryRemovals(operations, sessionGeneration, profileId) {
  if (!operations.deleting && ownsScope(sessionGeneration, profileId) && pendingRemovals(profileId).size) {
    void sendRemovals(operations, sessionGeneration, profileId);
  }
}

export const WatchedItemsSyncService = {
  async pull({ requireFresh = false } = {}) {
    const sessionGeneration = AuthManager.getSessionGeneration();
    const profileId = resolveProfileId();
    let operations;
    try {
      if (!AuthManager.isAuthenticated || !shouldUseSupabaseWatchProgressSync()) {
        return requireFresh ? null : [];
      }
      operations = operationsFor(sessionGeneration, profileId);
      const revision = operations.revision;
      const versionsAtPull = new Map(
        localItemsForSync(profileId).filter((item) => item.syncVersion)
          .map((item) => [watchedItemKey(item), item.syncVersion])
      );
      const rows = await pullRemoteWatchedItems(profileId, sessionGeneration);
      if (rows === null || !AuthManager.isSessionCurrent(sessionGeneration) || resolveProfileId() !== profileId) {
        return requireFresh ? null : [];
      }
      // A read that overlaps a confirmed write may have an older cloud snapshot.
      if (revision !== operations.revision) return this.pull({ requireFresh });

      const removals = pendingRemovals(profileId);
      const remoteItems = rows.map((row) => ({ ...mapRemoteItem(row), syncVersion: null }))
        .filter((item) => !removals.has(watchedItemKey(item)));
      const localItems = localItemsForSync(profileId);
      // An empty cloud next to a filled device is more likely a fault than a
      // whole history removed elsewhere, and only one of the two can be undone.
      if (!rows.length && localItems.length && !removals.size) return WatchedItemsStore.listForProfile(profileId);
      const mergedItems = rows.length
        ? mergeWatchedItems(localItems, remoteItems, 0, versionsAtPull)
        : localItems;
      operations.revision += 1;
      WatchedItemsStore.replaceForProfile(profileId, mergedItems, { fromSync: true });
      return WatchedItemsStore.listForProfile(profileId);
    } catch (error) {
      console.warn("Watched items sync pull failed", error);
      return requireFresh ? null : [];
    } finally {
      if (operations) retryRemovals(operations, sessionGeneration, profileId);
    }
  },

  async push({
    sessionGeneration = AuthManager.getSessionGeneration(),
    profileId = resolveProfileId()
  } = {}) {
    if (!ownsScope(sessionGeneration, profileId)) return false;
    const operations = operationsFor(sessionGeneration, profileId);
    try {
      return await enqueueWrite(operations, async () => {
        if (!ownsScope(sessionGeneration, profileId)) return false;
        const items = localItemsForSync(profileId).filter(isNuvioSyncOwnedProgress);
        const sent = new Map(items.filter((item) => item.syncVersion).map((item) => [watchedItemKey(item), item.syncVersion]));
        await watchedRpc(
          PUSH_RPC,
          { p_profile_id: profileId, p_items: items.map(toRemoteItem) },
          sessionGeneration,
          WATCHED_SAVE_TIMEOUT_MS
        );
        if (!AuthManager.isSessionCurrent(sessionGeneration)) return false;
        operations.revision += 1;
        if (sent.size) {
          const acknowledged = localItemsForSync(profileId).map((item) =>
            item.syncVersion && item.syncVersion === sent.get(watchedItemKey(item))
              ? { ...item, syncVersion: null }
              : item
          );
          WatchedItemsStore.replaceForProfile(profileId, acknowledged, { fromSync: true, notify: false });
        }
        return true;
      });
    } catch (error) {
      console.warn("Watched items sync push failed", error);
      return false;
    } finally {
      retryRemovals(operations, sessionGeneration, profileId);
    }
  },

  async hasUnsyncedItems() {
    try {
      const profileId = resolveProfileId();
      return !AuthManager.isAuthenticated || pendingRemovals(profileId).size > 0 ||
        localItemsForSync(profileId).some((item) => Boolean(item.syncVersion));
    } catch (_) {
      return true;
    }
  },

  cancelRemoval(item, profileId) {
    const removals = pendingRemovals(profileId);
    if (removals.delete(watchedItemKey(item))) saveRemovals(profileId, removals);
  },

  async deleteItems(items = [], {
    sessionGeneration = AuthManager.getSessionGeneration(),
    profileId = resolveProfileId()
  } = {}) {
    if (!ownsScope(sessionGeneration, profileId)) return false;
    if (!shouldUseSupabaseWatchProgressSync() || !items.length) return true;

    const pending = pendingRemovals(profileId);
    const added = new Map();
    const version = crypto.getRandomValues(new Uint32Array(4)).join("-");
    for (const item of items) {
      if (!item?.contentId) continue;
      const key = watchedItemKey(item);
      const removal = { key: toDeleteKey(item), version };
      pending.set(key, removal);
      added.set(key, removal);
    }
    if (!added.size) return true;

    // Record the intent before the local change, even if an older save is still
    // in flight. Use the same write queue so a later mark goes out after it.
    saveRemovals(profileId, pending);
    return sendRemovals(operationsFor(sessionGeneration, profileId), sessionGeneration, profileId, added);
  }
};
