<div align="center">

<img src="assets/logo.svg" alt="Concord WebUI Logo" width="96" height="96" />

# Concord WebUI

**Ultra-Lightweight All-in-One Alpine Docker Image & Material You WebUI for [Concord](https://github.com/concord-net/concord) (FlClash Rust Proxy Core)**

*Built for NAS, Homelab, VPS & Low-RAM Soft Routers — ~28 MB compressed Docker image, ~10 MB Go control-plane RSS, and a ~160 KB zero-backend static `external-ui` bundle.*

**English** · [简体中文](README.zh-CN.md)

[![Latest Release](https://img.shields.io/github/v/release/frankie1024/Concord-WebUI?style=flat-square&color=3b5bdb)](https://github.com/frankie1024/Concord-WebUI/releases/latest)
[![Docker CI](https://img.shields.io/github/actions/workflow/status/frankie1024/Concord-WebUI/docker.yml?branch=main&style=flat-square&label=Docker%20CI)](https://github.com/frankie1024/Concord-WebUI/actions/workflows/docker.yml)
[![Docker Pulls](https://img.shields.io/docker/pulls/frankie1024/concord-webui?style=flat-square&logo=docker&logoColor=white&color=2496ed)](https://hub.docker.com/r/frankie1024/concord-webui)
[![Image Size](https://img.shields.io/docker/image-size/frankie1024/concord-webui/latest?style=flat-square&label=image%20size&color=0ca678)](https://hub.docker.com/r/frankie1024/concord-webui/tags)
[![Multi-Arch](https://img.shields.io/badge/arch-amd64%20%7C%20arm64-5c7cfa?style=flat-square)](#-quick-start)
[![Static UI](https://img.shields.io/badge/static%20external--ui-~160%20KB-7950f2?style=flat-square)](#pure-static-external-ui-zero-backend)
[![License](https://img.shields.io/github/license/frankie1024/Concord-WebUI?style=flat-square&color=495057)](LICENSE)
[![Stars](https://img.shields.io/github/stars/frankie1024/Concord-WebUI?style=flat-square&color=f59f00)](https://github.com/frankie1024/Concord-WebUI/stargazers)

[Why Concord WebUI](#-why-concord-webui) · [Features](#-features) · [Quick Start](#-quick-start) · [Static external-ui](#pure-static-external-ui-zero-backend) · [Configuration](#-environment-variables) · [FAQ](#-faq)

</div>

---

## ✨ Why Concord WebUI?

Running a modern **Clash / mihomo / Concord** proxy core on Docker, NAS (Synology, Unraid, UGREEN, FnOS, TrueNAS), Proxmox, or an ARM soft router usually forces an awkward tradeoff: heavy Node.js stacks that burn RAM, or bare-bones `external-ui` dashboards that cannot manage subscriptions, overrides, core upgrades, or safe reloads.

**Concord WebUI gives you both worlds in one ultra-lean package:**

| Highlight | What You Get |
| :--- | :--- |
| 🪶 **Featherweight Footprint** | **~28 MB** compressed (~50 MB unpacked) Alpine 3.21 image; static Go control plane uses only **~8–12 MB RSS** with a sub-millisecond native `healthcheck`. |
| ⚡ **Rust Core + Adaptive Tuning** | Ships official `concord` `linux-musl` binaries (`amd64` / `arm64`). Auto-detects container cgroup specs: enables `--memory-watchdog` & low-RSS jemalloc on `≤ 512 MiB` hosts to prevent OOM, while running completely unconstrained on multi-core servers. |
| 🔄 **Zero-Downtime Transactional Reload** | Native upstream `compose` + QuickJS overrides, `concord -t` pre-flight validation (broken subscriptions never overwrite your working snapshot), and `SIGHUP` hot-reload with automatic rollback. |
| 🎨 **FlClash Material You UI** | 6 Material You seed colors, Light/Dark/System themes, responsive desktop sidebar & mobile bottom bar, 16 customizable dashboard widgets, and smooth virtual scrolling for **50,000+ rules**. |
| 🧩 **Two Deployment Modes** | Deploy as an **All-in-One Docker container** with full subscription/core lifecycle management — or drop the **~160 KB static `external-ui`** into any standalone Concord instance (**0 extra processes, 0 MB extra RAM**). |
| 🔒 **Hardened by Default** | Loopback-only `external-controller` (`127.0.0.1:9090`), optional WebUI username/password + Bearer token auth, SHA-256 verified hot core updater, and optional SSRF subscription guard. |

---

## 🧭 Architecture at a Glance

```mermaid
flowchart LR
    Browser["Browser (Desktop / Mobile)<br/>Material You WebUI · Brotli/Gzip"]

    subgraph Docker["All-in-One Alpine Container (~28 MB compressed)"]
        Go["Go Control Plane (~10 MB RSS)<br/>Auth · Subscriptions · compose · Updater<br/>Multiplexed /api/stream WS (Delta diff)"]
        Core["Concord Rust Core (linux-musl)<br/>Proxy Engine · QuickJS · TUN · SIGHUP"]
        Go -- "127.0.0.1:9090 + SIGHUP" --> Core
    end

    Browser -- "HTTP / WS :5080" --> Go

    subgraph Static["Zero-Backend Static Mode (~160 KB)"]
        Standalone["Standalone Concord<br/>external-ui: ui (0 MB extra RAM)"]
    end

    Browser -. "Direct :9090/ui/" .-> Standalone
```

### Choose Your Mode

| Capability | All-in-One Docker (Go Control Plane) | Pure Static `external-ui` (~160 KB) |
| :--- | :---: | :---: |
| Material You Dashboard, Proxies, Connections, Rules, DNS, Logs | ✅ | ✅ |
| Multi-Profile Subscription Import, Auto-Update & QR Share | ✅ | — |
| Rule / YAML / JS (`compose` + QuickJS) Profile Overrides | ✅ | — |
| Built-in YAML Syntax-Highlighting Editor & `concord -t` Validation | ✅ | — |
| Transactional `SIGHUP` Hot-Reload & Automatic Rollback | ✅ | — |
| In-UI Online Concord Core Updater (SHA-256 + Mirror + Rollback) | ✅ | — |
| WebUI Username/Password Login (`/data/auth.json`) & Token Auth | ✅ | Secret URL / Header |
| Extra Process / Memory Overhead | ~8–12 MB RSS | **0 processes · 0 MB RAM** |
| Best For | NAS, VPS, Homelab, Docker hosts | 64–128 MB OpenWrt / embedded routers |

---

## 🚀 Features

### 1. High-Efficiency Control Plane & Rust Core
- **Official `linux-musl` Multi-Arch Core**: Bundles `linux/amd64` and `linux/arm64` Concord binaries on `alpine:3.21`, automatically checked against upstream [`concord-net/concord`](https://github.com/concord-net/concord) **every 2 hours** via GitHub Actions.
- **Adaptive Hardware Tuning**: Reads Linux cgroup v1/v2 memory & CPU limits at boot — tight containers (`≤ 512 MiB`) automatically enable Concord's `--memory-watchdog`, `--memory-limit`, low-RSS jemalloc, and tight Go GC (`GOGC=50`, `GOMEMLIMIT=24MiB`); capable hosts (`> 2 CPUs` & `> 1 GiB`/unlimited) run with zero throttling and full jemalloc thread-cache throughput.
- **Native Upstream `compose` Overrides**: Compiles Rule, YAML, and JavaScript (`main(config, profileName)`) profile overrides into Concord's native Rust `compose` pipeline + built-in QuickJS engine.
- **Safe Transactional Reloads**: Every edit or subscription refresh is validated via `concord -t` before replacing the active config, preserving the last working snapshot on failure and applying changes via `SIGHUP` hot-reload with automatic rollback.

### 2. Responsive FlClash Material You WebUI
- **Modern Design System**: 6 Material You seed colors, Light / Dark / System themes, desktop navigation rail, and touch-friendly mobile bottom navigation.
- **Engineered for Smoothness**: Fine-grained external telemetry store (zero wasted re-renders), a single multiplexed `/api/stream` WebSocket with server-side Delta connection diffing, virtual scrolling for **50,000+ rules** and thousands of connections, on-demand `/logs` streaming, route/modal code splitting, and build-time Brotli/Gzip pre-compression.
- **Complete 8-Module Control Suite**:
  - **Dashboard**: 16 customizable modular widgets (Core power & exit IP, live upload/download wave charts, outbound mode, IPv6/TUN/TCP concurrent toggles, LAN IP, memory, live connections, proxy groups, traffic analytics, Fake-IP flush, and Core Console).
  - **Proxies**: 2-column collapsible proxy groups, latency tests, and instant node switching.
  - **Profiles**: Clash subscription import, scheduled auto-update, Rule/YAML/JS overrides, zero-dependency YAML syntax-highlighting editor, and QR code sharing.
  - **Connections**: Live & closed connection history, aggregated views, filtering, and one-click termination.
  - **Rules & DNS Diagnostics**: Instant search across tens of thousands of rules + interactive `/dns/query` lookup tool.
  - **Logs & Network Probes**: Real-time on-demand log stream, HTTPS multi-source exit IP detection, and real HTTP site reachability checks.
  - **Settings & Operations**: Docker TUN permission check, one-click container proxy env copy, WebUI account security, and in-UI Concord core updates.

### 3. Security & Easy Operations
- **Secure Defaults**: Concord's raw REST API (`CONCORD_CONTROLLER`) binds to `127.0.0.1:9090` by default and is safely proxied behind WebUI port `5080`.
- **Flexible Web Authentication**: Supports `WEB_AUTH_TOKEN` Bearer auth and optional WebUI username/password login stored in `/data/auth.json` (delete `auth.json` and restart to reset).
- **Verified In-UI Core Updater**: Hot-updates `/data/bin/concord` from upstream `linux-musl.tar.gz` releases with **SHA-256 verification**, config compatibility checks, automatic rollback, scheduled updates, proxy routing, and custom GitHub mirror prefixes.

---

## ⚡ Quick Start

Multi-arch images (`linux/amd64`, `linux/arm64`) are published simultaneously to **Docker Hub** and **GitHub Container Registry (GHCR)**:

- **Docker Hub**: `frankie1024/concord-webui:latest` (versioned tags such as `:0.1.6` and `:concord-vX.Y.Z` are also available)
- **GHCR**: `ghcr.io/frankie1024/concord-webui:latest`

### Option 1: Docker Compose (Recommended)

Create a `docker-compose.yml`:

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

### Option 2: `docker run` One-Liner

```bash
docker run -d --name concord-webui --restart unless-stopped \
  --network host \
  -e TZ=Asia/Shanghai \
  -e WEB_PORT=5080 \
  -v $(pwd)/data:/data \
  -v $(pwd)/config:/data/concord \
  frankie1024/concord-webui:latest
```

Then open **`http://<host-ip>:5080`** in your browser → go to **Profiles** → import your Clash subscription URL and activate it.

### Pure Static `external-ui` (Zero Backend)

Already running standalone `concord` on a router or low-RAM box and want **0 MB extra RAM**?

1. Download `concord-webui-static.tar.gz` (~160 KB) from the [latest GitHub Release](https://github.com/frankie1024/Concord-WebUI/releases/latest) and extract it to `<concord-home>/ui`.
2. Add `external-ui: ui` to your Concord `config.yaml`.
3. Open `http://<host-ip>:9090/ui/` (or append `?secret=your-secret` to auto-authenticate). Concord WebUI automatically detects `external-ui` mode and connects directly to Concord.

### Migrating from Existing mihomo / Clash.Meta Config

Place your existing `config.yaml` at `./config/config.yaml` (mounted to `/data/concord/config.yaml`) before starting. Concord WebUI automatically detects and imports it as the default profile.

### Keeping WebUI & Concord Core Up to Date

- **Automated CI Images**: GitHub Actions checks upstream `concord-net/concord` every 2 hours and publishes updated multi-arch images (`docker compose pull && docker compose up -d`, or pair with Watchtower). Pulling a newer Docker image automatically takes precedence over older hot-updated bundles.
- **In-UI Dual Hot Updater**: Open **Settings → General & Updates → Version & Updates** to update both **Concord WebUI itself** (`/data/webui` via Unix in-place `exec` without exiting the container) and the **Concord core** (`/data/bin/concord`) — complete with SHA-256 verification, version switching, rollback, schedules, proxy routing, and custom GitHub mirrors.

---

## ⚙️ Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `WEB_HOST` | `0.0.0.0` | Bind address for the WebUI and control API |
| `WEB_PORT` | `5080` | WebUI listening port |
| `DATA_DIR` | `/data` | Persistent data directory (profiles, settings, hot-updated core binaries) |
| `CONCORD_HOME` | `/data/concord` | Concord working directory (contains `config.yaml`) |
| `CONCORD_BIN` | `/usr/local/bin/concord` | Path to the bundled Concord binary |
| `CONCORD_CONTROLLER` | `127.0.0.1:9090` | Concord `external-controller` address (loopback-only by default, proxied via port 5080; set `0.0.0.0:9090` + `CONCORD_SECRET` if external dashboards need direct access) |
| `CONCORD_SECRET` | _(empty)_ | Optional secret for Concord `external-controller` |
| `WEB_AUTH_TOKEN` | _(empty)_ | Optional Bearer access token for the WebUI and management APIs (also compatible with optional WebUI username/password login under **Settings → Connection & Security**, saved in `/data/auth.json`; delete `auth.json` and restart to reset forgotten passwords) |
| `AUTO_START` | `true` | Whether to start the Concord core automatically on container boot |
| `DISABLE_CORE_UPDATER` | `false` | Set to `true` to disable online core update and rollback endpoints |
| `DISABLE_APP_UPDATER` | `false` | Set to `true` to disable online WebUI self-update and rollback endpoints |
| `BLOCK_PRIVATE_SUBSCRIPTIONS` | `false` | Set to `true` to block subscription imports from LAN/loopback IPs (keep `false` if using local Sub-Store) |
| `CONCORD_MEMORY_LIMIT` | _(auto)_ | Optional Concord memory limit (e.g. `256MiB`); auto-enabled only on containers with `≤ 512 MiB` cgroup limit |
| `CONCORD_MEMORY_WATCHDOG` | _(auto)_ | Force `true` / `false` for Concord's `--memory-watchdog` |

---

## ❓ FAQ

<details>
<summary><b>How do I enable TUN mode (transparent proxy) in Docker?</b></summary>

1. Uncomment `cap_add: [NET_ADMIN]` and `devices: [/dev/net/tun:/dev/net/tun]` in `docker-compose.yml` and recreate the container.
2. Open **Dashboard** or **Settings** in Concord WebUI — the built-in Docker TUN checker verifies `/dev/net/tun` and `NET_ADMIN` permissions and lets you toggle Rust TUN mode directly.

</details>

<details>
<summary><b>I forgot my WebUI login password — how do I reset it?</b></summary>

Delete `./data/auth.json` (mounted at `/data/auth.json`) and restart the container:

```bash
rm -f ./data/auth.json && docker compose restart
```

</details>

<details>
<summary><b>Can I use this with local Sub-Store or LAN subscription links?</b></summary>

Yes! `BLOCK_PRIVATE_SUBSCRIPTIONS` defaults to `false` so local Sub-Store and LAN subscription URLs work out of the box. If you expose Concord WebUI to untrusted users, set `BLOCK_PRIVATE_SUBSCRIPTIONS=true` to enable SSRF protection.

</details>

<details>
<summary><b>Does it support upgrading in-place from older v0.1.x Node-based containers?</b></summary>

Yes. The Alpine runtime includes lightweight backward-compatibility shims for legacy `docker-entrypoint.sh`, `CMD ["node", ...]`, and `node -e` healthchecks preserved by some Docker panels during in-place upgrades.

</details>

---

## 🛠️ Local Development

<details>
<summary><b>Build and run from source (Go 1.24+ & Node.js 22+)</b></summary>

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

</details>

---

## 🙏 Acknowledgements & Support

- [concord-net/concord](https://github.com/concord-net/concord) — High-performance Rust proxy core
- [concord-net/FlClash](https://github.com/concord-net/FlClash) — Material You UI design inspiration

If **Concord WebUI** helps your NAS, Homelab, or soft router run faster and cleaner, please consider giving it a **⭐ Star** — it helps more people discover the project!

Released under the [MIT License](LICENSE).
