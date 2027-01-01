import assert from "node:assert/strict";
import test from "node:test";
import { createSleepTimer } from "./sleepTimer.js";

function setup() {
  const seen = { notices: [], ended: 0, here: true, at: 0 };
  const timer = createSleepTimer({ now: () => seen.at, every: () => 1, stop: () => {} });
  const hooks = {
    onEnd: () => { seen.ended += 1; return seen.busy ? false : undefined; },
    onNotice: (seconds) => seen.notices.push(seconds),
    stillWatchingHere: () => seen.here
  };
  return { seen, timer, hooks };
}

test("each press takes the next time, and films have no end of episode", () => {
  const { timer, hooks } = setup();
  const film = Array.from({ length: 7 }, () => timer.next(hooks));
  assert.deepEqual(film, [15, 30, 45, 60, 90, "off", 15]);
  timer.clear();
  const series = Array.from({ length: 7 }, () => timer.next({ ...hooks, episodes: true }));
  assert.deepEqual(series, [15, 30, 45, 60, 90, "episode", "off"]);
});

test("it warns in the last 30 seconds and ends once", () => {
  const { seen, timer, hooks } = setup();
  timer.next(hooks);
  assert.equal(timer.minutesLeft, 15);
  seen.at = 14 * 60000;
  timer.tick();
  assert.equal(seen.notices.at(-1), null);
  seen.at = 15 * 60000 - 20000;
  timer.tick();
  assert.equal(seen.notices.at(-1), 20);
  seen.at = 15 * 60000;
  timer.tick();
  timer.tick();
  assert.equal(seen.ended, 1);
  assert.equal(timer.choice, "off");
});

test("a sign of life adds 15 minutes", () => {
  const { seen, timer, hooks } = setup();
  timer.next(hooks);
  seen.at = 15 * 60000 - 5000;
  timer.extend();
  seen.at += 6000;
  timer.tick();
  assert.equal(seen.ended, 0);
  assert.equal(timer.minutesLeft, 15);
});

test("leaving the player ends it without pausing anything", () => {
  const { seen, timer, hooks } = setup();
  timer.next(hooks);
  seen.here = false;
  timer.tick();
  assert.equal(timer.choice, "off");
  assert.equal(seen.ended, 0);
});

test("between two episodes it waits, then ends", () => {
  const { seen, timer, hooks } = setup();
  timer.next(hooks);
  seen.busy = true;
  seen.at = 16 * 60000;
  timer.tick();
  assert.equal(timer.choice, 15);
  seen.busy = false;
  timer.tick();
  assert.equal(timer.choice, "off");
});

test("a long handoff keeps an expired timer until the player can pause", () => {
  const { seen, timer, hooks } = setup();
  timer.next(hooks);
  seen.busy = true;
  seen.at = 20 * 60000;
  timer.tick();
  assert.equal(timer.choice, 15);
  seen.busy = false;
  timer.tick();
  assert.equal(timer.choice, "off");
});
