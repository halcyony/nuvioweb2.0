import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync, gzipSync } from "node:zlib";
import { assToVtt, decodeSubtitle, fetchSubtitleFile, openSubtitleBytes, releaseLikeness, sortByRelease } from "./subtitleFile.js";

const SRT = "1\n00:00:01,000 --> 00:00:02,500\nA line\n\n2\n00:00:03,000 --> 00:00:04,000\nAnother\n";
const ASS = `[Script Info]
ScriptType: v4.00+

[V4+ Styles]
Format: Name, Fontname
Style: Default,Arial

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:05.00,0:00:06.50,Default,,0,0,0,,{\\i1}Later{\\i0}, with a comma\\NSecond row
Dialogue: 0,0:00:01.20,0:00:02.00,Default,,0,0,0,,First
Comment: 0,0:00:01.20,0:00:02.00,Default,,0,0,0,,Not said
Dialogue: 0,0:00:01.00,0:00:02.00,Sign,,0,0,0,,{\\p1}m 0 0 l 10 10{\\p0}
`;
const bytes = (text) => new TextEncoder().encode(text);
const zip = (name, data, { packed = true } = {}) => {
  const body = packed ? deflateRawSync(data) : Buffer.from(data);
  const title = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(title.length, 26);
  const entry = Buffer.alloc(46);
  entry.writeUInt32LE(0x02014b50, 0);
  entry.writeUInt16LE(packed ? 8 : 0, 10);
  entry.writeUInt32LE(body.length, 20);
  entry.writeUInt16LE(title.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(30 + title.length + body.length, 16);
  return new Uint8Array(Buffer.concat([local, title, body, entry, title, end]));
};

test("SRT, WebVTT and ASS are told apart by what is in them", async () => {
  assert.deepEqual(await openSubtitleBytes(bytes(SRT)), { text: SRT, format: "SRT", lines: 2 });
  const vtt = await openSubtitleBytes(bytes("\ufeffWEBVTT\n\n00:01.000 --> 00:02.000\nA line\n"));
  assert.deepEqual([vtt.format, vtt.lines, vtt.text.startsWith("WEBVTT")], ["VTT", 1, true]);
  const ass = await openSubtitleBytes(bytes(ASS));
  assert.deepEqual([ass.format, ass.lines], ["ASS", 2]);
  assert.equal(ass.text, "WEBVTT\n\n00:00:01.200 --> 00:00:02.000\nFirst\n\n00:00:05.000 --> 00:00:06.500\n{\\i1}Later{\\i0}, with a comma\nSecond row");
  // Windows line ends, and the older SSA with its own order of fields.
  assert.match(assToVtt("[Events]\r\nFormat: Marked, Start, End, Style, Text\r\nDialogue: Marked=0,1:02:03.45,1:02:04.00,Default,Hi, you\r\n"), /01:02:03\.450 --> 01:02:04\.000\nHi, you$/);
});

test("packed files open", async () => {
  for (const data of [new Uint8Array(gzipSync(SRT)), zip("film.srt", SRT), zip("film.srt", SRT, { packed: false })]) {
    assert.deepEqual(await openSubtitleBytes(data), { text: SRT, format: "SRT", lines: 2 });
  }
  await assert.rejects(openSubtitleBytes(zip("read-me.txt", "no")), { reason: "packed" });
  for (const huge of [new Uint8Array(gzipSync(Buffer.alloc(21e6, 65))), zip("film.srt", Buffer.alloc(21e6, 65))]) {
    await assert.rejects(openSubtitleBytes(huge), { reason: "too large" });
  }
});

test("older encodings follow the language, damaged UTF-8 stays UTF-8", () => {
  assert.equal(decodeSubtitle(Uint8Array.from([0xc4, 0xe3, 0xba, 0xc3]), "chi"), "你好");
  assert.equal(decodeSubtitle(Uint8Array.from([0xa7, 0x41, 0xa6, 0x6e]), "zht"), "你好");
  assert.equal(decodeSubtitle(Uint8Array.from([0x63, 0x61, 0x66, 0xe9]), "fre"), "café");
  const damaged = bytes("你好".repeat(40));
  damaged[4] = 0xff;
  assert.match(decodeSubtitle(damaged, "chi"), /好你好$/);
  assert.equal(decodeSubtitle(Uint8Array.from([0xff, 0xfe, 0x41, 0])), "\ufeffA".slice(1));
});

test("what is no subtitle says why", async () => {
  for (const [body, reason] of [["<html>Sign in</html>", "not a subtitle"], ['{"error":"limit"}', "not a subtitle"], ["", "empty"], ["hello", "unknown format"]]) {
    await assert.rejects(openSubtitleBytes(bytes(body)), { reason }, body);
  }
});

test("a refused, missing or silent file says so, and the film's own headers are only a second try", async () => {
  const asked = [];
  const answer = (...answers) => async (_url, { headers, signal }) => {
    asked.push(Object.keys(headers).length);
    const next = answers.shift();
    if (next === "silent") return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new DOMException("", "AbortError"))));
    if (next instanceof Error) throw next;
    return next;
  };
  const headers = { Referer: "x" };
  assert.equal((await fetchSubtitleFile("u", { headers, fetchImpl: answer(new Response(SRT)) })).lines, 2);
  assert.deepEqual(asked.splice(0), [0]);
  assert.equal((await fetchSubtitleFile("u", { headers, fetchImpl: answer(new TypeError("Load failed"), new Response(SRT)) })).lines, 2);
  assert.deepEqual(asked.splice(0), [0, 1]);
  await assert.rejects(fetchSubtitleFile("u", { fetchImpl: answer(new TypeError("Load failed")) }), { reason: "blocked" });
  await assert.rejects(fetchSubtitleFile("u", { fetchImpl: answer(new Response("", { status: 404 })) }), { reason: "HTTP 404" });
  await assert.rejects(fetchSubtitleFile("u", { fetchImpl: answer("silent"), waitMs: 5 }), { reason: "no answer" });
});

test("names made for the same release go first, each add-on keeping its places", () => {
  const film = "Some.Film.2020.2160p.UHD.BluRay.x265-GRP.mkv";
  assert.ok(releaseLikeness(film, "Some.Film.2020.1080p.BluRay.x264-GRP.srt") > releaseLikeness(film, "Some.Film.2020.1080p.BluRay.x264-OTHER.srt"));
  assert.ok(releaseLikeness(film, "Some Film 2020 WEB-DL") < 0);
  assert.ok(releaseLikeness(film, "Some.Film.2020.EXTENDED.BluRay-GRP") < releaseLikeness(film, "Some.Film.2020.BluRay-GRP"));
  assert.equal(releaseLikeness(film, ""), 0);
  const list = [
    { addonName: "A", lang: "en", fileName: "Some.Film.WEB-DL-X" }, { addonName: "B", lang: "en", fileName: "" },
    { addonName: "A", lang: "en", fileName: "Some.Film.BluRay-X" }, { addonName: "A", lang: "fr", fileName: "Some.Film.WEB-DL" },
    { addonName: "A", lang: "en", fileName: "Some.Film.BluRay-GRP" }
  ];
  assert.deepEqual(sortByRelease(list, film).map(({ addonName, lang, fileName }) => `${addonName}${lang} ${fileName}`), [
    "Aen Some.Film.BluRay-GRP", "Ben ", "Aen Some.Film.BluRay-X", "Afr Some.Film.WEB-DL", "Aen Some.Film.WEB-DL-X"
  ]);
  assert.equal(sortByRelease(list, ""), list);
});
