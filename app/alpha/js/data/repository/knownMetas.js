// What lists already said about a title: name, picture, description, year.
// A film's page shows this at once while the add-on is still looking up the
// rest. Memory only, and the oldest go first.

const MAX_KNOWN = 3000;
const known = new Map();

export function rememberMetas(items = []) {
  for (const item of items) {
    const id = String(item?.id || "").trim();
    if (!id || (!item.description && !item.background && !item.poster)) continue;
    // A list that says more about a title is not replaced by one that says less.
    const before = known.get(id);
    known.delete(id);
    known.set(id, before?.description && !item.description ? before : item);
  }
  while (known.size > MAX_KNOWN) known.delete(known.keys().next().value);
}

export function knownMeta(id) {
  return known.get(String(id || "").trim()) || null;
}
