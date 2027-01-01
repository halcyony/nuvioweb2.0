// Picks a source that plays inside the page. The tapped source is looked at
// first; when its header says this browser can't play it, a few others are
// tried one at a time. Each look can cost a download at a Usenet indexer, so
// there are few of them, one after another, and only after a tap.

import { classifyStreamProbe, playabilityProbeUrl } from "./streamPlayability.js";

// One film may cost this many looks at other copies, before and during it.
export const MAX_OTHER_SOURCES = 5;
export const RECOVERY_TIMEOUT_MS = 90_000;
const LOOK_TIMEOUT_MS = 20000;

// Sound formats no browser plays by itself. Where the page can convert them,
// other copies only go first at the same picture size.
const CONVERTED_SOUND = /\b(?:dts(?:[-. ]?(?:hd|x|es))?|truehd)\b/i;
const HAS_PLAYABLE_SOUND = /\b(?:aac|ddp?\+?|e-?ac-?3|ac-?3|opus|flac|web-?(?:dl|rip)?)/i;

const convertedSoundCost = () => (typeof globalThis.AudioEncoder === "function" ? 2 : 40);

export function startRecoveryDeadline({ remainingMs = RECOVERY_TIMEOUT_MS, onExpire = () => {}, paused = false } = {}) {
  const controller = new AbortController();
  const page = globalThis.document;
  const view = page?.defaultView;
  let remaining = remainingMs;
  let runningSince = null;
  let timer;
  let pageAway = false;
  let finished = false;
  const suspended = () => paused || pageAway || page?.hidden;
  const remainingNow = () => Math.max(0, remaining - (runningSince === null ? 0 : Math.max(0, Date.now() - runningSince)));
  const stopClock = () => {
    remaining = remainingNow();
    runningSince = null;
    clearTimeout(timer);
  };
  const finish = () => {
    finished = true;
    stopClock();
    page?.removeEventListener?.("visibilitychange", syncClock);
    view?.removeEventListener("pagehide", onPageHide);
    view?.removeEventListener("pageshow", onPageShow);
  };
  const expire = () => {
    if (suspended()) {
      // A timer dispatched as the page goes away must not end playback.
      runningSince = null;
      return;
    }
    finish();
    controller.abort();
    onExpire();
  };
  const syncClock = () => {
    if (finished) return;
    if (suspended()) stopClock();
    else if (runningSince === null) {
      runningSince = Date.now();
      timer = setTimeout(expire, remaining);
    }
  };
  const onPageHide = () => { pageAway = true; syncClock(); };
  const onPageShow = () => { pageAway = false; syncClock(); };
  page?.addEventListener?.("visibilitychange", syncClock);
  view?.addEventListener("pagehide", onPageHide);
  view?.addEventListener("pageshow", onPageShow);
  syncClock();
  return {
    signal: controller.signal,
    get remainingMs() { return remainingNow(); },
    setPaused(value) { paused = value; syncClock(); },
    finish
  };
}

export function sourceText(stream) {
  const raw = stream?.raw || {};
  // Fancy letters ("⁽nzb⁾") become plain ones.
  return [stream?.name, stream?.title, stream?.description, stream?.label, raw.name, raw.title, raw.description, raw.behaviorHints?.filename]
    .filter(Boolean)
    .join(" ")
    .normalize("NFKC");
}

/** Usenet links come from the owner's own server, which lets a page read them. */
export function isUsenetSource(stream) {
  return /\b(?:nzb|usenet)\b/i.test(sourceText(stream));
}

export function sourceResolution(stream) {
  const text = sourceText(stream);
  if (/\b(?:2160p|4k|uhd)\b/i.test(text)) return 2160;
  const match = /\b(1080|720|576|480)[pi]?\b/i.exec(text);
  if (match) return Number(match[1]);
  return /\b(?:fhd|full ?hd)\b/i.test(text) ? 1080 : 0;
}

/**
 * Whether the file names another episode, or an episode when a film was asked
 * for. Indexers answer with loose matches, and those must not start by themselves.
 */
export function isAnotherTitle(stream, { itemType = "", season = null, episode = null } = {}) {
  const named = /\bS(\d{1,2})[ ._-]?E(\d{1,4})((?:[ ._+-]*(?:S\d{1,2}[ ._-]?)?E\d{1,4}|-\d{1,3}(?!\d*p\b))*)\b/i.exec(sourceText(stream));
  if (!named) return false;
  if (String(itemType).toLowerCase() === "movie") return true;
  if (season == null || episode == null) return false;
  const wanted = Number(episode);
  const first = Number(named[2]);
  // "E04-05", "E04E05", "S05E04 - S05E05". A number after a dot is no episode
  // ("E04.51" is a size or a year).
  const last = Math.max(first, ...[...named[3].matchAll(/(?:E|-)(\d{1,4})/gi)].map((match) => Number(match[1])));
  // Long anime are counted through, under whatever season the name gives.
  if (first > 99 && first === wanted) return false;
  return Number(named[1]) !== Number(season) || wanted < first || wanted > last;
}

/** The other sources worth trying, best first: same picture size, playable sound. */
export function otherSourcesToTry(selected, streams, max = MAX_OTHER_SOURCES) {
  const wanted = sourceResolution(selected);
  const seen = new Set([playabilityProbeUrl(selected)]);
  return streams
    .filter((stream) => {
      const url = playabilityProbeUrl(stream);
      if (!url || seen.has(url)) return false;
      seen.add(url);
      return true;
    })
    .map((stream, index) => {
      const resolution = sourceResolution(stream);
      const distance = resolution === wanted ? 0 : resolution && resolution < wanted ? 1 : 2;
      const text = sourceText(stream);
      const sound = CONVERTED_SOUND.test(text) ? convertedSoundCost() : HAS_PLAYABLE_SOUND.test(text) ? 0 : 1;
      return { stream, index, rank: (isUsenetSource(stream) ? 0 : 20) + distance * 2 + sound };
    })
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, max)
    .map((entry) => entry.stream);
}

