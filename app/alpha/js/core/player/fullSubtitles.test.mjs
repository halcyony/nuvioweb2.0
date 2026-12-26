import test from "node:test";
import assert from "node:assert/strict";
import { fullSubtitleScore, isPartialSubtitleName, withFullSubtitles } from "./fullSubtitles.js";

test("an account set to no subtitles still gets English here", () => {
  for (const language of ["off", "none", "forced", ""]) {
    const result = withFullSubtitles({ subtitlesEnabled: false, subtitleStyle: { preferredLanguage: language, useForcedSubtitles: true } });
    assert.equal(result.subtitlesEnabled, true);
    assert.equal(result.subtitleStyle.preferredLanguage, "en");
    assert.equal(result.subtitleStyle.useForcedSubtitles, false);
  }
});

test("a chosen language is kept, and the switch turns it all off", () => {
  assert.equal(withFullSubtitles({ subtitleStyle: { preferredLanguage: "zh" } }).subtitleStyle.preferredLanguage, "zh");
  const off = { webFullSubtitles: false, subtitlesEnabled: false };
  assert.equal(withFullSubtitles(off), off);
});

test("full with signs and songs beats plain, hearing impaired, signs only and commentary", () => {
  const names = ["Commentary", "Signs & Songs", "English [SDH]", "English", "Full Subtitles", "Dialogue + Signs & Songs"];
  const scores = names.map((name) => fullSubtitleScore({ name }));
  assert.deepEqual(scores, [...scores].sort((a, b) => a - b));
  assert.equal(new Set(scores).size, names.length);
});

test("signs-only names are partial; full ones that mention signs are not", () => {
  assert.ok(isPartialSubtitleName("Signs/Songs"));
  assert.ok(isPartialSubtitleName("English (Forced)"));
  assert.ok(!isPartialSubtitleName("Full (Dialogue, Signs & Songs)"));
  assert.ok(!isPartialSubtitleName("English"));
});
