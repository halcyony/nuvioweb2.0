import { LocalStore } from "../storage/localStore.js";

// Hearts and thumbs as one list of titles, each with the moment it was last
// changed. Two devices are put together title by title: the later change wins,
// also when that change was taking the heart away.
export const RATED = ["favourites", "loved", "notForMe"];
const MAX_TITLES = 600;
const KEY = /^(movie|series):\d{1,10}$/;

const text = (value, length = 200) => (typeof value === "string" ? value.slice(0, length) : "");

/** Reads what a device or the account holds; anything odd is left out. */
export function cleanTitles(list) {
  const byKey = new Map();
  for (const entry of Array.isArray(list) ? list : []) {
    if (!entry || !KEY.test(entry.key) || !Number.isFinite(entry.at) || !["", ...RATED].includes(entry.which)) continue;
    const other = byKey.get(entry.key);
    if (other && !isLater(entry, other)) continue;
    const clean = { key: entry.key, which: entry.which, at: entry.at };
    if (entry.which) {
      clean.name = text(entry.name);
      if (entry.typed) clean.typed = text(entry.typed);
      if (entry.page) clean.page = text(entry.page, 80);
    }
    byKey.set(entry.key, clean);
  }
  return [...byKey.values()]
    .sort((a, b) => b.at - a.at || (a.key < b.key ? -1 : 1))
    .slice(0, MAX_TITLES)
    .sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : 1));
}

// The same moment on both sides is settled the same way everywhere.
function isLater(a, b) {
  if (a.at !== b.at) return a.at > b.at;
  const rank = ({ which }) => RATED.length - (which ? RATED.indexOf(which) : RATED.length);
  if (rank(a) !== rank(b)) return rank(a) > rank(b);
  return JSON.stringify([a.name, a.typed, a.page]) > JSON.stringify([b.name, b.typed, b.page]);
}

export const mergeTitles = (...lists) => cleanTitles(lists.flat());

export const sameTitles = (a, b) => {
  const flat = (list) => JSON.stringify(cleanTitles(list).map(({ key, which, at, name, typed, page }) => [key, which, at, name, typed, page]));
  return flat(a) === flat(b);
};

/** What this device keeps for one profile, as such a list. Titles from before
 *  there were times count as older than any change since, in their own order. */
export function titlesOf(taste = {}) {
  let order = 0;
  return cleanTitles([
    ...RATED.flatMap((which) => (taste[which] || []).map((title) => ({ ...title, which, at: Number(title.at) || (order += 1) }))),
    ...Object.entries(taste.gone || {}).map(([key, at]) => ({ key, which: "", at: Number(at) }))
  ]);
}

/** The other way round. */
export function tasteOf(titles) {
  const taste = { favourites: [], loved: [], notForMe: [], gone: {} };
  for (const { which, ...title } of titles) {
    if (!which) taste.gone[title.key] = title.at;
    else {
      const [type, id] = title.key.split(":");
      taste[which].push({ ...title, type, id: Number(id), tags: [] });
    }
  }
  return taste;
}

/** Stamps what differs between two states of this device with the time. */
export function changeTitles(before, after, now) {
  const old = new Map(before.map((title) => [title.key, title]));
  const kept = new Set(after.map(({ key }) => key));
  // Never earlier than what it replaces, also on a device whose clock is behind.
  const at = (key, order = 0) => Math.max(now + order, (old.get(key)?.at || 0) + 1);
  const bare = ({ at: _at, ...title }) => JSON.stringify([title.which, title.name, title.typed, title.page]);
  return cleanTitles([
    ...after.map((title, order) => (old.has(title.key) && bare(old.get(title.key)) === bare(title) ? old.get(title.key) : { ...title, at: at(title.key, order) })),
    ...before.filter(({ key, which }) => !kept.has(key) && which).map(({ key }) => ({ key, which: "", at: at(key) })),
    ...before.filter(({ key, which }) => !kept.has(key) && !which)
  ]);
}

/** A new profile can get the number of a deleted one, never its hearts. */
export function keepTasteOnly(profileIds) {
  const known = new Set(profileIds.map(String));
  const all = LocalStore.get("personalPicks", {}) || {};
  const kept = Object.entries(all).filter(([id]) => known.has(id));
  if (kept.length !== Object.keys(all).length) LocalStore.set("personalPicks", Object.fromEntries(kept));
}
