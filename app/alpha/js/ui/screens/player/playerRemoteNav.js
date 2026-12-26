// Using the player in a TV's web browser with only a remote: arrows move
// between the controls, OK presses the focused one. Phones and computers keep
// their touch, pointer and shortcut keys.

const LEFT = 37;
const UP = 38;
const RIGHT = 39;
const DOWN = 40;
const PLAY = "control:playPause";
const BUTTONS_ROW = /^(control|tool):/;

function isOk(keyCode) {
  return keyCode === 13 || keyCode === 23;
}

// Next episode goes last, so the buttons before it never move about.
export function orderRemoteControls(controls) {
  return [
    ...controls.filter((control) => control.action !== "playNextEpisode"),
    ...controls.filter((control) => control.action === "playNextEpisode")
  ];
}

// The rows on screen, top to bottom. The volume slider is left out: it would
// swallow Left and Right, and a TV remote has its own volume buttons.
function remoteRows(container) {
  const item = (key, node) =>
    node && !node.disabled && !node.closest(".hidden") ? { key, node } : null;
  const one = (key, selector) => item(key, container.querySelector(selector));
  const all = (selector, keyOf) =>
    Array.from(container.querySelectorAll(selector), (node) => item(keyOf(node), node));
  return [
    [one("back", "[data-player-desktop-back]")],
    [
      one("tap", ".player-tap-to-start"),
      one("skip", "[data-player-pointer-action='skipIntro']")
    ],
    [one("progress", ".player-progress-shell")],
    [
      ...all(".player-control-buttons .player-control-btn[data-action]",
        (node) => `control:${node.dataset.action}`),
      ...all(".player-desktop-playback-tools button[data-player-desktop-action]",
        (node) => `tool:${node.dataset.playerDesktopAction}`)
    ]
  ]
    .map((row) => row.filter(Boolean))
    .filter((row) => row.length);
}

// Where the focus goes when its control is gone, for instance after More.
function fallbackKey(screen) {
  return screen.moreActionsVisible
    ? ["control:speed", "control:aspect"]
    : /^control:(speed|aspect|backFromMore)$/.test(screen.remoteFocusKey)
      ? ["control:more"]
      : [];
}

function findFocused(screen, rows) {
  const items = rows.flat();
  const wanted = [screen.remoteFocusKey, ...fallbackKey(screen), "tap", PLAY];
  for (const key of wanted) {
    const found = items.find((entry) => entry.key === key);
    if (found) return found;
  }
  return items[0] || null;
}

// Shows where the focus is. Called again after every redraw of the controls.
export function applyRemoteFocus(screen) {
  const container = screen.container;
  if (!container) return null;
  const rows = remoteRows(container);
  const active = screen.controlsVisible && !screen.isDialogOpen();
  const current = active ? findFocused(screen, rows) : null;
  rows.flat().forEach(({ node }) => {
    const focused = node === current?.node;
    node.classList.toggle("focused", focused);
    if (!focused && node.ownerDocument?.activeElement === node) node.blur?.();
  });
  if (!current) return null;
  screen.remoteFocusKey = current.key;
  if (current.node.ownerDocument?.activeElement !== current.node) {
    current.node.focus?.({ preventScroll: true });
  }
  return current;
}

function seek(screen, direction, repeat) {
  screen.beginSeekPreview(direction, repeat);
  // A held arrow moves the marker and lands once it is let go.
  if (!repeat) screen.commitSeekPreview();
}

function press(screen, current, event) {
  const { key, node } = current;
  if (key === "progress") {
    screen.togglePause();
    screen.renderControlButtons();
  } else if (key === "back") {
    void screen.navigateDesktopPlayerBack();
  } else if (key.startsWith("control:")) {
    screen.performControlAction(node.dataset.action);
  } else if (key === "tap") {
    node.click();
  } else {
    void screen.onPointerActivate(node, event);
  }
}

// Arrows and OK. Returns false for any other key.
export function handleRemoteKey(screen, event) {
  const keyCode = Number(event?.keyCode || 0);
  if (![LEFT, UP, RIGHT, DOWN].includes(keyCode) && !isOk(keyCode)) return false;
  event.preventDefault?.();
  const direction = keyCode === LEFT ? -1 : 1;

  if (!screen.controlsVisible) {
    if (keyCode === LEFT || keyCode === RIGHT) {
      seek(screen, direction, Boolean(event.repeat));
      return true;
    }
    screen.remoteFocusKey = PLAY;
    if (isOk(keyCode)) {
      screen.togglePause();
    }
    screen.setControlsVisible(true);
    applyRemoteFocus(screen);
    return true;
  }

  const current = applyRemoteFocus(screen);
  screen.resetControlsAutoHide();
  if (!current) return true;
  if (isOk(keyCode)) {
    if (!event.repeat) {
      press(screen, current, event);
      applyRemoteFocus(screen);
    }
    return true;
  }

  const rows = remoteRows(screen.container);
  const rowIndex = rows.findIndex((row) => row.some((entry) => entry.key === current.key));
  if (keyCode === LEFT || keyCode === RIGHT) {
    if (current.key === "progress") {
      seek(screen, direction, Boolean(event.repeat));
      return true;
    }
    const row = rows[rowIndex];
    const index = row.findIndex((entry) => entry.key === current.key) + direction;
    if (row[index]) screen.remoteFocusKey = row[index].key;
  } else {
    const row = rows[rowIndex + (keyCode === UP ? -1 : 1)];
    if (row) {
      if (BUTTONS_ROW.test(current.key)) screen.remoteButtonKey = current.key;
      const last = row.find((entry) => entry.key === screen.remoteButtonKey);
      screen.remoteFocusKey = (last || row.find((entry) => entry.key === PLAY) || row[0]).key;
    }
  }
  applyRemoteFocus(screen);
  return true;
}
