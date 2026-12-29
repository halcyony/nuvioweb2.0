import assert from "node:assert/strict";
import test from "node:test";

globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const { Router } = await import("../../navigation/router.js");
const { HomeScreen } = await import("./homeScreen.js");

test("the banner rests while Home is covered and goes on when it is back", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const oldDocument = globalThis.document;
  globalThis.document = { ...oldDocument, hidden: false };
  t.after(() => (oldDocument === undefined ? delete globalThis.document : (globalThis.document = oldDocument)));
  let route = "home";
  t.mock.method(Router, "getCurrent", () => route);
  let turns = 0;
  const home = Object.assign(Object.create(HomeScreen), {
    heroCandidates: [{}, {}],
    container: { querySelector: () => null },
    rotateHero: () => (turns += 1)
  });
  home.startHeroRotation();
  t.mock.timers.tick(20_000);
  const onHome = turns;
  assert.ok(onHome > 0);
  route = "player";
  t.mock.timers.tick(600_000);
  assert.equal(turns, onHome);
  route = "home";
  t.mock.timers.tick(20_000);
  assert.ok(turns > onHome);
  home.stopHeroRotation();
});
