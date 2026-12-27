// Remembers on this device which copies of a film did not play, so they are not
// tried again. Kept as a fingerprint: links and names never leave this file.
import { LocalStore } from "../storage/localStore.js";

const STORE_KEY = "failedCopies";
const MAX_KEPT = 200;
const DAY = 86400000;
// A format this device lacks stays that way; a broken file may get repaired.
const DAYS = { format: 30, broken: 3 };

function fingerprint(stream = {}) {
  const raw = stream.raw || {};
  const hints = stream.behaviorHints || raw.behaviorHints || {};
  const name = hints.filename || raw.title || raw.description || stream.title || stream.description || stream.name || "";
  const text = `${name}|${hints.videoSize || ""}`.normalize("NFKC");
  if (text.length < 6) return "";
  let hash = 0xcbf29ce484222325n;
  for (const char of text) hash = BigInt.asUintN(64, (hash ^ BigInt(char.codePointAt(0))) * 0x100000001b3n);
  return hash.toString(36);
}

export function rememberFailedCopy(stream, kind = "broken", now = Date.now()) {
  const id = fingerprint(stream);
  if (!id) return;
  const kept = Object.entries(LocalStore.get(STORE_KEY, {}) || {}).filter(([key, until]) => key !== id && until > now);
  LocalStore.set(STORE_KEY, Object.fromEntries([...kept.slice(-(MAX_KEPT - 1)), [id, now + DAYS[kind] * DAY]]));
}

export function hasFailedBefore(stream, now = Date.now()) {
  return Number((LocalStore.get(STORE_KEY, {}) || {})[fingerprint(stream)] || 0) > now;
}

/** The copies without a known failure, or all of them when nothing else is left. */
export function withoutFailedCopies(streams = []) {
  const left = streams.filter((stream) => !hasFailedBefore(stream));
  return left.length ? left : streams;
}
