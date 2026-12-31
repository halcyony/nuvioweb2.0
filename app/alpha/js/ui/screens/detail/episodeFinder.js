import { I18n } from "../../../i18n/index.js";

// Long shows: type a number, "s2e5" or a word instead of sliding past hundreds of cards.
export const FINDER_FROM = 13;
const SHOWN = 60;
const t = (key, params, fallback) => I18n.t(key, params, { fallback });
const plain = (text) =>
  String(text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** The episodes a query means, best first. Without a query: the season on screen. */
export function findEpisodes(episodes = [], query = "", season = 1) {
  const text = plain(query).trim();
  if (!text) return episodes.filter((episode) => Number(episode.season) === season);
  const exact = /^s?(\d+)\s*(?:e|x|:)\s*(\d+)$/.exec(text);
  if (exact) {
    return episodes.filter(
      (episode) => Number(episode.season) === Number(exact[1]) && Number(episode.episode) === Number(exact[2])
    );
  }
  const number = /^(?:e|ep|episode)?\s*(\d+)$/.exec(text)?.[1];
  const words = text.split(/\s+/);
  const byWords = episodes.filter((episode) => {
    const own = plain(`${episode.title} ${episode.overview || ""}`);
    return words.every((word) => own.includes(word));
  });
  if (!number) {
    const inTitle = (episode) => (words.every((word) => plain(episode.title).includes(word)) ? 0 : 1);
    return byWords.sort((a, b) => inTitle(a) - inTitle(b));
  }
  // Counted through all seasons, as long shows are often numbered elsewhere.
  const regular = episodes.filter((episode) => Number(episode.season) > 0);
  const byNumber = episodes.filter((episode) => Number(episode.episode) === Number(number));
  const near = (episode) => (Number(episode.season) === season ? 0 : 1);
  return [...new Set([
    ...byNumber.sort((a, b) => near(a) - near(b)),
    regular[Number(number) - 1],
    ...byWords.filter((episode) => plain(episode.title).includes(text))
  ])].filter(Boolean);
}

/** Opens the search over the page. onChoose gets the episode. Returns a way to close it. */
export function openEpisodeFinder({ episodes, season, onChoose, onClose = () => {} }) {
  const label = t("detail_find_episode", {}, "Find an episode");
  const backdrop = document.createElement("div");
  backdrop.className = "nuvio-dialog-backdrop nuvio-dialog-backdrop-enter";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.setAttribute("aria-label", label);
  backdrop.innerHTML = `
    <div class="nuvio-dialog-panel nuvio-dialog-panel-enter episode-finder">
      <div class="episode-finder-top">
        <input class="episode-finder-input" type="text" enterkeyhint="go" autocomplete="off" spellcheck="false">
        <button type="button" class="episode-finder-close"><span class="material-icons" aria-hidden="true">close</span></button>
      </div>
      <div class="episode-finder-list" role="list"></div>
    </div>`;
  const input = backdrop.querySelector("input");
  const list = backdrop.querySelector(".episode-finder-list");
  const cross = backdrop.querySelector(".episode-finder-close");
  input.placeholder = t("detail_find_episode_hint", {}, "Number, S2E5 or a word");
  input.setAttribute("aria-label", label);
  cross.setAttribute("aria-label", t("common.close", {}, "Close"));

  const close = () => {
    if (!backdrop.isConnected) return;
    window.removeEventListener("keydown", onKey, true);
    backdrop.remove();
    if (!document.querySelector(".nuvio-dialog-backdrop")) document.body.classList.remove("nuvio-modal-open");
    onClose();
  };
  const choose = (episode) => {
    close();
    onChoose(episode);
  };
  const draw = () => {
    const found = findEpisodes(episodes, input.value, season).slice(0, SHOWN);
    list.replaceChildren(...found.map((episode) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "episode-finder-row";
      const code = document.createElement("span");
      code.className = "episode-finder-code";
      code.textContent = Number(episode.season) === 0
        ? t("episodes_specials", {}, "Specials")
        : `S${Number(episode.season)} E${Number(episode.episode)}`;
      const name = document.createElement("span");
      name.className = "episode-finder-name";
      name.textContent = episode.title || "";
      row.append(code, name);
      row.addEventListener("click", () => choose(episode));
      return row;
    }));
    if (!found.length) list.textContent = t("detail_find_episode_none", {}, "No episode found");
    list.scrollTop = 0;
  };
  function onKey(event) {
    const back = ["Escape", "GoBack"].includes(event.key) || [10009, 461].includes(event.keyCode);
    const typing = event.target === input;
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    // The page below listens to the same keys.
    event.stopPropagation();
    if (back) {
      event.preventDefault();
      close();
    } else if (step) {
      event.preventDefault();
      const stops = [input, ...list.querySelectorAll("button")];
      const at = Math.max(0, stops.indexOf(document.activeElement));
      stops[Math.max(0, Math.min(stops.length - 1, at + step))].focus();
    } else if (event.key === "Enter" && typing) {
      event.preventDefault();
      if (!event.isComposing) list.querySelector("button")?.click();
    } else if (event.key === "Tab") {
      const stops = [input, cross, ...list.querySelectorAll("button")];
      const at = stops.indexOf(document.activeElement);
      const next = at < 0 ? 0 : at + (event.shiftKey ? -1 : 1);
      event.preventDefault();
      stops[(next + stops.length) % stops.length].focus();
    }
  }
  input.addEventListener("input", draw);
  cross.addEventListener("click", close);
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop) close();
  });
  window.addEventListener("keydown", onKey, true);
  document.body.append(backdrop);
  document.body.classList.add("nuvio-modal-open");
  draw();
  input.focus();
  return close;
}
