import { I18n } from "../../i18n/index.js";

// The order Home starts with when nobody has arranged it: what suits the viewer,
// right below Continue Watching, then what is new, then ways to browse. Rows are known by name, because the
// same row has another key in every account.
const SUGGESTED = [
  /^because you watched\b/,
  /^ai recommend/,
  /^new (?:&|and) hot$/,
  /^(?:made for you|favourite themes)$/,
  /^moods$/,
  /^genres$/,
  /^anime$/,
  /^asia (?:&|and) world$/,
  /^streaming services$/,
  /^franchises$/,
  /^directors$/,
  /^decades$/
];

/** The place of a row in the suggested order, or Infinity for any other row. */
export function suggestedRank(name) {
  const text = String(name || "").trim().toLowerCase();
  const index = SUGGESTED.findIndex((pattern) => pattern.test(text));
  return index < 0 ? Infinity : index;
}

/**
 * What a row of tiles is called on screen. This one is a fixed set, and nothing
 * in it follows what somebody watched, so it does not say so.
 */
export function collectionRowTitle({ id, title } = {}) {
  return id === "my-foryou" && title === "Made for You"
    ? I18n.t("row_favourite_themes", {}, { fallback: "Favourite Themes" })
    : title;
}

/** Rows of recommendations: their name says who they are for, not what is in them. */
export function isRecommendationRow(name) {
  return /^(?:because you watched\b|ai recommend)/i.test(String(name || "").trim());
}

/** Suggested rows first; every other row keeps its place after them. */
export function sortBySuggestedOrder(rows, nameOf = (row) => row.name) {
  return rows
    .map((row, index) => ({ row, index, rank: suggestedRank(nameOf(row)) }))
    .sort((a, b) => (a.rank === b.rank ? 0 : a.rank - b.rank) || a.index - b.index)
    .map((entry) => entry.row);
}

/**
 * Adds rows that are not in the saved order yet. While the saved order still
 * follows the suggested one, a new row goes to its suggested place; once
 * somebody has arranged Home, new rows only ever join at the end.
 */
export function addMissingRows(savedKeys, missingKeys, nameByKey = new Map()) {
  const rankOf = (key) => suggestedRank(nameByKey.get(key));
  const ranks = savedKeys.map(rankOf).filter(Number.isFinite);
  const arranged = ranks.some((rank, index) => index > 0 && rank < ranks[index - 1]);
  const next = [...savedKeys];
  const incoming = arranged ? missingKeys : sortBySuggestedOrder(missingKeys, (key) => nameByKey.get(key));
  incoming.forEach((key) => {
    const rank = rankOf(key);
    if (arranged || !Number.isFinite(rank)) {
      next.push(key);
      return;
    }
    let after = -1;
    next.forEach((other, index) => {
      if (rankOf(other) <= rank) after = index;
    });
    next.splice(after + 1, 0, key);
  });
  return next;
}
