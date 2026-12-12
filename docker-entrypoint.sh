#!/bin/sh
set -e
# Start as root only to hand the data folder to the app's user (Home Assistant mounts it
# owned by root), then run everything else as that user.
if [ "$(id -u)" = "0" ]; then
  mkdir -p "${DATA_DIR:-/data}"
  chown -R node:node "${DATA_DIR:-/data}" /opt/yt-dlp
  export HOME=/home/node
  exec setpriv --reuid=node --regid=node --init-groups "$0" "$@"
fi
# yt-dlp has to keep up with YouTube changes, so update it on every start (set YTDLP_AUTO_UPDATE=false to skip).
# Both the canvas video player and audio-only mode use it, so skip only when both are turned off.
uses_ytdlp=true
if [ "${AUDIO_MODE:-true}" = "false" ] && [ "${VIDEO_STREAM:-true}" = "false" ]; then uses_ytdlp=false; fi
if [ "$uses_ytdlp" = "true" ] && [ "${YTDLP_AUTO_UPDATE:-true}" != "false" ]; then
  timeout 60 yt-dlp -U 2>&1 || echo "yt-dlp update skipped"
fi
exec node --disable-warning=ExperimentalWarning /app/server/index.js