/**
 * The source to start with when the viewer just pressed Play: 1080p first
 * (it starts quickly and every device shows it), then smaller, then 4K, and
 * never sound a browser can't play while there is something else.
 */
export function bestStartingSource(streams = []) {
  const order = { 1080: 0, 720: 1, 0: 2, 2160: 3, 576: 4, 480: 5 };
  return (
    streams
      .filter((stream) => /^https?:\/\//i.test(String(stream?.url || stream?.raw?.url || "")))
      .map((stream, index) => {
        const text = sourceText(stream);
        const sound = CONVERTED_SOUND.test(text) ? convertedSoundCost() : HAS_PLAYABLE_SOUND.test(text) ? 0 : 1;
        // Links from elsewhere (debrid) usually can't be read by a page.
        const origin = isUsenetSource(stream) ? 0 : 10;
        return { stream, index, rank: origin + (order[sourceResolution(stream)] ?? 2) * 2 + sound };
      })
      .sort((a, b) => a.rank - b.rank || a.index - b.index)[0]?.stream || null
  );
}

/** Answers { verdict, why }: "yes", "no", "slow" (no answer in time) or "unknown" (not a plain file, or not readable). */
async function look(stream, probe, timeoutMs, mustRead, signal) {
  const url = playabilityProbeUrl(stream);
  const says = (verdict, why = "") => ({ verdict, why });
  if (!url) return says("unknown");
  if (signal?.aborted) return says("slow");
  const controller = new AbortController();
  let timer;
  let timedOut = false;
  let cancel;
  const timeout = new Promise((resolve) => {
    cancel = () => {
      timedOut = true;
      controller.abort();
      resolve(null);
    };
    timer = setTimeout(cancel, timeoutMs);
  });
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    const report = await Promise.race([probe(url, { signal: controller.signal }), timeout]);
    if (timedOut) return says("slow");
    const hint = classifyStreamProbe(report);
    if (!hint) return says("unknown");
    // "Change audio track" is handled by starting on a track that plays.
    return ["plays-here", "audio-converted", "change-audio"].includes(hint.reason)
      ? says("yes")
      : says("no", `${hint.reason}: ${hint.detail}`);
  } catch (error) {
    if (timedOut) return says("slow");
    // Safari can only play an MKV it may read, so "not allowed to read" is a no.
    if ((mustRead || isUsenetSource(stream)) && error?.reason === "cors") return says("no", "cors");
    if (mustRead && ["no-range", "no-size", "no-cues"].includes(error?.reason)) return says("no", error.reason);
    if (error?.reason === "notice") return says("no", `http: ${error.message}`);
    return error?.reason === "http" ? says("no", `http: ${error.message}`) : says("unknown");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

/** Only a format is certain from one look; a refused download may work later. */
function noteFailure(stream, why, onFailed) {
  if (/^(?:no-sound|video-unplayable)/.test(why || "")) onFailed(stream, "format");
}

/**
 * Looks for a copy to go on with after the one that was playing broke down.
 * Resolves with { stream, tried }; stream is null when none of them plays.
 */
export async function findNextCopy({
  failed,
  streams = [],
  probe,
  left = MAX_OTHER_SOURCES,
  isCurrent = () => true,
  onTry = () => {},
  onFailed = () => {},
  timeoutMs = LOOK_TIMEOUT_MS,
  signal
}) {
  let tried = 0;
  for (const stream of otherSourcesToTry(failed, streams.filter(isUsenetSource), left)) {
    if (signal?.aborted || !isCurrent()) break;
    tried += 1;
    onTry(stream, tried);
    const answer = await look(stream, probe, timeoutMs, true, signal);
    if (signal?.aborted || !isCurrent()) break;
    if (answer.verdict === "yes") return { stream, tried };
    noteFailure(stream, answer.why, onFailed);
  }
  return { stream: null, tried };
}

/**
 * Resolves with { stream, verdict, switched }. `verdict` is "yes" when the
 * header says it plays, "slow" when a Usenet file is still being fetched (the
 * player waits for it better than this check does), "unknown" when the tapped source couldn't be checked,
 * and "no" when neither it nor the others play here.
 */
export async function chooseSourceToPlayHere({
  selected,
  streams = [],
  probe,
  isCurrent = () => true,
  onTryOther = () => {},
  mustRead = false,
  timeoutMs = LOOK_TIMEOUT_MS,
  onFailed = () => {},
  signal
}) {
  const first = await look(selected, probe, timeoutMs, mustRead, signal);
  if (first.verdict !== "no") return { stream: selected, verdict: first.verdict, switched: false };
  const reasons = [first.why];
  noteFailure(selected, first.why, onFailed);
  let tried = 0;
  for (const stream of otherSourcesToTry(selected, streams)) {
    if (signal?.aborted || !isCurrent()) break;
    tried += 1;
    onTryOther(stream, tried);
    const answer = await look(stream, probe, timeoutMs, mustRead, signal);
    if (signal?.aborted || !isCurrent()) break;
    if (answer.verdict === "yes") return { stream, verdict: "yes", switched: true, tried };
    reasons.push(answer.why || answer.verdict);
    noteFailure(stream, answer.why, onFailed);
  }
  return { stream: selected, verdict: "no", switched: false, reasons, tried };
}

/** True when nothing was wrong with the files, they just never came. */
export function wasNotDelivered(reasons = [], { includeCors = false } = {}) {
  return reasons.length > 0 && reasons.every((why) => /^(?:http|slow|no-size)/.test(why) || (includeCors && why === "cors"));
}
