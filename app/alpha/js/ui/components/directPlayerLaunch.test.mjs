import test from "node:test";
import assert from "node:assert/strict";
import { showDialogUnlessPageLeft } from "./directPlayerLaunch.js";

function setup({ current = true } = {}) {
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const seen = { shown: 0, closed: 0, fire: null };
  showDialogUnlessPageLeft({
    doc,
    isCurrent: () => current,
    showDialog: () => {
      seen.shown += 1;
      return { destroy: () => (seen.closed += 1) };
    },
    setTimer: (fn) => {
      seen.fire = fn;
      return 1;
    },
    clearTimer: () => (seen.fire = () => {})
  });
  const hide = () => {
    doc.hidden = true;
    doc.dispatchEvent(new Event("visibilitychange"));
  };
  return { seen, hide };
}

test("the player opened: no list of players", () => {
  const { seen, hide } = setup();
  hide();
  seen.fire();
  assert.equal(seen.shown, 0);
});

test("nothing opened: the list appears, and closes if the player opens after all", () => {
  const { seen, hide } = setup();
  seen.fire();
  assert.equal(seen.shown, 1);
  hide();
  assert.equal(seen.closed, 1);
});

test("the viewer moved to another title: no list", () => {
  const { seen } = setup({ current: false });
  seen.fire();
  assert.equal(seen.shown, 0);
});
