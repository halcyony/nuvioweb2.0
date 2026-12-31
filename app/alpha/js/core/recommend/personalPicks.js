// Recommendations worked out on the device from what one profile watched.
// Two titles are alike when they share hand-made lists ("detectives", "medical")
// or when TMDB suggests one for the other. Liked titles that resemble each other
// form a group, and every group gets its share, so three detective shows do not
// push out the one pirate story.

const WEAK_LISTS = new Set(
  ("animefilm binge british europe feelgood finished g-animation g-comedy g-doc g-drama g-mini gems india japan kfilm " +
    "ambition nordic short shortrun thai underdog").split(" ")
);
// Lists named after a series of films; the other f- lists are kinds of story.
const STORY_LISTS = new Set(["f-hunger", "f-knives", "f-matrix", "f-monsters", "f-pirates", "f-wick"]);
const SAME_GROUP = 0.4;
const TMDB_BONUS = 0.35;
const MAX_FROM_FRANCHISE = 2;
// Saving a title says less than finishing one.
const SAVED_WEIGHT = 0.4;

export const titleKey = (type, id) => `${type === "movie" ? "movie" : "series"}:${id}`;

export function plainTitle(text) {
  return String(text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/&/g, "and").replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/^the /, "");
}

/** Unpacks assets/data/pick-lists.json. */
export function readPickLists({ lists = [], titles = [] } = {}) {
  const byKey = new Map();
  const sizes = new Map();
  titles.forEach(([kind, id, name, year, score, indexes]) => {
    const type = kind ? "series" : "movie";
    const tags = indexes.map((index) => lists[index]);
    byKey.set(titleKey(type, id), { key: titleKey(type, id), type, id, name, year, score, tags });
    tags.forEach((tag) => sizes.set(tag, (sizes.get(tag) || 0) + 1));
  });
  // A list everybody is in says little; a small one says a lot.
  const weights = new Map([...sizes].map(([tag, size]) => [tag, (WEAK_LISTS.has(tag) ? 0.2 : 1) / size ** 0.35]));
  return { byKey, weights };
}

function likeness(a, b, weights) {
  if (!a.tags.length || !b.tags.length) return 0;
  const total = (tags) => tags.reduce((sum, tag) => sum + (weights.get(tag) || 0), 0);
  const shared = a.tags.filter((tag) => b.tags.includes(tag));
  return shared.length ? total(shared) / Math.sqrt(total(a.tags) * total(b.tags)) : 0;
}

function franchiseOf(title) {
  const list = title.tags.find((tag) => tag.startsWith("f-") && !STORY_LISTS.has(tag));
  return list || plainTitle(title.name.split(/[:：]/)[0]);
}

function groupSeeds(seeds, weights) {
  const groups = [];
  seeds.forEach((seed) => {
    const joined = groups.filter((group) => group.some((other) => likeness(seed.title, other.title, weights) >= SAME_GROUP));
    const merged = [seed, ...joined.flat()];
    joined.forEach((group) => groups.splice(groups.indexOf(group), 1));
    groups.push(merged);
  });
  return groups;
}

/**
 * seeds: [{ title, weight, suggested: [keys TMDB suggests] }], weight below 0 for disliked ones.
 * extra: titles known only from TMDB. seen: keys never to show.
 * Returns [{ title, group }] in the order to show.
 */
