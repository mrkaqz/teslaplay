#!/bin/sh
# Starts the built image the way Home Assistant does: a data folder owned by root that
# holds options.json. Used by CI.  usage: smoke-image.sh IMAGE ADDON_VERSION
set -eu
image=$1
version=$2
name=tp-smoke
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; docker volume rm "$name" >/dev/null 2>&1 || true; }
trap 'docker logs "$name" 2>&1 | tail -30; cleanup' EXIT

cleanup
docker volume create "$name" >/dev/null
docker run --rm -v "$name:/data" --entrypoint sh "$image" -c \
  'echo "{\"video_cache_mb\": 123, \"reset_password\": false}" > /data/options.json && chmod 600 /data/options.json && chown -R root:root /data && chmod 755 /data'

docker run -d --init --name "$name" -v "$name:/data" -p 7540:7540 -e YTDLP_AUTO_UPDATE=false "$image" >/dev/null
for i in $(seq 1 30); do curl -sf http://127.0.0.1:7540/healthz >/dev/null && break; sleep 1; done
curl -sf http://127.0.0.1:7540/healthz

echo "- setup can write to the data folder"
curl -sf -X POST -H 'content-type: application/json' -d '{"password":"smoke-test-pw"}' http://127.0.0.1:7540/api/setup

echo "- the server does not run as root"
uid=$(docker exec "$name" sh -c 'for p in /proc/[0-9]*; do tr "\0" " " < $p/cmdline 2>/dev/null | grep -q "^node .*server/index.js" && stat -c %u $p; done' | head -1)
test "$uid" = "1000"

echo "- yt-dlp and ffmpeg work for that user"
docker exec -u node "$name" yt-dlp --version
docker exec -u node "$name" sh -c 'ffmpeg -version | head -1'

echo "- password reset from a shell still works"
docker exec "$name" node --disable-warning=ExperimentalWarning /app/server/reset.js

echo "- Home Assistant labels"
test "$(docker inspect -f '{{index .Config.Labels "io.hass.version"}}' "$image")" = "$version"
test "$(docker inspect -f '{{index .Config.Labels "io.hass.type"}}' "$image")" = "app"
test "$(docker inspect -f '{{index .Config.Labels "io.hass.arch"}}' "$image")" = "amd64"

trap - EXIT
cleanup
echo "smoke test passed"
