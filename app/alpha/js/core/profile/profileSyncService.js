import { AuthManager } from "../auth/authManager.js";
import { MAX_PROFILES, ProfileManager } from "./profileManager.js";
import { SupabaseApi } from "../../data/remote/supabase/supabaseApi.js";
import { withRequestTimeout } from "../network/withRequestTimeout.js";
import { LocalStore } from "../storage/localStore.js";

const TABLE = "tv_profiles";
const FALLBACK_TABLE = "profiles";
const PULL_RPC = "sync_pull_profiles";
const PUSH_RPC = "sync_push_profiles";
const PULL_LOCKS_RPC = "sync_pull_profile_locks";
const SET_PROFILE_PIN_RPC = "set_profile_pin";
const CLEAR_PROFILE_PIN_RPC = "clear_profile_pin";
const VERIFY_PROFILE_PIN_RPC = "verify_profile_pin";
const DELETE_PROFILE_DATA_RPC = "sync_delete_profile_data";
const PROFILE_LOCK_STATE_KEY = "profileLockStates";
let profilesReadGeneration = null;
let profileLockReadVersion = 0;
let lastVerifiedPin;

function shouldTryLegacyTable(error) {
  if (!error) {
    return false;
  }
  if (error.status === 404) {
    return true;
  }
  if (typeof error.code === "string" && error.code === "PGRST205") {
    return true;
  }
  const message = String(error.message || "");
  return message.includes("PGRST205") || message.includes("Could not find the table");
}

export function shouldTryProfileTableFallback(error) {
  if (!error) {
    return false;
  }
  if (error.status === 404) {
    return true;
  }
  if (typeof error.code === "string" && error.code === "PGRST202") {
    return true;
  }
  const message = `${String(error.message || "")} ${String(error.detail || "")}`;
  return message.includes("PGRST202") || message.includes("Could not find the function");
}

function mapProfileRow(row, localProfiles) {
  const profileIndex = Number(row.profile_index || row.profileIndex || row.id || 1);
  const normalizedIndex =
    Number.isFinite(profileIndex) && profileIndex > 0 ? Math.trunc(profileIndex) : 1;
  const local = localProfiles.find((profile) => profile.profileIndex === normalizedIndex);
  return {
    id: String(normalizedIndex),
    profileIndex: normalizedIndex,
    name: row.name || `Profile ${normalizedIndex}`,
    avatarColorHex: row.avatar_color_hex || row.avatarColorHex || "#1E88E5",
    avatarId: row.avatar_id || row.avatarId || null,
    avatarUrl: row.avatar_url || row.avatarUrl || null,
    usesPrimaryAddons:
      typeof row.uses_primary_addons === "boolean"
        ? row.uses_primary_addons
        : row.usesPrimaryAddons ?? local?.usesPrimaryAddons ?? false,
    usesPrimaryPlugins:
      typeof row.uses_primary_plugins === "boolean"
        ? row.uses_primary_plugins
        : row.usesPrimaryPlugins ?? local?.usesPrimaryPlugins ?? false,
    isPrimary: typeof row.is_primary === "boolean" ? row.is_primary : normalizedIndex === 1
  };
}

