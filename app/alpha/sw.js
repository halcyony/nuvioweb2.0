const CACHE_NAME = "nuvio-app-shell-__NUVIO_APP_VERSION__";
// Every translation file the build found. Only English is precached (it is the
// fallback for every key); the others are cached the first time they are used.
const LOCALE_ASSETS = __NUVIO_LOCALE_ASSETS__;
const DEFAULT_LOCALE_ASSETS = LOCALE_ASSETS.filter((entry) => /^\.\/res\/values\/[^/]+$/.test(entry));
// Every code-split chunk of the app bundle, written by the build. All of them
// are precached so a screen first opened offline still loads.
const APP_CHUNKS = __NUVIO_APP_CHUNKS__;
const APP_SHELL = [
  "./index.html",
  "./start-guard.js",
  "./app.bundle.js",
  "./css/base.css",
  "./css/components.css",
  "./css/desktop.css",
  "./assets/fonts/inter-latin-var.woff2",
  "./assets/fonts/material-icons-subset.woff2",
  "./manifest.webmanifest",
  "./assets/brand/nuvio-favicon.png",
  "./assets/brand/app_logo_wordmark.png",
  "./assets/brand/pwa-apple-touch-icon-180.png",
  "./assets/brand/pwa-icon-192.png",
  "./assets/brand/pwa-icon-512.png",
  "./assets/brand/pwa-icon-maskable-192.png",
  "./assets/brand/pwa-icon-maskable-512.png",
  "./assets/icons/imdb_logo_2016.svg",
  "./assets/icons/ic_player_play.svg",
  "./assets/icons/ic_player_pause.svg",
  "./assets/icons/ic_player_skip_next.svg",
  "./assets/icons/ic_player_subtitles.svg",
  "./assets/icons/ic_player_audio_filled.svg",
  "./assets/icons/ic_player_audio_outline.svg",
  "./assets/icons/ic_player_source.svg",
  "./assets/icons/ic_player_episodes.svg",
  "./assets/icons/ic_player_aspect_ratio.svg",
  "./assets/icons/ic_player_picture_in_picture.svg",
  "./assets/icons/ic_player_volume.svg",
  "./assets/icons/ic_player_volume_muted.svg",
  "./assets/icons/ic_player_fullscreen.svg",
  "./assets/icons/ic_player_fullscreen_exit.svg",
  "./assets/icons/ic_player_external.svg",
  "./assets/icons/ic_player_back.svg",
  "./assets/icons/ic_player_more.svg",
  "./assets/libs/qrcode-generator.js",
  ...DEFAULT_LOCALE_ASSETS,
  ...APP_CHUNKS
];

// Relative entries resolve against the worker's own URL, so a deploy under a
// sub-path (example.com/app/) matches its own files and nothing else.
function scopedPath(entry) {
  return new URL(entry, self.location.href).pathname;
}

const APP_SHELL_PATHS = new Set(APP_SHELL.map(scopedPath));
const LOCALE_PATHS = new Set(LOCALE_ASSETS.map(scopedPath));
const ENV_PATH = scopedPath("./nuvio.env.js");

// Pictures (posters, tiles, backdrops) are kept between visits and builds: with a
// weak signal the page then draws what this device has already seen. Lists,
// streams and account data are never kept here.
const PICTURE_CACHE = "nuvio-pictures-v1";
const PICTURE_SAVED_AT = "x-nuvio-saved-at";
const PICTURE_LIMIT = 1500;
const PICTURE_MAX_BYTES = 1.5 * 1024 * 1024;
// Fetched ahead per visit: the tile covers of a large setup are 20 MB together.
const PICTURES_AHEAD = 40;
const PICTURE_RETRY_WAITS_MS = [1500, 5000];
const DAY_MS = 24 * 60 * 60 * 1000;
// These hosts give a new picture a new address, so a saved one stays right.
const LASTING_PICTURE_HOSTS = new Set(["image.tmdb.org"]);
// Hosts that do not let a page read their pictures: shown as before, not kept.
const unreadablePictureHosts = new Set();
const PICTURES_BETWEEN_TRIMS = 50;
// The browser stops and starts this worker often: the first picture saved after
// a start checks the limit, or short visits would never get to it.
let picturesSavedSinceTrim = PICTURES_BETWEEN_TRIMS - 1;

