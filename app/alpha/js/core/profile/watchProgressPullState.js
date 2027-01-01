// What the last download of the watch progress came to. A failed one used to
// look exactly like an account without any: Continue Watching just stayed away.
const NONE = { status: "none", reason: "", rows: 0, kept: 0 };
const listeners = new Set();
let state = NONE;

export const getWatchProgressPullState = () => state;

export function setWatchProgressPullState(next) {
  state = next || NONE;
  listeners.forEach((listener) => listener(state));
}

export function onWatchProgressPullState(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** One line for the playback report: numbers only. */
export function watchProgressPullLine() {
  if (state.status === "ok") return `Watch progress: ${state.rows} from the account, ${state.kept} on this device`;
  if (state.status === "failed") return `Watch progress: did not load, ${state.reason}`;
  return "Watch progress: not asked for yet";
}
