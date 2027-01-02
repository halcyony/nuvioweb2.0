// The "My picks" rows: gathers what this profile watched, asks TMDB what is
// alike, and keeps the finished rows for the day. The rows stay on this device; the
// hearts and thumbs follow the account (tasteSync.js).
import { LocalStore } from "../storage/localStore.js";
import { ProfileManager } from "../profile/profileManager.js";
import { AuthManager } from "../auth/authManager.js";
import { getEffectiveTmdbApiKey, getTmdbApiBaseUrl } from "../../data/local/tmdbSettingsStore.js";
import { SavedLibraryStore } from "../../data/local/savedLibraryStore.js";
import { watchedItemsRepository } from "../../data/repository/watchedItemsRepository.js";
import { watchProgressRepository } from "../../data/repository/watchProgressRepository.js";
import { changeTitles, tasteOf, titlesOf } from "./taste.js";
import { syncTaste } from "./tasteSync.js";
import { inferTags, pickFor, plainTitle, readPickLists, seedsFromHistory, titleKey } from "./personalPicks.js";

const STORE_KEY = "personalPicks";
const IDS_KEY = "personalPicksIds";
const VERSION = 3;
const ROW_LENGTH = 18;
const MAX_SEEDS = 40;
const MAX_SAVED_SEEDS = 15;
const ASKED_SEEDS = 14;
const ENOUGH = 2.5;
// What a title somebody rated counts for; a finished one is 1.
const RATINGS = { favourites: 3, loved: 1.5, notForMe: -1 };
const ratedIn = (taste) => Object.keys(RATINGS).flatMap((which) => (taste[which] || []).map((title) => ({ title, weight: RATINGS[which] })));
const DAY = 86400000;

const profileId = () => String(ProfileManager.getActiveProfileId() || "1");
const mine = (owner = profileId()) => LocalStore.get(STORE_KEY, {})?.[owner] || {};
const save = (patch, owner = profileId()) => {
  PersonalPicks.revision += 1;
  LocalStore.set(STORE_KEY, { ...LocalStore.get(STORE_KEY, {}), [owner]: { ...mine(owner), ...patch } });
};
/** Stores changed hearts and thumbs with the time of each change, and sends them. */
const saveLists = (lists, patch, owner) => {
  const before = titlesOf(mine(owner));
  const after = titlesOf({ ...lists, gone: {} });
  save({ ...patch, ...tasteOf(changeTitles(before, after, Date.now())) }, owner);
  void syncWithAccount(owner, { force: true });
};

const SYNC_PAUSE = 60000;
// Rows do not wait for a slow account; what comes later counts the next time.
const soon = (task) => Promise.race([task, new Promise((resolve) => setTimeout(resolve, 8000))]);
const syncs = new Map();

/** At most once a minute, except after a change on this device. */
async function syncWithAccount(owner, { force = false } = {}) {
  const session = AuthManager.getSessionGeneration();
  let state = syncs.get(owner);
  if (state?.session !== session) syncs.set(owner, (state = { session, at: 0, again: false, task: null }));
  if (state.task) {
    state.again ||= force;
    return state.task;
  }
  if (!force && Date.now() - state.at < SYNC_PAUSE) return false;
  state.task = (async () => {
    let done;
    do {
      state.again = false;
      done = await syncTaste(owner, {
        local: () => titlesOf(mine(owner)),
        keep: (titles) => save(tasteOf(titles), owner)
      });
    } while (state.again && session === AuthManager.getSessionGeneration());
    return done;
  })().finally(() => {
    state.at = Date.now();
    state.task = null;
  });
  return state.task;
}

const nameOf = (title) => title.typed || title.name;
const kind = (type) => (String(type) === "movie" ? "movie" : "series");
const isFamilyGenre = (name) => name === "Family" || name === "Kids";

const isSame = (title, type, id) =>
  title.type === kind(type) && (title.page === String(id) || `tmdb:${title.id}` === String(id) ||
    String((LocalStore.get(IDS_KEY, {}) || {})[`${title.type}:${id}`] || "") === String(title.id));

