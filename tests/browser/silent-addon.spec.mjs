import { test, expect } from "@playwright/test";
import { installFakeAccount, openSignedInHome } from "./fakeAccount.mjs";

// An add-on that takes the connection and never answers used to keep the whole
// app on its start logo, at every opening.
const headers = { "access-control-allow-origin": "*" };
const manifest = (name, resources, catalogs = []) => ({ id: `example.${name.toLowerCase()}`, version: "1.0.0", name, types: ["movie"], idPrefixes: ["tt"], resources, catalogs });

async function open(page, context, { late = null, resources = ["catalog"] } = {}) {
  const state = { silent: true };
  await installFakeAccount(context, { addons: ["https://good.example", "https://silent.example"] });
  await context.route("https://good.example/**", (route) => route.fulfill({ headers, json: route.request().url().endsWith("/manifest.json")
    ? manifest("Good", ["catalog"], [{ type: "movie", id: "films", name: "Good films" }])
    : { metas: [{ id: "tt9000001", type: "movie", name: "A Film" }] } }));
  await context.route("https://silent.example/**", async (route) => {
    if (state.silent) {
      if (!late) return;
      await new Promise((resolve) => setTimeout(resolve, late));
    }
    await route.fulfill({ headers, json: route.request().url().endsWith("/manifest.json")
      ? manifest("Silent", resources, resources.includes("catalog") ? [{ type: "movie", id: "late", name: "Late films" }] : [])
      : { metas: [{ id: "tt9000002", type: "movie", name: "A Late Film" }] } }).catch(() => {});
  });
  const started = Date.now();
  await openSignedInHome(page, { expect });
  await expect(page.locator("#home")).toContainText("Good films", { timeout: 9000 });
  return { state, took: Date.now() - started };
}

for (const resources of [["catalog"], ["subtitles"]]) {
  test(`Home comes without the one that never answers (${resources})`, async ({ page, context }) => {
    test.setTimeout(60000);
    const { took } = await open(page, context, { resources });
    expect(took).toBeLessThan(12000);
  });
}

test("a slow one joins Home when it answers", async ({ page, context }) => {
  test.setTimeout(60000);
  // It is always this slow, also when Home asks it again.
  await open(page, context, { late: 7000 });
  await expect(page.locator("#home")).toContainText("Late films", { timeout: 35000 });
});
