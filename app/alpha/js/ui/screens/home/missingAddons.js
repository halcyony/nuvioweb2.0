// Which add-ons did not load on Home, and whether it is worth telling anyone.
import { LocalStore } from "../../../core/storage/localStore.js";

const DISMISSED_KEY = "homeNoticeDismissedAddons";
const QUIET_KEY = "homeQuietAddons";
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
  LocalStore.set(DISMISSED_KEY, [...new Set([...LocalStore.get(DISMISSED_KEY, []), ...names])]);
}

/** Once an add-on answers again, a later failure is news again. */
export function forgetDismissed(names) {
  const closed = LocalStore.get(DISMISSED_KEY, []);
  const left = closed.filter((name) => !names.includes(name));
  if (left.length !== closed.length) LocalStore.set(DISMISSED_KEY, left);
}

/** Remembers which add-ons bring only subtitles, for the day one does not load. */
export function rememberQuietAddons(addons) {
  const quiet = new Set(LocalStore.get(QUIET_KEY, []));
  const before = quiet.size;
  addons.forEach((addon) => {
    const resources = (addon.resources || []).map((resource) => String(resource?.name || resource || "").toLowerCase());
    if (resources.length && resources.every((name) => name === "subtitles") && !addon.catalogs?.length) quiet.add(hostName(addon.baseUrl));
    else quiet.delete(hostName(addon.baseUrl));
  });
  if (quiet.size !== before) LocalStore.set(QUIET_KEY, [...quiet]);
}

/** Home has no rows from a subtitle add-on: a missing one gets a line, not a box. */
export function isQuietAddon(url) {
  const host = hostName(url);
  return /(?:^|[.-])opensubtitles/i.test(host) || LocalStore.get(QUIET_KEY, []).includes(host);
}

/** Lets a finger push `selector` out of the way sideways. Returns the undo. */
export function bindSwipeAway(container, selector, onAway) {
  let held = null;
  const down = (event) => {
    const node = event.target?.closest?.(selector);
    if (node && !event.target.closest("button")) held = { node, id: event.pointerId, x: event.clientX };
  };
  const move = (event) => {
    if (!held || event.pointerId !== held.id) return;
    const shift = event.clientX - held.x;
    held.node.style.transform = `translateX(${shift}px)`;
    held.node.style.opacity = String(Math.max(0.2, 1 - Math.abs(shift) / 220));
  };
  const up = (event) => {
    if (!held || event.pointerId !== held.id) return;
    const { node, x } = held;
    held = null;
    if (event.type === "pointerup" && Math.abs(event.clientX - x) > 70) onAway();
    else node.removeAttribute("style");
  };
  const listeners = { pointerdown: down, pointermove: move, pointerup: up, pointercancel: up };
  Object.entries(listeners).forEach(([type, listener]) => container.addEventListener(type, listener));
  return () => Object.entries(listeners).forEach(([type, listener]) => container.removeEventListener(type, listener));
}
