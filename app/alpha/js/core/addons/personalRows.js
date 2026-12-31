// Rows an add-on makes from one person's own account: a watchlist, what they
// are watching, what they liked, what is recommended to them. With a shared
// setup they show the main profile's taste to somebody else.
const NAMES = [
  /\bwatch ?-?_?list\b/i,
  /\brecommend(?:ed|ations?)?\b/i,
  /\b(?:for|by) you\b/i,
  /\bbecause you\b/i,
  /\b(?:up ?-?next|next up|continue watching|currently watching|resume)\b/i,
  /\b(?:my|your) (?:list|lists|library|collection|ratings?|likes?|favou?rites?|history|shows|movies|films|series|calendar)\b/i,
  /\b(?:recently|already|last) watched\b/i,
  /\bwatch(?:ed)? history\b/i,
  /\bplan to watch\b/i,
  /^(?:watched|favou?rites|liked|library|rated)(?: (?:movies|films|series|shows|tv))?$/i
];
// Ids of the usual trackers: "trakt.upnext", "tmdb.favorites", "mdblist_watchlist".
const IDS = /(?:^|[^a-z])(?:watch_?list|up_?next|recommend(?:ed|ations?)|favou?rites?|history|collection|calendar|watching|planning|unwatched)(?:[^a-z]|$)/i;
const TRACKERS = /(?:^|[^a-z])(?:trakt|simkl|mdblist|anilist|mal|tmdb|letterboxd|kitsu)(?:[^a-z]|$)/i;

export function isPersonalRow({ id = "", name = "" } = {}) {
  const readable = String(name).replace(/[_.]+/g, " ");
  if (NAMES.some((pattern) => pattern.test(readable))) return true;
  const key = String(id);
  return /watch_?-?list/i.test(key) || (TRACKERS.test(key) && IDS.test(key));
}

export const withoutPersonalCatalogs = (addon) => {
  const catalogs = addon?.catalogs;
  if (!Array.isArray(catalogs)) return addon;
  const kept = catalogs.filter((catalog) => !isPersonalRow(catalog));
  return kept.length === catalogs.length ? addon : { ...addon, catalogs: kept };
};

const isPersonalSource = (source = {}) =>
  (source.provider || "addon") === "addon" && isPersonalRow({ id: source.catalogId, name: source.title || source.catalogName });

/** Takes personal lists out of tiles, and tiles that held nothing else. */
export function withoutPersonalTiles(collections = []) {
  return collections.map((collection) => {
    let changed = false;
    const folders = (collection.folders || []).flatMap((folder) => {
      const sources = folder.sources || [];
      const kept = sources.filter((source) => !isPersonalSource(source));
      if (kept.length === sources.length) return [folder];
      changed = true;
      return kept.length
        ? [{ ...folder, sources: kept, catalogSources: (folder.catalogSources || []).filter((source) => !isPersonalSource(source)) }]
        : [];
    });
    return changed ? { ...collection, folders } : collection;
  }).filter((collection, index) => collection.folders?.length || !collections[index].folders?.length);
}
