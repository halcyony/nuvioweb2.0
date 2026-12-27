// Usenet indexers and most source add-ons look a film up by its IMDb id. Rows
// built from TMDB lists carry "tmdb:671" instead, which finds nothing there.

const TMDB_REQUEST_ID = /^(?:tmdb:)?(\d+)((?::\d+){0,2})$/i;
const IMDB_ID = /^tt\d+$/i;
const LOOKUP_TIMEOUT_MS = 6000;
const known = new Map();

export function parseTmdbRequestId(videoId) {
  const match = TMDB_REQUEST_ID.exec(String(videoId || "").trim());
  return match ? { tmdbId: match[1], suffix: match[2] || "" } : null;
}

/**
 * The same film or episode under its IMDb id, or "" when the id is not a TMDB
 * one or nobody knows the IMDb id. `lookups` are tried in turn and may fail.
 */
export async function imdbRequestIdFor(type, videoId, { imdbId = "", lookups = [], timeoutMs = LOOKUP_TIMEOUT_MS } = {}) {
  const parsed = parseTmdbRequestId(videoId);
  if (!parsed) return "";
  const key = `${type}:${parsed.tmdbId}`;
  let found = IMDB_ID.test(String(imdbId || "").trim()) ? String(imdbId).trim() : known.get(key) || "";
  for (const lookup of found ? [] : lookups) {
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(resolve, timeoutMs, "");
    });
    const answer = await Promise.race([Promise.resolve().then(() => lookup(parsed.tmdbId)).catch(() => ""), timeout]);
    clearTimeout(timer);
    if (IMDB_ID.test(String(answer || "").trim())) {
      found = String(answer).trim();
      break;
    }
  }
  if (!found) return "";
  known.set(key, found);
  return `${found}${parsed.suffix}`;
}
