// What Home says when it would otherwise be blank or stuck on grey cards.
export function resolveHomeNotice({
  configuredAddons = null,
  loadedAddons = 0,
  failedRows = 0,
  hasContent = false,
  names = [],
  checking = false,
  dismissed = false,
  onlyApps = false
} = {}) {
  // Not known until the add-on list has been read.
  if (configuredAddons === null) return null;
  if (configuredAddons === 0) {
    return hasContent ? null : { kind: "no-addons", compact: false };
  }
  if (failedRows > 0 || loadedAddons < configuredAddons) {
    // With something to watch, a hiccup is retried before it is worth a word.
    if (hasContent && (checking || dismissed)) return null;
    return { kind: "failed", compact: hasContent, names, onlyApps: hasContent && onlyApps };
  }
  return null;
}

export function renderHomeNotice(notice, { t, escapeHtml }) {
  if (!notice) return "";
  const button = (action, label) =>
    `<button type="button" class="home-notice-button focusable" data-action="${action}">${escapeHtml(label)}</button>`;
  const failed = notice.kind === "failed";
  const names = (notice.names || []).join(", ");
  const title = failed && notice.onlyApps
    ? t("home_notice_apps_only_title", {}, "Not available in a web page")
    : failed
    ? t("home_notice_failed_title", {}, "Something did not load")
    : t("home_notice_no_addons_title", {}, "Nothing to watch yet");
  const text = failed && notice.onlyApps
    ? t("home_notice_apps_only_text", { names }, "{{names}} only works in the Nuvio app. Everything else works here.")
    : failed && names
    ? t("home_notice_failed_names", { names }, "No answer from {{names}}. The rest still works. Check your internet, then try again.")
    : failed
    ? t("home_notice_failed_text", {}, "An add-on did not answer. Check your internet, then try again.")
    : t("home_notice_no_addons_text", {}, "Add-ons bring films and series to this page. Use a setup link from another phone, or add one here.");
  const actions = failed
    ? (notice.onlyApps ? "" : button("retryHomeLoad", t("home_notice_retry", {}, "Try again"))) +
      (notice.compact ? button("dismissHomeNotice", t("home_notice_dismiss", {}, "Close")) : "")
    : button("openSetupLink", t("home_notice_setup_link", {}, "Use a setup link")) +
      button("openAddonSettings", t("home_notice_add", {}, "Add an add-on"));
  return `
    <section class="home-notice${notice.compact ? " is-compact" : ""}" role="status">
      <h2>${escapeHtml(title)}</h2>
      <p>${escapeHtml(text)}</p>
      <div class="home-notice-actions">${actions}</div>
    </section>`;
}

/** One line for a missing subtitle add-on: Home itself lacks nothing. */
export function renderHomeLine(names, { t, escapeHtml }) {
  if (!names.length) return "";
  return `
    <div class="home-line" role="status">
      <span>${escapeHtml(t("home_line_quiet", { names: names.join(", ") }, "{{names}} isn't answering"))}</span>
      <button type="button" data-action="dismissHomeLine" aria-label="${escapeHtml(t("home_notice_dismiss", {}, "Close"))}"><span class="material-icons" aria-hidden="true">close</span></button>
    </div>`;
}

/** The rows on Home are not the account's own: say so, or it looks like another app. */
export function renderAccountLine({ t, escapeHtml }) {
  const text = t("home_line_account", {}, "Your account hasn't loaded, so this isn't your own Home yet. Trying again…");
  return `<div class="home-line is-account" role="status"><span>${escapeHtml(text)}</span></div>`;
}

/** Continue Watching did not arrive: say so, or it looks like lost history. */
export function renderProgressLine({ status, reason } = {}, { t, escapeHtml }) {
  if (status !== "failed") return "";
  const text = t("home_line_progress", { reason }, "Continue Watching didn't load ({{reason}}). Trying again…");
  return `<div class="home-line" role="status"><span>${escapeHtml(text)}</span></div>`;
}

// The notice sits over an empty page, outside the grid of rows and posters that
// Home's arrows walk, so it moves between its own buttons. Returns the button
// that now has the focus, or null when the notice is not the thing to drive.
export function focusHomeNotice(container, step = 0) {
  const notice = container?.querySelector(".home-notice:not(.is-compact)");
  const buttons = Array.from(notice?.querySelectorAll(".home-notice-button") || []);
  if (!buttons.length) return null;
  const at = buttons.findIndex((button) => button.classList.contains("focused"));
  const next = buttons[Math.min(buttons.length - 1, Math.max(0, at + step))];
  buttons.forEach((button) => button.classList.toggle("focused", button === next));
  next.focus?.();
  return next;
}
