#!/bin/sh
# Starts both images together, without keys, and checks what a visitor gets.
# Usage: smoke.sh <web image> <return image> <commit, 7 characters>
set -eu
docker network create smoke >/dev/null
docker run -d --name nuvio-return --network smoke --read-only --cap-drop ALL "$2" >/dev/null
docker run -d --name nuvio-web --network smoke --memory 128m -p 127.0.0.1:8080:8080 \
  -e NUVIO_ENABLE_EXTERNAL_RETURN_BRIDGE=true -e NUVIO_SUPABASE_URL=https://account.example -e NUVIO_SUPABASE_ANON_KEY=public "$1" >/dev/null
at=http://127.0.0.1:8080
for _ in $(seq 20); do curl -fsS -o /dev/null $at/ && curl -fsS -o /dev/null $at/api/external-return/health && break; sleep 1; done
fail() { echo "FAIL $1"; docker logs nuvio-web 2>&1 | tail -20; docker logs nuvio-return 2>&1 | tail -20; exit 1; }
[ "$(curl -fsS $at/version.txt)" = "$3" ] || fail version
curl -fsS $at/ | grep -q "app.bundle.js" || fail page
curl -fsS -o /dev/null $at/app.bundle.js || fail bundle
curl -fsSI $at/ | grep -qi "^content-security-policy:" || fail headers
# Settings are written in base64.
curl -fsS $at/nuvio.env.js | grep -qF "$(printf %s https://account.example | base64)" || fail settings
curl -fsS $at/api/external-return/health | grep -q '"ok":true' || fail helper
# A player adds the whole address it played to its report.
token=0123456789abcdef0123456789abcdef
long=$(printf 'x%.0s' $(seq 17000))
curl -fsS -o /dev/null "$at/api/external-return/report/$token?outcome=stopped&provider=infuse&position=1200&lastPlayedUrl=$long" || fail "long report"
curl -fsS "$at/api/external-return/collect/$token" | grep -q '"position":1200' || fail collect
[ "$(curl -s -o /dev/null -w '%{http_code}' $at/tmdb/3/movie/11)" = 404 ] || fail "tmdb without a key"
echo "ok $3"
