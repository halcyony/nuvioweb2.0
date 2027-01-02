import { withRequestTimeout } from "../network/withRequestTimeout.js";
import { AuthManager } from "../auth/authManager.js";
import { registerAccountRuntimeResetHandler } from "../auth/accountLocalDataReset.js";
import { addonRepository } from "../../data/repository/addonRepository.js";
import { LocalStore } from "../storage/localStore.js";
import { SupabaseApi } from "../../data/remote/supabase/supabaseApi.js";
import { ProfileManager } from "./profileManager.js";
import { SyncHydrationState, SyncPullResult } from "./syncHydrationState.js";

const ADDONS_TABLE = "addons";
const TABLE = "tv_addons";

// Records the outcome of the latest pull so the Addons screen can show a
// visible sync state on TV.
let lastPullStatus = { state: "idle", count: 0, error: null, at: 0 };
const pendingLocalSnapshots = new Map();

const pullStatusListeners = new Set();

// Accounts whose add-ons this device has read before: for those the standard
// ones are no stand-in but the real list.
const READ_KEY = "accountAddonsRead";
const accountKey = () => `${AuthManager.cachedEffectiveUserId || ""}:${ProfileManager.getActiveProfileId() || "1"}`;

function recordPullStatus(state, { count = 0, error = null } = {}) {
  lastPullStatus = {
    state,
    count: Number(count) || 0,
    error: error ? String(error.message || error) : null,
    at: Date.now()
  };
  if (state === "ok") LocalStore.set(READ_KEY, { ...LocalStore.get(READ_KEY, {}), [accountKey()]: true });
  pullStatusListeners.forEach((listener) => listener(lastPullStatus));
}

function isMissingResourceError(error) {
  if (!error) {
    return false;
  }
  if (error.status === 404) {
    return true;
  }
  if (typeof error.code === "string" && (error.code === "PGRST205" || error.code === "PGRST202")) {
    return true;
  }
  const message = String(error.message || "");
  return (
    message.includes("PGRST205") ||
    message.includes("PGRST202") ||
    message.includes("Could not find the table") ||
    message.includes("Could not find the function")
  );
}

function isOnConflictConstraintError(error) {
  if (!error) {
    return false;
  }
  if (typeof error.code === "string" && error.code === "42P10") {
    return true;
  }
  const message = String(error.message || "");
  return (
    message.includes("42P10") ||
    message.includes("no unique or exclusion constraint matching the ON CONFLICT specification")
  );
}

async function resolveProfileId() {
  const activeId = String(ProfileManager.getActiveProfileId() || "1");
  const direct = Number(activeId);
  if (Number.isFinite(direct) && direct > 0) {
    return Math.trunc(direct);
  }

  const profiles = await ProfileManager.getProfiles();
  const activeProfile = profiles.find((profile) => String(profile.id) === activeId);
  const candidate = Number(activeProfile?.profileIndex || activeProfile?.id || 1);
  return Number.isFinite(candidate) && candidate > 0 ? Math.trunc(candidate) : 1;
}

/** The profile that owns the add-ons in use: a profile can borrow the main one's. */
export async function resolveAddonProfileId() {
  const profileId = await resolveProfileId();
  if (profileId === 1) {
    return 1;
  }
  const choice = ProfileManager.getSetupSharing(profileId);
  if (choice.mode) return choice.addons ? 1 : profileId;

  const profiles = await ProfileManager.getProfiles();
  const activeProfile = profiles.find((profile) => {
    const id = Number(profile?.profileIndex || profile?.id || 1);
    return Number.isFinite(id) && Math.trunc(id) === profileId;
  });
  const usesPrimaryAddons =
    typeof activeProfile?.usesPrimaryAddons === "boolean"
      ? activeProfile.usesPrimaryAddons
      : typeof activeProfile?.uses_primary_addons === "boolean"
        ? activeProfile.uses_primary_addons
        : true;

  return usesPrimaryAddons ? 1 : profileId;
}

