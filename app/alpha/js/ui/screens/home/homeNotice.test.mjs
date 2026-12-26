import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { renderHomeNotice, resolveHomeNotice } from "./homeNotice.js";

const t = (key, params, fallback) => fallback;
const escapeHtml = (value) => String(value);
const render = (input) => renderHomeNotice(resolveHomeNotice(input), { t, escapeHtml });

test("a new account with no add-ons is told to add one", () => {
  const html = render({ configuredAddons: 0 });
  assert.match(html, /Nothing to watch yet/);
  assert.match(html, /data-action="openAddonSettings"/);
});

test("tiles or history without add-ons are not covered by a notice", () => {
  assert.equal(render({ configuredAddons: 0, hasContent: true }), "");
});

test("nothing is said before the add-on list has been read", () => {
  assert.equal(render({ configuredAddons: null }), "");
  assert.equal(render({ configuredAddons: 2, loadedAddons: 2 }), "");
});

test("an add-on that does not answer offers Try again", () => {
  for (const input of [
    { configuredAddons: 1, loadedAddons: 0 },
    { configuredAddons: 1, loadedAddons: 1, failedRows: 2 }
  ]) {
    const html = render(input);
    assert.match(html, /data-action="retryHomeLoad"/);
    assert.doesNotMatch(html, /dismissHomeNotice/);
  }
  const compact = render({ configuredAddons: 2, loadedAddons: 1, hasContent: true });
  assert.match(compact, /is-compact/);
  assert.match(compact, /data-action="dismissHomeNotice"/);
});

test("Home shows the notice and handles its buttons by touch and keyboard", () => {
  const source = readFileSync(new URL("./homeScreen.js", import.meta.url), "utf8");
  assert.match(source, /renderHomeNotice\(/);
  assert.equal(source.match(/this\.runHomeNoticeAction\(action\)/g)?.length, 2);
});

test("a new account gets one card: a setup link first, then adding an add-on", () => {
  const html = render({ configuredAddons: 0 });
  assert.equal(html.match(/<section/g).length, 1);
  assert.deepEqual(
    [...html.matchAll(/data-action="(\w+)">([^<]+)</g)].map((match) => match.slice(1)),
    [["openSetupLink", "Use a setup link"], ["openAddonSettings", "Add an add-on"]]
  );
});
