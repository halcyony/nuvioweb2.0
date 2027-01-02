import { isUsenetSource, sourceResolution, sourceText } from "./playHere.js";
import { playabilityProbeUrl } from "./streamPlayability.js";
import { DELIVERY_NOTICES as NOTICE_NAMES } from "../player/remux/byteSource.js";

const STORAGE_KEY = "nuvio.playback.history";
const STEPS = { check: "Check", page: "Page player", native: "Browser’s own player", outplayer: "Outplayer", external: "Player app", next: "Next copy" };
const OUTCOMES = new Set(["opened", "playing", "failed", "cancelled", "handed off", "trying"]);
// Release names glue the channels on: "DDP5.1", "AAC2.0".
const CODECS = [
  [/\b(?:avc|h\.?264|x264)\b/i, "H.264"], [/\b(?:hevc|h\.?265|x265)\b/i, "HEVC"],
  [/\bav1\b/i, "AV1"], [/\bvp9\b/i, "VP9"], [/\baac(?=\b|\d)/i, "AAC"], [/\bopus(?=\b|\d)/i, "Opus"],
  [/\bflac(?=\b|\d)/i, "FLAC"], [/\b(?:e-?ac-?3|ddp(?=\b|\d|a)|dd\+)/i, "E-AC-3"], [/\b(?:ac-?3\b|dd(?=\d))/i, "AC-3"],
  [/\bdts(?:hd)?\b/i, "DTS"], [/\btruehd(?=\b|\d)/i, "TrueHD"]
];
let active;

function storageFor(runtime = globalThis) {
  try {
    return runtime.sessionStorage;
  } catch {
    return null;
  }
}

function save(history) {
  if (history !== active) return;
  try {
    const used = new Set(history.steps.map((step) => step.copy));
    const sources = [...history.sources.values()].filter((source) => used.has(source.number));
    history.storage?.setItem(STORAGE_KEY, JSON.stringify({ steps: history.steps, sources, result: history.result, progress: history.progress, subtitles: history.subtitles }));
  } catch {
    // Diagnostics stay available in memory if storage is restricted.
  }
}

function bytes(value) {
  const size = Number(value);
  return Number.isSafeInteger(size) && size > 0 ? size : null;
}

export function startPlaybackHistory(stream, storage = storageFor()) {
  active = { storage, sources: new Map(), steps: [], result: null };
  registerPlaybackCopy(stream);
  save(active);
}

export function registerPlaybackCopy(stream, url = playabilityProbeUrl(stream)) {
  if (!active || !url || active.sources.has(url)) return;
  const text = sourceText(stream);
  active.sources.set(url, {
    number: active.sources.size + 1,
    resolution: sourceResolution(stream),
    codecs: CODECS.flatMap(([pattern, label]) => pattern.test(text) ? [label] : []),
    size: bytes(stream?.raw?.behaviorHints?.videoSize ?? stream?.behaviorHints?.videoSize),
    usenet: isUsenetSource(stream)
  });
}

function createStep(url, stage, outcome) {
  const copy = active?.sources.get(url);
  if (!copy || !Object.hasOwn(STEPS, stage)) return null;
  const entry = { copy: copy.number, stage, outcome };
  active.steps.push(entry);
  if (active.steps.length > 20) active.steps.shift();
  return { history: active, entry, copy };
}

export function notePlaybackStep(url, stage, outcome = "trying") {
  const last = active?.steps.at(-1);
  const number = active?.sources.get(url)?.number;
  if (last?.copy === number && last?.stage === stage && last?.outcome === outcome) return;
  const step = createStep(url, stage, outcome);
  if (!step) return;
  if (stage === "native") step.entry.first = null;
  if (stage === "outplayer" || stage === "external") {
    step.entry.outcome = "handed off";
    active.result = { copy: number, stage };
  } else if (outcome === "playing" || outcome === "failed") {
    active.result = { copy: number, stage, outcome };
  }
  save(active);
}

