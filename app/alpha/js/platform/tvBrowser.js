// A TV's own web browser, told apart only by what it calls itself. It stays the
// ordinary browser app: this only changes what is comfortable from a sofa.
// Some Android TV browsers pose as a desktop or tablet and are not caught.
const TV_USER_AGENT = /SMART-?TV|HbbTV|Web0S|webOS\.TV|Tizen[^\n]*TV|Android ?TV|Google ?TV|BRAVIA|\bAFT[A-Z]+\b|TV ?Bro/i;

export function isTvBrowser(userAgent = globalThis.navigator?.userAgent || "") {
  return TV_USER_AGENT.test(String(userAgent));
}

// A remote has no pointer to make the focus ring appear, so it starts shown.
export function markTvBrowser(root = globalThis.document?.documentElement) {
  if (!root || !isTvBrowser()) return;
  root.classList.add("nuvio-tv-browser", "nuvio-keyboard-nav");
}
