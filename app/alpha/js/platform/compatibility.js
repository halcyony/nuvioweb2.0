// Older TV engines lack Object.hasOwn, which is used by sync and source
// diagnostics. Keep the native implementation on all newer browsers.
export function installPlatformCompatibility(object = Object) {
  if (typeof object.hasOwn !== "function") {
    Object.defineProperty(object, "hasOwn", {
      configurable: true,
      writable: true,
      value: (target, key) => Object.prototype.hasOwnProperty.call(target, key)
    });
  }
}
