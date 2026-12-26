// "Ready to set up": the other end of a setup link, shown after sign-in.

import { resolveExperienceRoute } from "../../../core/profile/experienceModeRouting.js";
import { ProfileManager } from "../../../core/profile/profileManager.js";
import {
  clearPendingSetup,
  getPendingSetupErrorCode,
  readPendingSetup
} from "../../../core/setup/pendingSetup.js";
import {
  applySetup,
  inspectAccount,
  isPersonalRecommendationAddon
} from "../../../core/setup/phoneSetupService.js";
import { I18n } from "../../../i18n/index.js";
import { getBrowserExternalPlayerPlatform } from "../../components/browserExternalPlayer.js";
import { isAppInstalled } from "../../components/browserInstallPrompt.js";
import { Router } from "../../navigation/router.js";
import { ScreenUtils } from "../../navigation/screen.js";
import { ThemeManager } from "../../theme/themeManager.js";
import { bindSetupLinkBox, escapeHtml, renderSetupLinkBox, setupLinkProblem, t } from "./setupLinkBox.js";

const STEPS = ["read", "addons", "tiles", "look", "check"];

function stepLabel(step) {
  return {
    read: t("phone_setup_step_read", {}, "Opening your account"),
    addons: t("phone_setup_step_addons", {}, "Adding the add-ons"),
    tiles: t("phone_setup_step_tiles", {}, "Adding the tiles"),
    look: t("phone_setup_step_look", {}, "Copying the look and settings"),
    check: t("phone_setup_step_check", {}, "Checking that everything was saved")
  }[step];
}

