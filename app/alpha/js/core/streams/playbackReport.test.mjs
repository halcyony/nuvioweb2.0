import test from "node:test";
import assert from "node:assert/strict";
import { buildPlaybackReport, describePlayback, rememberPlaybackReport, rememberPlaybackReportFailure } from "./playbackReport.js";
import { followPagePlayer, notePlaybackStep, playbackHistoryLines, startPlaybackHistory, tracePlaybackRead } from "./playbackHistory.js";

test("a report includes known formats, device capability and the failure category", () => {
  const url = "https://private.invalid/title?token=secret";
  rememberPlaybackReport(url, {
    container: "matroska",
    video: { codec: "avc1.64000c", playable: true },
    audio: [{ codec: "A_DTS", playable: false }, { codec: "mp4a.40.2", playable: true }],
    subtitles: ["s_text/ass", "s_hdmv/pgs"]
  }, "change-audio");
  rememberPlaybackReportFailure(url, { reason: "http", message: "HTTP 503 for https://private.invalid/secret" });
  const report = buildPlaybackReport(url, {
    navigator: { userAgent: "Mozilla/5.0 (iPhone) Safari/604.1" },
    ManagedMediaSource: { isTypeSupported() {} }
  });
  assert.match(report, /iPhone.*Safari/);
  assert.match(report, /Managed Media Source: yes/);
  assert.match(report, /Matroska/);
  assert.match(report, /H\.264 \(supported\)/);
  assert.match(report, /DTS \(unsupported\), AAC \(supported\)/);
  assert.match(report, /ASS, PGS/);
  assert.match(report, /HTTP 503/);
  assert.doesNotMatch(report, /private|secret|token|604\.1/);
});

test("an unchecked source and untrusted fields never leak into the clipboard text", () => {
  assert.match(buildPlaybackReport("https://private.invalid"), /Source has not been checked/);
  rememberPlaybackReport("bad", {
    container: "https://private.invalid",
    video: { codec: "avc1.https://private.invalid" },
    audio: [{ codec: "user@example.com", language: "token", label: "/home/account" }, { codec: "mp4a.private" }],
    subtitles: ["https://private.invalid"]
  }, "token https://private.invalid");
  rememberPlaybackReportFailure("bad", {
    reason: "file:///home/account",
    message: "Authorization: Bearer secret"
  });
  const report = buildPlaybackReport("bad", { navigator: { userAgent: "private account token" } });
  assert.match(report, /Playback failed/);
  assert.doesNotMatch(report, /private|account|token|https:|file:|bearer|example\.com/i);
});

test("playback history preserves only bounded diagnostic fields across an app switch", async () => {
  const history = await import("./playbackHistory.js");
  const items = new Map();
  const storage = { getItem: (key) => items.get(key), setItem: (key, value) => items.set(key, value) };
  const url = "https://private.invalid/stream?key=secret";
  const stream = { url, name: "Private Movie 2160p x265 AAC usenet", behaviorHints: { videoSize: 12345, headers: { Authorization: "private-token" } } };
  history.startPlaybackHistory(stream, storage);
  for (let i = 0; i < 20; i += 1) history.notePlaybackStep(url, i % 2 ? "next" : "page");
  await history.tracePlaybackRead(url, "check", async (wrap) => {
    const send = wrap(async (target) => ({
      status: target === url ? 200 : 206, redirected: target === url,
      url: "https://private.invalid/static/download_failed.mp4?key=secret",
      headers: new Headers({ "content-range": "bytes 0-9/123456", "x-private": "private-token" })
    }));
    const init = { method: "GET", headers: { Range: "bytes=0-9", Authorization: "private-token" } };
    await send(url, init);
    await send("https://private.invalid/static/download_failed.mp4?key=secret", init);
    throw Object.assign(new Error("https://private.invalid/secret"), { reason: "notice" });
  }).catch(() => {});
  history.notePlaybackStep(url, "outplayer");
  const saved = [...items.values()][0];
  const report = buildPlaybackReport(url, { sessionStorage: storage });
  assert.equal(JSON.parse(saved).steps.length, 20);
  assert.match(report, /copy 1.*2160p.*HEVC.*AAC.*123456 bytes.*Usenet/);
  assert.match(report, /first answer 200.*redirected yes.*second answer 206.*Range honoured yes/);
  assert.match(report, /failure clip: unknown/);
  assert.match(report, /Handed to Outplayer: copy 1$/);
  assert.doesNotMatch(saved + report, /private|secret|Authorization|https|bytes=0-9/i);
});

test("a response hidden by the browser has no invented status", async () => {
  const history = await import("./playbackHistory.js");
  const items = new Map();
  const storage = { getItem: (key) => items.get(key), setItem: (key, value) => items.set(key, value) };
  const url = "https://opaque.invalid/file";
  history.startPlaybackHistory({ url }, storage);
  await history.tracePlaybackRead(url, "check", (wrap) => wrap(async () => ({ status: 0 }))(url, { headers: { Range: "bytes=0-9" } }));
  assert.match(history.playbackHistoryLines({ sessionStorage: storage }).join("\n"), /first answer hidden by the browser/);
});