export function pickFor({ seeds, type, library, extra = [], seen = new Set(), limit = 20 }) {
  const { byKey, weights } = library;
  const pool = new Map([...extra, ...byKey.values()].filter((title) => title.type === type && !seen.has(title.key)).map((title) => [title.key, title]));
  const liked = seeds.filter((seed) => seed.weight > 0);
  const disliked = seeds.filter((seed) => seed.weight < 0);
  // Films from long before anything they liked are a gamble.
  const oldest = Math.min(...liked.map((seed) => seed.title.year || 2000));
  const age = (title) => (title.year ? Math.min(0.6, Math.max(0, oldest - 10 - title.year) * 0.012) : 0);
  const near = (seed, title) =>
    likeness(seed.title, title, weights) + (seed.suggested?.includes(title.key) ? TMDB_BONUS : 0);
  const lanes = groupSeeds(liked, weights).map((group) => {
    const ranked = [];
    pool.forEach((title) => {
      const fit = group.reduce((sum, seed) => sum + seed.weight * near(seed, title), 0);
      if (fit <= 0) return;
      const against = disliked.reduce((sum, seed) => sum - seed.weight * near(seed, title), 0);
      const total = group.reduce((sum, seed) => sum + seed.weight, 0);
      // Without a score it has too few votes to be sure about.
      const quality = title.score ? (title.score - 7.2) * 0.12 : -0.06;
      ranked.push({ title, score: fit / Math.sqrt(total) - against + quality - age(title) });
    });
    ranked.sort((a, b) => b.score - a.score);
    return { group, ranked, share: Math.sqrt(group.reduce((sum, seed) => sum + seed.weight, 0)), given: 0 };
  }).filter((lane) => lane.ranked.length);
  const picks = [];
  const used = new Set();
  const franchises = new Map();
  while (picks.length < limit && lanes.some((lane) => lane.ranked.length)) {
    const lane = lanes.filter((entry) => entry.ranked.length)
      .reduce((best, entry) => ((entry.given + 1) / entry.share < (best.given + 1) / best.share ? entry : best));
    const { title, score } = lane.ranked.shift();
    const franchise = franchiseOf(title);
    if (score <= 0.05) {
      lane.ranked.length = 0;
      continue;
    }
    if (used.has(title.key) || (franchises.get(franchise) || 0) >= MAX_FROM_FRANCHISE) continue;
    used.add(title.key);
    franchises.set(franchise, (franchises.get(franchise) || 0) + 1);
    lane.given += 1;
    picks.push({ title, group: lane.group.map((seed) => seed.title.name) });
  }
  return picks;
}

/** The lists a title would be in, judged by the titles TMDB finds alike. */
export function inferTags(alike, { byKey }) {
  const known = alike.map((title) => byKey.get(title.key)).filter(Boolean);
  if (known.length < 3) return [];
  const counts = new Map();
  known.forEach((title) => title.tags.forEach((tag) => counts.set(tag, (counts.get(tag) || 0) + 1)));
  return [...counts].filter(([tag, count]) => count >= Math.max(2, known.length * 0.3) && !tag.startsWith("f-")).map(([tag]) => tag);
}

/**
 * What the history says: finished counts fully, a few episodes a little. Leaving
 * a title early never counts against it. Saved titles count a little and are
 * not suggested again.
 * Newest first.
 */
export function seedsFromHistory({ watched = [], progress = [], saved = [] }, now = Date.now()) {
  const titles = new Map();
  const entryFor = (item) => {
    const type = item.contentType === "movie" ? "movie" : "series";
    const key = `${type}:${item.contentId}`;
    if (!titles.has(key)) titles.set(key, { id: item.contentId, type, name: "", at: 0, done: new Set() });
    return titles.get(key);
  };
  const episode = (item) => `${item.season ?? ""}:${item.episode ?? ""}`;
  watched.forEach((item) => {
    const entry = entryFor(item);
    entry.name ||= item.title || "";
    entry.at = Math.max(entry.at, Number(item.watchedAt) || 0);
    entry.done.add(episode(item));
    // A whole series marked as watched has no episode number.
    if (entry.type === "series" && item.episode == null) entry.whole = true;
  });
  progress.forEach((item) => {
    const entry = entryFor(item);
    const share = item.durationMs > 0 ? item.positionMs / item.durationMs : 0;
    entry.name ||= item.title || item.name || "";
    entry.at = Math.max(entry.at, Number(item.updatedAt) || 0);
    if (share >= 0.85) entry.done.add(episode(item));
  });
  const entries = [...titles.values()].map((entry) => {
    const age = Math.max(0, now - entry.at) / 86400000;
    let weight = 0;
    if (entry.type === "movie") weight = entry.done.size ? 1 : 0;
    else if (entry.whole) weight = 1;
    else weight = Math.min(1, entry.done.size * 0.2);
    return { id: entry.id, type: entry.type, name: entry.name, at: entry.at, weight: weight / (1 + age / 730) };
  });
  entries.sort((a, b) => b.at - a.at);
  const seenNames = new Set(entries.map((entry) => `${entry.type}:${plainTitle(entry.name)}`));
  saved.forEach((item) => {
    const type = item.contentType === "movie" ? "movie" : "series";
    seenNames.add(`${type}:${plainTitle(item.title)}`);
    if (!titles.has(`${type}:${item.contentId}`)) {
      const age = Math.max(0, now - (Number(item.updatedAt) || now)) / 86400000;
      entries.push({ id: item.contentId, type, name: item.title, at: 0, weight: SAVED_WEIGHT / (1 + age / 365), saved: true });
    }
  });
  seenNames.delete("movie:");
  seenNames.delete("series:");
  return { entries, seenNames };
}
