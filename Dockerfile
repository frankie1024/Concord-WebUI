# syntax=docker/dockerfile:1

FROM --platform=$BUILDPLATFORM node:24-trixie-slim AS web-builder
WORKDIR /src/web
COPY web/package.json web/package-lock.json* ./
RUN npm ci || npm install
COPY web/ ./
RUN npm run build

FROM --platform=$BUILDPLATFORM node:24-trixie-slim AS server-builder
WORKDIR /src/server
COPY server/package.json server/package-lock.json* ./
RUN npm ci || npm install
COPY server/ ./
RUN npm run build && npm prune --omit=dev

FROM --platform=$BUILDPLATFORM debian:trixie-slim AS concord-fetcher
ARG TARGETARCH
ARG CONCORD_VERSION=latest
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl jq \
    && rm -rf /var/lib/apt/lists/*
RUN --mount=type=secret,id=github_token \
    set -eux; \
    case "${TARGETARCH}" in \
      amd64) ARCH="x86_64" ;; \
      arm64) ARCH="aarch64" ;; \
      *) echo "Unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    if [ "${CONCORD_VERSION}" = "latest" ]; then \
      API_URL="https://api.github.com/repos/concord-net/concord/releases/latest"; \
    else \
      API_URL="https://api.github.com/repos/concord-net/concord/releases/tags/${CONCORD_VERSION}"; \
    fi; \
    if [ -f /run/secrets/github_token ] && [ -s /run/secrets/github_token ]; then \
      RELEASE_JSON="$(curl -fsSL -H "Authorization: Bearer $(cat /run/secrets/github_token)" "${API_URL}")"; \
    else \
      RELEASE_JSON="$(curl -fsSL "${API_URL}")"; \
    fi; \
    BIN_URL="$(printf '%s' "${RELEASE_JSON}" | jq -r ".assets[] | select(.name | endswith(\"${ARCH}-unknown-linux-gnu\")) | .browser_download_url" | head -n 1)"; \
    test -n "${BIN_URL}"; \
    echo "Downloading Concord binary: ${BIN_URL}"; \
    curl -fsSL "${BIN_URL}" -o /usr/local/bin/concord; \
    chmod +x /usr/local/bin/concord

FROM node:24-trixie-slim AS runtime
LABEL org.opencontainers.image.title="Concord WebUI"
LABEL org.opencontainers.image.source="https://github.com/frankie1024/Concord-WebUI"
LABEL org.opencontainers.image.description="All-in-one Docker image for Concord (FlClash Rust Core) with FlClash Material You WebUI"
LABEL org.opencontainers.image.licenses="MIT"

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates tzdata iproute2 iptables \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /data/concord /data/profiles

WORKDIR /app
COPY --from=concord-fetcher /usr/local/bin/concord /usr/local/bin/concord
COPY --from=server-builder /src/server/package.json /app/server/package.json
COPY --from=server-builder /src/server/node_modules /app/server/node_modules
COPY --from=server-builder /src/server/dist /app/server/dist
COPY --from=web-builder /src/web/dist /app/web/dist

ENV NODE_ENV=production \
    WEB_HOST=0.0.0.0 \
    WEB_PORT=5080 \
    DATA_DIR=/data \
    CONCORD_BIN=/usr/local/bin/concord \
    CONCORD_CONTROLLER=0.0.0.0:9090 \
    AUTO_START=true \
    TZ=Asia/Shanghai

VOLUME ["/data"]
EXPOSE 5080 7890 9090

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.WEB_PORT || 5080) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "/app/server/dist/index.js"]
