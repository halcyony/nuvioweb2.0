cheerio 1.2 (the newest) needs six type checks that domutils 4 no longer
exports, and domutils 3 has known denial-of-service faults. This package is
domutils 4 plus those six, taken from domhandler. Remove it, the
`domutils` lines in `package.json` and the `COPY` in `deploy/own/Dockerfile`
as soon as cheerio accepts domutils 4.