test("a third response can honour Range without replacing the reported second status", async () => {
  const { startPlaybackHistory, tracePlaybackRead, playbackHistoryLines } = await import("./playbackHistory.js");
  const data = new Map();
  const storage = { getItem: (key) => data.get(key), setItem: (key, value) => data.set(key, value) };
  const url = "https://fixture.invalid/play";
  const first = "https://fixture.invalid/first", second = "https://fixture.invalid/second";
  startPlaybackHistory({ url }, storage);
  await tracePlaybackRead(url, "check", async (wrap) => {
    const send = wrap(async (input) => input === second
      ? { status: 206, redirected: false }
      : { status: 200, redirected: true, url: input === url ? first : second });
    const init = { headers: { Range: "bytes=0-9" } };
    for (const target of [url, first, second]) await send(target, init);
  });
  assert.match(playbackHistoryLines({ sessionStorage: storage }).join("\n"), /first answer 200.*second answer 200.*Range honoured yes/);
});

test("codecs are read from names that glue the channels on, and every failure clip is named", async () => {
  const { startPlaybackHistory, tracePlaybackRead, playbackHistoryLines } = await import("./playbackHistory.js");
  const data = new Map();
  const storage = { getItem: (key) => data.get(key), setItem: (key, value) => data.set(key, value) };
  for (const [name, claimed] of [["Film.2160p.WEB.DDP5.1.H.265", "HEVC, E-AC-3"], ["Film.1080p.WEB.x264.AAC2.0", "H.264, AAC"], ["Film.1080p.DD5.1.H.264", "H.264, AC-3"]]) {
    startPlaybackHistory({ url: "https://fixture.invalid/play", name }, storage);
    await tracePlaybackRead("https://fixture.invalid/play", "check", async () => {
      throw Object.assign(new Error("downloading"), { reason: "notice" });
    }).catch(() => {});
    const text = playbackHistoryLines({ sessionStorage: storage }).join("\n");
    assert.ok(text.includes(claimed + " |"), text);
    assert.match(text, /failure clip: downloading/);
  }
});

test("what is playing names the sound track in use, not the first one found", () => {
  const url = "https://example.invalid/two-tracks.mkv";
  rememberPlaybackReport(url, {
    container: "matroska",
    video: { codec: "hvc1.2.4.L153", playable: true },
    audio: [{ codec: "ec-3", convertible: true }, { codec: "mp4a.40.2", playable: true }],
    subtitles: []
  }, "audio-converted");
  assert.deepEqual(describePlayback(url, { codec: "ec-3", converted: true }), {
    parts: ["Matroska", "HEVC", "E-AC-3"], soundConverted: true
  });
  assert.deepEqual(describePlayback(url, { codec: "mp4a.40.2", converted: false }), {
    parts: ["Matroska", "HEVC", "AAC"], soundConverted: false
  });
  assert.deepEqual(describePlayback("https://example.invalid/unknown"), { parts: [], soundConverted: false });
});

test("TrueHD has its name, and a copy still being fetched is not called hidden", async () => {
  const url = "https://files.example.invalid/film.mkv";
  rememberPlaybackReport(url, { container: "matroska", video: { codec: "hvc1.2", playable: true }, audio: [{ codec: "mlpa", playable: false }] }, "no-sound");
  assert.match(buildPlaybackReport(url), /Audio: TrueHD \(unsupported\)/);

  const kept = new Map();
  const sessionStorage = { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value) };
  startPlaybackHistory({ url }, sessionStorage);
  let answer;
  const read = tracePlaybackRead(url, "check", (wrap) => wrap(() => new Promise((resolve) => { answer = resolve; }))(url, { headers: { Range: "bytes=0-1" } }));
  assert.match(playbackHistoryLines({ sessionStorage }).join("\n"), /Check, still waiting for the first answer/);
  answer({ status: 0 });
  await read;
  assert.match(playbackHistoryLines({ sessionStorage }).join("\n"), /first answer hidden by the browser/);
});

test("the report says how a film in the page player is doing, also after it is taken down", () => {
  const url = "https://files.example.invalid/heavy.mkv";
  const kept = new Map();
  const sessionStorage = { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value) };
  startPlaybackHistory({ url }, sessionStorage);
  const now = { seconds: 21.04, megabytes: 12, speed: 0.61, needs: 7.9, reads: 12, waiting: 1.5, video: 1.2, audio: 1.4, audioFrom: 0.02, ready: 2, paused: false };
  notePlaybackStep(url, "page", "playing");
  const stop = followPagePlayer(url, () => now);
  const text = () => playbackHistoryLines({ sessionStorage }).join("\n");
  assert.match(text(), /after 21\.04 s: read 12 MB in 12 reads at 0\.61 MB\/s \(film needs 7\.9 MB\/s\), retries 0, now waiting 1\.5 s for data/);
  now.megabytes = 20;
  assert.match(text(), /read 20 MB/);
  stop();
  now.megabytes = 99;
  assert.match(text(), /read 20 MB/);
  assert.match(text(), /picture 1\.2 s \(from 0\), sound 1\.4 s \(from 0\.02\), position 0 s, state 2, not paused, sound passed on, parts 0/);
});
