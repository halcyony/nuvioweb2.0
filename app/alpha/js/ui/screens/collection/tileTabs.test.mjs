import assert from "node:assert/strict";
import test from "node:test";
import { mergeTileTabs } from "./tileTabs.js";

const tab = (type, title) => ({ key: `${type}:${title}`, label: title, source: { type, title } });
const merge = (tileTitle, tabs) =>
  mergeTileTabs(tabs, { typeOf: (source) => source.type, tileTitle, labels: { movie: "Films", series: "Series" } })
    .map((entry) => `${entry.label}: ${(entry.sources || [entry.source]).map((source) => source.title).join(" + ")}`);
const picks = [tab("movie", "My picks: Films"), tab("series", "My picks: Series")];

test("picks and the wider list become one tab for films and one for series", () => {
  assert.deepEqual(merge("Magic & Witches", [...picks, tab("series", "More series"), tab("movie", "More films")]), [
    "Films: My picks: Films + More films",
    "Series: My picks: Series + More series"
  ]);
  assert.deepEqual(merge("The 90s", [picks[0], tab("movie", "Best rated films"), tab("series", "Popular series")]), [
    "Films: My picks: Films + Best rated films",
    "Series: Popular series"
  ]);
  assert.deepEqual(merge("X-Men", [...picks, tab("movie", "X-Men films")])[0], "Films: My picks: Films + X-Men films");
});

test("a list that is something of its own keeps its tab", () => {
  assert.deepEqual(merge("Spider-Man", [...picks, tab("movie", "Tobey Maguire"), tab("movie", "Tom Holland")]), [
    "Films: My picks: Films",
    "Series: My picks: Series",
    "Tobey Maguire: Tobey Maguire",
    "Tom Holland: Tom Holland"
  ]);
  assert.deepEqual(merge("Korean Cinema", [picks[0], tab("movie", "Popular"), tab("movie", "Best rated")]), [
    "Films: My picks: Films + Popular",
    "Best rated: Best rated"
  ]);
});

test("tiles without picks stay as they were made", () => {
  const netflix = [tab("series", "Popular now"), tab("series", "New"), tab("movie", "Films")];
  assert.equal(mergeTileTabs(netflix, { typeOf: (source) => source.type, labels: {} }), netflix);
});
