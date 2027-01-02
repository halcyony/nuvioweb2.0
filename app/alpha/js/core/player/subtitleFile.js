// Reads a subtitle file from an add-on, whatever it turns out to be: SRT,
// WebVTT or ASS, packed or not, in UTF-8 or an older encoding. Says why when
// it is none of these, so that the menu does not show an empty choice.

const WAIT_MS = 20000;
const MAX_BYTES = 20e6;

class SubtitleFileError extends Error {
  constructor(reason) {
    super(`Subtitle file: ${reason}`);
    this.reason = reason;
  }
}

async function unpack(bytes, format) {
  if (typeof DecompressionStream !== "function") throw new SubtitleFileError("packed");
  try {
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format)).getReader();
    const parts = [];
    let size = 0;
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      size += part.value.length;
      // A small file can unpack to one that fills the memory.
      if (size > MAX_BYTES) {
        reader.cancel().catch(() => {});
        throw new SubtitleFileError("too large");
      }
      parts.push(part.value);
    }
    return new Uint8Array(await new Blob(parts).arrayBuffer());
  } catch (error) {
    if (error instanceof SubtitleFileError) throw error;
    throw new SubtitleFileError("packed");
  }
}

// The first subtitle inside a ZIP, found by its list at the end.
async function firstOfZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < 0) throw new SubtitleFileError("packed");
  let at = view.getUint32(end + 16, true);
  for (let left = view.getUint16(end + 10, true); left > 0 && at + 46 <= bytes.length; left -= 1) {
    if (view.getUint32(at, true) !== 0x02014b50) break;
    const nameLength = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    if (/\.(srt|ass|ssa|vtt)$/i.test(name)) {
      const method = view.getUint16(at + 10, true);
      const local = view.getUint32(at + 42, true);
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = bytes.subarray(start, start + view.getUint32(at + 20, true));
      return method === 0 ? data : unpack(data, "deflate-raw");
    }
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  throw new SubtitleFileError("packed");
}

const OLDER_ENCODINGS = [
  [/^(zh|chi|zho|chs|ze|zh-cn)/i, "gb18030"], [/^(zht|cht|zh-tw|zh-hk)/i, "big5"], [/^(ja|jpn)/i, "shift_jis"], [/^(ko|kor)/i, "euc-kr"],
  [/^(ru|rus|uk|ukr|bg|bul)/i, "windows-1251"], [/^(el|ell|gre)/i, "windows-1253"], [/^(tr|tur)/i, "windows-1254"],
  [/^(he|heb)/i, "windows-1255"], [/^(ar|ara|fa|per)/i, "windows-1256"], [/^(pl|pol|cs|cze|ces|hu|hun|ro|rum|ron|hr|sk|sl)/i, "windows-1250"]
];

export function decodeSubtitle(bytes, language = "") {
  const mark = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "";
  if (mark) return new TextDecoder(mark).decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    const loose = new TextDecoder("utf-8").decode(bytes);
    // A few damaged letters are no other encoding.
    const broken = loose.split("\ufffd").length - 1;
    // eslint-disable-next-line no-control-regex
    if (broken * 10 < (loose.match(/[^\x00-\x7f]/g) || []).length) return loose;
    const lang = String(language);
    // The longer codes first: "zht" also begins with "zh".
    const older = OLDER_ENCODINGS.filter(([pattern]) => pattern.test(lang)).at(-1)?.[1] || "windows-1252";
    return new TextDecoder(older).decode(bytes);
  }
}

const assTime = (value) => {
  const [, hours, minutes, seconds, hundredths] = /(\d+):(\d+):(\d+)[.:](\d+)/.exec(value) || [];
  if (hours === undefined) return null;
  return `${hours.padStart(2, "0")}:${minutes.padStart(2, "0")}:${seconds.padStart(2, "0")}.${hundredths.padEnd(3, "0").slice(0, 3)}`;
};

/** The dialogue of an ASS or SSA file as WebVTT, without drawings. */
export function assToVtt(text) {
  const lines = String(text).split(/\r?\n|\r/);
  let fields = ["layer", "start", "end", "style", "name", "marginl", "marginr", "marginv", "effect", "text"];
  let inEvents = false;
  const cues = [];
  for (const line of lines) {
    if (/^\s*\[/.test(line)) inEvents = /^\s*\[events\]/i.test(line);
    if (!inEvents) continue;
    if (/^\s*format\s*:/i.test(line)) {
      fields = line.slice(line.indexOf(":") + 1).split(",").map((field) => field.trim().toLowerCase());
      continue;
    }
    if (!/^\s*dialogue\s*:/i.test(line)) continue;
    const parts = line.slice(line.indexOf(":") + 1).split(",");
    const values = [...parts.slice(0, fields.length - 1), parts.slice(fields.length - 1).join(",")];
    const value = (name) => values[fields.indexOf(name)] || "";
    const start = assTime(value("start"));
    const end = assTime(value("end"));
    const said = value("text");
    // {\p1} draws shapes with letters and numbers.
    if (!start || !end || /\{[^}]*\\p[1-9]/.test(said)) continue;
    const body = said.replace(/\\[Nn]/g, "\n").split("\n").map((row) => row.trim()).filter(Boolean).join("\n");
    if (body.replace(/\{[^}]*\}/g, "").trim()) cues.push({ start, end, body });
  }
  cues.sort((a, b) => a.start.localeCompare(b.start));
  return `WEBVTT\n\n${cues.map(({ start, end, body }) => `${start} --> ${end}\n${body}`).join("\n\n")}`;
}

