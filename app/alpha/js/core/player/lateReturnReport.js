import { WatchProgressStore } from "../../data/local/watchProgressStore.js";
import { WatchedItemsStore } from "../../data/local/watchedItemsStore.js";
import { getWatchProgressPullState, onWatchProgressPullState } from "../profile/watchProgressPullState.js";

// A report fetched within this time is the ordinary return to the app.
const LATE_SECONDS = 60;
const ACCOUNT_WAIT_MS = 20000;

/** When the player stopped, for a report fetched long after; otherwise 0. */
export function lateReportStoppedAt(ageSeconds, now = Date.now()) {
  return Number(ageSeconds) > LATE_SECONDS ? now - Number(ageSeconds) * 1000 : 0;
}

// What was watched elsewhere since then is only known once the account was read.
function accountRead(waitMs) {
  if (getWatchProgressPullState().status !== "none") return Promise.resolve();
  return new Promise((resolve) => {
    let timer = null;
    const off = onWatchProgressPullState((state) => {
      if (state.status === "none") return;
      clearTimeout(timer);
      off();
      resolve();
    });
    timer = setTimeout(() => { off(); resolve(); }, waitMs);
  });
}

/**
 * Whether this film or episode was watched on, or finished, after the player
 * of a late report stopped. Then the report has nothing to add.
 */
export async function isReportOutdated(report, { profileId, signedIn = false, waitMs = ACCOUNT_WAIT_MS } = {}) {
  const context = report?.handoff?.progressContext;
  const stoppedAt = lateReportStoppedAt(report?.ageSeconds);
  if (!stoppedAt || !context?.itemId) return false;
  if (signedIn) await accountRead(waitMs);
  const contentId = String(context.itemId);
  const number = (value) => (value == null || value === "" ? null : Number(value));
  const sameEpisode = (item) =>
    number(item.season) === number(context.season) && number(item.episode) === number(context.episode);
  return (
    WatchProgressStore.listForProfile(profileId).some(
      (item) => item.contentId === contentId && sameEpisode(item) && Number(item.updatedAt || 0) > stoppedAt
    ) ||
    WatchedItemsStore.listForProfile(profileId).some(
      (item) => item.contentId === contentId && sameEpisode(item) && Number(item.watchedAt || 0) > stoppedAt
    )
  );
}