let libraryPromise = null;
let running = null;

function loadLibrary() {
  libraryPromise ||= fetch("./assets/data/pick-lists.json")
    .then((response) => (response.ok ? response.json() : Promise.reject(new Error("pick lists missing"))))
    .then(readPickLists);
  libraryPromise.catch(() => (libraryPromise = null));
  return libraryPromise;
}

async function askTmdb(key, path, params = {}) {
  if (!key) return null;
  const query = new URLSearchParams({ ...params, api_key: key });
  try {
    const response = await fetch(`${getTmdbApiBaseUrl()}/${path}?${query}`);
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

function tmdbForSession(session) {
  const key = getEffectiveTmdbApiKey();
  return (path, params) => session === AuthManager.getSessionGeneration() ? askTmdb(key, path, params) : null;
}

async function inTurns(items, task, width = 6) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index]);
    }
  }));
  return results;
}

const fromTmdb = (type, item) => ({
  key: titleKey(type, item.id),
  type,
  id: Number(item.id),
  name: item.title || item.name || "",
  year: Number(String(item.release_date || item.first_air_date || "").slice(0, 4)) || 0,
  score: Number(item.vote_average) || 0,
  votes: Number(item.vote_count) || 0,
  tags: []
});

function knownTmdbId({ id, type }, ids) {
  const raw = String(id || "");
  return /^tmdb:(?:movie:|tv:|series:)?(\d+)/.exec(raw)?.[1] || (/^\d+$/.test(raw) ? raw : ids[`${kind(type)}:${raw}`]);
}

/** History ids are IMDb ones, TMDB ones or those of an anime site. */
async function resolveTitle(entry, library, ids, ask) {
  const type = kind(entry.type);
  const raw = String(entry.id || "");
  let id = knownTmdbId(entry, ids);
  if (!id && /^tt\d+/.test(raw)) {
    const found = await ask(`find/${raw.split(":")[0]}`, { external_source: "imdb_id" });
    id = (type === "movie" ? found?.movie_results : found?.tv_results)?.[0]?.id;
    if (id) ids[`${type}:${raw}`] = id;
  }
  if (id) return library.byKey.get(titleKey(type, id)) || { key: titleKey(type, id), type, id: Number(id), name: entry.name || "", tags: [] };
  const name = plainTitle(entry.name);
  return name ? [...library.byKey.values()].find((title) => title.type === type && plainTitle(title.name) === name) || null : null;
}

/** Titles somebody typed: "One Piece, House (2004), Didi (2024)". */
async function findByName(text, library, ask) {
  const year = Number(/\((\d{4})\)\s*$/.exec(text)?.[1]) || 0;
  const name = plainTitle(text.replace(/\(\d{4}\)\s*$/, ""));
  if (!name) return [];
  const known = [...library.byKey.values()].filter((title) => plainTitle(title.name) === name && (!year || title.year === year));
  if (known.length) return known.slice(0, 2);
  const found = await ask("search/multi", { query: text.replace(/\(\d{4}\)\s*$/, "").trim() });
  const titles = (found?.results || []).filter((item) => /^(?:movie|tv)$/.test(item.media_type)).map((item) => fromTmdb(item.media_type === "movie" ? "movie" : "series", item))
    .filter((title) => !year || Math.abs(title.year - year) <= 1);
  const best = titles.find((title) => plainTitle(title.name).startsWith(name)) || titles.find((title) => title.votes >= 100);
  return best ? [library.byKey.get(best.key) || best] : [];
}

async function readHistory() {
  const [watched, progress] = await Promise.all([
    watchedItemsRepository.getAll(Infinity, { allowStale: true }).catch(() => []),
    watchProgressRepository.getAll().catch(() => [])
  ]);
  return { watched, progress, saved: SavedLibraryStore.listForProfile(profileId()) };
}

