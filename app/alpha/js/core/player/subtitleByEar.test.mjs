import assert from "node:assert/strict";
import test from "node:test";
import { noteSubtitleLine } from "./subtitleByEar.js";

test("a line read after it was heard is shown earlier, and the other way round", () => {
  const late = noteSubtitleLine(noteSubtitleLine({}, "heard", 100).pending, "saw", 104.96);
  assert.deepEqual(late, { pending: {}, shiftMs: -5000 });
  const early = noteSubtitleLine(noteSubtitleLine({}, "saw", 10).pending, "heard", 11.2);
  assert.equal(early.shiftMs, 1200);
});

test("the same button again only replaces its own time", () => {
  const again = noteSubtitleLine({ heard: 10 }, "heard", 20);
  assert.deepEqual(again, { pending: { heard: 20 }, shiftMs: null });
});

test("presses more than a minute apart are two different lines", () => {
  assert.deepEqual(noteSubtitleLine({ heard: 10 }, "saw", 90), { pending: { saw: 90 }, shiftMs: null });
});
