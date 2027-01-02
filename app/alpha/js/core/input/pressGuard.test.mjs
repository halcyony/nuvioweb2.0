import test from "node:test";
import assert from "node:assert/strict";
import { drawAfterPress, installPressGuard, isPressing } from "./pressGuard.js";

test("a list waits with drawing again from touching until the click has arrived", async () => {
  const page = new EventTarget();
  installPressGuard(page);
  const send = (type) => page.dispatchEvent(new Event(type));
  assert.equal(isPressing(), false);
  send("pointerdown");
  assert.equal(isPressing(), true);
  // A long press is no tap, and its menu must be drawn.
  assert.equal(isPressing(Date.now() + 650), false);
  send("pointerup");
  assert.equal(isPressing(Date.now() + 200), true);
  assert.equal(isPressing(Date.now() + 400), false);
  let drawn = 0;
  drawAfterPress(() => (drawn += 1));
  assert.equal(drawn, 0);
  send("click");
  assert.equal(isPressing(), false);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(drawn, 1);
  send("pointerdown");
  send("pointercancel");
  assert.equal(isPressing(), false);
});