/** { text, format, lines }: SRT as it is, WebVTT as it is, ASS turned into WebVTT. */
export async function openSubtitleBytes(bytes, { language = "" } = {}) {
  let data = bytes;
  if (data[0] === 0x1f && data[1] === 0x8b) data = await unpack(data, "gzip");
  if (data[0] === 0x50 && data[1] === 0x4b) data = await firstOfZip(data);
  let text = decodeSubtitle(data, language).replace(/^\ufeff/, "");
  let format = /^\s*WEBVTT/i.test(text) ? "VTT" : "SRT";
  if (/^\s*\[script info\]/im.test(text.slice(0, 2000)) || (/^\s*\[events\]/im.test(text) && /^\s*dialogue\s*:/im.test(text))) {
    format = "ASS";
    text = assToVtt(text);
  }
  const count = (text.match(/^.*\d\s*-->\s*\d/gm) || []).length;
  if (!count) throw new SubtitleFileError(/^\s*(<|\{)/.test(text) ? "not a subtitle" : text.trim() ? "unknown format" : "empty");
  return { text, format, lines: count };
}

/** Fetches and opens one. Throws with `reason`: "HTTP 404", "no answer", "blocked", "packed", "empty" … */
export async function fetchSubtitleFile(url, { headers = {}, language = "", fetchImpl = globalThis.fetch, waitMs = WAIT_MS, signal } = {}) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal?.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(stop, waitMs);
  // What the film's server wants to be told makes other servers refuse a page.
  const tries = Object.keys(headers).length ? [{}, headers] : [{}];
  try {
    let failure;
    for (const extra of tries) {
      try {
        const response = await fetchImpl(url, { mode: "cors", headers: extra, signal: controller.signal });
        if (!response.ok) throw new SubtitleFileError(`HTTP ${response.status}`);
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length > MAX_BYTES) throw new SubtitleFileError("too large");
        return await openSubtitleBytes(bytes, { language });
      } catch (error) {
        if (signal?.aborted) throw error;
        if (controller.signal.aborted) throw new SubtitleFileError("no answer");
        failure = error.reason ? error : new SubtitleFileError("blocked");
      }
    }
    throw failure;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

const SOURCES = [
  ["disc", /\b(blu-?ray|bd-?rip|br-?rip|bdremux|remux|uhd)\b/i], ["web", /\bweb(?:-?(?:dl|rip))?\b/i], ["tv", /\b(hdtv|pdtv)\b/i], ["dvd", /\bdvd(?:-?rip)?\b/i]
];
const EDITIONS = /\b(extended|director'?s|uncut|unrated|theatrical|remastered|imax|final)\b/gi;
const words = (name) => String(name || "").replace(/\.(mkv|mp4|avi|srt|ass|ssa|vtt|sub)$/i, "");
const group = (name) => /-([a-z0-9]{2,})(?:\[[^\]]*\])?$/i.exec(words(name).trim())?.[1]?.toLowerCase() || "";
const source = (name) => SOURCES.find(([, pattern]) => pattern.test(words(name).replace(/[._]/g, " ")))?.[0] || "";
const editions = (name) => [...new Set((words(name).replace(/[._]/g, " ").match(EDITIONS) || []).map((word) => word.toLowerCase()))].sort().join();

/** How likely a subtitle named so is timed to the film named so. 0: no idea. */
export function releaseLikeness(film, subtitle) {
  if (!film || !subtitle) return 0;
  let score = 0;
  if (group(film) && group(film) === group(subtitle)) score += 4;
  if (source(film) && source(subtitle)) score += source(film) === source(subtitle) ? 3 : -3;
  if (editions(film) !== editions(subtitle)) score -= 2;
  return score;
}

/** Within each add-on the ones that fit the film best go first; the add-ons keep their places. */
export function sortByRelease(subtitles, film) {
  if (!film) return subtitles;
  const perAddon = new Map();
  const keyOf = (subtitle) => `${subtitle.addonName || ""}|${subtitle.lang || ""}`;
  for (const subtitle of subtitles) {
    if (!perAddon.has(keyOf(subtitle))) perAddon.set(keyOf(subtitle), []);
    perAddon.get(keyOf(subtitle)).push(subtitle);
  }
  for (const list of perAddon.values()) {
    const scores = new Map(list.map((subtitle) => [subtitle, releaseLikeness(film, subtitle.fileName)]));
    list.sort((a, b) => scores.get(b) - scores.get(a));
  }
  return subtitles.map((subtitle) => perAddon.get(keyOf(subtitle)).shift());
}
