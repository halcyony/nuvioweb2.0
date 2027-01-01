import { test, expect } from "@playwright/test";
import { FAKE_IDENTITY_ORIGIN, installFakeAccount, openSignedInHome } from "./fakeAccount.mjs";

const addon = "https://screen-fixture.example.invalid";
const title = '长夜 "月亮" & <星星>';
const longName = "特别长的名字".repeat(24);
const catalog = { type: "movie", id: "browse", name: longName, extra: [{ name: "search" }] };
const manifest = { id: "fixture.screens", version: "1.0.0", name: longName, types: ["movie"], resources: ["catalog"], catalogs: [catalog] };
const cors = { "access-control-allow-origin": "*" };
const lg = "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 WebAppManager";

test.beforeEach(async ({ context }) => {
  await context.route("**/*", (route) =>
    new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort("blockedbyclient"));
});

async function mockAddon(context, respond) {
  await context.route(`${addon}/**`, async (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname);
    const json = (body, status = 200) => route.fulfill({ json: body, status, headers: cors });
    if (path === "/manifest.json") return json(manifest);
    return respond ? respond(path, json) : json({ metas: [] });
  });
}

async function pressBack(page) {
  await page.evaluate(() => {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "keyCode", { value: 461 });
    document.activeElement.dispatchEvent(event);
  });
}

async function openAddons(page) {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.locator('[data-focus-key="nav:contentDiscovery"]').click();
  await page.locator('[data-focus-key="contentDiscovery:addons"]').click();
  await expect(page.locator("#desktop-addon-url")).toBeVisible();
}

test("Search preserves a Chinese title with quotes and angle brackets", async ({ page, context }) => {
  await installFakeAccount(context, { addons: [addon] });
  await mockAddon(context, (path, json) => json({
    metas: path.includes("search=") ? [{ id: "tt9000001", type: "movie", name: title }] : []
  }));
  await openSignedInHome(page, { expect });
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const input = page.locator("#searchInput");
  await input.fill("长夜");
  const card = page.locator("#search .search-result-card[data-item-id='tt9000001']");
  await expect(card).toBeVisible();
  await expect(card.locator(".search-result-name")).toHaveText(title);
  await expect(card).toHaveAttribute("data-item-title", title);
  await expect(input).toBeFocused();
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("an immediate Discover tap opens a loading screen with Back", async ({ page, context }) => {
    const response = Promise.withResolvers();
    await installFakeAccount(context, { addons: [addon] });
    await mockAddon(context, (_path, json) => json({ message: "Unavailable fixture" }, 503));
    await openSignedInHome(page, { expect });
    await context.unroute(`${addon}/**`);
    await mockAddon(context, async (_path, json) => {
      await response.promise;
      return json({ message: "Unavailable fixture" }, 503);
    });
    await page.clock.setFixedTime(new Date());
    await page.getByRole("button", { name: "Search", exact: true }).tap();
    await page.locator('[data-action="openDiscover"]').tap();
    try {
      await expect.poll(() => page.evaluate(() => window.__NUVIO_CURRENT_ROUTE__)).toBe("discover");
      await expect(page.locator("#discover .seeall-loading")).toBeVisible({ timeout: 2000 });
      await page.locator('[data-action="desktopDiscoverBack"]').tap();
      await expect(page.locator("#searchInput")).toBeVisible();
    } finally {
      response.resolve();
    }
  });
});

test.describe("remote", () => {
  test.use({ viewport: { width: 1920, height: 1080 }, userAgent: lg });

  test("Back dismisses add-on removal before leaving Settings", async ({ page, context }) => {
    await installFakeAccount(context, { addons: [addon] });
    await mockAddon(context);
    await openSignedInHome(page, { expect });
    await openAddons(page);
    const remove = page.locator("[data-addon-remove]");
    await remove.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.locator("[data-addon-remove-cancel]")).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(page.locator("[data-addon-remove-confirm]")).toBeFocused();
    await pressBack(page);
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(remove).toBeVisible();
    await expect(remove).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
  });
});

test("Back cancels an in-flight profile unlock", async ({ page, context }) => {
  const account = await installFakeAccount(context);
  account.setProfiles([{ profile_index: 1, name: "Main", is_primary: true }, { profile_index: 2, name: "保护的个人资料" }]);
  const rpc = `${FAKE_IDENTITY_ORIGIN}/rest/v1/rpc`;
  await context.route(`${rpc}/sync_pull_profile_locks`, (route) =>
    route.fulfill({ json: [{ profile_index: 2, pin_enabled: true }], headers: cors }));
  const reply = Promise.withResolvers();
  await context.route(`${rpc}/verify_profile_pin`, async (route) => {
    await reply.promise;
    await route.fulfill({ json: { unlocked: true }, headers: cors });
  });
  await page.goto("/");
  const locked = page.locator('#profileSelection [data-profile-id="2"]');
  await locked.click();
  const pin = page.locator("[data-role=native-pin-input]");
  const verify = page.waitForRequest(`${rpc}/verify_profile_pin`);
  await pin.fill("1234");
  await verify;
  await page.keyboard.press("Escape");
  await expect(pin).toBeHidden();
  const verified = page.waitForResponse(`${rpc}/verify_profile_pin`);
  reply.resolve();
  await verified;
  await expect(locked).toBeFocused();
  await locked.click({ timeout: 4000 });
  await expect(pin).toBeVisible();
});