export const ProfileSyncService = {
  async patchEditorProfile(profileId, fields) {
    const generation = AuthManager.getSessionGeneration();
    try {
      const rows = await SupabaseApi.rpc("sync_patch_profile", {
        p_profile_id: Number(profileId),
        p_name: fields.name,
        p_avatar_color_hex: fields.avatarColorHex,
        p_avatar_id: fields.avatarId,
        p_avatar_id_provided: true,
        p_avatar_url: fields.avatarUrl,
        p_avatar_url_provided: true
      }, true, { expectedSessionGeneration: generation });
      if (!rows?.[0] || !AuthManager.isSessionCurrent(generation)) return false;
      return ProfileManager.updateProfile(mapProfileRow(rows[0], []));
    } catch (error) {
      if (!shouldTryProfileTableFallback(error) || !AuthManager.isSessionCurrent(generation)) return false;
      if (!this.hasReadProfiles() && !await this.pull()) return false;
      const existing = (await ProfileManager.getProfiles()).find((profile) => String(profile.id) === String(profileId));
      if (!existing || !AuthManager.isSessionCurrent(generation)) return false;
      await ProfileManager.updateProfile({ ...existing, ...fields });
      if (await this.push({ preserveRows: true })) return true;
      if (AuthManager.isSessionCurrent(generation)) await ProfileManager.updateProfile(existing);
      return false;
    }
  },

  hasReadProfiles() {
    return AuthManager.isSessionCurrent(profilesReadGeneration);
  },

  // [] is a confirmed empty account. null means there is no usable answer.
  async pull({ timeoutMs } = {}) {
    if (!AuthManager.isAuthenticated) return null;
    const generation = AuthManager.getSessionGeneration();
    try {
      const rows = await withRequestTimeout(async (signal) => {
        const options = { expectedSessionGeneration: generation, signal };
        try {
          return await SupabaseApi.rpc(PULL_RPC, {}, true, options);
        } catch (rpcError) {
          if (!shouldTryProfileTableFallback(rpcError)) throw rpcError;
          const ownerId = await AuthManager.getEffectiveUserId({ signal });
          try {
            return await SupabaseApi.select(
              FALLBACK_TABLE,
              `user_id=eq.${encodeURIComponent(ownerId)}&select=*&order=profile_index.asc`,
              true,
              options
            );
          } catch (primaryError) {
            if (!shouldTryLegacyTable(primaryError)) throw primaryError;
            return SupabaseApi.select(
              TABLE,
              `owner_id=eq.${encodeURIComponent(ownerId)}&select=*&order=profile_index.asc`,
              true,
              options
            );
          }
        }
      }, timeoutMs);
      if (!Array.isArray(rows) || !AuthManager.isSessionCurrent(generation)) return null;
      const localProfiles = await ProfileManager.getProfiles();
      if (!AuthManager.isSessionCurrent(generation)) return null;
      const profiles = rows.map((row) => mapProfileRow(row, localProfiles));
      await ProfileManager.replaceProfiles(profiles, { strict: true });
      if (!AuthManager.isSessionCurrent(generation)) return null;
      profilesReadGeneration = generation;
      return profiles;
    } catch (error) {
      console.warn("Profile sync pull failed", error);
      return null;
    }
  },

  async push({ preserveRows = false } = {}) {
    try {
      if (!AuthManager.isAuthenticated) return false;
      const generation = AuthManager.getSessionGeneration();
      if (!this.hasReadProfiles()) {
        const remoteProfiles = await this.pull();
        // A local edit made before the read cannot be replayed over existing
        // account profiles. The pull restores the list so the user can retry.
        if (remoteProfiles?.length !== 0) return false;
      }
      if (!AuthManager.isSessionCurrent(generation)) return false;
      const options = { expectedSessionGeneration: generation };
      const profiles = await ProfileManager.getProfiles();
      try {
        await SupabaseApi.rpc(
          PUSH_RPC,
          {
            p_client_max_profiles: MAX_PROFILES,
            p_profiles: profiles.map((profile) => {
              const profileIndex = Number(profile.profileIndex || profile.id || 1);
              const avatarUrl = String(profile.avatarUrl || "").trim() || null;
              return {
                profile_index:
                  Number.isFinite(profileIndex) && profileIndex > 0 ? Math.trunc(profileIndex) : 1,
                name: profile.name,
                avatar_color_hex: profile.avatarColorHex || "#1E88E5",
                avatar_id: avatarUrl ? null : profile.avatarId || null,
                avatar_url: avatarUrl,
                uses_primary_addons: Boolean(profile.usesPrimaryAddons),
                uses_primary_plugins: Boolean(profile.usesPrimaryPlugins)
              };
            })
          },
          true,
          options
        );
        return true;
      } catch (rpcError) {
        console.warn("Profile sync push RPC failed, falling back to table sync", rpcError);
      }

      if (!AuthManager.isSessionCurrent(generation)) return false;
      const ownerId = await AuthManager.getEffectiveUserId();
      const rows = profiles.map((profile) => {
        const profileIndex = Number(profile.profileIndex || profile.id || 1);
        const avatarUrl = String(profile.avatarUrl || "").trim() || null;
        return {
          id: profile.id,
          owner_id: ownerId,
          profile_index:
            Number.isFinite(profileIndex) && profileIndex > 0 ? Math.trunc(profileIndex) : 1,
          name: profile.name,
          avatar_color_hex: profile.avatarColorHex || "#1E88E5",
          avatar_id: avatarUrl ? null : profile.avatarId || null,
          avatar_url: avatarUrl,
          uses_primary_addons: Boolean(profile.usesPrimaryAddons),
          uses_primary_plugins: Boolean(profile.usesPrimaryPlugins),
          is_primary: Boolean(profile.isPrimary)
        };
      });

      const fallbackRows = rows.map((row) => ({
        user_id: ownerId,
        profile_index: row.profile_index,
        name: row.name,
        avatar_color_hex: row.avatar_color_hex,
        avatar_id: row.avatar_id || null,
        avatar_url: row.avatar_url || null,
        uses_primary_addons: Boolean(row.uses_primary_addons),
        uses_primary_plugins: Boolean(row.uses_primary_plugins)
      }));
      try {
        if (!preserveRows) {
          await SupabaseApi.delete(FALLBACK_TABLE, `user_id=eq.${encodeURIComponent(ownerId)}`, true, options);
        }
        if (fallbackRows.length) {
          try {
            await SupabaseApi.upsert(FALLBACK_TABLE, fallbackRows, "user_id,profile_index", true, options);
          } catch (error) {
            const unknownFlags = /uses_primary_(addons|plugins)/.test(String(error?.message || ""));
            if (!preserveRows || error?.code !== "PGRST204" || !unknownFlags) throw error;
            const unsupportedField = String(error.message).match(/uses_primary_(?:addons|plugins)/)[0];
            const supportedRows = fallbackRows.map((row) =>
              Object.fromEntries(Object.entries(row).filter(([key]) => key !== unsupportedField))
            );
            await SupabaseApi.upsert(FALLBACK_TABLE, supportedRows, "user_id,profile_index", true, options);
          }
        }
      } catch (primaryError) {
        if (!shouldTryLegacyTable(primaryError)) {
          throw primaryError;
        }
        await SupabaseApi.upsert(TABLE, rows, "id", true, options);
      }
      return true;
    } catch (error) {
      console.warn("Profile sync push failed", error);
      return false;
    }
  },

  // Which profiles are locked, remembered locally.
  //
  // A lock that only exists in an answer from the network is not a lock. This
  // returned an empty map whenever the pull failed -- offline, or before the
  // session was restored -- and an empty map reads as "no profile has a PIN",
  // so every locked profile opened without being asked for one. The PIN itself
  // is verified server-side and always was; what went missing was the knowledge
  // that a PIN existed to ask for.
  //
  // The last answer is kept, so a failed pull leaves the locks standing. A
  // locked profile still cannot be entered offline, because verification needs
  // the server -- it now says so instead of letting the profile through.
  readCachedProfileLockStates({ fallback = {} } = {}) {
    const cached = LocalStore.get(PROFILE_LOCK_STATE_KEY, null);
    return cached && typeof cached === "object" && !Array.isArray(cached) ? cached : fallback;
  },

  hasVerifiedProfilePin(profileId) {
    return lastVerifiedPin?.profileId === String(profileId) &&
      AuthManager.isSessionCurrent(lastVerifiedPin.generation);
  },

  // Set and cleared locks have to reach the cache as well, or a PIN added and
  // then taken offline before the next pull leaves the cache saying otherwise.
  rememberProfileLockState(profileId, enabled) {
    const key = String(Math.trunc(Number(profileId) || 0));
    if (!key || key === "0") return;
    profileLockReadVersion += 1;
    LocalStore.set(PROFILE_LOCK_STATE_KEY, {
      ...this.readCachedProfileLockStates(),
      [key]: Boolean(enabled)
    });
  },

  forgetProfileLockState(profileId) {
    const key = String(Math.trunc(Number(profileId) || 0));
    const states = this.readCachedProfileLockStates();
    profileLockReadVersion += 1;
    if (!(key in states)) return;
    delete states[key];
    LocalStore.set(PROFILE_LOCK_STATE_KEY, states);
  },

  async pullProfileLockStates({ requireFresh = false, timeoutMs } = {}) {
    const fallback = () => requireFresh ? null : this.readCachedProfileLockStates();
    if (!AuthManager.isAuthenticated || AuthManager.isUsingCachedOwner) return fallback();
    const generation = AuthManager.getSessionGeneration();
    const readVersion = ++profileLockReadVersion;
    try {
      const rows = await withRequestTimeout((signal) =>
        SupabaseApi.rpc(PULL_LOCKS_RPC, {}, true, { expectedSessionGeneration: generation, signal }),
        timeoutMs
      );
      // A complete lock list can omit unlocked profiles. Record an explicit
      // false for known profiles so an unanswered pull can distinguish them
      // from a profile whose lock status has never been read on this device.
      const isCurrent = () => generation === AuthManager.getSessionGeneration() &&
        readVersion === profileLockReadVersion;
      if (!Array.isArray(rows) || !isCurrent() ||
          (requireFresh && !AuthManager.isSessionCurrent(generation))) return fallback();
      const profiles = await ProfileManager.getProfiles();
      if (!isCurrent()) return fallback();
      const states = Object.fromEntries(profiles.map((profile) => [String(profile.id), false]));
      for (const row of rows) {
        const profileIndex = Number(row?.profile_index ?? row?.profileIndex ?? row?.id ?? 0);
        if (Number.isFinite(profileIndex) && profileIndex > 0) {
          states[String(Math.trunc(profileIndex))] = Boolean(row?.pin_enabled ?? row?.pinEnabled);
        }
      }
      LocalStore.set(PROFILE_LOCK_STATE_KEY, states);
      return states;
    } catch (error) {
      console.warn("Profile lock state pull failed", error);
      return fallback();
    }
  },

  async setProfilePin(profileId, pin, currentPin = null) {
    try {
      if (!AuthManager.isAuthenticated) {
        return false;
      }
      const params = {
        p_profile_id: Number(profileId),
        p_pin: String(pin || "")
      };
      if (String(currentPin || "").trim()) {
        params.p_current_pin = String(currentPin).trim();
      }
      await SupabaseApi.rpc(SET_PROFILE_PIN_RPC, params, true);
      this.rememberProfileLockState(profileId, true);
      return true;
    } catch (error) {
      console.warn("Set profile PIN failed", error);
      return false;
    }
  },

  async clearProfilePin(profileId, currentPin = null) {
    try {
      if (!AuthManager.isAuthenticated) {
        return false;
      }
      const params = {
        p_profile_id: Number(profileId)
      };
      if (String(currentPin || "").trim()) {
        params.p_current_pin = String(currentPin).trim();
      }
      await SupabaseApi.rpc(CLEAR_PROFILE_PIN_RPC, params, true);
      this.rememberProfileLockState(profileId, false);
      return true;
    } catch (error) {
      console.warn("Clear profile PIN failed", error);
      return false;
    }
  },

  async verifyProfilePin(profileId, pin) {
    try {
      if (!AuthManager.isAuthenticated) {
        return null;
      }
      const generation = AuthManager.getSessionGeneration();
      const response = await SupabaseApi.rpc(
        VERIFY_PROFILE_PIN_RPC,
        {
          p_profile_id: Number(profileId),
          p_pin: String(pin || "")
        },
        true
      );
      if (!AuthManager.isSessionCurrent(generation)) return null;
      const payload = Array.isArray(response) ? response[0] || {} : response || {};
      const unlocked = Boolean(payload?.unlocked);
      if (unlocked) lastVerifiedPin = { profileId: String(profileId), generation };
      return {
        unlocked,
        retryAfterSeconds: Math.max(
          0,
          Number(payload?.retry_after_seconds ?? payload?.retryAfterSeconds ?? 0) || 0
        )
      };
    } catch (error) {
      console.warn("Verify profile PIN failed", error);
      return null;
    }
  },

  async deleteProfileData(profileId) {
    // Profile numbers are handed out again after a delete, so a lock left in
    // the cache would be inherited by whoever takes the number next.
    this.forgetProfileLockState(profileId);
    try {
      if (!AuthManager.isAuthenticated) {
        return false;
      }
      await SupabaseApi.rpc(
        DELETE_PROFILE_DATA_RPC,
        {
          p_profile_id: Number(profileId)
        },
        true
      );
      return true;
    } catch (error) {
      console.warn("Delete remote profile data failed", error);
      return false;
    }
  }
};
