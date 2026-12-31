// How the titles behind a picture tile are ordered and narrowed.
export const LIST_ORDERS = ["suggested", "rating", "newest", "title"];

function yearOf(item = {}) {
  const found = /\d{4}/.exec(String(item.released || item.releaseDate || item.releaseInfo || ""));
  return found ? Number(found[0]) : 0;
}

function dateOf(item = {}) {
  // Add-on lists keep the full date, when there is one, in releaseInfo.
  const written = /^\d{4}-\d{2}-\d{2}/.exec(String(item.releaseInfo || ""))?.[0];
  const full = Date.parse(String(item.released || item.releaseDate || written || ""));
  return Number.isFinite(full) ? full : Date.UTC(yearOf(item), 0, 1);
}

// Some lists only carry the score inside the line under the poster ("2023 · ★ 7.2").
export function scoreOf(item = {}) {
  const own = Number(item.imdbRating ?? item.rating);
  if (own > 0) return own;
  const written = /★\s*(\d+(?:\.\d+)?)/.exec(String(item.releaseInfo || ""));
  return written ? Number(written[1]) : 0;
}

export function orderTitles(items = [], { order = "suggested", hideWatched = false, isWatched = () => false } = {}) {
  const kept = hideWatched ? items.filter((item) => !isWatched(item)) : [...items];
  const compare = {
    rating: (a, b) => scoreOf(b) - scoreOf(a),
    // A title with no year goes last, not first.
    newest: (a, b) => (yearOf(b) ? dateOf(b) : -Infinity) - (yearOf(a) ? dateOf(a) : -Infinity) || 0,
    title: (a, b) => String(a.name || "").localeCompare(String(b.name || ""), undefined, { numeric: true, sensitivity: "base" })
  }[order];
  return compare ? kept.sort(compare) : kept;
}