const signatureOf = ({ watched, progress, saved }, taste) => {
  const watchedTitles = new Set([...watched, ...progress].map((item) => item.contentId));
  return JSON.stringify([VERSION, Math.floor((Date.now() + 8 * 3600000) / DAY), watchedTitles.size, saved.length, ratedIn(taste).map(({ title, weight }) => `${title.key}=${weight}`)]);
};

async function cardFor(title, ask) {
  const path = `${title.type === "movie" ? "movie" : "tv"}/${title.id}`;
  const detail = await ask(path, { append_to_response: "external_ids" });
  if (!detail?.poster_path && !detail?.backdrop_path) return null;
  const image = (file, size) => (file ? `https://image.tmdb.org/t/p/${size}${file}` : "");
  return {
    id: detail.external_ids?.imdb_id || detail.imdb_id || `tmdb:${title.id}`,
    type: title.type,
    name: detail.title || detail.name || title.name,
    poster: image(detail.poster_path, "w500"),
    background: image(detail.backdrop_path, "w1280"),
    description: detail.overview || "",
    releaseInfo: String(detail.release_date || detail.first_air_date || "").slice(0, 4),
    imdbRating: detail.vote_average ? detail.vote_average.toFixed(1) : "",
    genres: (detail.genres || []).map((genre) => genre.name)
  };
}

async function build(history, taste, ask) {
  const signals = seedsFromHistory(history);
  // One or two titles say too little to choose rows by.
  const weight = signals.entries.reduce((sum, entry) => sum + Math.max(0, entry.weight), 0);
  const rated = ratedIn(taste);
  if (rated.reduce((sum, entry) => sum + Math.max(0, entry.weight), weight) < ENOUGH) return { rows: [] };
  const library = await loadLibrary();
  const ids = LocalStore.get(IDS_KEY, {}) || {};
  const known = (title) => library.byKey.get(title.key) || title;
  const { entries, seenNames } = signals;
  const scoredEntries = entries.filter((entry) => !entry.saved && entry.weight > 0);
  const savedEntries = entries.filter((entry) => entry.saved);
  // Starts and older entries still count as seen by ID or name below.
  const resolved = (await inTurns([...scoredEntries.slice(0, 150), ...savedEntries.slice(0, 50)], async (entry) => ({ ...entry, title: await resolveTitle(entry, library, ids, ask) }))).filter((entry) => entry.title);
  LocalStore.set(IDS_KEY, ids);
  const said = new Set(rated.map((entry) => entry.title.key));
  const seeds = [
    ...rated.map(({ title, weight: counts }) => ({ title: known(title), weight: counts, rated: true })),
    ...resolved.filter((entry) => !entry.saved && !said.has(entry.title.key)).slice(0, MAX_SEEDS),
    ...resolved.filter((entry) => entry.saved && !said.has(entry.title.key)).slice(0, MAX_SAVED_SEEDS)
  ];
  if (!seeds.some((seed) => seed.weight > 0)) return { rows: [] };
  const extra = new Map();
  const likedGenres = new Map();
  const asked = [...seeds].sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight)).slice(0, ASKED_SEEDS + rated.length);
  await inTurns([...new Set([...asked, ...seeds.filter((seed) => !seed.title.tags.length)])], async (seed) => {
    const { type, id } = seed.title;
    const path = `${type === "movie" ? "movie" : "tv"}/${id}`;
    let found;
    if (!seed.saved && seed.weight > 0) {
      // Get the seed's genres in the same request as its recommendations.
      const detail = await ask(path, { append_to_response: "recommendations" });
      likedGenres.set(seed.title.key, (detail?.genres || []).some(({ name }) => isFamilyGenre(name)));
      found = detail?.recommendations;
    } else {
      found = await ask(`${path}/recommendations`);
    }
    const alike = (found?.results || []).map((item) => fromTmdb(type, item));
    seed.suggested = alike.map((title) => title.key);
    alike.filter((title) => title.votes >= 300 && title.score >= 7 && !library.byKey.has(title.key)).forEach((title) => extra.set(title.key, title));
    if (!seed.title.tags.length) seed.title = { ...seed.title, tags: inferTags(alike, library) };
  });
  const familyOnly = [...likedGenres.values()].filter(Boolean).length > likedGenres.size / 2;
  const seen = new Set([...said, ...resolved.map((entry) => entry.title.key)]);
  const historyIds = new Set(entries.map(({ type, id }) => titleKey(type, id)));
  entries.forEach((entry) => {
    const id = knownTmdbId(entry, ids);
    if (id) seen.add(titleKey(entry.type, id));
  });
  [...library.byKey.values(), ...extra.values()].forEach((title) => {
    if (seenNames.has(`${title.type}:${plainTitle(title.name)}`)) seen.add(title.key);
  });
  const wanted = (type, some = seeds, skip = seen) => pickFor({ seeds: some, type, library, extra: [...extra.values()], seen: skip, limit: ROW_LENGTH }).map((pick) => pick.title);

  // One title a day has its own row, taken from what was liked most lately.
  const liked = seeds.filter((seed) => !seed.saved && seed.weight > 0 &&
    (seed.title.type === "movie" || seed.weight >= 0.6) && seed.title.name && seed.title.tags.length);
  const lately = liked.filter((seed) => !seed.rated).slice(0, 7);
  const turn = (lately.length ? lately : liked)[Math.floor((Date.now() + 8 * 3600000) / DAY) % (lately.length || liked.length || 1)];
  const because = turn ? wanted(turn.title.type, [turn, ...seeds.filter((seed) => seed.weight < 0)]).slice(0, 12) : [];
  const skip = new Set([...seen, ...because.map((title) => title.key)]);
  const rows = [
    ...(because.length >= 5 ? [{ id: "because", type: turn.title.type, about: turn.title.name, titles: because }] : []),
    { id: "series", type: "series", titles: wanted("series", seeds, skip) },
    { id: "movie", type: "movie", titles: wanted("movie", seeds, skip) }
  ];
  const cards = await inTurns(rows.flatMap((row) => row.titles), (title) => cardFor(title, ask));
  let at = 0;
  const visibleRows = rows.map(({ titles, ...row }) => {
    const items = cards.slice(at, (at += titles.length)).filter((card) => card &&
      !historyIds.has(titleKey(card.type, card.id)) && (!familyOnly || card.genres.some(isFamilyGenre)));
    return { ...row, items };
  }).filter((row) => row.items.length >= 3);
  return { rows: visibleRows, familyOnly };
}

