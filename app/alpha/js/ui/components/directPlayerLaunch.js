// Opening a player app hides this page. If the page is still showing after a
// few seconds the app did not open, so the list of players is offered instead.
// Leaving later (the viewer was slow to press "Open") closes that list again.
export const PLAYER_OPEN_WAIT_MS = 6000;

export function showDialogUnlessPageLeft({
  isCurrent,
  showDialog,
  doc = globalThis.document,
  setTimer = globalThis.setTimeout.bind(globalThis),
  clearTimer = globalThis.clearTimeout.bind(globalThis),
  waitMs = PLAYER_OPEN_WAIT_MS
}) {
  let dialog = null;
  const onVisibility = () => {
    if (!doc.hidden) return;
    doc.removeEventListener("visibilitychange", onVisibility);
    clearTimer(timer);
    dialog?.destroy?.();
  };
  const timer = setTimer(() => {
    if (doc.hidden || !isCurrent()) {
      doc.removeEventListener("visibilitychange", onVisibility);
      return;
    }
    dialog = showDialog();
  }, waitMs);
  doc.addEventListener("visibilitychange", onVisibility);
}
