import test from "node:test";
import assert from "node:assert/strict";
import { handleNavigationBarKey } from "./remoteNavigationBar.js";

function node(top, extra = {}) {
  const classes = new Set(extra.classes || []);
  const element = {
    classList: {
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      contains: (name) => classes.has(name)
    },
    getBoundingClientRect: () => ({ top, bottom: top + 40, right: 100, width: 80, height: 40 }),
    focus: () => { globalThis.document.activeElement = element; },
    blur: () => { globalThis.document.activeElement = null; }
  };
  return element;
}

function setup() {
  globalThis.document = { activeElement: null };
  const bar = [node(0, { classes: ["is-active"] }), node(0)];
  const top = node(100);
  const lower = node(300, { classes: ["focused"] });
  const container = {
    contains: (item) => item === top || item === lower,
    querySelector: (selector) =>
      selector === ".focusable.focused"
        ? [top, lower].find((item) => item.classList.contains("focused")) || null
        : top,
    querySelectorAll: (selector) =>
      selector.startsWith(".desktop-navigation") ? bar : selector === ".focusable" ? [top, lower] : []
  };
  return { bar, top, lower, screen: { container } };
}

const key = (keyCode, isBack = false) => ({ keyCode, isBack, preventDefault() {} });

test("Up reaches the top bar only from the highest item, and the way back is kept", (t) => {
  t.after(() => delete globalThis.document);
  const { bar, top, lower, screen } = setup();

  assert.equal(handleNavigationBarKey(key(38), screen, "home"), false);

  lower.classList.remove("focused");
  top.classList.add("focused");
  assert.equal(handleNavigationBarKey(key(38), screen, "home"), true);
  assert.equal(globalThis.document.activeElement, bar[0]);
  assert.equal(top.classList.contains("focused"), false);

  assert.equal(handleNavigationBarKey(key(39), screen, "home"), true);
  assert.equal(globalThis.document.activeElement, bar[1]);

  assert.equal(handleNavigationBarKey(key(27, true), screen, "home"), true);
  assert.equal(globalThis.document.activeElement, top);
  assert.equal(top.classList.contains("focused"), true);
});

test("the bar is left alone on other screens and while a menu is open", (t) => {
  t.after(() => delete globalThis.document);
  const { top, lower, screen } = setup();
  lower.classList.remove("focused");
  top.classList.add("focused");
  assert.equal(handleNavigationBarKey(key(38), screen, "stream"), false);
  assert.equal(handleNavigationBarKey(key(38), { ...screen, posterHoldMenu: {} }, "home"), false);
});
