import { test, expect } from "@playwright/test";
import { installFakeAccount, openSignedInHome } from "./fakeAccount.mjs";

// A brand-new account reaches Home with nothing to answer. Quick Setup stays
// available from Settings, by remote too.
const LG =
  "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 WebAppManager";

const route = (page) => page.evaluate(() => window.__NUVIO_CURRENT_ROUTE__);
const focusedText = (page) => page.evaluate(() => document.activeElement?.textContent.trim() || "");

async function pressUntil(page, key, wanted) {
  for (let step = 0; step < 30; step += 1) {
    if (await page.evaluate((selector) => Boolean(document.activeElement?.matches(selector)), wanted)) return;
    await page.keyboard.press(key);
    await page.waitForTimeout(60);
  }
  throw new Error(`${key} never reached ${wanted}`);
}

test.use({ userAgent: LG, viewport: { width: 1920, height: 1080 } });

test("a new account lands on Home, and its one card opens the setup link box by remote", async ({ page, context }) => {
  await installFakeAccount(context);
  await openSignedInHome(page, { expect });
  const notice = page.locator("#home .home-notice");
  await expect(notice).toHaveCount(1, { timeout: 20000 });
  await expect(notice.getByRole("button")).toHaveText(["Use a setup link", "Add an add-on"]);
  await pressUntil(page, "ArrowRight", '[data-action="openSetupLink"]');
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => focusedText(page)).toBe("Add an add-on");
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => focusedText(page)).toBe("Use a setup link");
  await page.keyboard.press("Enter");
  await expect(page.locator("#phoneSetup h1")).toHaveText("Use a setup link");
  await expect(page.locator("#phoneSetup .setup-link-box input")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect.poll(() => route(page)).toBe("home");
});

test("Settings, Playback opens Quick setup, and the arrows answer its questions", async ({ page, context }) => {
  await installFakeAccount(context);
  await openSignedInHome(page, { expect });
  await page.locator("#home").getByText("Settings", { exact: true }).first().click();
  await page.locator("#settings").getByText("Playback", { exact: true }).first().click();
  await page.getByText("Quick setup", { exact: true }).first().click();
  await expect(page.locator("#quickSetup h1")).toHaveText("Choose a player");
  await pressUntil(page, "ArrowDown", ".quick-setup-actions button");
  await pressUntil(page, "ArrowRight", ".quick-setup-next");
  await page.keyboard.press("Enter");
  await expect(page.locator("#quickSetup .quick-setup-progress-label")).toContainText("Step 2");
  await pressUntil(page, "ArrowUp", ".quick-setup-option-choose");
  await page.keyboard.press("ArrowDown");
  const chosen = await page.evaluate(() => document.activeElement.dataset.mode);
  await page.keyboard.press("Enter");
  // The answer keeps the focus after the page redraws.
  await expect(page.locator(`#quickSetup [data-mode="${chosen}"]`)).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(`#quickSetup [data-mode="${chosen}"]`)).toBeFocused();
  await pressUntil(page, "ArrowDown", ".quick-setup-actions button");
  await pressUntil(page, "ArrowRight", ".quick-setup-next");
  await page.keyboard.press("Enter");
  await expect.poll(() => route(page)).toMatch(/^settings/);
  await expect(page.locator("#quickSetup")).toBeHidden();
});
