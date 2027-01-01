// Tile pages made of "My picks" lists and wider lists ("More films",
// "Popular series", "All films") used to show a tab for each, under names that
// differed from tile to tile. Now there is one for films and one for series:
// the picks first, the wider list after them in the same list. A list that is
// something of its own (a director, a trilogy, "New") keeps its tab.

const PICKS = /^my picks\b/i;
const WIDER = /^(?:more|popular|best rated|all|newest first)\b/i;

/**
 * @param {object[]} tabs With `source` and `label`.
 * @param {{ typeOf: (source: object) => string, tileTitle?: string, labels: { movie: string, series: string } }} options
 */
export function mergeTileTabs(tabs, { typeOf, tileTitle = "", labels }) {
  const names = (tab) => [tab.source?.title, tab.source?.catalogName, tab.label].map((name) => String(name || "").trim());
  const isPicks = (tab) => names(tab).some((name) => PICKS.test(name));
  if (!tabs.some(isPicks)) return tabs;
  const own = tileTitle.trim().toLowerCase();
  const isWider = (tab) => names(tab).some((name) => WIDER.test(name) || (own && name.toLowerCase().startsWith(`${own} `)));
  const used = new Set();
  const merged = [];
  for (const type of ["movie", "series"]) {
    const same = tabs.filter((tab) => typeOf(tab.source || {}) === type);
    const parts = [...same.filter(isPicks), ...same.filter((tab) => !isPicks(tab) && isWider(tab)).slice(0, 1)];
    if (!parts.length) continue;
    parts.forEach((tab) => used.add(tab));
    merged.push({ ...parts[0], key: parts.map((tab) => tab.key).join("+"), label: labels[type], sources: parts.map((tab) => tab.source), step: 0 });
  }
  return [...merged, ...tabs.filter((tab) => !used.has(tab))];
}
