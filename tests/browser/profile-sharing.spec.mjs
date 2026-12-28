import { expect, test } from "@playwright/test";
import { installFakeAccount, signInWithFakeAccount } from "./fakeAccount.mjs";

const panel = ".profile-editor-panel";
const switchName = "Same setup as the main profile";
const row = (page) => page.getByRole("switch", { name: switchName, exact: true });
const save = (page) => page.locator("[data-action='submit-editor']");

async function pickerAction(page, action, press) {
  const control = page.locator(`[data-action='${action}']`);
  const profile = page.getByRole("button", { name: "Profile", exact: true });
  await expect(control.or(profile).first()).toBeVisible();
  if (!await control.isVisible()) await press(profile);
  await press(control);
}

async function openEditor(page, id, press) {
  await pickerAction(page, "open-management", press);
  await press(page.locator(`.profile-card[data-profile-id="${id}"]`));
  await expect(page.locator(panel)).toBeVisible();
}

function fixtures(account) {
  account.setProfiles([
    { profile_index: 1, name: "Main", is_primary: true },
    { profile_index: 2, name: "Alex", uses_primary_addons: false, uses_primary_plugins: false },
    { profile_index: 3, name: "Family", uses_primary_addons: true, uses_primary_plugins: true }
  ]);
  for (const id of [1, 2, 3]) {
    account.store.set(`collections:${id}`, [{ collections_json: [
      { id: `tile-${id}`, title: `Fixture collection ${id}`, folders: [] }
    ] }]);
    account.store.set(`addons:${id}`, [{ url: `http://127.0.0.1:4373/fixture-${id}/manifest.json`, enabled: true, profile_id: id }]);
    account.store.set(`settings:${id}`, { version: 1, features: { theme_settings: { amoled_mode: { type: "boolean", value: id !== 3 } } } });
    account.store.set(`home:${id}`, [{ platform: "home_catalog_shared", settings_json: {
      items: [{ addon_id: "fixture", catalog_id: `row-${id}`, type: "movie", order: 0, enabled: false }]
    } }]);
  }
}

async function localContext(browser, options) {
  const context = await browser.newContext(options);
  await context.route("**/*", (route) => new URL(route.request().url()).hostname === "127.0.0.1"
    ? route.continue() : route.abort());
  return context;
}

for (const width of [390, 428, 440, 1280]) {
  const touch = width < 500;
  test(`sharing round trip at ${width}px`, async ({ browser }, testInfo) => {
    const local = { viewport: { width, height: touch ? 900 : 850 }, hasTouch: touch, isMobile: touch, reducedMotion: "reduce" };
    const context = await localContext(browser, local);
    const account = await installFakeAccount(context);
    fixtures(account);
    const ownSetup = () => structuredClone([...account.store].filter(([key]) => /^(collections|addons|plugins|settings|home):[123]$/.test(key)));
    const before = ownSetup();
    const page = await context.newPage();
    const press = (locator) => touch ? locator.tap() : locator.click();
    await page.goto("/");
    await openEditor(page, 2, press);
    await expect(row(page)).toBeEnabled();
    await expect(row(page)).toHaveAttribute("aria-checked", "false");
    expect((await row(page).boundingBox()).height).toBeGreaterThanOrEqual(44);
    await expect(page.getByText("Uses its own setup", { exact: true })).toBeVisible();
    if (touch) await press(row(page));
    else {
      await row(page).focus();
      await page.keyboard.press("Space");
    }
    await expect(row(page)).toHaveAttribute("aria-checked", "true");
    await expect(page.getByText(/1 own collection is kept/)).toBeVisible();
    await press(save(page));
    await expect(page.getByText("Sharing saved", { exact: true })).toBeVisible();
    const active = page.locator(panel);
    await active.screenshot({ path: testInfo.outputPath(`sharing-${width}-on.png`), animations: "disabled" });
    await page.reload();
    await openEditor(page, 2, press);
    await expect(row(page)).toHaveAttribute("aria-checked", "true");
    await press(page.locator("[data-action='cancel-editor']"));
    await press(page.locator("[data-action='close-management']"));
    await pickerAction(page, "sign-out", press);
    await signInWithFakeAccount(page);
    await openEditor(page, 2, press);
    await expect(row(page)).toHaveAttribute("aria-checked", "true");

    const other = await localContext(browser, local);
    await installFakeAccount(other, { shared: account });
    const remotePage = await other.newPage();
    await remotePage.goto("/");
    await openEditor(remotePage, 2, press);
    await expect(row(remotePage)).toHaveAttribute("aria-checked", "true");
    await press(row(remotePage));
    await press(save(remotePage));
    await expect(remotePage.getByText("Sharing saved", { exact: true })).toBeVisible();
    await expect(row(remotePage)).toHaveAttribute("aria-checked", "false");
    await remotePage.locator(panel).screenshot({ path: testInfo.outputPath(`sharing-${width}-off.png`), animations: "disabled" });
    expect(ownSetup()).toEqual(before);
    expect(account.profiles().find((item) => item.profile_index === 2)).toMatchObject({
      uses_primary_addons: false, uses_primary_plugins: false
    });
    expect(account.profiles().find((item) => item.profile_index === 3)).toMatchObject({
      uses_primary_addons: true, uses_primary_plugins: true
    });
    expect(account.store.has("web_profile_sharing:3")).toBe(false);

    await page.reload();
    await openEditor(page, 3, press);
    await expect(row(page)).toHaveAttribute("aria-checked", "false");
    await expect(page.getByText("Shares add-ons only", { exact: true })).toBeVisible();
    await press(page.locator("[data-action='cancel-editor']"));
    await press(page.locator(".profile-card[data-profile-id='add']"));
    await page.locator("[data-role='editor-name-input']").fill("New profile");
    await expect(row(page)).toHaveAttribute("aria-checked", "false");
    await press(row(page));
    await press(save(page));
    await expect(page.getByText("Sharing saved", { exact: true })).toBeVisible();
    expect(account.store.get("web_profile_sharing:4")[0].settings_json.mode).toBe("all");
    await expect.poll(() => account.store.get("settings:4")?.features?.theme_settings?.amoled_mode?.value).toBe(true);
    await other.close();
    await context.close();
  });
}

