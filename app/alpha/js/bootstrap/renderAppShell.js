import { Platform } from "../platform/index.js";
import { installOfflineNotice } from "../ui/components/offlineNotice.js";

const APP_SHELL = `
  <div id="app">
    <div id="account" class="screen"></div>
    <div id="profileSelection" class="screen"></div>
    <div id="essentialAddonSetup" class="screen"></div>
    <div id="quickSetup" class="screen"></div>
    <div id="phoneSetup" class="screen"></div>
    <div id="phoneSetupShare" class="screen"></div>
    <div id="home" class="screen"></div>
    <div id="detail" class="screen"></div>
    <div id="stream" class="screen"></div>
    <div id="castDetail" class="screen"></div>
    <div id="catalogSeeAll" class="screen"></div>
    <div id="folderDetail" class="screen"></div>
    <div id="collectionEdit" class="screen"></div>
    <div id="collectionFolderEdit" class="screen"></div>
    <div id="library" class="screen"></div>
    <div id="search" class="screen"></div>
    <div id="discover" class="screen"></div>
    <div id="settings" class="screen"></div>
    <div id="settingsSection" class="screen"></div>
    <div id="debugConsole" class="screen"></div>
    <div id="trakt" class="screen"></div>
    <div id="supportersContributors" class="screen"></div>
    <div id="licensesAttributions" class="screen"></div>
    <div id="plugin" class="screen"></div>
    <div id="plugins" class="screen"></div>
    <div id="catalogOrder" class="screen"></div>
    <div id="player" class="screen">
      <video id="videoPlayer" autoplay playsinline webkit-playsinline preload="auto"></video>
    </div>
  </div>
`;

// iPhone lets a video start with sound only right after a tap, and finding a
// source takes longer than that. Loading the empty player during the first tap
// is what WebKit counts as permission for the starts that follow.
function allowPlayerAfterFirstTap() {
  const media = globalThis.HTMLMediaElement?.prototype;
  if (!media || !("audioTracks" in media || "webkitAudioTracks" in media)) return;
  const allow = () => {
    const video = document.getElementById("videoPlayer");
    if (video && !video.currentSrc && !video.src) video.load();
    document.removeEventListener("click", allow, true);
    document.removeEventListener("keydown", allow, true);
  };
  document.addEventListener("click", allow, true);
  document.addEventListener("keydown", allow, true);
}

export function renderAppShell() {
  if (document.getElementById("app")) {
    return;
  }
  document.body.insertAdjacentHTML("afterbegin", APP_SHELL);
  if (Platform.isBrowser()) {
    installOfflineNotice();
    allowPlayerAfterFirstTap();
  }
}
