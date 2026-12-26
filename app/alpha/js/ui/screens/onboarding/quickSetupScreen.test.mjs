import assert from "node:assert/strict";
import test from "node:test";

globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const { QuickSetupScreen } = await import("./quickSetupScreen.js");
const { ScreenUtils } = await import("../../navigation/screen.js");
const { Router } = await import("../../navigation/router.js");

test("the arrows move between the answers", (t) => {
  const moved = [];
  t.mock.method(ScreenUtils, "moveFocusDirectional", (container, direction) => moved.push(direction));
  for (const keyCode of [37, 38, 39, 40]) {
    QuickSetupScreen.onKeyDown.call({ container: {} }, { keyCode, preventDefault() {} });
  }
  assert.deepEqual(moved, ["left", "up", "right", "down"]);
});

test("finishing goes back to the Settings page it was opened from", async (t) => {
  const back = t.mock.method(Router, "back", async () => {});
  const navigate = t.mock.method(Router, "navigate", async () => {});
  await QuickSetupScreen.finish.call({});
  assert.equal(back.mock.callCount(), 1);
  assert.equal(navigate.mock.callCount(), 0);
});
