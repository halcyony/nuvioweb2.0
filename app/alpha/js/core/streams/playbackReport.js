import { watchProgressPullLine } from "../profile/watchProgressPullState.js";
import { playbackHistoryLines } from "./playbackHistory.js";

const reports = new Map();

import { playbackRestartLine } from "../player/playbackRestart.js";

const CONTAINERS = { matroska: "Matroska", webm: "WebM", mp4: "MP4" };
const CODECS = [
  [/^avc[13](?:\.|$)/i, "H.264"], [/^(?:hvc1|hev1)(?:\.|$)/i, "HEVC"],
  [/^av01(?:\.|$)/i, "AV1"], [/^(?:vp09|v_vp9|vp9)(?:\.|$)/i, "VP9"], [/^(?:vp8|v_vp8)$/i, "VP8"],
  [/^mp4a\.40\./i, "AAC"], [/^(?:mp4a\.(?:6b|69)|mp3)$/i, "MP3"],
  [/^opus$/i, "Opus"], [/^flac$/i, "FLAC"], [/^ac-3$/i, "AC-3"], [/^ec-3$/i, "E-AC-3"],
  [/^(?:dts[cehl]?|a_dts)(?:\/|$)/i, "DTS"], [/^(?:a_truehd|truehd|mlpa?)$/i, "TrueHD"],
  [/^(?:a_)?vorbis$/i, "Vorbis"]
];
const SUBTITLES = {
  "s_text/utf8": "SubRip", "s_text/ascii": "Text", "s_text/ass": "ASS", "s_text/ssa": "SSA",
  "s_text/webvtt": "WebVTT", "d_webvtt/subtitles": "WebVTT",
  "s_hdmv/pgs": "PGS", "s_vobsub": "VobSub", tx3g: "Timed Text", wvtt: "WebVTT", stpp: "TTML"
};
const REASONS = {
  "plays-here": "Header check found supported tracks",
  "audio-converted": "Audio needs conversion",
  "change-audio": "Another audio track is supported",
  "no-sound": "No supported main audio track",
  "video-unplayable": "Video codec is unsupported",
  "no-cues": "File has no seek index",
  "audio-codec": "No supported main audio track",
  "video-codec": "Video codec is unsupported",
  cors: "Browser could not fetch the file (network or cross-origin restriction)",
  http: "Server returned an HTTP error",
  notice: "Server sent a failure clip instead of the film",
  "no-range": "Server did not answer the byte-range request",
  "no-size": "Server did not provide the file size",
  container: "File container not recognized",
  "no-mse": "Media Source is unavailable",
  "probe-budget": "Header check reached its byte limit",
  slow: "Header check timed out",
  aborted: "Header check was cancelled",
  "recovery-timeout": "Playback recovery timed out",
  "media-2": "Media network error",
  "media-3": "Media decoder error",
  "media-4": "Media source could not be opened"
};

function lookup(map, key) {
  return Object.hasOwn(map, key) ? map[key] : undefined;
}

function formatTrack(track) {
  const name = CODECS.find(([pattern]) => pattern.test(track?.codec || ""))?.[1] || "Unknown";
  const status = track?.playable === true ? "supported" : track?.convertible === true ? "conversion available"
    : track?.playable === false ? "unsupported" : "support unknown";
  return name + " (" + status + ")";
}

function update(url, report) {
  if (!url) return;
  reports.delete(url);
  reports.set(url, report);
  if (reports.size > 300) reports.delete(reports.keys().next().value);
}

export function rememberPlaybackReport(url, probe, reason) {
  update(url, {
    container: lookup(CONTAINERS, probe.container),
    video: probe.video ? formatTrack(probe.video) : "None",
    audio: probe.audio?.map(formatTrack).join(", ") || "None",
    subtitles: probe.subtitles?.map((codec) => lookup(SUBTITLES, codec) || "Unknown").join(", ") || "None",
    reason: lookup(REASONS, reason),
    failed: Boolean(reason) && !["plays-here", "audio-converted", "change-audio"].includes(reason)
  });
}