test.describe("phone library", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("Back closes the Library search before leaving the screen", async ({ page, context }) => {
    await installFakeAccount(context);
    await openSignedInHome(page, { expect });
    await page.getByRole("button", { name: "Library", exact: true }).tap();
    const toggle = page.locator('#library [data-action="toggleLibrarySearch"]');
    await toggle.tap();
    const input = page.locator("#library [data-library-search]");
    await input.fill("长夜");
    await expect(page.locator("#library .library-empty-title")).toHaveText("No matches");
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(input).toHaveValue("长夜");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goBack();
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(input).toBeHidden();
    await expect(toggle).toBeFocused();
  });
});

test("Settings Back returns keyboard focus to the section just visited", async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installFakeAccount(context);
  await openSignedInHome(page, { expect });
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const section = page.locator('[data-focus-key="nav:contentDiscovery"]');
  await section.press("Enter");
  await expect(page.locator('[data-focus-key="contentDiscovery:addons"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(section).toBeVisible();
  await expect(section).toBeFocused();
});

for (const device of [
  { name: "touch", viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  { name: "desktop", viewport: { width: 1440, height: 900 } },
  { name: "TV keys", viewport: { width: 1920, height: 1080 }, userAgent: lg }
]) {
  test.describe(device.name, () => {
    const { name, ...options } = device;
    test.use(options);

    test("empty screens, profile creation and add-on recovery", async ({ page, context }) => {
      test.setTimeout(45000);
      page.setDefaultTimeout(7000);
      const activate = (node) => name === "touch" ? node.tap() : name === "TV keys" ? node.press("Enter") : node.click();
      const nav = (label) => page.getByRole("button", { name: label, exact: true });
      const account = await installFakeAccount(context);
      await openSignedInHome(page, { expect });

      await activate(nav("Search"));
      await expect(page.locator("#search .search-empty-state-idle")).toBeVisible();
      await activate(page.locator('[data-action="openDiscover"]'));
      await expect(page.locator("#discover .discover-empty-state")).toContainText("Choose a catalog");
      if (name === "TV keys") await pressBack(page);
      else await activate(page.locator('[data-action="desktopDiscoverBack"]'));
      await expect(page.locator("#searchInput")).toBeVisible();

      await activate(nav("Library"));
      await expect(page.locator("#library .library-empty-title")).toBeVisible();
      await context.setOffline(true);
      await expect(page.locator("#app-offline-notice")).toBeVisible();
      await expect(page.locator("#library")).toBeVisible();
      await context.setOffline(false);
      await expect(page.locator("#app-offline-notice")).toBeHidden();

      await activate(nav("Profile"));
      const manage = page.locator('[data-action="open-management"]');
      await activate(manage);
      await expect(page.getByRole("heading", { name: "Manage Profiles" })).toBeVisible();
      const add = page.locator('#profileSelection [data-profile-id="add"]');
      await activate(add);
      const editor = page.locator('[data-overlay-root="editor"]');
      const profileName = "特别长的名字用于测试个人资料界面";
      await editor.locator("input[type=text]").fill(profileName);
      const submit = editor.locator('[data-action="submit-editor"]');
      if (name === "touch") {
        const { x, y, width, height } = await submit.boundingBox();
        await page.touchscreen.tap(x + width / 2, y + height / 2);
        await page.touchscreen.tap(x + width / 2, y + height / 2);
      } else if (name === "desktop") {
        await submit.dblclick();
      } else {
        await submit.press("Enter");
      }
      await expect.poll(() => account.profiles().filter((profile) => profile.name === profileName)).toHaveLength(1);
      const done = editor.getByRole("button", { name: "Done", exact: true });
      await expect(done).toBeEnabled();
      await activate(done);
      await expect(editor).toBeHidden();
      if (name === "TV keys") await pressBack(page);
      else await activate(page.locator('[data-action="close-management"]'));
      await expect(page.locator("#library")).toBeVisible();

      await activate(nav("Settings"));
      await activate(page.locator('[data-focus-key="nav:contentDiscovery"]'));
      const section = page.locator('[data-focus-key="contentDiscovery:addons"]');
      await activate(section);
      const input = page.locator("#desktop-addon-url");
      await expect(input).toBeVisible();
      await expect(page.locator(".desktop-addon-empty")).toContainText("No addons");
      const manifestReply = Promise.withResolvers();
      await context.route(`${addon}/manifest.json`, async (route) => {
        await manifestReply.promise;
        await route.fulfill({ status: 503, json: { message: "Fixture manifest unavailable" }, headers: cors });
      });
      await input.fill(`${addon}/manifest.json`);
      await activate(nav("Add Addon"));
      try {
        await expect(nav("Adding…")).toBeDisabled();
      } finally {
        manifestReply.resolve();
      }
      await expect(page.getByRole("alert")).toContainText("Fixture manifest unavailable");
      await mockAddon(context);
      await activate(nav("Add Addon"));
      const card = page.locator("[data-addon-card]");
      await expect(card.getByRole("heading")).toHaveText(longName);
      await expect.poll(() => account.store.get("addons:1")?.length).toBe(1);
      const box = await card.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(device.viewport.width + 1);
      await activate(page.locator("[data-settings-back]"));
      await expect(page.locator("#settings")).toBeVisible();
    });
  });
}
