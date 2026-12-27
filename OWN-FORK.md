# Notes for this fork

This is a private person's own copy of [nuvioweb](https://github.com/saurabhhbansal/nuvioweb) (GPL-3.0), changed for his household. The work happens on the branch `custom/setup`; the app is in `app/alpha`. For work on this fork, this file goes before `AGENTS.md` and `docs/`, which describe the original project (its milestones, preview deploys and scope limits do not apply here).

**This repository is public.** No server addresses, keys, e-mail addresses, personal add-on links, personal title lists or local paths, in code, tests, commits or pull requests.

## What the fork adds
| What | Where in `app/alpha` |
| --- | --- |
| Films play inside the page (MKV and MP4 taken apart in the browser, fMP4 to MediaSource or ManagedMediaSource) | `js/core/player/remux/`: `mkvDemuxer.js`, `mp4Demuxer.js`, `trackWriter.js`, `fmp4.js`, `remuxSession.js` (buffers, limited by size), `audioTranscoder.js` (AC-3 to Opus), `mkvSubtitles.js` |
| Which copy starts, trying others, why not | `js/core/streams/playHere.js`, `streamPlayability.js`, `js/ui/screens/stream/streamScreen.js` |
| `tmdb:` ids turned into IMDb ids for indexers | `js/core/streams/imdbRequestId.js` |
| Setting up another phone by link or QR code | `js/core/setup/phoneSetupService.js`, `js/ui/screens/setup/` |
| My picks: recommendations made on the device | `js/core/recommend/personalPicks.js` (the recipe, pure), `personalPicksService.js` (history, TMDB, storage), data `assets/data/pick-lists.json` made by `scripts/pick-lists.mjs` |
| Heart and thumbs on a title's page | `js/ui/screens/detail/metaDetailsScreen.js` (`renderThumbs`) |
| Notices when an add-on is missing | `js/ui/screens/home/homeNotice.js`, `missingAddons.js` |
| Suggested order of rows, recommendation rows drawn as tiles | `js/core/addons/suggestedRowOrder.js`, `js/ui/screens/home/homeScreen.js` |
| Home waits for the account and asks again after a failed download | `homeScreen.js` (`awaitingAccount`), `js/core/profile/startupSyncService.js`, `js/core/network/retryRead.js` |
| One TMDB key on the server for every device | `nginx/own.conf` (`/tmdb/3/`), `docker/nginx-entrypoint.d/45-own-tmdb.sh`, `js/data/local/tmdbSettingsStore.js` |
| Server files | `deploy/own-compose.yaml`, `deploy/own/` (images), `.github/workflows/own-release.yml` (a push to `custom/setup` that passes the tests goes live by itself), `own-live-version.yml` (way back) |
| Own styling | end of `css/desktop.css`, marked "Own addition" |

## Rules
- Settings and row orders that Nuvio syncs are never changed by the app on its own. What this fork adds stays on the device.
- `HomeCatalogStore.ensureOrderKeys` writes a synced order: own rows must not go through it.
- Home is kept alive under a title's page: coming back calls `onRouteRevealed`, not `mount`.
- An iPhone gives a page about 105 MB for picture data. Limit buffers by size, not seconds.
- Never try real films in a loop: each look can cost a download at an indexer.
- Every text on screen has an entry in `res/values/strings.xml`.
- New behaviour gets a test that fails without the change.

## Tests
```
cd app/alpha && npm ci && npx eslint js
NUVIO_LOCAL_PROPERTIES=$PWD/../../tests/fixtures/build.properties npm run build && npm test   # some tests read the build
cd ../.. && npm ci && npx playwright test -c playwright.own.config.mjs   # needs Google Chrome; build first
```
`tests/browser/fakeAccount.mjs` stands in for a Nuvio account. Neither Chrome nor WebKitGTK is an iPhone: say what was not checked on a real one.