export function rememberPlaybackReportFailure(url, error) {
  const key = error?.reason || (error?.name === "AbortError" ? "aborted" : "");
  const status = key === "http" ? (/^[1-5]\d{2}$/.test(error.status) ? error.status : /^HTTP ([1-5]\d{2})\b/.exec(error.message || "")?.[1]) : null;
  update(url, { ...reports.get(url), failed: true, reason: status ? "HTTP " + status : lookup(REASONS, key) || "Playback failed" });
}

export function captureFailedPlaybackReport(url, wasPlaying = false) {
  const report = reports.get(url);
  return {
    ...report,
    reason: report?.failed ? report.reason
      : wasPlaying ? "Playback stopped on this copy" : "This copy could not be opened"
  };
}

/** What is playing, for people. `track` is the sound track in use, if known:
 *  the report itself only says what the first look at the file found. */
export function describePlayback(url, track = null) {
  const report = reports.get(url);
  const plain = (value) => String(value || "").replace(/ \([^)]*\)/g, "").split(", ").filter((part) => part && !["Unknown", "None"].includes(part));
  const sound = track?.codec
    ? CODECS.find(([pattern]) => pattern.test(track.codec))?.[1] || ""
    : [...new Set(plain(report?.audio))].join(", ");
  return {
    parts: [plain(report?.container)[0], plain(report?.video)[0], sound].filter(Boolean),
    soundConverted: Boolean(track?.converted)
  };
}

function reportFields(report, defaultResult) {
  return [
    "Container: " + (report?.container || "Unknown"),
    "Video: " + (report?.video || "Unknown"),
    "Audio: " + (report?.audio || "Unknown"),
    "Subtitles: " + (report?.subtitles || "Unknown"),
    "Result: " + (report?.reason || defaultResult)
  ];
}

export function buildPlaybackReport(url, runtime = globalThis, failedCopies = []) {
  const ua = String(runtime.navigator?.userAgent || "");
  const device = /iPhone/i.test(ua) ? "iPhone" : /iPad/i.test(ua) ||
    (runtime.navigator?.platform === "MacIntel" && runtime.navigator?.maxTouchPoints > 1) ? "iPad" :
    /Android/i.test(ua) ? "Android" : /Windows/i.test(ua) ? "Windows" : /Macintosh/i.test(ua) ? "Mac" :
    /Linux/i.test(ua) ? "Linux" : "Unknown device";
  const browser = /Edg(?:A|iOS)?\//i.test(ua) ? "Edge" : /(?:Firefox|FxiOS)\//i.test(ua) ? "Firefox" :
    /(?:Chrome|CriOS|Chromium)\//i.test(ua) ? "Chromium" : /Safari\//i.test(ua) ? "Safari" : "Unknown browser";
  const report = reports.get(url);
  const available = (value) => value ? "yes" : "no";
  return [
    "Nuvio playback report",
    ...playbackRestartLine(),
    "Device: " + device + " / " + browser,
    "Media Source: " + available(typeof runtime.MediaSource?.isTypeSupported === "function"),
    "Managed Media Source: " + available(typeof runtime.ManagedMediaSource?.isTypeSupported === "function"),
    "AudioEncoder: " + available(typeof runtime.AudioEncoder === "function"),
    ...reportFields(report, "Source has not been checked"),
    ...failedCopies.flatMap((copy, index) => ["", "Failed copy " + (index + 1), ...reportFields(copy, "Playback failed")]),
    ...playbackHistoryLines(runtime)
  ].join("\n");
}

export async function copyPlaybackReport(url, failedCopies) {
  await globalThis.navigator.clipboard.writeText(`${buildPlaybackReport(url, globalThis, failedCopies)}\n\n${watchProgressPullLine()}`);
}
