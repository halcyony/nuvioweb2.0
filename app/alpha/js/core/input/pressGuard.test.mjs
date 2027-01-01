import test from "node:test";
import assert from "node:assert/strict";
import { installPressGuard, isPressing } from "./pressGuard.js";

test("a list waits with drawing again from touching until the click has arrived", () => {
  const page = new EventTarget();
  installPressGuard(page);
  assert.equal(isPressing(), false);
  page.dispatchEvent(new Event("pointerdown"));
  assert.equal(isPressing(), true);
  page.dispatchEvent(new Event("pointerup"));
  assert.equal(isPressing(), true);
  assert.equal(isPressing(Date.now() + 100), false);
  page.dispatchEvent(new Event("pointerdown"));
  page.dispatchEvent(new Event("pointercancel"));
  assert.equal(isPressing(Date.now() + 100), false);
});
