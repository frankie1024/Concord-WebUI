# syntax=docker/dockerfile:1

FROM --platform=$BUILDPLATFORM node:24-alpine AS web-builder
WORKDIR /src/web
COPY web/package.json web/package-lock.json* ./
RUN npm ci || npm install
COPY web/ ./
RUN npm run build

FROM --platform=$BUILDPLATFORM golang:1.24-alpine AS go-builder
ARG TARGETARCH
WORKDIR /src/backend
COPY backend/go.mod backend/go.sum* ./
RUN go mod download
COPY backend/ ./
RUN CGO_ENABLED=0 GOOS=linux GOARCH=${TARGETARCH} \
    go build -trimpath -ldflags="-s -w" -o /out/concord-webui ./cmd/concord-webui

FROM --platform=$BUILDPLATFORM alpine:3.21 AS concord-fetcher
ARG TARGETARCH
ARG CONCORD_VERSION=latest
ARG CONCORD_ASSETS_FINGERPRINT=""
RUN apk add --no-cache ca-certificates curl jq tar
RUN --mount=type=secret,id=github_token \
    set -eu; \
    echo "Fetching Concord musl (${CONCORD_VERSION}, arch=${TARGETARCH}, fp=${CONCORD_ASSETS_FINGERPRINT:-none})"; \
    case "${TARGETARCH}" in \
      amd64) ARCH="x86_64" ;; \
      arm64) ARCH="aarch64" ;; \
      *) echo "Unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    if [ "${CONCORD_VERSION}" = "latest" ]; then \
      API_URL="https://api.github.com/repos/concord-net/concord/releases/latest"; \
    else \
      ENCODED_VERSION="$(printf '%s' "${CONCORD_VERSION}" | jq -sRr @uri)"; \
      API_URL="https://api.github.com/repos/concord-net/concord/releases/tags/${ENCODED_VERSION}"; \
    fi; \
    if [ -f /run/secrets/github_token ] && [ -s /run/secrets/github_token ]; then \
      RELEASE_JSON="$(curl -fsSL --retry 3 --retry-delay 2 \
        -H "Accept: application/vnd.github+json" \
        -H "X-GitHub-Api-Version: 2022-11-28" \
        -H "Authorization: Bearer $(cat /run/secrets/github_token)" \
        "${API_URL}")"; \
    else \
      RELEASE_JSON="$(curl -fsSL --retry 3 --retry-delay 2 \
        -H "Accept: application/vnd.github+json" \
        -H "X-GitHub-Api-Version: 2022-11-28" \
        "${API_URL}")"; \
    fi; \
    ASSET_JSON="$(printf '%s' "${RELEASE_JSON}" | jq -ce --arg s1 "${ARCH}-unknown-linux-musl.tar.gz" --arg s2 "${ARCH}-unknown-linux-musl" '([.assets[] | select(.name | endswith($s1))] + [.assets[] | select(.name | endswith($s2))]) | first // empty')"; \
    ASSET_NAME="$(printf '%s' "${ASSET_JSON}" | jq -r '.name')"; \
    BIN_URL="$(printf '%s' "${ASSET_JSON}" | jq -r '.browser_download_url')"; \
    ASSET_DIGEST="$(printf '%s' "${ASSET_JSON}" | jq -r '.digest // empty')"; \
    SHA_URL="$(printf '%s' "${RELEASE_JSON}" | jq -r '.assets[] | select(.name == "SHA256SUMS") | .browser_download_url' | head -n 1)"; \
    test -n "${BIN_URL}"; \
    echo "Downloading Concord musl asset: ${BIN_URL}"; \
    curl -fsSL --retry 3 --retry-delay 2 "${BIN_URL}" -o "/tmp/${ASSET_NAME}"; \
    EXPECTED_SHA=""; \
    if [ -n "${SHA_URL}" ]; then \
      EXPECTED_SHA="$(curl -fsSL --retry 3 --retry-delay 2 "${SHA_URL}" | tr -d '\r' | awk -v name="${ASSET_NAME}" '$2 == name || $2 == "*" name { print $1; exit }')"; \
    fi; \
    if [ -z "${EXPECTED_SHA}" ] && [ -n "${ASSET_DIGEST}" ]; then \
      case "${ASSET_DIGEST}" in \
        sha256:*) EXPECTED_SHA="${ASSET_DIGEST#sha256:}" ;; \
      esac; \
    fi; \
    if [ -n "${EXPECTED_SHA}" ]; then \
      echo "Verifying SHA-256 checksum for ${ASSET_NAME}..."; \
      printf '%s  %s\n' "${EXPECTED_SHA}" "/tmp/${ASSET_NAME}" | sha256sum -c -; \
    fi; \
    case "${ASSET_NAME}" in \
      *.tar.gz) \
        mkdir -p /tmp/extract; \
        tar -xzf "/tmp/${ASSET_NAME}" -C /tmp/extract; \
        FOUND_BIN="$(find /tmp/extract -type f \( -name 'concord' -o -name 'concord-*' \) | head -n 1)"; \
        test -n "${FOUND_BIN}"; \
        mv "${FOUND_BIN}" /usr/local/bin/concord; \
        rm -rf /tmp/extract "/tmp/${ASSET_NAME}" ;; \
      *) \
        mv "/tmp/${ASSET_NAME}" /usr/local/bin/concord ;; \
    esac; \
    chmod +x /usr/local/bin/concord; \
    mkdir -p /usr/local/share; \
    printf '%s' "${RELEASE_JSON}" | jq \
      --arg asset "${ASSET_NAME}" \
      --arg sha256 "${EXPECTED_SHA}" \
      '{tag: .tag_name, name: .name, publishedAt: .published_at, htmlUrl: .html_url, assetName: $asset, sha256: $sha256}' \
      > /usr/local/share/concord-release.json

