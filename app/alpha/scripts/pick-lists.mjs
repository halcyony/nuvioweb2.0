// Packs the My Picks lists into one small file for the recommendation test:
//   node scripts/pick-lists.mjs <folder with movie/ and series/> assets/data/pick-lists.json
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const [source, target] = process.argv.slice(2);
const titles = new Map();
const lists = [];
for (const type of ["movie", "series"]) {
  for (const file of (await readdir(path.join(source, type))).filter((name) => name.endsWith(".json")).sort()) {
    const list = file.replace(/-(?:films|series)\.json$/, "");
    // Decades and tonight's tiles say when a title came out, not what it is like.
    if (/^era-|^tonight/.test(list)) continue;
    if (!lists.includes(list)) lists.push(list);
    for (const item of JSON.parse(await readFile(path.join(source, type, file), "utf8")).metas) {
      const id = String(item.id).replace(/^tmdb:/, "");
      if (!/^\d+$/.test(id)) continue;
      const key = `${type}:${id}`;
      const [, year = "", score = ""] = /^(\d{4})?[^★]*(?:★\s*([\d.]+))?/.exec(item.releaseInfo || "") || [];
      const entry = titles.get(key) || [type === "movie" ? 0 : 1, Number(id), item.name, Number(year) || 0, Number(score) || 0, []];
      entry[5].push(lists.indexOf(list));
      titles.set(key, entry);
    }
  }
}
await writeFile(target, JSON.stringify({ lists, titles: [...titles.values()] }));
console.log(`${titles.size} titles in ${lists.length} lists`);
