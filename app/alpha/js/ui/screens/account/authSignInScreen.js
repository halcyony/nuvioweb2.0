import { signInFailureText } from "../../../core/auth/signInFailure.js";
import { Router } from "../../navigation/router.js";
import { ScreenUtils } from "../../navigation/screen.js";
import { AuthManager } from "../../../core/auth/authManager.js";
import { I18n } from "../../../i18n/index.js";
import { getPendingSetupStatus } from "../../../core/setup/pendingSetup.js";
import { Platform } from "../../../platform/index.js";
import { isTvBrowser } from "../../../platform/tvBrowser.js";
import {
  dismissInstallOffer,
  renderInstallBanner,
  requestInstall
} from "../../components/browserInstallPrompt.js";

// Nuvio's own sign-up page. Its `next` parameter only moves within nuvio.tv
// (checked 2026-10-23, issue #200), so there is no way back to this site: it opens in a new tab and the person
// returns here to sign in.
export const NUVIO_SIGN_UP_URL = "https://nuvio.tv/account/signup";

function t(key, fallback) {
  return I18n.t(key, {}, { fallback });
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export const AuthSignInScreen = {
  async mount() {
    this.container = document.getElementById("account");
    ScreenUtils.show(this.container);
    this.render();
    // Typing an email with a remote is slow, so a TV starts on the QR button.
    if (Platform.isBrowser() && isTvBrowser()) {
      this.container.querySelector("[data-action='openQr']")?.focus?.();
    }
  },

  render() {
    if (Platform.isBrowser()) {
      this.renderDesktopBrowser();
      return;
    }

    this.container.innerHTML = `
      <div class="auth-simple-shell">
        <div class="auth-simple-hero">
          <h2 class="auth-simple-title">${I18n.t("auth.signIn.title")}</h2>
          <p class="auth-simple-subtitle">${I18n.t("auth.signIn.description")}</p>
        </div>
        <div class="auth-simple-actions">
          <div class="auth-simple-card focusable" data-action="openQr">${I18n.t("auth.signIn.openQrLogin")}</div>
          <div class="auth-simple-card focusable" data-action="devLogin">${I18n.t("auth.signIn.devEmailLogin")}</div>
          <div class="auth-simple-card focusable" data-action="back">${I18n.t("auth.signIn.back")}</div>
        </div>
      </div>
      ${
        this.textDialog
          ? `
        <div class="settings-dialog-backdrop">
          <div class="settings-dialog settings-text-dialog">
            <div class="settings-dialog-title">${escapeHtml(this.textDialog.title || "")}</div>
            <input class="settings-text-dialog-field settings-text-dialog-input focusable"
                   data-action="textInput"
                   type="${this.textDialog.type === "password" ? "password" : "text"}"
                   autocomplete="off"
                   autocapitalize="none"
                   spellcheck="false"
                   value="${escapeHtml(this.textDialog.value || "")}" />
            <div class="settings-text-dialog-actions">
              <button class="settings-dialog-option settings-text-dialog-button focusable" data-action="saveText">
                <span class="settings-dialog-option-label">${escapeHtml(I18n.t("common.save", {}, { fallback: "Save" }))}</span>
              </button>
              <button class="settings-dialog-option settings-text-dialog-button focusable" data-action="cancelText">
                <span class="settings-dialog-option-label">${escapeHtml(I18n.t("common.cancel", {}, { fallback: "Cancel" }))}</span>
              </button>
            </div>
          </div>
        </div>
      `
          : ""
      }
    `;

    ScreenUtils.indexFocusables(this.container);
    if (this.textDialog) {
      const input = this.container.querySelector("[data-action='textInput']");
      input?.focus?.();
      input?.classList?.add("focused");
    } else {
      ScreenUtils.setInitialFocus(this.container);
    }
  },

  renderDesktopBrowser({ email = "" } = {}) {
    const errorMessage = this.desktopError
      ? `<p class="desktop-auth-error" role="alert">${escapeHtml(this.desktopError)}</p>`
      : "";
    const setupStatus = getPendingSetupStatus();
    const setupMessage = setupStatus
      ? `<p class="desktop-auth-setup-note" role="status">${escapeHtml(
          setupStatus === "ready"
            ? t("phone_setup_sign_in", "Sign in or create a Nuvio account to finish setting up this phone.")
            : t(
                "phone_setup_sign_in_broken",
                "That setup link did not come through whole. Open it again, or sign in to carry on without it."
              )
        )}</p>`
      : "";
    const submitting = Boolean(this.isDesktopSubmitting);
    const passwordVisible = Boolean(this.desktopPasswordVisible);
    const submitLabel = submitting
      ? AuthManager.isAuthenticated
        ? t("account_signin_opening", "Opening your account")
        : t("account_signin_working", "Signing in…")
      : t("auth_signin_title", "Sign In");

    this.container.innerHTML = `
      <main class="desktop-auth-shell">
        <section class="desktop-auth-card" aria-labelledby="desktop-auth-title">
          ${setupMessage}
          <img class="desktop-auth-logo" src="assets/brand/app_logo_wordmark.png" alt="Nuvio" />
          <h1 id="desktop-auth-title" class="desktop-auth-title">${escapeHtml(
            t("account_signin_welcome", "Welcome back")
          )}</h1>
          <p class="desktop-auth-subtitle">${escapeHtml(
            t(
              "account_signin_welcome_sub",
              "Sign in to sync your library, progress, and settings across devices."
            )
          )}</p>
          <form class="desktop-auth-form" novalidate>
            <label class="desktop-auth-field" for="desktop-auth-email">
              <span>${escapeHtml(I18n.t("auth.signIn.emailPrompt"))}</span>
              <span class="desktop-auth-input-wrap">
                <span class="material-icons desktop-auth-input-icon" aria-hidden="true">mail_outline</span>
                <input id="desktop-auth-email" class="desktop-auth-input" type="email" name="email"
                  placeholder="${escapeHtml(t("account_signin_email_placeholder", "you@example.com"))}"
                  autocomplete="email" inputmode="email" value="${escapeHtml(email)}" required ${submitting ? "disabled" : ""} />
              </span>
            </label>
            <label class="desktop-auth-field" for="desktop-auth-password">
              <span>${escapeHtml(I18n.t("auth.signIn.passwordPrompt"))}</span>
              <span class="desktop-auth-input-wrap">
                <span class="material-icons desktop-auth-input-icon" aria-hidden="true">lock_outline</span>
                <input id="desktop-auth-password" class="desktop-auth-input has-trailing-action"
                  type="${passwordVisible ? "text" : "password"}" name="password"
                  placeholder="${escapeHtml(t("account_signin_password_placeholder", "Enter your password"))}"
                  autocomplete="current-password" required ${submitting ? "disabled" : ""} />
                <button class="desktop-auth-input-toggle" type="button" data-action="togglePassword"
                  aria-pressed="${passwordVisible ? "true" : "false"}" ${submitting ? "disabled" : ""}
                  aria-label="${escapeHtml(
                    passwordVisible ? t("common.hide", "Hide") : t("common.show", "Show")
                  )}">
                  <span class="material-icons" aria-hidden="true">${
                    passwordVisible ? "visibility_off" : "visibility"
                  }</span>
                </button>
              </span>
            </label>
            ${errorMessage}
            <button class="desktop-auth-submit" type="submit" ${submitting ? "disabled" : ""}>
              ${escapeHtml(submitLabel)}
            </button>
          </form>
          <div class="desktop-auth-divider" role="separator">
            <span>${escapeHtml(t("account_signin_divider", "or"))}</span>
          </div>
          <button class="desktop-auth-qr" type="button" data-action="openQr" ${
            submitting ? "disabled" : ""
          }>
            <span class="material-icons" aria-hidden="true">qr_code</span>
            <span>${escapeHtml(t("account_signin_qr_action", "Sign in with QR"))}</span>
          </button>
          <a class="desktop-auth-signup-link" data-action="signUp"
            href="${escapeHtml(NUVIO_SIGN_UP_URL)}" target="_blank" rel="noopener noreferrer"
            aria-describedby="desktop-auth-signup-hint">
            <span class="material-icons" aria-hidden="true">person</span>
            <span>${escapeHtml(t("account_signin_signup_action", "Sign up"))}</span>
          </a>
          <p id="desktop-auth-signup-hint" class="desktop-auth-signup-hint">${escapeHtml(
            t("account_signin_signup_hint", "Opens nuvio.tv in a new tab. Come back here to sign in.")
          )}</p>
        </section>
        ${renderInstallBanner()}
      </main>
    `;

    if (isTvBrowser()) {
      // QR first on a TV, with the email form below it.
      this.container
        .querySelector(".desktop-auth-form")
        ?.before(
          this.container.querySelector(".desktop-auth-qr"),
          this.container.querySelector(".desktop-auth-divider")
        );
    }

    this.container.querySelector(".desktop-auth-form")?.addEventListener("submit", (event) => {
      void this.submitDesktopBrowserSignIn(event);
    });
    this.container.querySelector("[data-action='openQr']")?.addEventListener("click", () => {
      Router.navigate("authQrSignIn");
    });
    // Revealing the password re-renders the field, which would drop what has
    // been typed and where the caret was. Both are carried over.
    this.container
      .querySelector("[data-action='togglePassword']")
      ?.addEventListener("click", () => {
        const field = this.container.querySelector("#desktop-auth-password");
        const value = String(field?.value || "");
        const caret = field?.selectionStart ?? value.length;
        this.desktopPasswordVisible = !this.desktopPasswordVisible;
        this.renderDesktopBrowser({ email: this.container.querySelector("#desktop-auth-email")?.value });
        const restored = this.container.querySelector("#desktop-auth-password");
        if (restored) {
          restored.value = value;
          restored.focus();
          restored.setSelectionRange?.(caret, caret);
        }
      });
    this.container.querySelector("[data-action='installApp']")?.addEventListener("click", () => {
      void requestInstall();
    });
    this.container
      .querySelector("[data-action='dismissInstall']")
      ?.addEventListener("click", (event) => {
        dismissInstallOffer();
        event.currentTarget.closest(".browser-install-banner")?.remove();
      });
  },

  async submitDesktopBrowserSignIn(event) {
    event.preventDefault();
    if (this.isDesktopSubmitting) {
      return;
    }

    const form = event.currentTarget;
    const email = String(form?.elements?.email?.value || "").trim();
    const password = String(form?.elements?.password?.value || "");
    if (!email || !password) {
      this.desktopError = "Enter your email address and password.";
      this.renderDesktopBrowser({ email });
      return;
    }

    this.desktopError = "";
    this.isDesktopSubmitting = true;
    this.renderDesktopBrowser({ email });
    try {
      await AuthManager.signInWithEmail(email, password);
      // The auth subscription opens the picker. Keep the form disabled until cleanup.
      if (Router.getCurrent() === "authSignIn") this.renderDesktopBrowser({ email });
    } catch (error) {
      this.isDesktopSubmitting = false;
      if (Router.getCurrent() === "authSignIn") {
        const reason = signInFailureText(error, { online: globalThis.navigator?.onLine !== false });
        this.desktopError = `${t(reason.key, reason.fallback)}${reason.detail ? ` (${reason.detail})` : ""}`;
        this.renderDesktopBrowser({ email });
      }
    }
  },

  openEmailDialog() {
    this.textDialog = {
      step: "email",
      title: I18n.t("auth.signIn.emailPrompt"),
      value: this.pendingEmail || "",
      type: "text"
    };
    this.render();
  },

  openPasswordDialog(email) {
    this.pendingEmail = String(email || "").trim();
    this.textDialog = {
      step: "password",
      title: I18n.t("auth.signIn.passwordPrompt"),
      value: "",
      type: "password"
    };
    this.render();
  },

  async submitTextDialog() {
    const input = this.container.querySelector("[data-action='textInput']");
    const value = String(input?.value || "");
    if (this.textDialog?.step === "email") {
      if (value.trim()) {
        this.openPasswordDialog(value);
      }
      return;
    }
    if (this.textDialog?.step === "password") {
      const email = String(this.pendingEmail || "").trim();
      const password = value;
      this.textDialog = null;
      this.pendingEmail = "";
      this.render();
      if (email && password) {
        try {
          await AuthManager.signInWithEmail(email, password);
          Router.navigate("profileSelection");
        } catch (error) {
          console.error("Sign-in failed", error?.name || "error");
        }
      }
    }
  },

  // A TV remote has only arrows: Up and Down step through the fields and buttons.
  moveBrowserFocus(event) {
    const step = event.keyCode === 40 ? 1 : event.keyCode === 38 ? -1 : 0;
    if (!step) return;
    const items = Array.from(this.container.querySelectorAll("input, button, a[href]")).filter(
      (node) => !node.disabled && node.getClientRects().length
    );
    const index = items.indexOf(document.activeElement);
    const next = index < 0 ? items[0] : items[index + step];
    event.preventDefault?.();
    next?.focus();
    next?.scrollIntoView?.({ block: "nearest" });
  },

  async onKeyDown(event) {
    if (Platform.isBrowser()) {
      this.moveBrowserFocus(event);
      return;
    }

    if (this.textDialog) {
      if (event.keyCode === 27) {
        this.textDialog = null;
        this.pendingEmail = "";
        this.render();
        return;
      }
      if (ScreenUtils.handleDpadNavigation(event, this.container)) {
        return;
      }
      if (event.keyCode !== 13) {
        return;
      }
      const current = this.container.querySelector(".focusable.focused");
      const action = current?.dataset?.action || "";
      if (action === "cancelText") {
        this.textDialog = null;
        this.pendingEmail = "";
        this.render();
        return;
      }
      if (action === "saveText" || action === "textInput") {
        await this.submitTextDialog();
      }
      return;
    }

    if (ScreenUtils.handleDpadNavigation(event, this.container)) {
      return;
    }
    if (event.keyCode !== 13) {
      return;
    }

    const current = this.container.querySelector(".focusable.focused");
    if (!current) {
      return;
    }
    const action = current.dataset.action;
    if (action === "openQr") {
      Router.navigate("authQrSignIn");
      return;
    }
    if (action === "devLogin") {
      this.openEmailDialog();
      return;
    }
    if (action === "back") {
      Router.back();
    }
  },

  consumeBackRequest() {
    if (!this.textDialog) {
      return false;
    }
    this.textDialog = null;
    this.pendingEmail = "";
    this.render();
    return true;
  },

  cleanup() {
    this.textDialog = null;
    this.pendingEmail = "";
    this.desktopError = "";
    this.isDesktopSubmitting = false;
    ScreenUtils.hide(this.container);
  }
};