FROM alpine:3.21 AS runtime
LABEL org.opencontainers.image.title="Concord WebUI"
LABEL org.opencontainers.image.url="https://github.com/frankie1024/Concord-WebUI"
LABEL org.opencontainers.image.source="https://github.com/frankie1024/Concord-WebUI"
LABEL org.opencontainers.image.documentation="https://github.com/frankie1024/Concord-WebUI#readme"
LABEL org.opencontainers.image.description="Ultra-lightweight (~28MB compressed) Alpine Docker image & Material You WebUI for Concord (FlClash Rust proxy core) with Go control plane (~10MB RSS)"
LABEL org.opencontainers.image.licenses="MIT"

RUN apk add --no-cache ca-certificates tzdata iproute2 iptables libgcc libstdc++ \
    && mkdir -p /data/concord /data/profiles

WORKDIR /app
COPY --from=go-builder /out/concord-webui /usr/local/bin/concord-webui
COPY --from=web-builder /src/web/dist /app/web/dist
COPY --from=concord-fetcher /usr/local/bin/concord /usr/local/bin/concord
COPY --from=concord-fetcher /usr/local/share/concord-release.json /usr/local/share/concord-release.json

# Backward-compatibility shims for containers upgraded in-place from v0.1.x (node:24 base image)
# where Docker panels preserve legacy ENTRYPOINT ["docker-entrypoint.sh"], CMD ["node", "/app/server/dist/index.js"],
# or legacy HEALTHCHECK `node -e ...`. Fresh containers invoke /usr/local/bin/concord-webui directly.
RUN printf '%s\n' \
      '#!/bin/sh' \
      'if [ "$#" -eq 0 ] || { [ "${1:-}" = "node" ] && [ "${2:-}" = "/app/server/dist/index.js" ]; }; then' \
      '  exec /usr/local/bin/concord-webui' \
      'fi' \
      'exec "$@"' \
      > /usr/local/bin/docker-entrypoint.sh \
    && printf '%s\n' \
      '#!/bin/sh' \
      'if [ "${1:-}" = "-e" ]; then' \
      '  exec /usr/local/bin/concord-webui healthcheck' \
      'fi' \
      'exec /usr/local/bin/concord-webui' \
      > /usr/local/bin/node \
    && chmod +x /usr/local/bin/docker-entrypoint.sh /usr/local/bin/node \
    && /usr/local/bin/concord --version \
    && /usr/local/bin/concord-webui --version \
    && /usr/local/bin/docker-entrypoint.sh /usr/local/bin/concord --version

ARG CONCORD_VERSION=latest
ARG CONCORD_PUBLISHED_AT=""
ARG CONCORD_ASSETS_FINGERPRINT=""
ARG CONCORD_RELEASE_URL=""
LABEL org.concord.version="${CONCORD_VERSION}" \
      org.concord.published_at="${CONCORD_PUBLISHED_AT}" \
      org.concord.assets_fingerprint="${CONCORD_ASSETS_FINGERPRINT}" \
      org.concord.release_url="${CONCORD_RELEASE_URL}"

ENV WEB_HOST=0.0.0.0 \
    WEB_PORT=5080 \
    DATA_DIR=/data \
    WEB_DIST_DIR=/app/web/dist \
    CONCORD_BIN=/usr/local/bin/concord \
    CONCORD_CONTROLLER=127.0.0.1:9090 \
    AUTO_START=true \
    TZ=Asia/Shanghai

VOLUME ["/data"]
EXPOSE 5080 7890

# Native sub-millisecond Go healthcheck (~2MB RAM vs 65ms/45MB Node spawn)
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD ["/usr/local/bin/concord-webui", "healthcheck"]

ENTRYPOINT []
CMD ["/usr/local/bin/concord-webui"]
