export const PLAYER_GESTURE_DOUBLE_ACTIVATION_MS = 320;
export const PLAYER_GESTURE_SPATIAL_TOLERANCE_PX = 32;
export const PLAYER_GESTURE_HOLD_MS = 550;
export const PLAYER_GESTURE_HOLD_MOVE_TOLERANCE_PX = 12;
const PLAYER_GESTURE_EDGE_PX = 24;

export function getBrowserPlayerGestureZone(rect, clientX) {
  const width = Number(rect?.width || 0);
  if (!Number.isFinite(width) || width <= 0) return "center";
  const left = Number(rect?.left || 0);
  const ratio = Math.max(0, Math.min(1, (Number(clientX || 0) - left) / width));
  // The same parts of the screen as in the Nuvio app.
  if (ratio < 0.4) return "left";
  if (ratio > 0.6) return "right";
  return "center";
}

export function isBrowserPlayerGesturePointer(event) {
  const pointerType = String(event?.pointerType || "");
  if (pointerType === "mouse") return Number(event?.button || 0) === 0;
  return pointerType === "touch" || pointerType === "pen";
}

export function isWithinGestureTolerance(start, end, tolerance = PLAYER_GESTURE_SPATIAL_TOLERANCE_PX) {
  return Math.hypot(Number(end?.x || 0) - Number(start?.x || 0), Number(end?.y || 0) - Number(start?.y || 0)) <= tolerance;
}

// A finger shows and hides the controls, as in the Nuvio app. A mouse already
// shows them by moving, so its click goes on to play and pause.
export function getBrowserPlayerVideoTapAction(controlsVisible, pointerType = "mouse") {
  if (!controlsVisible) return "reveal-controls";
  return pointerType === "mouse" ? "toggle-playback" : "hide-controls";
}

// A swipe over the whole width moves this many seconds, as in the Nuvio app.
export function getSwipeSeekSeconds(durationSeconds) {
  if (durationSeconds >= 3600) return 120;
  return durationSeconds >= 1800 ? 90 : 60;
}