function extractAddonEntries(rows = []) {
  return (rows || [])
    .map((row) => ({
      url: row?.url || row?.base_url || null,
      displayName:
        row?.display_name ||
        row?.displayName ||
        row?.custom_name ||
        row?.customName ||
        row?.alias ||
        row?.name ||
        null,
      name: row?.name || null,
      enabled: row?.enabled !== false
    }))
    .filter((entry) => entry.url);
}

function applyPulledAddons(rows = []) {
  const entries = extractAddonEntries(rows);
  const urls = entries.map((entry) => entry.url).filter(Boolean);
  const currentNames = addonRepository.getAddonDisplayNameOverrides();
  const displayNamesChanged = addonRepository.setAddonDisplayNameOverrides(
    entries.map((entry) => {
      const cleanUrl = addonRepository.canonicalizeUrl(entry.url);
      return {
        url: entry.url,
        name: entry.displayName || entry.name || currentNames[cleanUrl] || ""
      };
    }),
    { replace: true, fromRemote: true }
  );
  const enabledStatesChanged = addonRepository.setAddonEnabledStates(entries, {
    replace: true, fromRemote: true
  });
  return { urls, changed: displayNamesChanged || enabledStatesChanged };
}

async function applyRemoteAddonRows(rows, profileId, context) {
  // The active profile can change while a remote pull is in flight. Never
  // write a completed pull into the newly active profile's local namespace.
  if ((await resolveAddonProfileId()) !== profileId || !(await SyncHydrationState.isCurrent(context))) {
    return null;
  }
  const applied = applyPulledAddons(rows);
  const orderChanged = await addonRepository.setAddonOrder(applied.urls, { silent: true, fromRemote: true });
  if (applied.changed || orderChanged) {
    // Remote hydration must update mounted Home and Addons views, but it is not
    // a local mutation and must not schedule a write-back push.
    addonRepository.notifyAddonsChanged("remote-pull");
  }
  return applied.urls;
}

async function restorePendingAddonAdditions(profileId, remoteUrls, context) {
  if (!(await SyncHydrationState.isCurrent(context))) return remoteUrls;
  const sharing = ProfileManager.getSetupSharing(context.activeProfileId);
  if (sharing.setup || (sharing.mode && sharing.addons)) return remoteUrls;
  const pending = pendingLocalSnapshots.get(context.activeProfileId);
  if (!pending || pending.sessionGeneration !== context.sessionGeneration ||
      pending.storageProfileId !== String(profileId)) return remoteUrls;
  const beforeUrls = pending.before?.urls || [];
  const afterUrls = pending.after?.urls || [];
  const beforeSet = new Set(beforeUrls);
  const afterSet = new Set(afterUrls);
  const removedUrls = new Set(beforeUrls.filter((url) => !afterSet.has(url)));
  const mergedUrls = [
    ...afterUrls.filter((url) => remoteUrls.includes(url) || !beforeSet.has(url)),
    ...remoteUrls.filter((url) => !afterSet.has(url) && !removedUrls.has(url))
  ];
  await addonRepository.setAddonOrder(mergedUrls, { silent: true });
  if (!(await SyncHydrationState.isCurrent(context))) return remoteUrls;
  addonRepository.setAddonEnabledStates(
    mergedUrls
      .filter((url) => (afterSet.has(url) && !beforeSet.has(url)) ||
        pending.before.enabled?.[url] !== pending.after.enabled?.[url])
      .map((url) => ({ url, enabled: pending.after.enabled?.[url] !== false })),
    { replace: false }
  );
  addonRepository.setAddonDisplayNameOverrides(
    mergedUrls
      .filter((url) => (afterSet.has(url) && !beforeSet.has(url)) ||
        pending.before.names?.[url] !== pending.after.names?.[url])
      .map((url) => ({ url, name: pending.after.names?.[url] || "" })),
    { replace: false }
  );
  addonRepository.notifyAddonsChanged("remote-pull");
  return mergedUrls;
}

