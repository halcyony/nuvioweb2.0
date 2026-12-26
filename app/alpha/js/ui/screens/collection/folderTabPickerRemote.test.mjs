import test from "node:test";
import assert from "node:assert/strict";
import { FolderDetailScreen } from "./folderDetailScreen.js";

test("a remote opens the category menu and returns to it from the posters", () => {
  let clicked = 0;
  const inPicker = { closest: () => ({}), click: () => { clicked += 1; } };
  const card = { closest: () => null, dataset: { navRow: "0" } };
  const focused = [];
  const screen = {
    container: { querySelector: () => inPicker, querySelectorAll: () => [] },
    focusNode: (node) => focused.push(node)
  };
  const press = (keyCode, current) =>
    FolderDetailScreen.handleTabPickerKey.call(screen, { keyCode, preventDefault() {} }, current);

  assert.equal(press(13, inPicker), true);
  assert.equal(clicked, 1);
  assert.equal(press(38, card), true);
  assert.equal(focused.at(-1), inPicker);
  assert.equal(press(39, card), false);
});