export function bindBrowserPlayerGestures(surface, {
  isInteractiveTarget = () => false,
  onSeek = () => {},
  onDoubleTapCenter = () => {},
  // (fraction of the width, done): done is null while the finger moves, then
  // true where it was lifted or false when the touch was taken away.
  onSwipe = null,
  onHoldChange = () => {},
  getSingleTapContext = () => null,
  onSingleTap = () => {},
  schedule = setTimeout,
  cancelScheduled = clearTimeout,
  getNow = Date.now
} = {}) {
  if (!(surface instanceof HTMLElement)) return () => {};

  let active = null;
  let pendingTap = null;
  let suppressionTimer = null;
  let suppressNextClick = false;
  let ignoreDoubleClickUntil = 0;

  const clearClickSuppression = () => {
    suppressNextClick = false;
    if (suppressionTimer) cancelScheduled(suppressionTimer);
    suppressionTimer = null;
  };
  const suppressClick = () => {
    suppressNextClick = true;
    if (suppressionTimer) cancelScheduled(suppressionTimer);
    suppressionTimer = schedule(clearClickSuppression, 700);
  };
  const clearPendingTap = () => {
    if (pendingTap?.timer) cancelScheduled(pendingTap.timer);
    pendingTap = null;
  };
  const clearActive = ({ restoreHold = true } = {}) => {
    if (!active) return null;
    const current = active;
    active = null;
    if (current.holdActive && restoreHold) onHoldChange(false);
    if (current.swiping) onSwipe?.(0, false);
    return current;
  };
  const cancelActive = () => {
    const current = clearActive();
    if (current?.holdTimer) cancelScheduled(current.holdTimer);
    clearPendingTap();
  };
  const targetIsValid = (target) => target instanceof Element && surface.contains(target) && !isInteractiveTarget(target);
  const pointFor = (event) => ({ x: Number(event?.clientX || 0), y: Number(event?.clientY || 0) });

  const onPointerDown = (event) => {
    if (!isBrowserPlayerGesturePointer(event) || !targetIsValid(event.target) || event.isPrimary === false) return;
    if (active) {
      // A second touch is a system multi-touch gesture, not a player gesture.
      cancelActive();
      return;
    }
    const point = pointFor(event);
    const current = {
      pointerId: event.pointerId,
      pointerType: String(event.pointerType || ""),
      point,
      zone: getBrowserPlayerGestureZone(surface.getBoundingClientRect(), point.x),
      moved: false,
      holdActive: false,
      holdTimer: null,
      singleTapContext: getSingleTapContext(event)
    };
    current.holdTimer = schedule(() => {
      if (active !== current || current.moved) return;
      current.holdActive = true;
      clearPendingTap();
      onHoldChange(true);
    }, PLAYER_GESTURE_HOLD_MS);
    active = current;
    try {
      surface.setPointerCapture?.(event.pointerId);
    } catch (_) {
      // Pointer capture is best effort; lifecycle cleanup remains registered.
    }
  };

  const onPointerMove = (event) => {
    if (!active || active.pointerId !== event.pointerId || active.holdActive) return;
    if (!isWithinGestureTolerance(active.point, pointFor(event), PLAYER_GESTURE_HOLD_MOVE_TOLERANCE_PX)) {
      if (!active.moved) startSwipe(event);
      active.moved = true;
      cancelScheduled(active.holdTimer);
      active.holdTimer = null;
    }
    if (active.swiping) onSwipe(swiped(active, event), null);
  };
  const swiped = ({ point }, event) => (pointFor(event).x - point.x) / (surface.getBoundingClientRect().width || 1);
  const startSwipe = (event) => {
    const { point, pointerType } = active;
    const { x, y } = pointFor(event);
    const { left = 0, width } = surface.getBoundingClientRect();
    // From the edge it is the phone's own way back.
    const fromEdge = point.x - left < PLAYER_GESTURE_EDGE_PX || left + width - point.x < PLAYER_GESTURE_EDGE_PX;
    if (!onSwipe || pointerType !== "touch" || fromEdge || Math.abs(x - point.x) <= Math.abs(y - point.y)) return;
    clearPendingTap();
    active.swiping = true;
  };

  const finishPointer = (event, { cancelled = false } = {}) => {
    if (!active || active.pointerId !== event.pointerId) return;
    if (active.swiping) {
      const fraction = swiped(active, event);
      active.swiping = false;
      onSwipe(fraction, !cancelled);
    }
    const current = clearActive();
    cancelScheduled(current.holdTimer);
    try {
      surface.releasePointerCapture?.(event.pointerId);
    } catch (_) {
      // Capture may already have ended in the browser.
    }
    if (current.holdActive) {
      suppressClick();
      return;
    }
    if (cancelled || current.moved) return;
    const now = getNow();
    const point = pointFor(event);
    const previous = pendingTap;
    if (
      previous &&
      now - previous.at <= PLAYER_GESTURE_DOUBLE_ACTIVATION_MS &&
      previous.zone === current.zone &&
      isWithinGestureTolerance(previous.point, point)
    ) {
      clearPendingTap();
      if (current.zone !== "center") {
        ignoreDoubleClickUntil = now + 700;
        suppressClick();
        onSeek(current.zone);
      } else if (current.pointerType !== "mouse") {
        suppressClick();
        onDoubleTapCenter();
      }
      return;
    }
    if (previous) {
      clearPendingTap();
      onSingleTap(previous.context);
    }
    const nextPendingTap = {
      at: now,
      point,
      zone: current.zone,
      context: current.singleTapContext,
      timer: null
    };
    pendingTap = nextPendingTap;
    suppressClick();
    nextPendingTap.timer = schedule(() => {
      if (pendingTap !== nextPendingTap) return;
      pendingTap = null;
      onSingleTap(nextPendingTap.context);
    }, PLAYER_GESTURE_DOUBLE_ACTIVATION_MS);
  };

  const onDoubleClick = (event) => {
    if (getNow() < ignoreDoubleClickUntil || event.button !== 0 || !targetIsValid(event.target)) return;
    const zone = getBrowserPlayerGestureZone(surface.getBoundingClientRect(), Number(event.clientX || 0));
    if (zone === "center") return;
    clearPendingTap();
    onSeek(zone);
    event.preventDefault();
    event.stopPropagation();
  };
  const onClick = (event) => {
    if (!suppressNextClick || !targetIsValid(event.target)) return;
    clearClickSuppression();
    event.preventDefault();
    event.stopImmediatePropagation?.();
    event.stopPropagation();
  };
  const onWindowBlur = () => cancelActive();
  const onVisibilityChange = () => {
    if (document.hidden) cancelActive();
  };
  const onPointerCancel = (event) => finishPointer(event, { cancelled: true });
  const onLostPointerCapture = (event) => finishPointer(event, { cancelled: true });

  surface.addEventListener("pointerdown", onPointerDown, true);
  surface.addEventListener("pointermove", onPointerMove, true);
  surface.addEventListener("pointerup", finishPointer, true);
  surface.addEventListener("pointercancel", onPointerCancel, true);
  surface.addEventListener("lostpointercapture", onLostPointerCapture, true);
  surface.addEventListener("dblclick", onDoubleClick, true);
  surface.addEventListener("click", onClick, true);
  window.addEventListener("blur", onWindowBlur);
  document.addEventListener("visibilitychange", onVisibilityChange);

  return () => {
    cancelActive();
    clearClickSuppression();
    surface.removeEventListener("pointerdown", onPointerDown, true);
    surface.removeEventListener("pointermove", onPointerMove, true);
    surface.removeEventListener("pointerup", finishPointer, true);
    surface.removeEventListener("pointercancel", onPointerCancel, true);
    surface.removeEventListener("lostpointercapture", onLostPointerCapture, true);
    surface.removeEventListener("dblclick", onDoubleClick, true);
    surface.removeEventListener("click", onClick, true);
    window.removeEventListener("blur", onWindowBlur);
    document.removeEventListener("visibilitychange", onVisibilityChange);
  };
}
