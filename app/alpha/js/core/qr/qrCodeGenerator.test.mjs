import test from "node:test";
import assert from "node:assert/strict";

test("a QR code asked for before its library arrives is drawn when it does", async (t) => {
  let script;
  const before = { document: globalThis.document, element: globalThis.HTMLScriptElement };
  globalThis.HTMLScriptElement = function HTMLScriptElement() {};
  globalThis.document = { createElement: () => (script = {}), head: { appendChild() {} } };
  t.after(() => {
    globalThis.document = before.document;
    globalThis.HTMLScriptElement = before.element;
    delete globalThis.qrcode;
  });

  const { QrCodeGenerator } = await import("./qrCodeGenerator.js");
  const drawn = [];
  const context = new Proxy({}, { get: (_, name) => (name === "getImageData" ? () => ({}) : () => {}) });
  const canvas = { getContext: () => context };
  QrCodeGenerator.generate(canvas, "https://example.invalid", 420);
  assert.equal(canvas.width, undefined);

  globalThis.qrcode = () => ({
    addData: (value) => drawn.push(value),
    make() {},
    getModuleCount: () => 1,
    isDark: () => true
  });
  script.onload();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(drawn, ["https://example.invalid"]);
  assert.equal(canvas.width, 420);
});
