import { withRequestTimeout } from "../network/withRequestTimeout.js";
import { AuthManager } from "../auth/authManager.js";
import { LocalStore } from "../storage/localStore.js";
import { SupabaseApi } from "../../data/remote/supabase/supabaseApi.js";
import { ProfileManager } from "./profileManager.js";

const PLATFORM = "web_profile_sharing";
const CACHE = "profileSharingChoices";
const PULL = "sync_pull_profile_settings_blob";
const SAVE = "sync_push_profile_settings_blob_guarded";
const saves = new Map();
const reads = new Map();
const flagUpdates = new Map();

function cached(profileId) {
  return LocalStore.get(CACHE, {})[profileId] || null;
}

function remember(profileId, entry) {
  LocalStore.set(CACHE, { ...LocalStore.get(CACHE, {}), [profileId]: entry });
}

function canShare(id) {
  return Number.isInteger(id) && id >= 2 && id <= 6;
}

function rowState(rows) {
  if (!Array.isArray(rows) || rows.length > 1) throw new Error("Invalid sharing response");
  if (!rows.length) return { status: "missing" };
  const { settings_json: record, updated_at: stamp } = rows[0];
  if (!record || typeof stamp !== "string" || !stamp) throw new Error("Invalid sharing record");
  if (record.version !== 1 || !["off", "all"].includes(record.mode)) {
    return { status: "newer" };
  }
  const { changeId, previousFlags } = record;
  if (typeof changeId !== "string" || !changeId ||
      typeof previousFlags?.addons !== "boolean" || typeof previousFlags?.plugins !== "boolean") {
    throw new Error("Invalid sharing choice");
  }
  return {
    status: "ready",
    // Left out unless chosen: rows about the main profile's own account.
    record: { version: 1, mode: record.mode, ...(record.personal === true ? { personal: true } : {}), changeId, previousFlags: {
      addons: previousFlags.addons, plugins: previousFlags.plugins
    } },
    stamp
  };
}

function rpc(name, args, generation, signal) {
  if (!AuthManager.isSessionCurrent(generation)) throw new Error("Session changed");
  return SupabaseApi.rpc(name, args, true, { expectedSessionGeneration: generation, signal });
}

async function pullChoice(id, generation) {
  const request = {};
  reads.set(id, request);
  try {
    const rows = await withRequestTimeout((signal) =>
      rpc(PULL, { p_profile_id: id, p_platform: PLATFORM }, generation, signal)
    );
    const entry = rowState(rows);
    if (!AuthManager.isSessionCurrent(generation) || reads.get(id) !== request) {
      return { status: "stale", generation };
    }
    const previous = cached(id);
    if (entry.status === "missing" && (previous?.record || previous?.status === "newer")) {
      return { ...previous, status: previous.record ? "vanished" : "newer", stamp: null, generation };
    }
    remember(id, entry);
    return { ...entry, generation };
  } catch {
    if (!AuthManager.isSessionCurrent(generation) || reads.get(id) !== request) {
      return { status: "stale", generation };
    }
    return { ...cached(id), status: "unavailable", generation };
  } finally {
    if (reads.get(id) === request) reads.delete(id);
  }
}

async function setCompatibilityFlags(id, record, generation, { force = false } = {}) {
  const inFlight = flagUpdates.get(id);
  if (inFlight?.generation === generation) {
    if (inFlight.changeId === record.changeId) return inFlight.result;
    await inFlight.result;
  }
  if (!AuthManager.isSessionCurrent(generation) || cached(id)?.record?.changeId !== record.changeId) {
    return false;
  }
  const entry = { generation, changeId: record.changeId };
  entry.result = (async () => {
    const desired = record.mode === "all" ? { addons: true, plugins: true } : record.previousFlags;
    const profiles = await ProfileManager.getProfiles();
    const profile = profiles.find((item) => Number(item.id) === id);
    if (!profile || !AuthManager.isSessionCurrent(generation)) return false;
    if (!force && profile.usesPrimaryAddons === desired.addons &&
        profile.usesPrimaryPlugins === desired.plugins) return true;
    try {
      const rows = await rpc("sync_patch_profile", {
        p_profile_id: id,
        p_uses_primary_addons: desired.addons,
        p_uses_primary_plugins: desired.plugins
      }, generation);
      if (rows?.[0]?.uses_primary_addons !== desired.addons ||
          rows[0].uses_primary_plugins !== desired.plugins ||
          !AuthManager.isSessionCurrent(generation) ||
          cached(id)?.record?.changeId !== record.changeId) return false;
      return ProfileManager.updateProfile({
        id: String(id),
        usesPrimaryAddons: desired.addons,
        usesPrimaryPlugins: desired.plugins
      });
    } catch {
      return false;
    }
  })();
  flagUpdates.set(id, entry);
  try {
    return await entry.result;
  } finally {
    if (flagUpdates.get(id) === entry) flagUpdates.delete(id);
  }
}

