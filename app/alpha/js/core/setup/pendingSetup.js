// A setup link that was opened on this phone and not used yet.
//
// It has to outlive the sign-in step and a reload, so it waits in local
// storage until it is applied or declined, and for a day at most. The address
// bar is cleared before anything else happens: the link carries add-on
// addresses, and an address bar is copied, synced and photographed.

import { decodeSetupData, findSetupData, SETUP_HASH_PREFIX } from "./setupLink.js";

const STORAGE_KEY = "pendingPhoneSetup";
export const PENDING_SETUP_MAX_AGE_MS = 24 * 60 * 60 * 1000;

// Kept beside storage for browsers that refuse to store (private windows).
let current = null; // { status: "ready" | "broken", code, data, savedAt }

function isExpired(entry, now) {
  const age = now - Number(entry?.savedAt);
  return !(age >= 0 && age < PENDING_SETUP_MAX_AGE_MS);
}

function store(entry) {
  current = entry;
  try {
    if (entry) globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(entry));
    else globalThis.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // The setup still works until this page is closed.
  }
}

function readStored() {
  try {
    return JSON.parse(globalThis.localStorage.getItem(STORAGE_KEY) || "null");
  } catch {
    return null;
  }
}

/** Checks link data and keeps it. Resolves to "ready" or "broken". */
export async function savePendingSetup(data, now = Date.now()) {
  try {
    await decodeSetupData(data);
    store({ status: "ready", code: "", data, savedAt: now });
  } catch (error) {
    // The unusable data itself is not worth keeping.
    store({ status: "broken", code: error?.code || "broken", data: "", savedAt: now });
  }
  return current.status;
}

// Runs once at start, before the first screen. A link in the address bar wins
// over one that was already waiting.
export async function capturePendingSetup({ location = globalThis.location, history = globalThis.history } = {}) {
  const hash = String(location?.hash || "");
  if (hash.startsWith(SETUP_HASH_PREFIX)) {
    history.replaceState(history.state, "", `${location.pathname}${location.search}`);
    await savePendingSetup(findSetupData(hash));
    return;
  }
  const stored = readStored();
  if (!stored) return;
  if (isExpired(stored, Date.now())) store(null);
  else if (stored.status === "broken") current = stored;
  else await savePendingSetup(stored.data, stored.savedAt);
}

// A link opened while the app is already running only changes the part after
// #, and the browser does not reload for that. Starting again is the simplest
// way to put the setup in front of whatever was on screen.
export function watchForSetupLinks(target = globalThis) {
  const onAddressChange = async (event) => {
    if (!String(target.location?.hash || "").startsWith(SETUP_HASH_PREFIX)) return;
    event.stopImmediatePropagation();
    await capturePendingSetup({ location: target.location, history: target.history });
    target.location.reload();
  };
  // popstate comes first and would make the router leave the page.
  target.addEventListener("popstate", onAddressChange);
  target.addEventListener("hashchange", onAddressChange);
}

/** "ready", "broken", or null when no link is waiting. */
export function getPendingSetupStatus() {
  if (current && isExpired(current, Date.now())) store(null);
  return current?.status || null;
}

export function getPendingSetupErrorCode() {
  return current?.code || "";
}

export async function readPendingSetup() {
  return getPendingSetupStatus() === "ready" ? decodeSetupData(current.data) : null;
}

export function clearPendingSetup() {
  store(null);
}
