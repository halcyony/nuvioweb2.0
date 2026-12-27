// Which add-ons did not load on Home, and whether it is worth telling anyone.
import { LocalStore } from "../../../core/storage/localStore.js";

const DISMISSED_KEY = "homeNoticeDismissedAddons";
const REACH_TIMEOUT_MS = 6000;

/**
 * An add-on made only for the apps answers, but forbids web pages to read the
 * answer. Asked without wanting to read it, it replies; one that is down does not.
 */
export async function answersOnlyApps(manifestUrl, { fetchImpl = globalThis.fetch, timeoutMs = REACH_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    await fetchImpl(manifestUrl, { mode: "no-cors", cache: "no-store", credentials: "omit", signal: controller.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function hostName(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

/** Closing the notice counts for these same add-ons until another one fails. */
export function isNoticeDismissed(names) {
  const closed = LocalStore.get(DISMISSED_KEY, []);
  return names.length > 0 && Array.isArray(closed) && names.every((name) => closed.includes(name));
}

export function dismissNotice(names) {
  LocalStore.set(DISMISSED_KEY, [...new Set(names)]);
}
