import { defineConfig, devices } from "@playwright/test";
// The whole app in Apple's engine, on a GitHub Mac (.github/workflows/safari.yml).
export default defineConfig({
  testDir: "./tests/safari",
  testMatch: "**/*.spec.mjs",
  timeout: 60000,
  workers: 1,
  reporter: "list",
  use: { baseURL: "http://127.0.0.1:4371", ...devices["iPhone 15 Pro Max"], browserName: "webkit", serviceWorkers: "block" },
  webServer: [
    { command: "node tests/browser/server.mjs", env: { NUVIO_PWA_TEST: "1", NUVIO_ADDON_TEST: "1" }, url: "http://127.0.0.1:4371", timeout: 15000 },
    { command: "node tests/fixtures/addons/server.mjs", url: "http://127.0.0.1:4373/health", timeout: 15000 }
  ]
});
