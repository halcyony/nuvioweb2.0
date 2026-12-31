// One timer for the whole app: it goes on when the next episode opens a new
// player, and ends when the viewer leaves the player.
const NOTICE_MS = 30000;
const EXTRA_MINUTES = 15;
// How long a finished timer waits for an episode that is still being opened.
const MAX_WAIT_MS = 180000;
const MINUTES = [15, 30, 45, 60, 90];

export function createSleepTimer({ now = () => Date.now(), every = setInterval, stop = clearInterval } = {}) {
  let choice = "off";
  let endsAt = 0;
  let ticking = null;
  let hooks = {};

  const clear = () => {
    if (ticking) stop(ticking);
    ticking = null;
    choice = "off";
    endsAt = 0;
    hooks.onNotice?.(null);
  };

  const tick = () => {
    if (choice === "off") return;
    if (hooks.stillWatchingHere && !hooks.stillWatchingHere()) {
      clear();
      return;
    }
    if (choice === "episode") return;
    const left = endsAt - now();
    if (left <= 0) {
      // False means "not now": the next episode is on its way. Ask again.
      if (hooks.onEnd?.() !== false || left < -MAX_WAIT_MS) clear();
      return;
    }
    hooks.onNotice?.(left <= NOTICE_MS ? Math.ceil(left / 1000) : null);
  };

  return {
    /** Off, 15, 30, 45, 60, 90, the end of the episode, off. */
    next({ episodes = false, ...nextHooks } = {}) {
      const steps = ["off", ...MINUTES, ...(episodes ? ["episode"] : [])];
      const chosen = steps[(steps.indexOf(choice) + 1) % steps.length];
      clear();
      hooks = nextHooks;
      if (chosen === "off") return chosen;
      choice = chosen;
      if (chosen !== "episode") endsAt = now() + chosen * 60000;
      ticking = every(tick, 1000);
      return chosen;
    },
    extend() {
      if (typeof choice !== "number") return;
      endsAt = now() + EXTRA_MINUTES * 60000;
      hooks.onNotice?.(null);
    },
    clear,
    tick,
    get endsWithEpisode() {
      return choice === "episode";
    },
    get choice() {
      return choice;
    },
    get minutesLeft() {
      return typeof choice === "number" ? Math.max(1, Math.ceil((endsAt - now()) / 60000)) : 0;
    }
  };
}

export const SleepTimer = createSleepTimer();
