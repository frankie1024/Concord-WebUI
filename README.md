# Concord WebUI

**English** | [简体中文](README.zh-CN.md)

An all-in-one Docker image and Material You WebUI built for [Concord](https://github.com/concord-net/concord) (FlClash's Rust proxy core), inspired by the modern FlClash interface.

## Features

- **Concord Rust Core**: Ships with official prebuilt Linux binaries from `concord-net/concord` (`linux/amd64` and `linux/arm64`), offering low memory/CPU usage, a Rust TUN stack, and native IPv6 support.
- **FlClash-Inspired Material You WebUI**:
  - 6 Material You seed colors with Light, Dark, and System theme modes, plus a responsive layout (desktop navigation sidebar + mobile bottom bar).
  - **Dashboard**: Modular widget grid supporting add/remove, drag-or-button reordering, and layout reset; includes core status & power toggle, real-time upload/download speed waves, core & server memory usage, LAN proxy address quick copy, active/recent connections overview, proxy group preview, and toggleable multi-dimensional traffic analytics (by node/domain/rule) and exit IP & site latency probes.
  - **Proxies**: Two-column independent masonry collapsible proxy group cards with search, sort by latency or name, hide timed-out nodes, custom latency test URL & timeout, single-node/group delay tests, and Proxy Provider updates.
  - **Profiles**: Clash subscription URL import, local YAML upload, built-in YAML editor, and native `concord -t` validation; supports **Rule / YAML / JavaScript** profile overrides (preserved across remote subscription syncs), per-profile and global scheduled auto-updates (with `Subscription-Userinfo` quota & expiry parsing), runtime YAML inspection, link copy, QR code sharing, and file export.
  - **Connections / Rules / DNS Diagnostics / Logs**: Real-time WebSocket connection stream (with closed connection history, grouping by host or node, detail drawer, and disconnect actions), rule search & Rule Provider updates, built-in `/dns/query` diagnostics, level-filtered live logs, and core stdout console viewer.
  - **Docker Capability Detection & Feature Toggles**: Automatically detects container `/dev/net/tun` and `NET_ADMIN` capabilities and provides ready-to-copy Docker/YAML configuration snippets in **Settings**; 8 enhancement modules (traffic stats, exit IP check, DNS query, closed connections, connection grouping, subscription auto-update, node detail badges, core console) can each be toggled independently.
- **Dual Connection Modes**: Runs in Managed Mode out of the box to control the bundled Concord core inside the container, or switches to Remote External Controller Mode in **Settings** to connect to any external Concord or mihomo instance.

## Quick Start (Docker Compose)

Multi-arch images (`linux/amd64`, `linux/arm64`) are published simultaneously to **Docker Hub** and **GitHub Container Registry (GHCR)**:

- Docker Hub: `frankie1024/concord-webui:latest` (versioned tags such as `:0.1.3` are also available)
- GHCR: `ghcr.io/frankie1024/concord-webui:latest`

```yaml
services:
  concord-webui:
    image: frankie1024/concord-webui:latest
    # Alternative registry (GHCR):
    # image: ghcr.io/frankie1024/concord-webui:latest
    container_name: concord-webui
    restart: unless-stopped
    network_mode: host  # Share host network stack with native IPv6 support
    environment:
      - TZ=Asia/Shanghai
      - WEB_PORT=5080
      - CONCORD_CONTROLLER=0.0.0.0:9090
      # - CONCORD_SECRET=your-controller-secret
      # - WEB_AUTH_TOKEN=your-web-access-token
    volumes:
      - ./data:/data
      - ./config:/data/concord
    # Uncomment the lines below to enable Rust TUN mode:
    # cap_add:
    #   - NET_ADMIN
    # devices:
    #   - /dev/net/tun:/dev/net/tun
```

Start the container:

```bash
docker compose up -d
```

Or run directly with `docker run`:

```bash
docker run -d --name concord-webui --restart unless-stopped \
  --network host \
  -e TZ=Asia/Shanghai \
  -e WEB_PORT=5080 \
  -e CONCORD_CONTROLLER=0.0.0.0:9090 \
  -v $(pwd)/data:/data \
  -v $(pwd)/config:/data/concord \
  frankie1024/concord-webui:latest
```

Open `http://<host-ip>:5080` in your browser, go to **Profiles**, import your Clash subscription URL, and activate it.

### Migrating an Existing mihomo Configuration

If you already have a `config.yaml`, place it at `./config/config.yaml` (mounted to `/data/concord/config.yaml` inside the container) before starting. Concord WebUI will automatically import it as the default profile.

### Keeping Concord Core Up to Date (CI Auto-Builds + Built-in Updater)

Two complementary mechanisms keep the Concord core synced with upstream `concord-net/concord`:

1. **Automated GitHub Actions Tracking** ([`.github/workflows/docker.yml`](.github/workflows/docker.yml)):
   - **2-hour upstream checks**: Compares the latest `concord-net/concord` release against OCI labels (`org.concord.version` and asset fingerprint) on `:latest`, skipping builds when already up to date.
   - **Multi-arch build & dual-registry publish**: Once both `linux/amd64` and `linux/arm64` upstream binaries are uploaded, CI downloads and verifies them against `SHA256SUMS`, then pushes `:latest`, `:main`, semver tags (e.g. `:0.1.3`), and core-pinned tags (e.g. `:concord-v0.1.1-3`) to both **Docker Hub** (`frankie1024/concord-webui`) and **GHCR** (`ghcr.io/frankie1024/concord-webui`).
   - **Manual pinned builds**: Trigger `Build and Publish Docker Image` from the Actions tab with any `concord_version` (e.g. `v0.1.1+3` or `latest`).
   - **Host upgrade**: Run `docker compose pull && docker compose up -d` (or pair with Watchtower).
2. **Built-in WebUI Core Updater** (**Settings → Concord Core Update**):
   - **Hot updates without rebuilding the container**: Checks and downloads official prebuilt binaries into the persistent `/data/bin/concord` volume, automatically running `SHA256SUMS` verification, `--version` execution checks, and `config.yaml` compatibility checks before restarting the core.
   - **Automatic backup & rollback**: Backs up the previous binary before swapping and automatically rolls back if the new core fails to start; you can also switch to historical releases, roll back to the previous binary, or restore the image-bundled binary at any time.
   - **Scheduled auto-update & download acceleration**: Supports periodic background updates, prefers routing GitHub requests through the running Concord proxy (with automatic direct fallback), and supports custom GitHub download mirror prefixes.
   - **Seamless image upgrades**: When you later pull a newer Docker image whose bundled core is newer than a previously hot-updated binary, Concord WebUI automatically prefers the newer bundled core.

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `WEB_HOST` | `0.0.0.0` | Bind address for the WebUI and control API |
| `WEB_PORT` | `5080` | WebUI listening port |
| `DATA_DIR` | `/data` | Persistent data directory (profiles, settings, hot-updated core binaries) |
| `CONCORD_HOME` | `/data/concord` | Concord working directory (contains `config.yaml`) |
| `CONCORD_BIN` | `/usr/local/bin/concord` | Path to the bundled Concord binary |
| `CONCORD_CONTROLLER` | `0.0.0.0:9090` | Concord `external-controller` REST API listen address |
| `CONCORD_SECRET` | _(empty)_ | Optional secret for Concord `external-controller` |
| `WEB_AUTH_TOKEN` | _(empty)_ | Optional Bearer access token for the WebUI and management APIs (recommended if exposed publicly) |
| `AUTO_START` | `true` | Whether to start the Concord core automatically on container boot |

## Local Development

Requires Node.js 22+:

```bash
npm run install:all

# Terminal 1: start the backend control server (default port 5080)
npm run dev:server

# Terminal 2: start the Vite frontend dev server (default port 5173, proxies /api)
npm run dev:web
```

Production build:

```bash
npm run build
npm start
```

## Acknowledgements

- [concord-net/concord](https://github.com/concord-net/concord) — Rust proxy core
- [concord-net/FlClash](https://github.com/concord-net/FlClash) — UI design inspiration
