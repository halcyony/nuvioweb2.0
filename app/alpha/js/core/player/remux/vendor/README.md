# DTS and TrueHD decoders

`dts.js` and `truehd.js` are the WebAssembly builds inside [@mediabunny/dts](https://www.npmjs.com/package/@mediabunny/dts) and [@mediabunny/truehd](https://www.npmjs.com/package/@mediabunny/truehd), version 1.66.8. The packages only offer them wrapped for Mediabunny's own player, so the two files are kept here. Only the export line differs.

- The bridge code is under the Mozilla Public License 2.0 (`licenses/LICENSE.mediabunny`), its source: https://github.com/Vanilagy/mediabunny/tree/main/packages
- FFmpeg's libavcodec is under the LGPL 2.1 or later (`licenses/LICENSE.ffmpeg`), its source: https://ffmpeg.org, build steps in the repository above.

To update: `npm pack` both packages and take `dist/modules/build/*.js` again.