const GOOGLE_FONT_ORIGINS = new Set(["https://fonts.googleapis.com", "https://fonts.gstatic.com"]);

// The cache name follows the build, so each build installs into an empty cache
// -- but filling it is where the new build was being lost. `addAll` fetches
// through the HTTP cache, and build assets are served with a seven-day lifetime
// (nginx/default.conf), so a brand-new cache was filled with the app.bundle.js
// the browser already had. The shell looked freshly cached and was a week old.
//
// `cache: "reload"` is the whole fix: every entry comes from the network, so
// nothing a previous build left behind can answer for it.
function cacheAppShell() {
  return caches
    .open(CACHE_NAME)
    .then((cache) =>
      cache.addAll(APP_SHELL.map((entry) => new Request(entry, { cache: "reload" })))
    );
}

async function cacheGoogleFont(request) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request);
    if (response.ok || response.type === "opaque") {
      await cache.put(request, response.clone());
    }
    return response;
  } catch {
    return cache.match(request);
  }
}

async function trimPictures(limit = PICTURE_LIMIT) {
  const cache = await caches.open(PICTURE_CACHE);
  const keys = await cache.keys();
  // Oldest first: a refreshed picture moves to the end.
  await Promise.all(keys.slice(0, Math.max(0, keys.length - limit)).map((key) => cache.delete(key)));
}

async function savePicture(url, response) {
  try {
    const body = await response.blob();
    if (!body.size || body.size > PICTURE_MAX_BYTES || !/^image\//.test(body.type)) return;
    const cache = await caches.open(PICTURE_CACHE);
    await cache.delete(url);
    await cache.put(url, new Response(body, {
      headers: { "content-type": body.type, [PICTURE_SAVED_AT]: String(Date.now()) }
    }));
    picturesSavedSinceTrim += 1;
    if (picturesSavedSinceTrim >= PICTURES_BETWEEN_TRIMS) {
      picturesSavedSinceTrim = 0;
      await trimPictures();
    }
  } catch {
    // Most likely the device is out of room: give a third back.
    await trimPictures(Math.round(PICTURE_LIMIT * 0.66)).catch(() => {});
  }
}

function fetchReadablePicture(url) {
  return fetch(url, { mode: "cors", credentials: "omit" });
}

async function loadPicture(request, keep) {
  const host = new URL(request.url).host;
  for (let attempt = 0; ; attempt += 1) {
    if (!unreadablePictureHosts.has(host)) {
      try {
        const response = await fetchReadablePicture(request.url);
        if (response.ok) keep(savePicture(request.url, response.clone()));
        return response;
      } catch {
        // No signal, or a host that refuses to be read. The next line tells.
      }
    }
    try {
      const response = await fetch(request);
      unreadablePictureHosts.add(host);
      return response;
    } catch (error) {
      if (attempt >= PICTURE_RETRY_WAITS_MS.length) throw error;
      await new Promise((resolve) => setTimeout(resolve, PICTURE_RETRY_WAITS_MS[attempt]));
    }
  }
}

async function answerPicture(request, keep) {
  const saved = await caches
    .open(PICTURE_CACHE)
    .then((cache) => cache.match(request.url))
    .catch(() => null);
  if (!saved) return loadPicture(request, keep);
  const age = Date.now() - Number(saved.headers.get(PICTURE_SAVED_AT) || 0);
  const keepsFor = LASTING_PICTURE_HOSTS.has(new URL(request.url).host) ? 60 * DAY_MS : DAY_MS;
  if (age > keepsFor) {
    keep(
      fetchReadablePicture(request.url)
        .then((response) => (response.ok ? savePicture(request.url, response) : null))
        .catch(() => {})
    );
  }
  return saved;
}

// Tile covers, fetched ahead a few at a time, so that a tile further down is
// there when the signal is not.
async function keepPictures(urls) {
  const wanted = [...new Set(Array.isArray(urls) ? urls : [])]
    .filter((url) => /^https:\/\//.test(url) && !unreadablePictureHosts.has(new URL(url).host));
  let left = PICTURES_AHEAD;
  const cache = await caches.open(PICTURE_CACHE);
  const next = async () => {
    while (wanted.length && left > 0) {
      const url = wanted.shift();
      if (await cache.match(url)) continue;
      left -= 1;
      const response = await fetchReadablePicture(url);
      if (response.ok) await savePicture(url, response);
    }
  };
  // The first failure ends it: the signal is weak, and what is on screen goes first.
  await Promise.all([next(), next()].map((run) => run.catch(() => { wanted.length = 0; })));
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    // No skipWaiting here: an open page keeps the build it started with until
    // the user taps "Reload" in the update prompt, which sends SKIP_WAITING.
    cacheAppShell()
  );
});

