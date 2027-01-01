import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import postcss from "postcss";
import { legacyCssFallbacks } from "./legacyCssFallbacks.mjs";
import { browserCompatibilityPolicy } from "./browserCompatibilityPolicy.mjs";

const process_ = async (css) =>
  (await postcss([legacyCssFallbacks()]).process(css, { from: undefined })).css.replace(/\s+/g, "");

test("inset and dvh get spellings an older TV browser reads", async () => {
  assert.equal(
    await process_("a{inset:0 max(1px, 2px)}"),
    "a{top:0;right:max(1px,2px);bottom:0;left:max(1px,2px)}"
  );
  assert.equal(await process_("a{height:min(70dvh,580px)}"), "a{height:min(70vh,580px);height:min(70dvh,580px)}");
  assert.equal(await process_("a{height:90vh;height:100dvh}"), "a{height:90vh;height:100dvh}");
});

test("the script is built for LG's oldest supported browser", () => {
  assert.equal(browserCompatibilityPolicy.chromiumVersion, 68);
});

test("boot-guard fills in the functions Chromium 68 lacks", async () => {
  const source = await readFile(new URL("../start-guard.js", import.meta.url), "utf8");
  const sandbox = { document: { addEventListener() {} }, addEventListener() {}, navigator: {} };
  sandbox.window = sandbox;
  const context = vm.createContext(sandbox);
  vm.runInContext(
    "delete Object.fromEntries; delete Array.prototype.flat; delete Array.prototype.flatMap;" +
      "delete String.prototype.replaceAll; delete Promise.allSettled;",
    context
  );
  vm.runInContext(source, context);
  const result = await vm.runInContext(
    `Promise.allSettled([1, Promise.reject(2)]).then((settled) => JSON.stringify([
      Object.fromEntries([["a", 1]]), [1, [2, [3]]].flat(), [1, 2].flatMap((n) => [n, n]),
      "a.b.a".replaceAll("a", "c"), "a.b".replaceAll(".", "-"), settled.map((s) => s.status)
    ]))`,
    context
  );
  assert.equal(
    result,
    JSON.stringify([{ a: 1 }, [1, 2, [3]], [1, 1, 2, 2], "c.b.c", "a-b", ["fulfilled", "rejected"]])
  );
});