const plain = (value) => String(value || "").replace(/[^\p{L}\p{N} .+'()-]/gu, "").trim().slice(0, 40);

/** One line for each subtitle that was picked: where from, and what became of it. Never its address. */
export function noteSubtitle({ source, language, outcome }) {
  if (!active) return;
  const line = [plain(source), plain(language), plain(outcome)].filter(Boolean).join(", ");
  active.subtitles ??= [];
  if (!line || active.subtitles.at(-1) === line) return;
  active.subtitles.push(line);
  if (active.subtitles.length > 8) active.subtitles.shift();
  save(active);
}

const PROGRESS = ["seconds", "megabytes", "speed", "needs", "reads", "retries", "waiting", "video", "audio", "videoFrom", "audioFrom", "appended", "restarts", "position", "ready"];

/** Follows a film in the page player: `describe` gives numbers, asked again when a report is made. */
export function followPagePlayer(url, describe) {
  const history = active;
  const number = history?.sources.get(url)?.number;
  if (!number) return () => {};
  const look = () => {
    const now = describe();
    history.progress = { copy: number, paused: now.paused === true, closed: now.closed === true, converted: now.converted === true };
    for (const key of PROGRESS) history.progress[key] = Number.isFinite(now[key]) ? Math.round(now[key] * 100) / 100 : 0;
    save(history);
  };
  history.look = look;
  // The player is about to be taken down: keep the last numbers.
  return () => {
    if (history.look !== look) return;
    look();
    history.look = null;
  };
}

function progressLines(progress) {
  if (!progress || !Number.isSafeInteger(progress.copy)) return [];
  const value = (key) => (Number.isFinite(progress[key]) ? progress[key] : 0);
  return [
    `Page player, copy ${progress.copy}, after ${value("seconds")} s: read ${value("megabytes")} MB in ${value("reads")} reads` +
      ` at ${value("speed")} MB/s (film needs ${value("needs")} MB/s), retries ${value("retries")}` +
      (value("waiting") ? `, now waiting ${value("waiting")} s for data` : ""),
    `Ready to play: picture ${value("video")} s (from ${value("videoFrom")}), sound ${value("audio")} s (from ${value("audioFrom")}), position ${value("position")} s, state ${value("ready")}` +
      `, ${progress.paused === true ? "paused" : "not paused"}${progress.closed === true ? ", closed" : ""}` +
      `, sound ${progress.converted === true ? "converted" : "passed on"}` +
      `, parts ${value("appended")}, jumps ${value("restarts")}`
  ];
}

function httpStatus(value) {
  return Number.isInteger(value) && value >= 100 && value <= 599 ? value : null;
}

const plainLine = (value) => String(value).split(",").map(plain).filter(Boolean).join(", ");

export async function tracePlaybackRead(url, stage, run) {
  const step = createStep(url, stage);
  if (!step) return run((fetchImpl) => fetchImpl);
  const { history, entry, copy } = step;
  const start = Date.now();
  entry.first = null;
  let firstRange, landed, sawAnswer;
  const wrap = (fetchImpl) => async (target, init) => {
    const range = init?.headers?.Range;
    const first = !sawAnswer && Boolean(range);
    if (first) {
      sawAnswer = true;
      firstRange = range;
    }
    const directRetry = Boolean(!first && landed && target === landed && range === firstRange);
    const second = directRetry && !Object.hasOwn(entry, "second");
    if (second) entry.second = null;
    const answer = await fetchImpl(target, init);
    if (first || directRetry) {
      const status = httpStatus(answer?.status);
      if (first) {
        entry.first = status;
        if (typeof answer?.redirected === "boolean") entry.redirected = answer.redirected;
      } else if (second) {
        entry.second = status;
      }
      landed = answer?.redirected && status === 200 ? answer.url : null;
      entry.range = status === null ? undefined : status === 206;
      if (status === 206) {
        const total = /^bytes \d+-\d+\/(\d+)$/.exec(answer.headers?.get("content-range") || "")?.[1];
        copy.size = bytes(total) ?? copy.size;
      }
    }
    return answer;
  };
  try {
    const result = await run(wrap);
    entry.outcome = "opened";
    return result;
  } catch (error) {
    entry.outcome = error?.name === "AbortError" ? "cancelled" : "failed";
    if (error?.reason === "notice") entry.notice = NOTICE_NAMES.has(error.message) ? error.message : "unknown";
    throw error;
  } finally {
    entry.elapsed = Math.max(0, Date.now() - start);
    save(history);
  }
}

export function playbackHistoryLines(runtime = globalThis) {
  const storage = storageFor(runtime);
  let history;
  try {
    if (active && active.storage === storage) active.look?.();
    history = active && active.storage === storage
      ? { ...active, sources: [...active.sources.values()] }
      : JSON.parse(storage?.getItem(STORAGE_KEY) || "null");
  } catch {
    return [];
  }
  if (!Array.isArray(history?.steps) || !Array.isArray(history.sources) || !history.steps.length) return [];
  const status = (value) => httpStatus(value) ?? "hidden by the browser";
  const lines = history.steps.slice(-20).flatMap((step) => {
    const stage = Object.hasOwn(STEPS, step?.stage) ? STEPS[step.stage] : null;
    const copy = history.sources.find((source) => source?.number === step?.copy);
    if (!stage || !copy || !Number.isSafeInteger(copy.number) || copy.number < 1) return [];
    const codecs = CODECS.map(([, name]) => name).filter((name) => Array.isArray(copy.codecs) && copy.codecs.includes(name));
    const picture = [2160, 1080, 720, 576, 480].includes(copy.resolution) ? `${copy.resolution}p` : "unknown";
    // Copied while the server is still busy with this copy: nothing is hidden,
    // there is no answer yet.
    const waiting = step.stage === "check" && !step.outcome && httpStatus(step.first) === null;
    const details = [
      waiting ? "still waiting for the first answer"
        : Object.hasOwn(step, "first") ? "first answer " + status(step.first) : "",
      typeof step.redirected === "boolean" ? "redirected " + (step.redirected ? "yes" : "no") : "",
      Object.hasOwn(step, "second") ? "second answer " + status(step.second) : "",
      typeof step.range === "boolean" ? "Range honoured " + (step.range ? "yes" : "no") : "",
      step.notice ? "failure clip: " + (NOTICE_NAMES.has(step.notice) ? step.notice : "unknown") : "",
      Number.isSafeInteger(step.elapsed) && step.elapsed >= 0 ? step.elapsed + " ms" : "",
      OUTCOMES.has(step.outcome) ? step.outcome : ""
    ].filter(Boolean);
    return [`copy ${copy.number} | claimed ${picture} ${codecs.join(", ") || "unknown codecs"} | ${bytes(copy.size) ?? "unknown"} bytes | ${copy.usenet === true ? "Usenet" : "other"} | ${[stage, ...details].join(", ")}`];
  });
  const result = history.result;
  if (Number.isSafeInteger(result?.copy) && result.copy > 0) {
    if (result.stage === "outplayer") lines.push(`Handed to Outplayer: copy ${result.copy}`);
    else if (result.stage === "external") lines.push(`Handed to player app: copy ${result.copy}`);
    else if (result.outcome === "playing") lines.push(`Playing now: copy ${result.copy} in the page`);
    else if (result.outcome === "failed") lines.push(`Playback failed: copy ${result.copy}`);
  }
  return ["", "Last playback attempt in this tab", ...lines, ...progressLines(history.progress),
    ...(Array.isArray(history.subtitles) ? history.subtitles.map((line) => `Subtitle: ${plainLine(line)}`) : [])];
}
