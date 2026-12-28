import { buildStreamResumeIdentity } from "../streams/streamResumeIdentity.js";

const WINDOW_MS = 30 * 60_000;
const KEY = "nuvio.playback.restart";
const STATES = new Set(["loading", "playing", "paused"]);

export function createRestartJournal(storage, now = Date.now) {
  let hidden = false;
  const clear = () => {
    hidden = false;
    try {
      storage?.removeItem(KEY);
    } catch {
      // Recovery is unavailable when the browser blocks session storage.
    }
  };
  return {
    hide(record) {
      if (hidden || !record) return;
      try {
        storage?.setItem(KEY, JSON.stringify({ ...record, hiddenAt: now() }));
        hidden = true;
      } catch {
        clear();
      }
    },
    show() {
      if (hidden) clear();
    },
    clear,
    consume() {
      try {
        const record = JSON.parse(storage?.getItem(KEY) || "null");
        // Consume before routing, even when the account or playback cannot be
        // restored. A second crash must not start the same attempt again.
        storage?.removeItem(KEY);
        const age = now() - record?.hiddenAt;
        const valid = age >= 0 && age <= WINDOW_MS && record?.userId && record?.profileId &&
          record?.itemId && /^[\da-f]{64}$/.test(record?.copyKey) && STATES.has(record?.state);
        return valid ? record : null;
      } catch {
        return null;
      }
    }
  };
}

export function restartProfileAction(record, { userId, accountId, activeProfileId, profiles, pins }) {
  if (!record || !pins || !accountId || accountId !== record.accountId || userId !== record.userId ||
      String(activeProfileId) !== record.profileId ||
      !profiles.some((profile) => String(profile.id) === record.profileId)) return null;
  return pins[record.profileId] ? "pin" : "resume";
}

function matchesTitle(record, entry) {
  if (entry.contentId !== record.itemId) return false;
  if (record.itemType !== "series" && record.itemType !== "tv") return true;
  return Boolean((record.videoId && entry.videoId === record.videoId) ||
    (record.episode != null && Number(entry.season) === record.season && Number(entry.episode) === record.episode));
}

export function chooseRestartPosition(record, progress, watched) {
  if (!Array.isArray(progress) || !Array.isArray(watched)) return null;
  const latest = progress.filter((entry) => matchesTitle(record, entry))
    .sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt))[0];
  const baseline = Number(record.activityAt) || 0;
  if (watched.some((entry) => matchesTitle(record, entry) && Number(entry.watchedAt) >=
      Math.max(baseline, Number(latest?.updatedAt) || 0))) {
    return null;
  }
  return latest && Number(latest.updatedAt) >= baseline
    ? Math.max(0, Number(latest.positionMs) || 0)
    : Math.max(0, Number(record.positionMs) || 0);
}

export async function fingerprintRestartCopy(stream) {
  const identity = buildStreamResumeIdentity(stream);
  if (!identity || !globalThis.crypto?.subtle) return "";
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function findRestartCopy(streams, copyKey, fingerprint = fingerprintRestartCopy) {
  const keys = await Promise.all(streams.map(fingerprint));
  const index = keys.indexOf(copyKey);
  return index >= 0 && keys.lastIndexOf(copyKey) === index ? streams[index] : null;
}

let restartReported = false;
export function markPlaybackRestart() { restartReported = true; }
export function clearPlaybackRestartReport() { restartReported = false; }
export function playbackRestartLine() {
  return restartReported ? ["Playback page probably restarted by the system while in the background"] : [];
}
