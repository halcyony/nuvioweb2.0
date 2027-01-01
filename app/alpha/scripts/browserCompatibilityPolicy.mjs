// The oldest browsers the web build is compiled for. Chromium 68 is LG's
// webOS 5 TV browser: the script is lowered for it and start-guard.js adds the
// few functions it lacks. Layout is not promised that far back: flex gap needs
// Chromium 84 and aspect-ratio 88.
export const browserCompatibilityPolicy = Object.freeze({
  chromiumVersion: 68,
  safariVersion: 15
});

export const esbuildTargets = Object.freeze([
  `chrome${browserCompatibilityPolicy.chromiumVersion}`,
  `safari${browserCompatibilityPolicy.safariVersion}`
]);

export const browserslistTargets = Object.freeze([
  `Chrome >= ${browserCompatibilityPolicy.chromiumVersion}`,
  `Safari >= ${browserCompatibilityPolicy.safariVersion}`,
  `iOS >= ${browserCompatibilityPolicy.safariVersion}`
]);
