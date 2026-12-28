import { AuthManager } from "../auth/authManager.js";
import { registerAccountRuntimeResetHandler } from "../auth/accountLocalDataReset.js";
import { ProfileManager } from "./profileManager.js";

export const SyncPullResult = Object.freeze({
  SUCCESS_WITH_DATA: "SUCCESS_WITH_DATA",
  SUCCESS_EMPTY: "SUCCESS_EMPTY",
  FAILED: "FAILED"
});

const states = new Map();
const pendingSettingsMutations = new Map();
let generation = 0;

function normalizeProfileId(profileId = null) {
  const value = String(profileId ?? ProfileManager.getActiveProfileId() ?? "1").trim();
  return value || "1";
}

function stateFor(context, domain) {
  return states.get(`${context.userId}:${context.profileId}:${domain}`) || "unknown";
}

function pendingSettingsKey(profileId, sessionGeneration = AuthManager.getSessionGeneration()) {
  return `${sessionGeneration}:${normalizeProfileId(profileId)}`;
}

export const SyncHydrationState = {
  invalidate() {
    generation += 1;
    // A new auth/profile generation must never inherit authorization from an
    // earlier hydration, even when it resolves to the same user/profile key.
    states.clear();
    return generation;
  },

  async capture(profileId = null) {
    if (!AuthManager.isAuthenticated) return null;
    const context = {
      profileId: normalizeProfileId(profileId),
      activeProfileId: normalizeProfileId(),
      sessionGeneration: AuthManager.getSessionGeneration(),
      generation
    };
    const userId = String(await AuthManager.getEffectiveUserId()).trim();
    return userId && matchesScope(context) ? { ...context, userId } : null;
  },

  async isCurrent(context) {
    if (!matchesScope(context)) return false;
    try {
      const userId = await AuthManager.getEffectiveUserId();
      return matchesScope(context) && String(userId) === String(context.userId);
    } catch (_) {
      return false;
    }
  },

  get(context, domain) {
    return stateFor(context, domain);
  },

  set(context, domain, state) {
    if (!context || !domain) return;
    states.set(`${context.userId}:${context.profileId}:${domain}`, state);
  },

  async beginPull(context, domain) {
    if (!(await this.isCurrent(context))) return false;
    this.set(context, domain, "pulling");
    return true;
  },

  async completePull(context, domain, result) {
    if (!(await this.isCurrent(context))) return false;
    this.set(
      context,
      domain,
      result === SyncPullResult.SUCCESS_EMPTY
        ? "remote-empty"
        : result === SyncPullResult.SUCCESS_WITH_DATA
          ? "hydrated"
          : "failed"
    );
    return true;
  },

  async allowsAutomaticPush(context, domain) {
    if (!(await this.isCurrent(context))) return false;
    return ["hydrated", "remote-empty"].includes(this.get(context, domain));
  },

  // Settings are stored in one remote blob, but most UI writes target a
  // single profile-scoped store. Keep those small local intentions separate
  // from bootstrap defaults so a pull can restore remote state first.
  recordPendingSettingsMutation(profileId, mutation) {
    if (!mutation || ["bootstrap", "default", "remote-pull"].includes(mutation.source)) {
      return;
    }
    const key = pendingSettingsKey(profileId);
    const entries = pendingSettingsMutations.get(key) || [];
    entries.push({ ...mutation });
    pendingSettingsMutations.set(key, entries);
  },

  getPendingSettingsMutations(context) {
    if (!context) return [];
    return [...(pendingSettingsMutations.get(pendingSettingsKey(context.profileId, context.sessionGeneration)) || [])];
  },

  clearPendingSettingsMutations(context, sent) {
    if (!context) return;
    const key = pendingSettingsKey(context.profileId, context.sessionGeneration);
    const remaining = (pendingSettingsMutations.get(key) || []).filter((change) => !sent.includes(change));
    if (remaining.length) pendingSettingsMutations.set(key, remaining);
    else pendingSettingsMutations.delete(key);
  }
};

function matchesScope(context) {
  return Boolean(context && AuthManager.isAuthenticated && context.generation === generation &&
    context.sessionGeneration === AuthManager.getSessionGeneration() &&
    normalizeProfileId() === String(context.activeProfileId));
}

registerAccountRuntimeResetHandler(() => {
  pendingSettingsMutations.clear();
  SyncHydrationState.invalidate();
});
