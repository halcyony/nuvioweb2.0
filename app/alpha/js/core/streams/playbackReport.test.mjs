import test from "node:test";
import assert from "node:assert/strict";
import { buildPlaybackReport, rememberPlaybackReport, rememberPlaybackReportFailure } from "./playbackReport.js";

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
