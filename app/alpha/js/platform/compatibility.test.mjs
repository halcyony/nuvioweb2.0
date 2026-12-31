import test from "node:test";
import assert from "node:assert/strict";
import { installPlatformCompatibility } from "./compatibility.js";

test("the oldest TV engines receive Object.hasOwn without changing native browsers", () => {
  const legacy = {};
  installPlatformCompatibility(legacy);
  const value = Object.create({ inherited: true });
  value.own = undefined;
  assert.equal(legacy.hasOwn(value, "own"), true);
  assert.equal(legacy.hasOwn(value, "inherited"), false);
  assert.throws(() => legacy.hasOwn(null, "own"), TypeError);
  assert.equal(Object.getOwnPropertyDescriptor(legacy, "hasOwn").enumerable, false);
  const native = { hasOwn: () => "native" };
  const original = native.hasOwn;
  installPlatformCompatibility(native);
  assert.equal(native.hasOwn, original);
});
