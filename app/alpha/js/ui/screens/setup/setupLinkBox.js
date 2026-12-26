// "Have another phone set up? Open its setup link here": a paste box, for a
// link that arrived by message or was copied instead of scanned.

import { decodeSetupData, findSetupData } from "../../../core/setup/setupLink.js";
import { savePendingSetup } from "../../../core/setup/pendingSetup.js";
import { I18n } from "../../../i18n/index.js";
import { Router } from "../../navigation/router.js";

export function t(key, params = {}, fallback = key) {
  return I18n.t(key, params, { fallback });
}

export function escapeHtml(value = "") {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function setupLinkProblem(code) {
  if (code === "newer") {
    return t(
      "phone_setup_problem_newer",
      {},
      "This link was made by a newer version of the app. Reload this page, then open the link again."
    );
  }
  if (code === "too-large") {
    return t("phone_setup_problem_large", {}, "This link is too big to be a setup link.");
  }
  return t(
    "phone_setup_problem_broken",
    {},
    "This setup link is not complete. Copy the whole link on the other phone, or scan its QR code again."
  );
}

export function renderSetupLinkBox() {
  return `
    <form class="setup-link-box" novalidate>
      <label for="setup-link-input">${escapeHtml(
        t("phone_setup_box_title", {}, "Have another phone set up? Open its setup link here")
      )}</label>
      <div class="setup-link-box-row">
        <input id="setup-link-input" class="focusable" type="text" inputmode="url" autocomplete="off"
          autocapitalize="none" spellcheck="false"
          placeholder="${escapeHtml(t("phone_setup_box_placeholder", {}, "Paste the link"))}" />
        <button class="phone-setup-button is-secondary focusable" type="submit">${escapeHtml(
          t("phone_setup_box_open", {}, "Open")
        )}</button>
      </div>
      <p class="setup-link-box-problem" role="alert" hidden></p>
    </form>`;
}

export function bindSetupLinkBox(container, onReady = () => Router.navigate("phoneSetup")) {
  const form = container.querySelector(".setup-link-box");
  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = findSetupData(form.querySelector("input").value);
    try {
      await decodeSetupData(data);
    } catch (error) {
      const problem = form.querySelector(".setup-link-box-problem");
      problem.textContent = setupLinkProblem(error.code);
      problem.hidden = false;
      return;
    }
    await savePendingSetup(data);
    await onReady();
  });
}