export const LibrarySyncService = {
  getLastPullStatus() {
    return lastPullStatus;
  },

  onPullStatus(listener) {
    pullStatusListeners.add(listener);
    return () => pullStatusListeners.delete(listener);
  },

  /**
   * The account's add-ons were not read yet and this device has none of its
   * own, so the standard ones stand in for them.
   */
  isStandingIn() {
    return (
      AuthManager.isAuthenticated &&
      lastPullStatus.state !== "ok" &&
      LocalStore.get(READ_KEY, null)?.[accountKey()] !== true &&
      addonRepository.hasOnlyStandardAddons()
    );
  },

  markLocalMutation(profileId = null, mutation = null) {
    const key = String(profileId ?? ProfileManager.getActiveProfileId() ?? "1");
    const sessionGeneration = AuthManager.getSessionGeneration();
    const sharing = ProfileManager.getSetupSharing(key);
    const storageProfileId = sharing.addons ? "1" : key;
    const previous = pendingLocalSnapshots.get(key);
    const existing = previous?.sessionGeneration === sessionGeneration &&
      previous.storageProfileId === storageProfileId ? previous : null;
    const after = mutation?.after || addonRepository.getSyncSnapshot();
    pendingLocalSnapshots.set(key, {
      before: existing?.before || mutation?.before || addonRepository.getSyncSnapshot(),
      after,
      storageProfileId,
      sessionGeneration
    });
  },

  hasPendingLocalMutation(profileId = null) {
    return pendingLocalSnapshots.has(String(profileId ?? ProfileManager.getActiveProfileId() ?? "1"));
  },

  async pull({ context = null } = {}) {
    let readError = null;
    try {
      if (!AuthManager.isAuthenticated) {
        recordPullStatus("signed-out");
        return { result: SyncPullResult.FAILED, items: [] };
      }
      const localUrls = addonRepository.getInstalledAddonUrls();
      const origin = context || (await SyncHydrationState.capture());
      const profileId = await resolveAddonProfileId();
      const syncContext = origin && { ...origin, profileId: String(profileId) };
      if (!(await SyncHydrationState.beginPull(syncContext, "addons"))) {
        return { result: SyncPullResult.FAILED, items: localUrls };
      }
      const ownerId = syncContext.userId;
      const read = (request) => withRequestTimeout((signal) =>
        request({ signal, expectedSessionGeneration: syncContext.sessionGeneration })
      );
      let addonTableMissing = false;

      try {
        const addonRows = await read((options) => SupabaseApi.select(
          ADDONS_TABLE,
          `user_id=eq.${encodeURIComponent(ownerId)}&profile_id=eq.${profileId}&select=*&order=sort_order.asc`,
          true, options
        ));
        if (!(await SyncHydrationState.isCurrent(syncContext))) {
          return { result: SyncPullResult.FAILED, items: localUrls };
        }
        const addonUrls = await applyRemoteAddonRows(addonRows, profileId, syncContext);
        if (addonUrls == null) {
          return { result: SyncPullResult.FAILED, items: localUrls };
        }
        recordPullStatus("ok", { count: addonUrls.length });
        const resolvedUrls = await restorePendingAddonAdditions(profileId, addonUrls, syncContext);
        const result = resolvedUrls.length ? SyncPullResult.SUCCESS_WITH_DATA : SyncPullResult.SUCCESS_EMPTY;
        await SyncHydrationState.completePull(syncContext, "addons", result);
        return { result, items: resolvedUrls };
      } catch (addonsTableError) {
        if (!(await SyncHydrationState.isCurrent(syncContext))) {
          return { result: SyncPullResult.FAILED, items: localUrls };
        }
        addonTableMissing = isMissingResourceError(addonsTableError);
        console.warn("Addon sync pull addons-table read failed", addonsTableError);
        if (!addonTableMissing) {
          recordPullStatus("error", { count: localUrls.length, error: addonsTableError });
          await SyncHydrationState.completePull(syncContext, "addons", SyncPullResult.FAILED);
          return { result: SyncPullResult.FAILED, items: localUrls };
        }
      }

      let tvTableMissing = false;
      try {
        const rows = await read((options) => SupabaseApi.select(
          TABLE,
          `owner_id=eq.${encodeURIComponent(ownerId)}&select=*&order=position.asc`,
          true, options
        ));
        if (!(await SyncHydrationState.isCurrent(syncContext))) {
          return { result: SyncPullResult.FAILED, items: localUrls };
        }
        const urls = await applyRemoteAddonRows(rows, profileId, syncContext);
        if (urls == null) {
          return { result: SyncPullResult.FAILED, items: localUrls };
        }
        recordPullStatus("ok", { count: urls.length });
        const resolvedUrls = await restorePendingAddonAdditions(profileId, urls, syncContext);
        const result = resolvedUrls.length ? SyncPullResult.SUCCESS_WITH_DATA : SyncPullResult.SUCCESS_EMPTY;
        await SyncHydrationState.completePull(syncContext, "addons", result);
        return { result, items: resolvedUrls };
      } catch (tvTableError) {
        tvTableMissing = isMissingResourceError(tvTableError);
        if (!tvTableMissing) {
          readError = tvTableError;
        }
        console.warn("Addon sync pull tv-table read failed", tvTableError);
      }

      if (addonTableMissing && tvTableMissing) {
        try {
          const rpcRows = await read((options) => SupabaseApi.rpc(
            "sync_pull_addons",
            { p_profile_id: profileId },
            true, options
          ));
          if (!(await SyncHydrationState.isCurrent(syncContext))) {
            return { result: SyncPullResult.FAILED, items: localUrls };
          }
          const urls = await applyRemoteAddonRows(rpcRows, profileId, syncContext);
          if (urls == null) {
            return { result: SyncPullResult.FAILED, items: localUrls };
          }
          recordPullStatus("ok", { count: urls.length });
          const resolvedUrls = await restorePendingAddonAdditions(profileId, urls, syncContext);
          const result = resolvedUrls.length ? SyncPullResult.SUCCESS_WITH_DATA : SyncPullResult.SUCCESS_EMPTY;
          await SyncHydrationState.completePull(syncContext, "addons", result);
          return { result, items: resolvedUrls };
        } catch (rpcError) {
          readError = rpcError;
          console.warn("Addon sync pull RPC failed", rpcError);
        }
      }

      if (!(await SyncHydrationState.isCurrent(syncContext))) {
        return { result: SyncPullResult.FAILED, items: localUrls };
      }
      if (readError) {
        recordPullStatus("error", { count: localUrls.length, error: readError });
        await SyncHydrationState.completePull(syncContext, "addons", SyncPullResult.FAILED);
      } else {
        recordPullStatus("ok", { count: localUrls.length });
      }
      return { result: SyncPullResult.FAILED, items: localUrls };
    } catch (error) {
      recordPullStatus("error", { error });
      console.warn("Library sync pull failed", error);
      return { result: SyncPullResult.FAILED, items: [] };
    }
  },

  async push({ automatic = false, context = null } = {}) {
    try {
      if (!AuthManager.isAuthenticated) {
        return false;
      }
      const pendingKey = String(ProfileManager.getActiveProfileId() || "1");
      const sharing = ProfileManager.getSetupSharing(pendingKey);
      if (sharing.setup || (sharing.mode && sharing.addons)) return false;
      const origin = context || (await SyncHydrationState.capture(pendingKey));
      if (!origin || String(origin.activeProfileId) !== pendingKey) return false;
      const profileId = await resolveAddonProfileId();
      const syncContext = { ...origin, profileId: String(profileId) };
      const stillOwned = async () => {
        const effectiveId = await resolveAddonProfileId();
        const activeSharing = ProfileManager.getSetupSharing(pendingKey);
        return effectiveId === profileId && !activeSharing.setup &&
          !(activeSharing.mode && activeSharing.addons) && await SyncHydrationState.isCurrent(syncContext);
      };
      if (automatic && !(await SyncHydrationState.allowsAutomaticPush(syncContext, "addons"))) {
        console.info("[Sync] addons automatic push blocked", { hydration: SyncHydrationState.get(syncContext, "addons") });
        return false;
      }
      if (!(await stillOwned())) return false;
      // A change made while this push is in flight records a new pending
      // entry. Only the entry this push carries may be cleared by it; a newer
      // one is kept, measured from what this push sent.
      const sentPending = pendingLocalSnapshots.get(pendingKey);
      if (sentPending && (sentPending.storageProfileId !== String(profileId) ||
        sentPending.sessionGeneration !== origin.sessionGeneration)) return false;
      const sentSnapshot = addonRepository.getSyncSnapshot();
      const clearSentPending = () => {
        if (AuthManager.getSessionGeneration() !== origin.sessionGeneration) return;
        const current = pendingLocalSnapshots.get(pendingKey);
        if (current === sentPending) {
          pendingLocalSnapshots.delete(pendingKey);
        } else if (current) {
          pendingLocalSnapshots.set(pendingKey, { ...current, before: sentSnapshot });
        }
      };
      const urls = sentSnapshot.urls;

      try {
        await SupabaseApi.rpc(
          "sync_push_addons",
          {
            p_profile_id: profileId,
            p_addons: urls.map((url, index) => ({
              url,
              sort_order: index,
              enabled: sentSnapshot.enabled?.[url] !== false,
              ...(sentSnapshot.names?.[url]
                ? { name: sentSnapshot.names[url] }
                : {})
            }))
          },
          true,
          { expectedSessionGeneration: origin.sessionGeneration }
        );
        clearSentPending();
        return true;
      } catch (rpcError) {
        console.warn("Addon sync push RPC failed, falling back to legacy table", rpcError);
      }

      if (!(await stillOwned())) return false;
      const ownerId = origin.userId;
      const scopedRequest = { expectedSessionGeneration: origin.sessionGeneration };
      try {
        await SupabaseApi.delete(
          ADDONS_TABLE,
          `user_id=eq.${encodeURIComponent(ownerId)}&profile_id=eq.${profileId}`,
          true,
          scopedRequest
        );
        const addonRows = urls.map((url, index) => {
          const name = sentSnapshot.names?.[url];
          return {
            user_id: ownerId,
            profile_id: profileId,
            url,
            sort_order: index,
            enabled: sentSnapshot.enabled?.[url] !== false,
            ...(name ? { name } : {})
          };
        });
        if (addonRows.length) {
          if (AuthManager.getSessionGeneration() !== origin.sessionGeneration) return false;
          try {
            await SupabaseApi.upsert(ADDONS_TABLE, addonRows, "user_id,profile_id,url", true, scopedRequest);
          } catch (upsertError) {
            if (!isOnConflictConstraintError(upsertError)) {
              throw upsertError;
            }
            if (AuthManager.getSessionGeneration() !== origin.sessionGeneration) return false;
            await SupabaseApi.upsert(ADDONS_TABLE, addonRows, null, true, scopedRequest);
          }
        }
        clearSentPending();
        return true;
      } catch (addonsTableError) {
        if (!isMissingResourceError(addonsTableError)) {
          console.warn("Addon sync push addons-table fallback failed", addonsTableError);
          return false;
        }
        console.warn(
          "Addon sync push addons-table missing, trying tv_addons fallback",
          addonsTableError
        );
      }

      const rows = urls.map((baseUrl, index) => ({
        owner_id: ownerId,
        base_url: baseUrl,
        position: index
      }));
      // The legacy table is account-wide. It cannot represent a secondary
      // profile's independent list.
      if (profileId !== 1 || !(await stillOwned())) return false;
      try {
        await SupabaseApi.delete(TABLE, `owner_id=eq.${encodeURIComponent(ownerId)}`, true, scopedRequest);
        if (rows.length) {
          if (AuthManager.getSessionGeneration() !== origin.sessionGeneration) return false;
          await SupabaseApi.upsert(TABLE, rows, "owner_id,base_url", true, scopedRequest);
        }
        clearSentPending();
        return true;
      } catch (tvTableError) {
        console.warn("Addon sync push tv_addons fallback failed", tvTableError);
        return false;
      }
    } catch (error) {
      console.warn("Library sync push failed", error);
      return false;
    }
  }
};

registerAccountRuntimeResetHandler(() => {
  pendingLocalSnapshots.clear();
  lastPullStatus = { state: "idle", count: 0, error: null, at: 0 };
});
