import assert from "node:assert/strict";
import test from "node:test";
import { applyRemoteFocus, handleRemoteKey, orderRemoteControls } from "./playerRemoteNav.js";

globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };

const LEFT = 37, UP = 38, RIGHT = 39, DOWN = 40, OK = 13;

function node(dataset = {}) {
  const classes = new Set();
  return {
    dataset,
    classList: {
      toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)),
      contains: (name) => classes.has(name)
    },
    closest: () => null,
    focus() {},
    blur() {}
  };
}

// A player as the remote sees it: the rows of controls and what they call.
function player({ controlsVisible = true, dialog = false } = {}) {
  const calls = [];
  const buttons = ["playPause", "subtitleDialog", "audioTrack", "source", "more"].map((action) =>
    node({ action })
  );
  const single = {
    "[data-player-desktop-back]": node(),
    ".player-progress-shell": node()
  };
  const screen = {
    calls,
    controlsVisible,
    container: {
      querySelector: (selector) => single[selector] || null,
      querySelectorAll: (selector) =>
        selector.includes("player-control-buttons") ? buttons : [node({ playerDesktopAction: "fullscreen" })]
    },
    isDialogOpen: () => dialog,
    setControlsVisible(visible) {
      this.controlsVisible = visible;
      calls.push(`controls ${visible}`);
    },
    togglePause: () => calls.push("togglePause"),
    renderControlButtons() {},
    resetControlsAutoHide: () => calls.push("stay"),
    beginSeekPreview: (direction) => calls.push(`seek ${direction}`),
    commitSeekPreview: () => calls.push("commit"),
    performControlAction: (action) => calls.push(`do ${action}`),
    navigateDesktopPlayerBack: () => calls.push("leave"),
    onPointerActivate: () => calls.push("tool")
  };
  const press = (keyCode, repeat = false) => {
    let prevented = false;
    const handled = handleRemoteKey(screen, { keyCode, repeat, preventDefault: () => (prevented = true) });
    return { handled, prevented };
  };
  return { screen, press };
}

test("the arrows walk Play, the seek bar, Back and the buttons in one order", () => {
  const { screen, press } = player();
  applyRemoteFocus(screen);
  const at = () => screen.remoteFocusKey;
  assert.equal(at(), "control:playPause");
  press(UP);
  assert.equal(at(), "progress");
  press(UP);
  assert.equal(at(), "back");
  press(DOWN);
  press(DOWN);
  const seen = [at()];
  for (let step = 0; step < 7; step += 1) {
    press(RIGHT);
    if (at() !== seen.at(-1)) seen.push(at());
  }
  assert.deepEqual(seen, [
    "control:playPause", "control:subtitleDialog", "control:audioTrack", "control:source",
    "control:more", "tool:fullscreen"
  ]);
  // Up and back down returns to the button that was left.
  press(UP);
  press(DOWN);
  assert.equal(at(), "tool:fullscreen");
  assert.ok(screen.calls.includes("stay"), "the controls stay up while moving");
});

test("OK presses the focused control; on the seek bar Left and Right skip", () => {
  const { screen, press } = player();
  press(RIGHT);
  press(OK);
  assert.ok(screen.calls.includes("do subtitleDialog"));
  press(UP);
  press(RIGHT);
  press(LEFT);
  assert.deepEqual(screen.calls.filter((call) => call.startsWith("seek")), ["seek 1", "seek -1"]);
  press(UP);
  press(OK);
  assert.ok(screen.calls.includes("leave"));
});

test("with the controls away, Left and Right skip and OK pauses with Play focused", () => {
  const { screen, press } = player({ controlsVisible: false });
  assert.deepEqual(press(RIGHT), { handled: true, prevented: true });
  press(LEFT);
  assert.deepEqual(screen.calls, ["seek 1", "commit", "seek -1", "commit"]);
  press(OK);
  assert.deepEqual(screen.calls.slice(4), ["togglePause", "controls true"]);
  assert.equal(screen.remoteFocusKey, "control:playPause");
  assert.equal(press(83).handled, false);
});

test("no control keeps the focus while a panel is open", () => {
  const { screen } = player({ dialog: true });
  assert.equal(applyRemoteFocus(screen), null);
});

test("next episode is last in the row", () => {
  const controls = ["playPause", "playNextEpisode", "subtitleDialog", "more"].map((action) => ({ action }));
  assert.deepEqual(
    orderRemoteControls(controls).map((control) => control.action),
    ["playPause", "subtitleDialog", "more", "playNextEpisode"]
  );
});

test("a TV browser's arrows move the focus instead of the volume", async (t) => {
  const { PlayerScreen } = await import("./playerScreen.js");
  const before = {
    navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
    document: globalThis.document,
    Element: globalThis.Element
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { userAgent: "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 Chrome/120.0.0.0" }
  });
  globalThis.Element = class {};
  globalThis.document = { activeElement: null };
  t.after(() => {
    Object.defineProperty(globalThis, "navigator", before.navigator);
    globalThis.document = before.document;
    globalThis.Element = before.Element;
  });

  const { screen } = player();
  const tv = Object.assign(Object.create(PlayerScreen), screen, {
    pauseOverlayVisible: false,
    isDialogOpen: () => false,
    isStartupErrorVisible: () => false,
    isDesktopPlayerFullscreen: () => false,
    isDesktopEditableTarget: () => false,
    resolveMediaAction: () => null,
    revealDesktopPlayerControls: () => screen.calls.push("reveal"),
    getDesktopVolumeState: () => ({ volume: 1 }),
    setDesktopVolume: () => screen.calls.push("volume")
  });
  await tv.handleBrowserKeyDown({ keyCode: UP, preventDefault() {} });
  assert.equal(tv.remoteFocusKey, "progress");
  assert.ok(!screen.calls.includes("volume"));

  // The paused card does not swallow a skip.
  tv.controlsVisible = false;
  tv.pauseOverlayVisible = true;
  tv.dismissPauseOverlay = () => (tv.pauseOverlayVisible = false);
  await tv.handleBrowserKeyDown({ keyCode: RIGHT, preventDefault() {} });
  assert.ok(screen.calls.includes("seek 1"));

  let tapped = 0;
  tv.container = { querySelector: () => ({ click: () => (tapped += 1) }) };
  await tv.handleBrowserKeyDown({ keyCode: OK, preventDefault() {} });
  assert.equal(tapped, 1, "OK presses Tap to play");
});
