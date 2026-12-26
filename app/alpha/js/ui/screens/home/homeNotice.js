// What Home says when it would otherwise be blank or stuck on grey cards.
export function resolveHomeNotice({
  configuredAddons = null,
  loadedAddons = 0,
  failedRows = 0,
  hasContent = false
} = {}) {
  // Not known until the add-on list has been read.
  if (configuredAddons === null) return null;
  if (configuredAddons === 0) {
    return hasContent ? null : { kind: "no-addons", compact: false };
  }
  if (failedRows > 0 || loadedAddons < configuredAddons) {
    return { kind: "failed", compact: hasContent };
  }
  return null;
}

export function renderHomeNotice(notice, { t, escapeHtml }) {
  if (!notice) return "";
  const button = (action, label) =>
    `<button type="button" class="home-notice-button focusable" data-action="${action}">${escapeHtml(label)}</button>`;
  const failed = notice.kind === "failed";
  const title = failed
    ? t("home_notice_failed_title", {}, "Something did not load")
    : t("home_notice_no_addons_title", {}, "Nothing to watch yet");
  const text = failed
    ? t("home_notice_failed_text", {}, "An add-on did not answer. Check your internet, then try again.")
    : t("home_notice_no_addons_text", {}, "Add-ons bring films and series to this page. Add one to get started.");
  const actions = failed
    ? button("retryHomeLoad", t("home_notice_retry", {}, "Try again")) +
      (notice.compact ? button("dismissHomeNotice", t("home_notice_dismiss", {}, "Close")) : "")
    : button("openAddonSettings", t("home_notice_add", {}, "Add an add-on"));
  return `
    <section class="home-notice${notice.compact ? " is-compact" : ""}" role="status">
      <h2>${escapeHtml(title)}</h2>
      <p>${escapeHtml(text)}</p>
      <div class="home-notice-actions">${actions}</div>
    </section>`;
}