// A link names its own add-ons, so the address behind each name is shown too.
function hostName(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

export const PhoneSetupScreen = {
  async mount(params = {}) {
    // Opened from Home to paste a link, rather than by opening one.
    this.asksForLink = params.paste === true;
    this.container = document.getElementById("phoneSetup");
    ScreenUtils.show(this.container);
    this.onClickBound = this.onClick.bind(this);
    this.container.addEventListener("click", this.onClickBound);
    this.replace = false;
    this.account = null;
    await this.openPending();
  },

  async openPending() {
    this.setup = await readPendingSetup().catch(() => null);
    await this.checkAccount();
  },

  show(phase) {
    this.phase = phase;
    if (Router.getCurrent() === "phoneSetup") this.render();
  },

  async checkAccount() {
    if (!this.setup) {
      this.show(this.asksForLink ? "paste" : "broken");
      return;
    }
    this.show("checking");
    try {
      this.account = await inspectAccount(this.setup);
      this.show("ready");
    } catch (error) {
      console.warn("Setup could not read the account", error?.cause?.message || error?.message);
      this.show("unreadable");
    }
  },

  async apply() {
    this.activeStep = STEPS[0];
    this.show("working");
    try {
      this.result = await applySetup(this.setup, {
        replace: this.replace,
        onStep: (step) => {
          this.activeStep = step;
          this.show("working");
        }
      });
      clearPendingSetup();
      ThemeManager.apply();
      await I18n.init();
      I18n.apply();
      this.show("done");
    } catch (error) {
      console.warn(error?.message, error?.cause?.message || "");
      this.show("failed");
    }
  },

  renderReady() {
    const { addons } = this.setup;
    const choice = (value, title, note) => `
      <label class="phone-setup-row">
        <span class="phone-setup-row-copy">
          <span class="phone-setup-row-title">${escapeHtml(title)}</span>
          <span class="phone-setup-row-note">${escapeHtml(note)}</span>
        </span>
        <input class="focusable" type="radio" name="phone-setup-mode" data-action="choose" value="${value}"
          ${this.replace === (value === "replace") ? "checked" : ""} />
      </label>`;
    return `
      <h1>${escapeHtml(t("phone_setup_ready_title", {}, "Ready to set up"))}</h1>
      <p>${escapeHtml(
        t(
          "phone_setup_ready_intro",
          {},
          "This account gets the add-ons, tiles and look from the other phone. Your watchlist and history stay your own."
        )
      )}</p>
      <h2>${escapeHtml(t("phone_setup_ready_addons", { count: addons.length }, "Add-ons ({{count}})"))}</h2>
      <ul class="phone-setup-list">${addons
        .map(
          (addon) => `<li>${escapeHtml(addon.label)}<span class="phone-setup-row-note">${escapeHtml(hostName(addon.url))}</span>${
            isPersonalRecommendationAddon(`${addon.name} ${addon.label}`)
              ? `<span class="phone-setup-row-note">${escapeHtml(
                  t(
                    "phone_setup_share_personal",
                    {},
                    "Recommendations follow this address, not the new phone's history."
                  )
                )}</span>`
              : ""
          }</li>`
        )
        .join("")}</ul>
      <p class="phone-setup-small">${escapeHtml(this.describeRest())}</p>
      ${
        this.account.hasOwnContent
          ? `<h2>${escapeHtml(t("phone_setup_ready_existing", {}, "This account already has things in it"))}</h2>
            <div class="phone-setup-card">
              ${choice(
                "add",
                t("phone_setup_ready_add", {}, "Add to what's here"),
                t("phone_setup_ready_add_note", {}, "Keeps every add-on and tile you have. The look becomes the other phone's.")
              )}
              ${choice(
                "replace",
                t("phone_setup_ready_replace", {}, "Replace"),
                t("phone_setup_ready_replace_note", {}, "Removes this account's own add-ons and tiles first.")
              )}
            </div>`
          : ""
      }
      <p class="phone-setup-small">${escapeHtml(
        t("phone_setup_ready_trust", {}, "Only go on if this link came from your own phone.")
      )}</p>
      <button class="phone-setup-button focusable" type="button" data-action="apply">${escapeHtml(
        t("phone_setup_ready_apply", {}, "Set up this phone")
      )}</button>
      ${this.renderDecline()}`;
  },

  describeRest() {
    return this.setup.tmdbKey
      ? t("phone_setup_ready_rest_key", {}, "Also copied: tiles, home rows, look, language and playback settings, and the TMDB key if this account has none.")
      : t("phone_setup_ready_rest", {}, "Also copied: tiles, home rows, look, language and playback settings.");
  },

  renderDecline() {
    return `<button class="phone-setup-button is-quiet focusable" type="button" data-action="decline">${escapeHtml(
      t("phone_setup_decline", {}, "Don't use this link")
    )}</button>`;
  },

  renderWorking() {
    const active = STEPS.indexOf(this.activeStep);
    return `
      <h1>${escapeHtml(t("phone_setup_working_title", {}, "Setting up…"))}</h1>
      <p>${escapeHtml(t("phone_setup_working_note", {}, "Keep this page open. It takes a few seconds."))}</p>
      <ol class="phone-setup-progress" role="status">${STEPS.map(
        (step, index) => `<li class="${index < active ? "is-done" : index === active ? "is-active" : ""}">${escapeHtml(
          stepLabel(step)
        )}</li>`
      ).join("")}</ol>`;
  },

  renderRetry(action, message) {
    return `
      <h1>${escapeHtml(t("phone_setup_failed_title", {}, "Not finished yet"))}</h1>
      <p class="phone-setup-problem" role="alert">${escapeHtml(message)}</p>
      <button class="phone-setup-button focusable" type="button" data-action="${action}">${escapeHtml(
        t("phone_setup_retry", {}, "Try again")
      )}</button>
      ${this.renderDecline()}`;
  },

  renderDone() {
    const unreachable = this.result?.unreachableAddons || [];
    const showInstall = getBrowserExternalPlayerPlatform() === "ios" && !isAppInstalled();
    const installSteps = [
      t("pwa_install_step_menu", {}, "Tap the three dots in the Safari browser"),
      t("pwa_install_step_share", {}, "Tap Share"),
      t("pwa_install_step_add", {}, "Scroll and choose Add to Home Screen"),
      t("pwa_install_step_open", {}, "Tap Add, then open Nuvio from your Home Screen")
    ];
    return `
      <h1>${escapeHtml(t("phone_setup_done_title", {}, "All set"))}</h1>
      <p>${escapeHtml(
        t(
          "phone_setup_done_body",
          {},
          "Everything is saved in this Nuvio account. Any other device gets it by signing in to the same account."
        )
      )}</p>
      ${
        unreachable.length
          ? `<p class="phone-setup-note">${escapeHtml(
              t(
                "phone_setup_done_unreachable",
                { names: unreachable.join(", ") },
                "Added, but not answering right now: {{names}}. Its rows appear once it does."
              )
            )}</p>`
          : ""
      }
      ${
        showInstall
          ? `<h2>${escapeHtml(t("phone_setup_done_install", {}, "Put Nuvio on the Home Screen"))}</h2>
            <ol class="phone-setup-steps">${installSteps.map((text) => `<li>${escapeHtml(text)}</li>`).join("")}</ol>
            <p class="phone-setup-small">${escapeHtml(
              t(
                "phone_setup_done_install_note",
                {},
                "The new icon may ask you to sign in once more. Use the same account and everything is there."
              )
            )}</p>`
          : ""
      }
      <button class="phone-setup-button focusable" type="button" data-action="home">${escapeHtml(
        t("phone_setup_done_home", {}, "Go to the home page")
      )}</button>`;
  },

  renderBroken() {
    return `
      <h1>${escapeHtml(t("phone_setup_broken_title", {}, "This link did not work"))}</h1>
      <p class="phone-setup-problem" role="alert">${escapeHtml(setupLinkProblem(getPendingSetupErrorCode()))}</p>
      ${renderSetupLinkBox()}
      <button class="phone-setup-button is-secondary focusable" type="button" data-action="decline">${escapeHtml(
        t("phone_setup_broken_continue", {}, "Carry on without it")
      )}</button>`;
  },

  renderPaste() {
    return `
      <h1>${escapeHtml(t("phone_setup_paste_title", {}, "Use a setup link"))}</h1>
      ${renderSetupLinkBox()}
      <button class="phone-setup-button is-quiet focusable" type="button" data-action="close">${escapeHtml(
        t("common.back", {}, "Back")
      )}</button>`;
  },

  renderPhase() {
    if (this.phase === "paste") return this.renderPaste();
    if (this.phase === "ready") return this.renderReady();
    if (this.phase === "working") return this.renderWorking();
    if (this.phase === "done") return this.renderDone();
    if (this.phase === "broken") return this.renderBroken();
    if (this.phase === "unreadable") {
      return this.renderRetry(
        "check",
        t("phone_setup_unreadable", {}, "Your Nuvio account could not be opened. Check your connection and try again.")
      );
    }
    if (this.phase === "failed") {
      return this.renderRetry(
        "apply",
        t(
          "phone_setup_failed_body",
          {},
          "Something was not saved. Trying again is safe and adds nothing twice."
        )
      );
    }
    return `
      <h1>${escapeHtml(t("phone_setup_checking_title", {}, "Setup link found"))}</h1>
      <p class="phone-setup-status" role="status">${escapeHtml(stepLabel("read"))}…</p>`;
  },

  render() {
    this.container.innerHTML = `
      <main class="phone-setup-screen">
        <img class="phone-setup-logo" src="assets/brand/app_logo_wordmark.png" alt="" />
        ${this.renderPhase()}
      </main>`;
    bindSetupLinkBox(this.container, () => this.openPending());
    ScreenUtils.indexFocusables(this.container);
    ScreenUtils.setInitialFocus(this.container, this.phase === "paste" ? "#setup-link-input" : ".phone-setup-button");
  },

  async leave() {
    const route = await resolveExperienceRoute(ProfileManager.getActiveProfileId(), {
      pullRemoteSettings: false
    });
    await Router.navigate(route, route === "home" ? { forceReload: true } : {}, {
      replaceHistory: true,
      skipStackPush: true
    });
  },

  async onClick(event) {
    const node = event.target.closest?.("[data-action]");
    const action = node?.dataset.action;
    if (action === "choose") this.replace = node.value === "replace";
    if (action === "apply") await this.apply();
    if (action === "check") await this.checkAccount();
    if (action === "decline") {
      clearPendingSetup();
      await this.leave();
    }
    if (action === "home") await this.leave();
    if (action === "close") await Router.back();
  },

  onKeyDown(event) {
    if (event.target?.matches?.("input[type='text']") && ![38, 40].includes(event.keyCode)) return;
    ScreenUtils.handleDpadNavigation(event, this.container);
  },

  cleanup() {
    this.container?.removeEventListener("click", this.onClickBound);
    this.setup = null;
    ScreenUtils.hide(this.container);
  }
};
