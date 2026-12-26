import test from "node:test";
import assert from "node:assert/strict";
// The router first: it and the screens import each other.
import "../navigation/router.js";
import { AuthSignInScreen } from "./account/authSignInScreen.js";
import { MetaDetailsScreen } from "./detail/metaDetailsScreen.js";
import { FolderDetailScreen } from "./collection/folderDetailScreen.js";

test("Up and Down step through the sign-in fields and buttons", (t) => {
  globalThis.document = { activeElement: null };
  t.after(() => delete globalThis.document);
  const items = ["email", "submit"].map((name) => {
    const item = { name, getClientRects: () => [1], focus: () => { globalThis.document.activeElement = item; } };
    return item;
  });
  const screen = { container: { querySelectorAll: () => items } };
  const press = (keyCode) =>
    AuthSignInScreen.moveBrowserFocus.call(screen, { keyCode, preventDefault() {} });

  press(40);
  assert.equal(globalThis.document.activeElement.name, "email");
  press(40);
  assert.equal(globalThis.document.activeElement.name, "submit");
  press(38);
  assert.equal(globalThis.document.activeElement.name, "email");
});

test("the title page scrolls to follow focus below the screen", (t) => {
  const height = globalThis.innerHeight;
  globalThis.innerHeight = 720;
  t.after(() => { globalThis.innerHeight = height; });
  const owner = { scrollTop: 0 };
  const screen = { getDetailVerticalScrollOwner: () => owner };
  const target = (top, actions = false) => ({
    closest: () => (actions ? {} : null),
    getBoundingClientRect: () => ({ top, bottom: top + 200, height: 200 })
  });

  MetaDetailsScreen.keepBrowserFocusVisible.call(screen, target(100));
  assert.equal(owner.scrollTop, 0);
  MetaDetailsScreen.keepBrowserFocusVisible.call(screen, target(660));
  assert.equal(owner.scrollTop, 400);
  MetaDetailsScreen.keepBrowserFocusVisible.call(screen, target(-300, true));
  assert.equal(owner.scrollTop, 0);
});

test("Back closes an open category menu before leaving the tile page", () => {
  const focused = [];
  const screen = {
    tabPickerOpen: true,
    render() {},
    focusNode: (node) => focused.push(node),
    prepareHomeReturnAnimation() {},
    container: { querySelector: () => "anchor" }
  };
  assert.equal(FolderDetailScreen.consumeBackRequest.call(screen), true);
  assert.equal(screen.tabPickerOpen, false);
  assert.deepEqual(focused, ["anchor"]);
  assert.equal(FolderDetailScreen.consumeBackRequest.call(screen), false);
});

test("a half-visible poster is scrolled into view when focused", (t) => {
  const original = globalThis.HTMLElement;
  globalThis.HTMLElement = function HTMLElement() {};
  t.after(() => { globalThis.HTMLElement = original; });
  const scrolls = [];
  const target = {
    classList: { add() {} },
    focus() {},
    scrollIntoView: (options) => scrolls.push(options),
    dataset: {},
    closest: () => null
  };
  const container = { querySelector: () => null, querySelectorAll: () => [] };
  FolderDetailScreen.focusNode.call({ container }, target);
  assert.deepEqual(scrolls, [{ block: "nearest", inline: "nearest" }]);
});
