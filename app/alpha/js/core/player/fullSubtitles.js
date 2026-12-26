// "Always show full subtitles": this browser shows subtitles for every word by
// default, even when the account's own setting is off or only covers foreign
// parts. It is this browser's habit and is never written back to the account.

const NOT_A_LANGUAGE = new Set(["", "off", "none", "forced"]);

export function withFullSubtitles(settings = {}) {
  if (settings.webFullSubtitles === false) return settings;
  const style = settings.subtitleStyle || {};
  const chosen = String(style.preferredLanguage || settings.subtitleLanguage || "").trim().toLowerCase();
  const second = String(style.secondaryPreferredLanguage || settings.secondarySubtitleLanguage || "").trim().toLowerCase();
  const language = NOT_A_LANGUAGE.has(chosen) ? "en" : style.preferredLanguage || settings.subtitleLanguage;
  const secondLanguage = second === "forced" ? "off" : style.secondaryPreferredLanguage || settings.secondarySubtitleLanguage;
  return {
    ...settings,
    subtitlesEnabled: true,
    subtitleLanguage: language,
    secondarySubtitleLanguage: secondLanguage,
    useForcedSubtitles: false,
    subtitleStyle: { ...style, preferredLanguage: language, secondaryPreferredLanguage: secondLanguage, useForcedSubtitles: false }
  };
}

/** Everything said in the film, whatever else the track's name mentions. */
export function saysFullDialogue(name = "") {
  return /\b(full|complete|dialogues?|dialogs?)\b/i.test(String(name));
}

/** Only signs, songs or foreign parts: not a full subtitle. */
export function isPartialSubtitleName(name = "") {
  const text = String(name);
  if (saysFullDialogue(text)) return false;
  return /\b(signs?|songs?|karaoke|foreign (?:parts?|only)|forced)\b/i.test(text);
}

/**
 * Higher is better. A full track with signs and songs comes first, then a
 * plain one, then one written for the hard of hearing (every word, plus
 * sounds), and commentary last.
 */
export function fullSubtitleScore({ name = "", hearingImpaired = false } = {}) {
  const text = String(name);
  let score = 10;
  if (saysFullDialogue(text)) score += 3;
  if (/\b(signs?|songs?)\b/i.test(text) && saysFullDialogue(text)) score += 2;
  if (hearingImpaired || /\b(sdh|cc|hearing|hoh)\b/i.test(text)) score -= 2;
  if (/\b(dubtitles?)\b/i.test(text)) score -= 1;
  if (/\bcommentary\b/i.test(text)) score -= 20;
  if (isPartialSubtitleName(text)) score -= 10;
  return score;
}
