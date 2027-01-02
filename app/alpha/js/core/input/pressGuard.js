// A page drawn again between touching and lifting a finger loses the tap: the
// thing that was touched is gone. Whoever redraws a list asks here first.

// A finger that stays longer is no tap: it may have opened a menu to draw.
const LONGEST_TAP_MS = 600;
// On a busy phone the click can come this long after the finger was lifted.
const CLICK_WAIT_MS = 350;
let pressedAt = 0;
let clickDueUntil = 0;

export function installPressGuard(target = globalThis.document) {
  if (!target?.addEventListener) return;
  const options = { capture: true, passive: true };
  const on = (type, handler) => target.addEventListener(type, handler, options);
  on("pointerdown", () => {
    pressedAt = Date.now();
    clickDueUntil = 0;
  });
  on("pointerup", () => {
    pressedAt = 0;
    clickDueUntil = Date.now() + CLICK_WAIT_MS;
  });
  const over = () => {
    pressedAt = 0;
    clickDueUntil = 0;
  };
  on("pointercancel", over);
  on("click", over);
}

/** True from touching until the click has arrived. */
export const isPressing = (now = Date.now()) => now - pressedAt < LONGEST_TAP_MS || now < clickDueUntil;

/** Runs `draw` now, or as soon as the tap that is under way has arrived. */
export function drawAfterPress(draw) {
  if (isPressing()) setTimeout(() => drawAfterPress(draw), 40);
  else draw();
}