function cacheLocale(locale) {
  const normalized = String(locale || "").trim().toLowerCase();
  if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/.test(normalized)) return Promise.resolve();
  const prefix = `./res/values-${normalized}/`;
  const entries = LOCALE_ASSETS.filter((entry) => entry.startsWith(prefix));
  if (!entries.length) return Promise.resolve();
  return caches
    .open(CACHE_NAME)
    .then((cache) => cache.addAll(entries.map((entry) => new Request(entry, { cache: "reload" }))))
    .catch(() => {});
}

self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type === "SKIP_WAITING") {
    self.skipWaiting();
  } else if (data.type === "CACHE_LOCALE") {
    event.waitUntil?.(cacheLocale(data.locale));
  } else if (data.type === "KEEP_PICTURES") {
    event.waitUntil?.(keepPictures(data.urls).catch(() => {}));
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys
      .filter((key) => key.startsWith("nuvio-app-shell-") && key !== CACHE_NAME)
      .map((key) => caches.delete(key)))).then(() => self.clients.claim())
  );
});

self.addEventListener("push", (event) => {
  let payload;
  try { payload = event.data?.json?.(); } catch (_) { return; }
  if (payload?.type !== "external-playback-return") return;
  const finished = payload.kind === "finished";
  event.waitUntil(self.registration.showNotification("NuvioWeb", {
    body: finished ? "Playback completed. Tap to return to NuvioWeb." : "Playback updated. Tap to return to NuvioWeb.",
    tag: "nuvio-external-playback-return",
    data: { type: "external-playback-return" }
  }));
});

self.addEventListener("notificationclick", (event) => {
  if (event.notification?.data?.type !== "external-playback-return") return;
  event.notification.close();
  event.waitUntil((async () => {
    const scope = self.registration.scope;
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const existing = clients.find((client) => String(client.url || "").startsWith(scope));
    if (existing) return existing.focus();
    return self.clients.openWindow(scope);
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (GOOGLE_FONT_ORIGINS.has(url.origin)) {
    event.respondWith(cacheGoogleFont(request));
    return;
  }
  if (request.destination === "image" && url.protocol === "https:" && url.origin !== self.location.origin) {
    event.respondWith(answerPicture(request, (work) => event.waitUntil(work)));
    return;
  }
  if (url.origin !== self.location.origin) return;
  // Runtime deployment configuration must always be fetched from the active
  // container, so the network answers first and a redeployed container's
  // values win. But a failed fetch is not "no configuration" -- it is offline,
  // and letting the script fail leaves every config value empty. An empty
  // SUPABASE_URL turns every cloud call into a relative URL, answered by
  // whatever served the page with a 404, for the rest of that page's life and
  // with no way back. So the last copy that was fetched stands in.
  if (url.pathname === ENV_PATH) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            void caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() =>
          caches.match(request, { ignoreSearch: true }).then((cached) => cached || Response.error())
        )
    );
    return;
  }
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(() => caches.match("./index.html")));
    return;
  }
  // Exact paths only. Anything not listed (add-on data, images, new files)
  // goes to the network as if there were no worker.
  if (!APP_SHELL_PATHS.has(url.pathname) && !LOCALE_PATHS.has(url.pathname)) return;
  event.respondWith(
    // This build's own files only. A file of another build, saved under this
    // one's name or found in another cache, asks for parts that no longer exist,
    // and then the app does not start, however often it is loaded again.
    caches.open(CACHE_NAME).then((cache) =>
      cache.match(request, { ignoreSearch: true }).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response.ok && LOCALE_PATHS.has(url.pathname)) {
            // Clone now: once the page starts reading the body it can't be copied.
            void cache.put(request, response.clone());
          }
          return response;
        });
      })
    )
  );
});
