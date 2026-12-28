import { AuthManager } from "../auth/authManager.js";
import { decodeJwtPayload } from "../auth/jwt.js";
import { SessionStore } from "../storage/sessionStore.js";
import { ProfileManager } from "../profile/profileManager.js";
import { WatchProgressSyncService } from "../profile/watchProgressSyncService.js";
import { WatchedItemsSyncService } from "../profile/watchedItemsSyncService.js";
import { StartupSyncService } from "../profile/startupSyncService.js";
import { clearPlaybackRestartReport, createRestartJournal, fingerprintRestartCopy, chooseRestartPosition } from "./playbackRestart.js";

let journal;
let active;
let pendingPin;
let pendingLaunch;
const RESTORE_SYNC_TIMEOUT_MS = 12_000;

export function playbackRestartAccountId() {
  return String(decodeJwtPayload(SessionStore.accessToken)?.sub || "");
}

function current(scope) {
  return AuthManager.isAuthenticated && AuthManager.isSessionCurrent(scope.generation) &&
    Boolean(scope.accountId) && playbackRestartAccountId() === scope.accountId &&
    String(ProfileManager.getActiveProfileId()) === scope.profileId;
}

export function installPlaybackRestartLifecycle(page = document, view = window) {
  if (journal) return;
  let storage;
  try { storage = view.sessionStorage; } catch { return; }
  journal = createRestartJournal(storage);
  let leftPage = false;
  const hide = () => {
    if (!leftPage && active?.record && current(active)) journal.hide({ ...active.record, ...active.snapshot() });
  };
  page.addEventListener("visibilitychange", () => {
    if (page.visibilityState === "hidden") hide();
    else if (page.visibilityState === "visible") journal.show();
  });
  view.addEventListener("pagehide", (event) => {
    if (event.persisted) hide();
    else {
      leftPage = true;
      clearPlaybackRestart();
    }
  });
  view.addEventListener("pageshow", (event) => {
    if (event.persisted) journal.show();
  });
}

export function consumePlaybackRestart() { return journal?.consume() ?? null; }

export function clearPlaybackRestart() {
  active = null;
  pendingPin = null;
  pendingLaunch = null;
  journal?.clear();
}

export function resetPlaybackRestartForAccount() {
  clearPlaybackRestart();
  clearPlaybackRestartReport();
}

export function armPlaybackRestart(params, stream, snapshot) {
  active = null;
  journal?.clear();
  if (!journal || !stream || !params?.itemId || params.restartRecovery || !AuthManager.isAuthenticated) return;
  const attempt = {
    generation: AuthManager.getSessionGeneration(),
    accountId: playbackRestartAccountId(),
    profileId: String(ProfileManager.getActiveProfileId()),
    snapshot
  };
  active = attempt;
  void Promise.all([AuthManager.getEffectiveUserId(), fingerprintRestartCopy(stream)]).then(([userId, copyKey]) => {
    if (active !== attempt || !current(attempt) || !userId || !copyKey) return;
    attempt.record = {
      userId, accountId: attempt.accountId, profileId: attempt.profileId, copyKey,
      itemId: String(params.itemId),
      itemType: String(params.itemType || "movie").toLowerCase(),
      videoId: params.videoId ? String(params.videoId) : null,
      season: params.season == null ? null : Number(params.season),
      episode: params.episode == null ? null : Number(params.episode)
    };
    if (document.visibilityState === "hidden") journal.hide({ ...attempt.record, ...attempt.snapshot() });
  }).catch(() => {});
}

export function stagePlaybackRestartPin(record) { pendingPin = record; }
export function consumePlaybackRestartPin(profileId) {
  const record = pendingPin;
  pendingPin = null;
  return record?.profileId === String(profileId) ? record : null;
}

export function takePlaybackRestartLaunch(params) {
  if (!params?.restartRecovery) return null;
  const launch = pendingLaunch;
  pendingLaunch = null;
  return launch && launch.itemId === params.itemId && current(launch) ? launch : null;
}

export function isPlaybackRestartCurrent(launch) { return current(launch); }

async function withSyncDeadline(operation, fallback) {
  let timer;
  return Promise.race([
    operation,
    new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), RESTORE_SYNC_TIMEOUT_MS); })
  ]).finally(() => clearTimeout(timer));
}

export async function resolvePlaybackRestartPosition(launch) {
  if (!current(launch)) return null;
  const watched = WatchedItemsSyncService.pull({ requireFresh: true });
  const [progress, completions] = await withSyncDeadline(Promise.all([
    WatchProgressSyncService.pull({ requireFresh: true, watchedItemsReady: watched }),
    watched
  ]), []);
  return current(launch) ? chooseRestartPosition(launch, progress, completions) : null;
}

export async function restartPlaybackRoute(record, router) {
  const scope = { accountId: record.accountId, profileId: record.profileId, generation: AuthManager.getSessionGeneration() };
  const from = router.getCurrent();
  const fromParams = router.currentParams;
  const stillHere = () => current(scope) && router.getCurrent() === from && router.currentParams === fromParams;
  if (!stillHere()) return false;
  const userId = await AuthManager.getEffectiveUserId().catch(() => "");
  if (!stillHere() || userId !== record.userId) return false;
  const hydration = await withSyncDeadline(StartupSyncService.hydrateCriticalHome(record.profileId), null);
  if (!hydration?.current || !stillHere()) return false;
  pendingLaunch = { ...record, ...scope, paused: record.state === "paused" };
  await router.navigate("stream", {
    itemId: record.itemId, itemType: record.itemType, videoId: record.videoId,
    season: record.season, episode: record.episode,
    manualSelection: true, restartRecovery: true
  }, { replaceHistory: true, skipStackPush: true });
  return true;
}
