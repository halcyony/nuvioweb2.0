// A page drawn again between touching and lifting a finger loses the tap: the
// thing that was touched is gone. Whoever redraws a list asks here first.
let pressed = false;
let releasedAt = 0;

export function installPressGuard(target = globalThis.document) {
  if (!target?.addEventListener) return;
  const options = { capture: true, passive: true };
  target.addEventListener("pointerdown", () => (pressed = true), options);
  for (const type of ["pointerup", "pointercancel"]) {
    target.addEventListener(type, () => {
      pressed = false;
      releasedAt = Date.now();
    }, options);
  }
}

/** True from touching until just after lifting, when the click has arrived. */
export const isPressing = (now = Date.now()) => pressed || now - releasedAt < 60;
