import { test, expect } from "@playwright/test";
import { installFakeAccount, openSignedInHome } from "./fakeAccount.mjs";

test.use({ viewport: { width: 428, height: 900 }, hasTouch: true, isMobile: true });

test("the back arrow of Manage Profiles works every time", async ({ page, context }) => {
  await installFakeAccount(context);
  await openSignedInHome(page, { expect });
  const arrow = page.locator("[data-action='close-management']");
  for (let round = 0; round < 3; round += 1) {
    await page.getByRole("button", { name: "Profile", exact: true }).tap();
    await page.locator("[data-action='open-management']").tap();
    await expect(arrow).toBeVisible();
    await arrow.tap();
    await expect(arrow, `round ${round + 1}`).toBeHidden();
    await expect(page.locator("#profileSelection")).toBeHidden();
  }
});

test("the back arrow also works when the app opened on the profile picker", async ({ page, context }) => {
  const account = await installFakeAccount(context);
  account.setProfiles([{ profile_index: 1, name: "Main", is_primary: true }, { profile_index: 2, name: "Alex" }]);
  await page.goto("/");
  const arrow = page.locator("[data-action='close-management']");
  const card = page.locator("#profileSelection .profile-card[data-profile-id='2']");
  const manage = page.locator("[data-action='open-management']");
  await expect(manage).toBeVisible();
  for (let round = 0; round < 3; round += 1) {
    await manage.tap();
    await expect(arrow).toBeVisible();
    await arrow.tap();
    await expect(arrow, `round ${round + 1}`).toBeHidden();
    // The first time the picker was all there was, so that is where it returns.
    if (round === 0) await card.tap();
    await expect(page.locator("#profileSelection")).toBeHidden();
    await page.getByRole("button", { name: "Profile", exact: true }).tap();
  }
});
