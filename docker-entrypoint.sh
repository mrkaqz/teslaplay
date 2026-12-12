#!/bin/sh
set -e
# yt-dlp has to keep up with YouTube changes, so update it on every start (set YTDLP_AUTO_UPDATE=false to skip).
if [ "${AUDIO_MODE:-true}" != "false" ] && [ "${YTDLP_AUTO_UPDATE:-true}" != "false" ]; then
  timeout 60 yt-dlp -U >/dev/null 2>&1 || echo "yt-dlp update skipped"
fi
exec node --disable-warning=ExperimentalWarning /app/server/index.js
