#!/bin/sh
set -eu
# Hands the TMDB key from the container's environment to nginx (nginx/own.conf).
# A value that is not a plain TMDB key is ignored, and is never printed.
case "${TMDB_API_KEY:-}" in
  "") key="" ;;
  *[!0-9a-fA-F]*) key=""; echo "TMDB_API_KEY is not an API key (32 letters and digits); ignored." >&2 ;;
  *) key=$TMDB_API_KEY ;;
esac
umask 077
mkdir -p /etc/nginx/own
printf 'set $tmdb_key "%s";\n' "$key" > /etc/nginx/own/tmdb-key.conf
