import test from "node:test";
import assert from "node:assert/strict";

const kept = new Map();
globalThis.localStorage = { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value), removeItem: (key) => kept.delete(key) };
const { hasFailedBefore, rememberFailedCopy, withoutFailedCopies } = await import("./failedCopies.js");
const DAY = 86400000;
const copy = (filename) => ({ url: `https://private.example/secret/${filename}`, behaviorHints: { filename, videoSize: 5 } });

test("a failed copy is left out until its time is over, and nothing readable is stored", () => {
  const [a, b] = [copy("Film.2020.1080p.mkv"), copy("Film.2020.720p.mkv")];
  rememberFailedCopy(a);
  assert.deepEqual(withoutFailedCopies([a, b]), [b]);
  assert.deepEqual(withoutFailedCopies([a]), [a]);
  assert.equal(hasFailedBefore(a, Date.now() + 4 * DAY), false);
  assert.doesNotMatch([...kept.values()].join(), /Film|secret|private/);
});