test("offline reads and unconfirmed saves preserve the last confirmed choice", async ({ browser }) => {
  const context = await localContext(browser, { viewport: { width: 428, height: 900 }, hasTouch: true });
  const account = await installFakeAccount(context);
  fixtures(account);
  let failed = "read";
  await context.route("**/rest/v1/rpc/sync_*profile_settings_blob*", (route) => {
    const body = route.request().postDataJSON();
    const isRead = route.request().url().endsWith("sync_pull_profile_settings_blob");
    return body.p_platform === "web_profile_sharing" && failed === (isRead ? "read" : "save")
      ? route.abort() : route.fallback();
  });
  const page = await context.newPage();
  await page.goto("/");
  await openEditor(page, 2, (locator) => locator.tap());
  await expect(page.getByText("Could not check sharing. Try again when you are connected.", { exact: true })).toBeVisible();
  await expect(row(page)).toHaveCount(0);
  expect(account.store.has("web_profile_sharing:2")).toBe(false);
  failed = "save";
  await page.getByRole("button", { name: "Retry sharing check" }).tap();
  await row(page).tap();
  await save(page).tap();
  await expect(page.getByText("Could not confirm the save. Your last confirmed setup is still in use.")).toBeVisible();
  await expect(row(page)).toHaveAttribute("aria-checked", "false");
  expect(account.store.has("web_profile_sharing:2")).toBe(false);
  failed = null;
  await row(page).tap();
  await save(page).tap();
  await expect(page.getByText("Sharing saved", { exact: true })).toBeVisible();
  failed = "read";
  await page.reload();
  await openEditor(page, 2, (locator) => locator.tap());
  await expect(row(page)).toHaveAttribute("aria-checked", "true");
  await expect(row(page)).toBeDisabled();
  expect(account.store.get("web_profile_sharing:2")[0].settings_json.mode).toBe("all");
  await context.close();
});

test("a customised profile is never switched on because its tiles could not be read", async ({ browser }) => {
  const context = await localContext(browser, { viewport: { width: 428, height: 900 }, hasTouch: true });
  const account = await installFakeAccount(context);
  fixtures(account);
  let failed = true;
  await context.route("**/rest/v1/rpc/sync_pull_collections", (route) =>
    failed && route.request().postDataJSON().p_profile_id === 3 ? route.abort() : route.fallback());
  const page = await context.newPage();
  const tap = (locator) => locator.tap();
  await page.goto("/");
  await openEditor(page, 3, tap);
  await expect(page.getByText("Could not check sharing. Try again when you are connected.", { exact: true })).toBeVisible();
  await expect(row(page)).toHaveCount(0);
  await page.locator("[data-role='editor-name-input']").fill("Family two");
  await save(page).tap();
  await expect(page.getByText("Profile saved", { exact: true })).toBeVisible();
  expect(account.store.has("web_profile_sharing:3")).toBe(false);
  failed = false;
  await page.getByRole("button", { name: "Retry sharing check" }).tap();
  await expect(row(page)).toHaveAttribute("aria-checked", "false");
  await expect(page.getByText("Shares add-ons only", { exact: true })).toBeVisible();
  await context.close();
});
