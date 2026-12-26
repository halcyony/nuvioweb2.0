import { addonRepository } from "../../data/repository/addonRepository.js";
import { ExperienceModeStore } from "../../data/local/experienceModeStore.js";
import { LayoutPreferences } from "../../data/local/layoutPreferences.js";
import { ProfileSettingsSyncService } from "./profileSettingsSyncService.js";
import { getPendingSetupStatus } from "../setup/pendingSetup.js";
import { Platform } from "../../platform/index.js";

export async function resolveExperienceRoute(profileId, { pullRemoteSettings = true } = {}) {
  // Browser profile activation must be able to choose its route from the local
  // profile cache. The normal background startup sync refreshes remote settings
  // immediately after navigation and store notifications update affected UI.
  if (pullRemoteSettings) {
    await ProfileSettingsSyncService.pull(profileId);
  }

  let experience = ExperienceModeStore.getForProfile(profileId);
  const layout = LayoutPreferences.getForProfile(profileId);
  if (!experience.mode && layout.hasChosenLayout) {
    experience = ExperienceModeStore.setForProfile(
      profileId,
      { mode: "ADVANCED" },
      { syncSource: "bootstrap" }
    );
  }

  // New profiles enter the browser Home experience directly.
  if (!experience.mode) {
    experience = ExperienceModeStore.setForProfile(
      profileId,
      { mode: "ADVANCED" },
      { syncSource: "bootstrap" }
    );
  }

  // A setup link opened on this phone comes before every other question,
  // because it answers them.
  if (Platform.isBrowser() && getPendingSetupStatus()) return "phoneSetup";

  // In a browser there is nothing to ask first: a new profile goes to Home, and
  // Home says what is missing. Quick Setup lives in Settings. The add-on setup
  // page points at a QR code for a phone, so only the TV builds show it.
  if (!Platform.isBrowser() && experience.mode === "ESSENTIAL" && !experience.addonSetupSkipped) {
    const addons = await addonRepository.getInstalledAddons().catch(() => []);
    if (!addons.length) return "essentialAddonSetup";
  }
  return "home";
}