export const ProfileSharing = {
  // A new profile can get the number of a deleted one, never its choice.
  keepOnly(profileIds) {
    const known = new Set(profileIds.map(String));
    const choices = LocalStore.get(CACHE, {});
    const kept = Object.entries(choices).filter(([id]) => known.has(id));
    if (kept.length !== Object.keys(choices).length) LocalStore.set(CACHE, Object.fromEntries(kept));
  },

  choice(profileId) {
    if (!AuthManager.isAuthenticated || !canShare(Number(profileId))) return null;
    const entry = cached(profileId);
    return entry?.status === "newer" ? { mode: "newer" } : entry?.record ?? null;
  },

  async pull(profileId, { reconcile = false } = {}) {
    const id = Number(profileId);
    const generation = AuthManager.getSessionGeneration();
    if (!canShare(id) || !AuthManager.isAuthenticated) return { status: "unavailable", generation };
    // A read from Home or another editor must not supersede save verification.
    const saving = saves.get(id);
    if (saving?.generation === generation) {
      await saving.result;
    }
    if (!AuthManager.isSessionCurrent(generation)) return { status: "stale", generation };
    const state = await pullChoice(id, generation);
    if (reconcile && state.status === "ready") {
      void setCompatibilityFlags(id, state.record, generation);
    }
    return state;
  },

  async save(profileId, mode, before, { personal = false } = {}) {
    const id = Number(profileId);
    const generation = before?.generation;
    if (!canShare(id) || !["all", "off"].includes(mode) ||
        !["ready", "missing", "vanished"].includes(before?.status) ||
        !AuthManager.isSessionCurrent(generation) || saves.get(id)?.generation === generation) {
      return { status: "unavailable", state: before };
    }
    const entry = { generation };
    entry.result = (async () => {
      const profile = (await ProfileManager.getProfiles()).find((item) => Number(item.id) === id);
      if (!profile || !AuthManager.isSessionCurrent(generation)) return { status: "unavailable", state: before };
      const record = {
        version: 1,
        mode,
        ...(mode === "all" && personal ? { personal: true } : {}),
        changeId: Array.from(globalThis.crypto.getRandomValues(new Uint32Array(4)), (value) => value.toString(16).padStart(8, "0")).join(""),
        previousFlags: before.record?.previousFlags ?? {
          addons: Boolean(profile.usesPrimaryAddons), plugins: Boolean(profile.usesPrimaryPlugins)
        }
      };
      let writeError;
      try {
        await rpc(SAVE, {
          p_profile_id: id,
          p_platform: PLATFORM,
          p_settings_json: record,
          p_expected_updated_at: before.stamp ?? null
        }, generation);
      } catch (error) {
        writeError = error;
      }
      const state = await pullChoice(id, generation);
      if (state.status === "stale") return { status: "unavailable", state };
      if (state.status === "ready" && state.record.changeId === record.changeId) {
        const patched = await setCompatibilityFlags(id, record, generation, { force: true });
        return { status: patched ? "saved" : "flagsPending", state };
      }
      if (writeError?.status === 409 || ["PT409", "40001"].includes(writeError?.code) ||
          (state.status === "ready" && state.record.changeId !== before.record?.changeId)) {
        return { status: "conflict", state };
      }
      if (["PGRST202", "42883", "42501"].includes(writeError?.code)) {
        return { status: "unavailable", state };
      }
      return { status: "failed", state };
    })();
    saves.set(id, entry);
    try {
      return await entry.result;
    } finally {
      if (saves.get(id) === entry) saves.delete(id);
    }
  }
};
