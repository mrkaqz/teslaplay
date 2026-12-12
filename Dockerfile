# ---- build: frontend + production node_modules ----
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

# ---- yt-dlp (standalone binary, no Python needed) ----
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS ytdlp
ARG TARGETARCH
# CI passes the current release number, so a cached layer can never keep an old yt-dlp.
ARG YTDLP_VERSION=latest
RUN node -e " \
  const a = process.env.TARGETARCH || (process.arch === 'arm64' ? 'arm64' : 'amd64'); \
  const map = { arm64: 'yt-dlp_linux_aarch64', arm: 'yt-dlp_linux_armv7l', amd64: 'yt-dlp_linux' }; \
  const f = map[a] || 'yt-dlp_linux'; \
  const v = process.env.YTDLP_VERSION; \
  fetch('https://github.com/yt-dlp/yt-dlp/releases/' + (v === 'latest' ? 'latest/download/' : 'download/' + v + '/') + f) \
    .then(r => { if (!r.ok) throw new Error('download ' + r.status); return r.arrayBuffer(); }) \
    .then(b => require('fs').writeFileSync('/yt-dlp', Buffer.from(b), { mode: 0o755 })) \
    .catch(e => { console.error(e); process.exit(1); });"

# ---- runtime ----
FROM node:22-bookworm-slim AS runtime
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg \
  && rm -rf /var/lib/apt/lists/*
# yt-dlp lives in a folder the app user owns, so "yt-dlp -U" can replace it on start.
RUN mkdir -p /data /opt/yt-dlp && chown node:node /data /opt/yt-dlp
COPY --from=ytdlp --chown=node:node /yt-dlp /opt/yt-dlp/yt-dlp
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server ./server
COPY --from=build /app/web/dist ./web/dist
COPY docker-entrypoint.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/docker-entrypoint.sh
ARG APP_VERSION=dev
ENV NODE_ENV=production PORT=7540 DATA_DIR=/data APP_VERSION=$APP_VERSION PATH=/opt/yt-dlp:$PATH
# No USER here: the entrypoint drops to "node" after preparing the data folder.
EXPOSE 7540
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["docker-entrypoint.sh"]

# ---- labels Home Assistant reads from the add-on image ----
FROM runtime AS arch-amd64
LABEL io.hass.arch=amd64
FROM runtime AS arch-arm64
LABEL io.hass.arch=aarch64
FROM arch-${TARGETARCH}
ARG ADDON_VERSION=dev
LABEL io.hass.type=app io.hass.version=$ADDON_VERSION
