#!/bin/sh
# Writes deploy/own-compose.yaml for the current commit. Usage: deploy/own-server.sh
set -eu
cd "$(dirname "$0")"
sha=$(git rev-parse HEAD); short=$(printf %.7s "$sha")
old=$(grep -oE 'tar\.gz/[0-9a-f]{40}' own-compose.yaml | head -1 | cut -d/ -f2); oldshort=$(printf %.7s "$old")
sed -i "s/$old/$sha/g; s/$oldshort/$short/g" own-compose.yaml
sha256sum own-compose.yaml | cut -c1-16
