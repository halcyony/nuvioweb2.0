// The delay between a line that is heard and the same line that is read. Both
// are places in the film, so pausing in between does not count.
const MAX_APART_SECONDS = 60;

/** Returns what is still being waited for and, once both are in, the shift. */
export function noteSubtitleLine(pending = {}, kind, atSeconds) {
  const next = { ...pending, [kind]: Number(atSeconds) };
  if (!Number.isFinite(next.heard) || !Number.isFinite(next.saw)) return { pending: next, shiftMs: null };
  const apart = next.heard - next.saw;
  // Two different lines, not one: keep the newer press and wait again.
  if (Math.abs(apart) > MAX_APART_SECONDS) return { pending: { [kind]: next[kind] }, shiftMs: null };
  return { pending: {}, shiftMs: Math.round(apart * 10) * 100 };
}
