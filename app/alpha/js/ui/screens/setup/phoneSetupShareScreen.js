// Settings > "Set up another phone": what goes along, then the QR code and
// link that carry it.

import { QrCodeGenerator } from "../../../core/qr/qrCodeGenerator.js";
import {
  createSetupData,
  describeOwnSetup,
  listShareableAddons
} from "../../../core/setup/phoneSetupService.js";
import { buildSetupLink, COMFORTABLE_QR_LENGTH } from "../../../core/setup/setupLink.js";
import { Router } from "../../navigation/router.js";
import { ScreenUtils } from "../../navigation/screen.js";
import { bindSetupLinkBox, escapeHtml, renderSetupLinkBox, t } from "./setupLinkBox.js";

export const PhoneSetupShareScreen = {
  async mount() {
    this.container = document.getElementById("phoneSetupShare");
    ScreenUtils.show(this.container);
    this.onClickBound = this.onClick.bind(this);
    this.onChangeBound = this.onChange.bind(this);
    this.container.addEventListener("click", this.onClickBound);
    this.container.addEventListener("change", this.onChangeBound);
    this.addons = null;
    this.link = "";
    this.phase = "list";
    this.render();
    const addons = await listShareableAddons();
    if (Router.getCurrent() !== "phoneSetupShare") return;
    this.addons = addons;
    this.included = new Set(addons.filter((addon) => addon.shareable).map((addon) => addon.url));
    this.render();
  },

  renderWarning() {
    return `<p class="phone-setup-warning">${escapeHtml(
      t(
        "phone_setup_share_warning",
        {},
        "Anyone with this link can use your add-ons. Only open it on your own devices."
      )
    )}</p>`;
  },

  renderAddon(addon, index) {
    const note = !addon.shareable
      ? t("phone_setup_share_not_secure", {}, "Stays here: its address is not secure (https).")
      : addon.personal
        ? t(
            "phone_setup_share_personal",
            {},
            "Recommendations follow this address, not the new phone's history."
          )
        : addon.enabled
          ? ""
          : t("phone_setup_share_addon_off", {}, "Turned off here, and stays off there.");
    return `
      <label class="phone-setup-row">
        <span class="phone-setup-row-copy">
          <span class="phone-setup-row-title">${escapeHtml(addon.name)}</span>
          ${note ? `<span class="phone-setup-row-note">${escapeHtml(note)}</span>` : ""}
        </span>
        <input class="phone-setup-switch focusable" type="checkbox" role="switch" data-addon-index="${index}"
          ${this.included.has(addon.url) ? "checked" : ""} ${addon.shareable ? "" : "disabled"} />
      </label>`;
  },

  renderAlsoIncluded() {
    const { collectionCount, hasTmdbKey } = describeOwnSetup();
    const lines = [
      collectionCount
        ? t("phone_setup_share_tiles", { count: collectionCount }, "Your tiles ({{count}} groups) and the order of the home page")
        : t("phone_setup_share_home", {}, "The order of the home page"),
      t("phone_setup_share_settings", {}, "Look, playback and subtitle settings"),
      ...(hasTmdbKey ? [t("phone_setup_share_tmdb", {}, "Your TMDB key")] : [])
    ];
    return `<ul class="phone-setup-list">${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>`;
  },

  renderList() {
    if (!this.addons) {
      return `<p class="phone-setup-status" role="status">${escapeHtml(
        t("phone_setup_share_loading", {}, "Reading your add-ons…")
      )}</p>`;
    }
    const making = this.phase === "making";
    return `
      <p>${escapeHtml(
        t(
          "phone_setup_share_intro",
          {},
          "Give a new phone the same add-ons, tiles and look. It signs in to its own Nuvio account and keeps its own watchlist and history."
        )
      )}</p>
      <h2>${escapeHtml(t("phone_setup_share_addons", {}, "Add-ons that go along"))}</h2>
      <div class="phone-setup-card">${
        this.addons.map((addon, index) => this.renderAddon(addon, index)).join("") ||
        `<p class="phone-setup-row">${escapeHtml(t("phone_setup_share_no_addons", {}, "You have no add-ons yet."))}</p>`
      }</div>
      <h2>${escapeHtml(t("phone_setup_share_also", {}, "Also goes along"))}</h2>
      ${this.renderAlsoIncluded()}
      <p class="phone-setup-small">${escapeHtml(
        t(
          "phone_setup_share_never",
          {},
          "Never included: your sign-in, e-mail, profiles, watch history, watchlist, and Trakt, SIMKL or debrid accounts."
        )
      )}</p>
      ${this.renderWarning()}
      ${
        this.phase === "failed"
          ? `<p class="phone-setup-problem" role="alert">${escapeHtml(
              t("phone_setup_share_failed", {}, "The link could not be made. Check your connection and try again.")
            )}</p>`
          : ""
      }
      <button class="phone-setup-button focusable" type="button" data-action="make" ${making ? "disabled" : ""}>${escapeHtml(
        making
          ? t("phone_setup_share_making", {}, "Making the link…")
          : t("phone_setup_share_make", {}, "Make the QR code and link")
      )}</button>
      ${renderSetupLinkBox()}`;
  },

  renderLink() {
    const fitsQr = this.link.length <= COMFORTABLE_QR_LENGTH;
    const steps = [
      fitsQr
        ? t("phone_setup_share_step_scan", {}, "On the new phone, open the Camera and point it at this code.")
        : t("phone_setup_share_step_send", {}, "Send the link to the new phone and open it there in Safari."),
      t("phone_setup_share_step_sign_in", {}, "Sign in with the new phone's own Nuvio account, or create one."),
      t("phone_setup_share_step_apply", {}, "Tap Set up this phone.")
    ];
    return `
      ${
        fitsQr
          ? `<canvas class="phone-setup-qr" role="img" aria-label="${escapeHtml(
              t("phone_setup_share_qr_label", {}, "QR code of the setup link")
            )}"></canvas>`
          : `<p class="phone-setup-note">${escapeHtml(
              t(
                "phone_setup_share_no_qr",
                {},
                "Your setup is too long for a QR code that scans easily, so send the link instead."
              )
            )}</p>`
      }
      <div class="phone-setup-actions">
        ${
          typeof globalThis.navigator?.share === "function"
            ? `<button class="phone-setup-button focusable" type="button" data-action="share">${escapeHtml(
                t("phone_setup_share_send", {}, "Share link")
              )}</button>`
            : ""
        }
        <button class="phone-setup-button is-secondary focusable" type="button" data-action="copy">${escapeHtml(
          t("phone_setup_share_copy", {}, "Copy link")
        )}</button>
      </div>
      <p class="phone-setup-status" role="status"></p>
      ${this.renderWarning()}
      <ol class="phone-setup-steps">${steps.map((text) => `<li>${escapeHtml(text)}</li>`).join("")}</ol>
      <button class="phone-setup-button is-secondary focusable" type="button" data-action="change">${escapeHtml(
        t("phone_setup_share_change", {}, "Change what goes along")
      )}</button>`;
  },

  render() {
    this.container.innerHTML = `
      <main class="phone-setup-screen">
        <button class="settings-section-back focusable" type="button" data-action="back"
          aria-label="${escapeHtml(t("common.back", {}, "Back"))}">
          <svg class="settings-section-back-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m15 6-6 6 6 6"></path></svg>
        </button>
        <h1>${escapeHtml(t("phone_setup_share_title", {}, "Set up another phone"))}</h1>
        ${this.phase === "link" ? this.renderLink() : this.renderList()}
      </main>`;
    const canvas = this.container.querySelector(".phone-setup-qr");
    if (canvas) this.drawQr(canvas);
    bindSetupLinkBox(this.container);
    ScreenUtils.indexFocusables(this.container);
    ScreenUtils.setInitialFocus(this.container);
  },

  drawQr(canvas) {
    try {
      QrCodeGenerator.generate(canvas, this.link, 1200, { level: "L" });
    } catch (error) {
      console.warn("Setup QR code could not be drawn", error?.message);
      canvas.remove();
    }
  },

  showStatus(text) {
    const status = this.container.querySelector(".phone-setup-status");
    if (status) status.textContent = text;
  },

  async makeLink() {
    this.phase = "making";
    this.render();
    try {
      const data = await createSetupData({ includedUrls: [...this.included] });
      this.link = buildSetupLink(globalThis.location.origin, data);
      this.phase = "link";
    } catch (error) {
      console.warn("Setup link could not be made", error?.message);
      this.phase = "failed";
    }
    if (Router.getCurrent() !== "phoneSetupShare") return;
    this.render();
    if (this.phase === "link") this.container.scrollTop = globalThis.document.documentElement.scrollTop = 0;
  },

  async copyLink() {
    try {
      await globalThis.navigator.clipboard.writeText(this.link);
      this.showStatus(t("phone_setup_share_copied", {}, "Link copied."));
    } catch {
      // No clipboard access: show the link so it can be selected by hand.
      this.showStatus(this.link);
    }
  },

  onChange(event) {
    const addon = this.addons?.[Number(event.target?.dataset?.addonIndex)];
    if (!addon) return;
    if (event.target.checked) this.included.add(addon.url);
    else this.included.delete(addon.url);
  },

  async onClick(event) {
    const action = event.target.closest?.("[data-action]")?.dataset.action;
    if (action === "back") await Router.back();
    if (action === "make") await this.makeLink();
    if (action === "copy") await this.copyLink();
    // Closing the share sheet without choosing rejects; nothing went wrong.
    if (action === "share") await globalThis.navigator.share({ url: this.link }).catch(() => {});
    if (action === "change") {
      this.phase = "list";
      this.link = "";
      this.render();
    }
  },

  onKeyDown(event) {
    if (event.target?.matches?.("input[type='text']") && ![38, 40].includes(event.keyCode)) return;
    ScreenUtils.handleDpadNavigation(event, this.container);
  },

  cleanup() {
    this.container?.removeEventListener("click", this.onClickBound);
    this.container?.removeEventListener("change", this.onChangeBound);
    this.link = "";
    ScreenUtils.hide(this.container);
  }
};
