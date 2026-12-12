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
RUN node -e " \
  const a = process.env.TARGETARCH || (process.arch === 'arm64' ? 'arm64' : 'amd64'); \
  const map = { arm64: 'yt-dlp_linux_aarch64', arm: 'yt-dlp_linux_armv7l', amd64: 'yt-dlp_linux' }; \
  const f = map[a] || 'yt-dlp_linux'; \
  fetch('https://github.com/yt-dlp/yt-dlp/releases/latest/download/' + f) \
    .then(r => { if (!r.ok) throw new Error('download ' + r.status); return r.arrayBuffer(); }) \
    .then(b => require('fs').writeFileSync('/yt-dlp', Buffer.from(b), { mode: 0o755 })) \
    .catch(e => { console.error(e); process.exit(1); });"

# ---- runtime ----
FROM node:22-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg \
  && rm -rf /var/lib/apt/lists/*
COPY --from=ytdlp --chown=node:node /yt-dlp /usr/local/bin/yt-dlp
RUN mkdir -p /data && chown node:node /data
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server ./server
COPY --from=build /app/web/dist ./web/dist
COPY docker-entrypoint.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/docker-entrypoint.sh
ENV NODE_ENV=production PORT=7540 DATA_DIR=/data
USER node
EXPOSE 7540
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["docker-entrypoint.sh"]
