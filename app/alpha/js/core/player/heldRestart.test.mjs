import test from "node:test";
import assert from "node:assert/strict";
import { PlayerController } from "./playerController.js";

test("a pause or play pressed while a new start is under way counts for that start", () => {
  const nothing = () => {};
  const controller = {
    video: { pause: nothing, play: async () => {} },
    remuxAudio: { held: false },
    setPlaybackRecoveryPaused: nothing, stopProgressSaveTimer: nothing, startProgressSaveTimer: nothing,
    flushCurrentProgress: nothing, releaseExternalPlaybackOwnership: nothing, attemptBrowserVideoPlay: nothing
  };
  PlayerController.pause.call(controller);
  assert.equal(controller.remuxAudio.held, true);
  try { PlayerController.resume.call(controller); } catch { /* The rest of playing needs a page. */ }
  assert.equal(controller.remuxAudio.held, false);
  controller.remuxAudio = { held: null };
  PlayerController.pause.call(controller);
  assert.equal(controller.remuxAudio.held, null);
});
