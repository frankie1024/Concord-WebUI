# Concord WebUI

**English** | [简体中文](README.zh-CN.md)

An ultra-lightweight Alpine Docker image (~50 MB) and Material You WebUI built for [Concord](https://github.com/concord-net/concord) (FlClash's Rust proxy core), powered by a zero-dependency Go control plane (~8–12 MB RSS) and also released as a ~152 KB pure static `external-ui` bundle.

## Features

- **Ultra-Lightweight Architecture (Alpine + Go Control Plane + Concord `musl` Core)**:
  - Ships official `linux-musl` Concord binaries (`linux/amd64` and `linux/arm64`) with a static Go control plane and native sub-millisecond `healthcheck`, shrinking total image size to ~50 MB and control-plane RSS to ~8–12 MB.
  - **Adaptive Hardware Tuning**: Automatically detects container cgroup memory & CPU limits — on tight low-spec hosts (≤ 512 MiB RAM), automatically enables Concord's `--memory-watchdog` / `--memory-limit` and low-RSS jemalloc to prevent OOM; on capable multi-core hosts (> 2 CPUs & > 1 GiB/unlimited), runs completely unconstrained with full jemalloc thread-cache throughput.
  - **Native Upstream `compose` & Transactional `SIGHUP` Reload**: Delegates Rule / YAML / JS (`main(config, profileName)`) profile overrides to Concord's native Rust `compose` + built-in QuickJS engine, validates candidate configs with `concord -t` before overwriting disk snapshots (preserving the last working snapshot on failed subscription refreshes), and hot-reloads via `SIGHUP` with automatic rollback.
- **High-Performance FlClash Material You WebUI**:
  - 6 Material You seed colors, Light/Dark/System theme modes, and responsive desktop sidebar + mobile bottom navigation.
  - Fine-grained reactive telemetry store, single multiplexed `/api/stream` WebSocket with server-side Delta connection encoding, virtual scrolling for 50,000+ rules and thousands of connections, on-demand `/logs` streaming, zero-dependency YAML syntax-highlighting editor, route/modal code splitting, and pre-compressed Brotli/Gzip static assets.
  - **Dashboard / Proxies / Profiles / Connections / Rules / DNS Diagnostics / Logs / Settings**: Customizable modular dashboard, 2-column collapsible proxy cards, subscription import/auto-update/overrides/QR share, live & closed connection history, HTTPS multi-source exit IP & real HTTP site probing, DNS diagnostics, Docker TUN & proxy env copy, optional WebUI username/password login (`/data/auth.json`, compatible with `WEB_AUTH_TOKEN`), and online Concord core updater with SHA-256 verification and automatic rollback.
- **Zero-Backend Static `external-ui` Mode**:
  - Each release also publishes `concord-webui-static.tar.gz` (~152 KB), which can be extracted directly into Concord's `external-ui` directory for **0 extra processes and 0 MB extra RAM** on ultra-low-spec routers/embedded devices.

## Quick Start (Docker Compose)

Multi-arch images (`linux/amd64`, `linux/arm64`) are published simultaneously to **Docker Hub** and **GitHub Container Registry (GHCR)**:

- Docker Hub: `frankie1024/concord-webui:latest` (versioned tags such as `:0.1.5` are also available)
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
      - CONCORD_CONTROLLER=127.0.0.1:9090
      # - CONCORD_SECRET=your-controller-secret
      # - WEB_AUTH_TOKEN=your-web-access-token
      # - CONCORD_MEMORY_LIMIT=256MiB  # Optional manual override (auto-enabled only on <=512MiB containers)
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
  -v $(pwd)/data:/data \
  -v $(pwd)/config:/data/concord \
  frankie1024/concord-webui:latest
```

Open `http://<host-ip>:5080` in your browser, go to **Profiles**, import your Clash subscription URL, and activate it.

### Pure Static `external-ui` Deployment (Zero Backend)

If you already run standalone `concord` and want zero extra server overhead:

1. Download `concord-webui-static.tar.gz` (~152 KB) from the GitHub Release and extract it into `<concord-home>/ui`.
2. Add `external-ui: ui` to your Concord `config.yaml`.
3. Open `http://<host-ip>:9090/ui/` (or append `?secret=your-secret` to auto-authenticate). Concord WebUI automatically detects `external-ui` mode and connects directly to Concord.

### Migrating an Existing mihomo Configuration

Place your existing `config.yaml` at `./config/config.yaml` (mounted to `/data/concord/config.yaml`) before starting. Concord WebUI automatically imports it as the default profile.

### Keeping Concord Core Up to Date

- **Automated CI Images**: GitHub Actions checks upstream `concord-net/concord` every 2 hours and publishes updated multi-arch images (`docker compose pull && docker compose up -d`).
- **Built-in Core Updater**: Open **Settings → Concord Core Update** to hot-update `/data/bin/concord` directly from upstream `linux-musl.tar.gz` releases with SHA-256 verification, config compatibility checks, automatic rollback, scheduled updates, proxy routing, and custom GitHub mirror prefixes.

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `WEB_HOST` | `0.0.0.0` | Bind address for the WebUI and control API |
| `WEB_PORT` | `5080` | WebUI listening port |
| `DATA_DIR` | `/data` | Persistent data directory (profiles, settings, hot-updated core binaries) |
| `CONCORD_HOME` | `/data/concord` | Concord working directory (contains `config.yaml`) |
| `CONCORD_BIN` | `/usr/local/bin/concord` | Path to the bundled Concord binary |
| `CONCORD_CONTROLLER` | `127.0.0.1:9090` | Concord `external-controller` address (loopback-only by default, proxied via port 5080; set `0.0.0.0:9090` + `CONCORD_SECRET` if external dashboards need direct access) |
| `CONCORD_SECRET` | _(empty)_ | Optional secret for Concord `external-controller` |
| `WEB_AUTH_TOKEN` | _(empty)_ | Optional Bearer access token for the WebUI and management APIs (also compatible with optional WebUI username/password login saved in `/data/auth.json`; delete `auth.json` and restart to reset forgotten web passwords) |
| `AUTO_START` | `true` | Whether to start the Concord core automatically on container boot |
| `DISABLE_CORE_UPDATER` | `false` | Set to `true` to disable online core update and rollback endpoints |
| `BLOCK_PRIVATE_SUBSCRIPTIONS` | `false` | Set to `true` to block subscription imports from LAN/loopback IPs (keep `false` if using local Sub-Store) |
| `CONCORD_MEMORY_LIMIT` | _(auto)_ | Optional Concord memory limit (e.g. `256MiB`); auto-enabled only on containers with ≤ 512 MiB cgroup limit |
| `CONCORD_MEMORY_WATCHDOG` | _(auto)_ | Force `true`/`false` for Concord's `--memory-watchdog` |

## Local Development

Requires **Go 1.24+** and **Node.js 22+**:

```bash
npm run install:all

# Terminal 1: start the Go control plane server (default port 5080)
npm run dev:go

# Terminal 2: start the Vite frontend dev server (default port 5173, proxies /api)
npm run dev:web
```

Production build & tests:

```bash
npm run test:go
npm run build        # builds web/dist (pre-compressed .br/.gz), web/dist-static, and backend/bin/concord-webui
npm start
```

## Acknowledgements

- [concord-net/concord](https://github.com/concord-net/concord) — Rust proxy core
- [concord-net/FlClash](https://github.com/concord-net/FlClash) — UI design inspiration