export const PersonalPicks = {
  /** Goes up with every change, so a screen can tell that its rows are old. */
  revision: 0,

  // On until somebody switches it off.
  isOn: () => mine().on !== false,
  setOn: (on) => save({ on: Boolean(on) }),
  /** which is "favourites", "loved" or "notForMe". */
  names: (which) => (mine()[which] || []).map(nameOf).filter((name, index, all) => all.indexOf(name) === index),

  /** Returns the names nobody could place. */
  async setNames(which, text) {
    const owner = profileId();
    const session = AuthManager.getSessionGeneration();
    const ask = tmdbForSession(session);
    // A name with a comma of its own ("I, Robot") is taken out whole first.
    const before = mine(owner)[which] || [];
    let rest = `, ${String(text || "").replace(/\s*[;，；\n]+\s*/g, ", ")}, `;
    const whole = before.map(nameOf).filter((name) => {
      if (!name.includes(",") || !rest.includes(`, ${name}, `)) return false;
      rest = rest.replace(`, ${name}, `, ", ");
      return true;
    });
    const names = [...new Set([...whole, ...rest.split(",").map((name) => name.trim()).filter(Boolean)])].slice(0, 200);
    const library = await loadLibrary();
    const unknown = [];
    const found = await inTurns(names, async (typed) => {
      const kept = before.filter((title) => nameOf(title) === typed);
      const titles = kept.length ? kept : (await findByName(typed, library, ask)).map(({ key, type, id, name, tags }) => ({ key, type, id, name, tags: library.byKey.has(key) ? [] : tags, typed }));
      if (!titles.length) unknown.push(typed);
      return titles;
    });
    if (session !== AuthManager.getSessionGeneration()) return unknown;
    const keys = new Set(found.flat().map((title) => title.key));
    const others = Object.keys(RATINGS).filter((list) => list !== which);
    saveLists({
      ...Object.fromEntries(others.map((list) => [list, (mine(owner)[list] || []).filter((title) => !keys.has(title.key))])),
      [which]: found.flat()
    }, {}, owner);
    return unknown;
  },

  /** "favourites", "loved", "notForMe" or "" for one title. id is the one its page was opened with. */
  thumbFor: (type, id) => Object.keys(RATINGS).find((which) => (mine()[which] || []).some((title) => isSame(title, type, id))) || "",

  /** Sets a heart or thumb, or takes it away when it was already set. */
  async setThumb(which, { type, id, tmdbId, name }) {
    const owner = profileId();
    const session = AuthManager.getSessionGeneration();
    const next = PersonalPicks.thumbFor(type, id) === which ? "" : which;
    const without = (list) => (list || []).filter((title) => !isSame(title, type, id));
    let title;
    if (next) {
      const ask = tmdbForSession(session);
      const ids = LocalStore.get(IDS_KEY, {}) || {};
      const library = await loadLibrary().catch(() => ({ byKey: new Map() }));
      if (session !== AuthManager.getSessionGeneration()) return false;
      title = await resolveTitle({ type, id: tmdbId ? `tmdb:${tmdbId}` : id, name }, library, ids, ask);
      if (!title || session !== AuthManager.getSessionGeneration()) return false;
      LocalStore.set(IDS_KEY, { ...LocalStore.get(IDS_KEY, {}), ...ids });
    }
    const taste = mine(owner);
    const lists = Object.fromEntries(Object.keys(RATINGS).map((list) => [list, without(taste[list])]));
    if (title) {
      Object.keys(lists).forEach((list) => (lists[list] = lists[list].filter((other) => other.key !== title.key)));
      lists[next].push({ key: title.key, type: title.type, id: title.id, name: title.name || name, tags: [], page: String(id) });
    }
    // Rated is dealt with: it leaves the rows at once, the new ones follow.
    const rows = (taste.rows || []).map((row) => ({
      ...row,
      items: next ? row.items.filter((item) => !(kind(item.type) === kind(type) && (item.id === String(id) || (name && item.name === name)))) : row.items
    }));
    saveLists(lists, { rows }, owner);
    return true;
  },

  /** What was worked out last; may be a day old. */
  savedRows: () => {
    const taste = mine();
    return taste.on !== false && taste.signature?.startsWith(`[${VERSION},`) ? taste.rows || [] : [];
  },

  /** Works the rows out again when something changed. Resolves to true when they are new. */
  async refresh() {
    if (!PersonalPicks.isOn()) {
      // Settings lists the rated titles also without the rows.
      await syncWithAccount(profileId());
      return false;
    }
    const owner = profileId();
    const session = AuthManager.getSessionGeneration();
    if (running?.owner === owner && running.session === session) return running.task;
    const ask = tmdbForSession(session);
    const task = (async () => {
      const [history] = await Promise.all([readHistory(), soon(syncWithAccount(owner))]);
      const taste = mine(owner);
      if (owner !== profileId() || session !== AuthManager.getSessionGeneration()) return false;
      const signature = signatureOf(history, taste);
      if (taste.signature === signature) return false;
      const { rows, familyOnly } = await build(history, taste, ask);
      if (owner !== profileId() || session !== AuthManager.getSessionGeneration() ||
          signature !== signatureOf(history, mine(owner))) return false;
      // Keep current-version rows during an outage, unless the Family/Kids filter emptied them.
      if (!rows.length && !familyOnly && PersonalPicks.savedRows().length) return false;
      save({ rows, signature: rows.length || familyOnly ? signature : "" }, owner);
      return true;
    })().finally(() => {
      if (running?.task === task) running = null;
    });
    running = { owner, session, task };
    return task;
  }
};
