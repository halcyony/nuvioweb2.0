import test from "node:test";
import assert from "node:assert/strict";
import { isTvBrowser, markTvBrowser } from "./tvBrowser.js";
import { isBackEvent } from "./sharedKeys.js";

const TV = {
  lg: "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/79.0.3945.79 Safari/537.36 WebAppManager",
  samsung: "Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36",
  sony: "Mozilla/5.0 (Linux; Android 12; BRAVIA 4K GB) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
};
const LEGACY_TV = [
  "Mozilla/5.0 (SMART-TV; Linux; Tizen 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Version/5.0 TV Safari/537.36",
  "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/68.0.3440.106 Safari/537.36"
];
const NOT_TV = [
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"
];

function withUserAgent(userAgent, run) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent } });
  try {
    run();
  } finally {
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else delete globalThis.navigator;
  }
}

test("TV browsers are told apart from phones and computers", () => {
  for (const userAgent of [...Object.values(TV), ...LEGACY_TV]) assert.equal(isTvBrowser(userAgent), true, userAgent);
  for (const userAgent of NOT_TV) assert.equal(isTvBrowser(userAgent), false, userAgent);
});

test("a TV browser is marked and starts with the focus ring shown", () => {
  const added = [];
  const root = { classList: { add: (...names) => added.push(...names) } };
  withUserAgent(NOT_TV[0], () => markTvBrowser(root));
  assert.deepEqual(added, []);
  withUserAgent(TV.lg, () => markTvBrowser(root));
  assert.deepEqual(added, ["nuvio-tv-browser", "nuvio-keyboard-nav"]);
});

test("the LG and Samsung remote Back buttons go back in a TV browser", () => {
  withUserAgent(TV.lg, () => assert.equal(isBackEvent({ keyCode: 461 }), true));
  withUserAgent(TV.samsung, () => assert.equal(isBackEvent({ keyCode: 10009 }), true));
  withUserAgent(NOT_TV[2], () => assert.equal(isBackEvent({ keyCode: 461 }), false));
});

test("a TV gets the bar at the top even on a small screen", async () => {
  const { resolveDefaultBrowserNavigationPlacement } = await import("../data/local/layoutPreferences.js");
  withUserAgent(TV.lg, () => assert.equal(resolveDefaultBrowserNavigationPlacement(), "top"));
});

test("BrowserBack is recognized even when Android sends no KeyboardEvent.code", () => {
  withUserAgent(NOT_TV[1], () => assert.equal(isBackEvent({ key: "BrowserBack" }), true));
});
