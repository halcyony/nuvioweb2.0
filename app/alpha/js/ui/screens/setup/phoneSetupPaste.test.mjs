import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const { PhoneSetupScreen } = await import("./phoneSetupScreen.js");

test("opened to paste a link, the page shows the box instead of an error", async () => {
  const screen = Object.assign(Object.create(PhoneSetupScreen), { setup: null, asksForLink: true });
  await screen.checkAccount();
  const html = screen.renderPhase();
  assert.match(html, /setup-link-box/);
  assert.match(html, /Use a setup link/);
  assert.doesNotMatch(html, /did not work/);
});

test("Settings, Playback offers Quick setup", () => {
  const source = readFileSync(new URL("../settings/settingsScreen.js", import.meta.url), "utf8");
  assert.match(source, /actionMap\.set\("playback:quickSetup", \(\) => Router\.navigate\("quickSetup"\)\)/);
  assert.equal(source.match(/\$\{quickSetupMarkup\}/g)?.length, 2);
});
