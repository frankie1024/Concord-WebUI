<div align="center">

<img src="assets/logo.svg" alt="Concord WebUI Logo" width="92" height="92" />

# Concord WebUI

**Ultra-Lightweight (~28 MB) Alpine Docker Appliance & Material You WebUI for [Concord](https://github.com/concord-net/concord) (FlClash Rust Proxy Core)**

*Rust proxy core · ~10 MB Go control plane · Native QuickJS `compose` overrides · ~160 KB zero-backend static `external-ui`*

**English** · [简体中文](README.zh-CN.md) · [Interactive Demo](https://frankie1024.github.io/Concord-WebUI/)

[![Latest Release](https://img.shields.io/github/v/release/frankie1024/Concord-WebUI?style=flat-square&color=3b5bdb)](https://github.com/frankie1024/Concord-WebUI/releases/latest)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-Try%20Now-0ca678?style=flat-square&logo=githubpages&logoColor=white)](https://frankie1024.github.io/Concord-WebUI/)
[![Docker Pulls](https://img.shields.io/docker/pulls/frankie1024/concord-webui?style=flat-square&logo=docker&logoColor=white&color=2496ed)](https://hub.docker.com/r/frankie1024/concord-webui)
[![Image Size](https://img.shields.io/docker/image-size/frankie1024/concord-webui/latest?style=flat-square&label=image%20size&color=0ca678)](https://hub.docker.com/r/frankie1024/concord-webui/tags)
[![Multi-Arch](https://img.shields.io/badge/arch-amd64%20%7C%20arm64-5c7cfa?style=flat-square)](#-docker-quick-start)
[![Static UI](https://img.shields.io/badge/static%20external--ui-~160%20KB-7950f2?style=flat-square)](#option-4-pure-static-external-ui-zero-backend)
[![Docker CI](https://img.shields.io/github/actions/workflow/status/frankie1024/Concord-WebUI/docker.yml?branch=main&style=flat-square&label=Docker%20CI)](https://github.com/frankie1024/Concord-WebUI/actions/workflows/docker.yml)
[![License](https://img.shields.io/github/license/frankie1024/Concord-WebUI?style=flat-square&color=495057)](LICENSE)

[Preview](#-interface-preview) · [Why Concord WebUI](#-why-concord-webui) · [Docker Quick Start](#-docker-quick-start) · [NAS Notes](#-nas--homelab-notes) · [Environment Variables](#-environment-variables) · [FAQ](#-faq)

</div>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/dashboard-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="assets/screenshots/dashboard-light.png" />
    <img src="assets/screenshots/dashboard-light.png" alt="Concord WebUI Material You Dashboard (auto dark/light preview)" width="100%" />
  </picture>
</p>

---

## ✨ Why Concord WebUI?

Deploying a Clash / mihomo / Concord proxy stack on **Docker, NAS (Synology, FnOS, UGREEN, Unraid, TrueNAS), Proxmox, or an ARM soft router** usually forces a compromise: heavy all-in-one containers that bloat RAM and disk, or bare-bones static dashboards that cannot manage subscriptions, QuickJS overrides, pre-flight validation, or safe hot-reloads.

**Concord WebUI pairs the Rust-powered Concord core with a featherweight Go control plane — giving you full lifecycle management in a ~28 MB Alpine image, plus a ~160 KB zero-RAM static bundle for embedded routers.**

| Dimension | Heavy All-in-One Containers | Standalone Static Dashboards | **Concord WebUI** |
| :--- | :---: | :---: | :---: |
| **Proxy Engine** | Go mihomo (bundled GeoData) | Bring your own core | **Concord Rust Core (`linux-musl`)** |
| **Compressed Docker Image** | ~60–150+ MB | UI only | **~28 MB Alpine 3.21 (`amd64` / `arm64`)** |
| **Control-Plane Memory** | ~30–120 MB RSS | 0 MB (no control plane) | **~8–12 MB RSS** (or **0 MB** in static mode) |
| **Subscriptions & Overrides** | YAML / custom compiler | Not supported | **Native Rust `compose` + QuickJS scripts** |
| **Safe Reload & Rollback** | Varies | Not supported | **`concord -t` pre-flight + `SIGHUP` rollback** |
| **Low-RAM OOM Protection** | Manual flags | N/A | **Auto cgroup detection (`<=512 MiB` watchdog)** |
| **In-UI Self & Core Updates** | Core only / Watchtower | Manual | **Dual SHA-256 hot-update (WebUI + Core)** |

### Key Highlights

- **Featherweight by Design**: ~28 MB compressed Alpine image, ~8–12 MB Go control-plane RSS, sub-millisecond native `healthcheck`, and automatic cgroup v1/v2 tuning (`--memory-watchdog` + low-RSS jemalloc on `<= 512 MiB` containers; completely unconstrained on multi-core hosts).
- **Native Rust `compose` + QuickJS Overrides**: Rule, YAML, and JavaScript (`main(config, profileName)`) overrides compile directly into Concord's native pipeline — compatible with FlClash / Clash Verge style override workflows.
- **Zero-Downtime Transactional Reloads**: Every subscription refresh or YAML edit passes `concord -t` before replacing the active config, preserving the last working snapshot on error and hot-reloading via `SIGHUP` with automatic rollback.
- **FlClash Material You UI**: 6 dynamic Material You seed colors, Light/Dark/System themes, responsive desktop rail & mobile bottom nav, 16 customizable dashboard widgets, multiplexed `/api/stream` WebSocket with server-side Delta diffing, and smooth virtual scrolling for **50,000+ rules**.
- **Two Modes from One Codebase**: Run the **All-in-One Docker container** on NAS/VPS/Homelab — or extract the **~160 KB pure static `external-ui`** into any standalone Concord instance (**0 extra processes, 0 MB extra RAM**).

---

## 🖼️ Interface Preview

> Try every page live with interactive mock data (including 52,480 virtualized rules & 6 Material You seed colors): **[Launch Interactive Demo →](https://frankie1024.github.io/Concord-WebUI/)**

<table>
  <tr>
    <td width="50%" align="center">
      <img src="assets/screenshots/proxies-dark.png" alt="Proxies 2-Column Material You Groups" /><br/>
      <sub><b>Proxies · 2-Column Collapsible Groups, Latency Tests &amp; Dynamic Seed Colors</b></sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/screenshots/profiles-light.png" alt="Profiles & Native QuickJS Compose Overrides" /><br/>
      <sub><b>Profiles · Subscription Traffic, Auto-Update &amp; Native <code>compose</code> / QuickJS Overrides</b></sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="assets/screenshots/connections-dark.png" alt="Live Connections with Delta WebSocket" /><br/>
      <sub><b>Connections · Delta-Diffed Live Stream, Closed History &amp; Grouping Views</b></sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/screenshots/rules-light.png" alt="50,000+ Rules Virtual Scroll & Providers" /><br/>
      <sub><b>Rules · Instant Search Across 50,000+ Virtualized Rules &amp; Scheduled Providers</b></sub>
    </td>
  </tr>
</table>

---

## 🐳 Docker Quick Start

Multi-arch images (`linux/amd64`, `linux/arm64`) are synced automatically to **Docker Hub** and **GHCR**, tracking upstream [`concord-net/concord`](https://github.com/concord-net/concord) **every 2 hours**:

- **Docker Hub**: `frankie1024/concord-webui:latest` (versioned tags `:0.1.8`, `:concord-vX.Y.Z` also published)
- **GHCR**: `ghcr.io/frankie1024/concord-webui:latest`

### Option 1: Standard Docker Compose (Bridge Mode · Recommended)

Zero-error first boot on Synology, FnOS, UGREEN, Unraid, Docker Desktop, and Linux VPS — only `TZ` is required:

```yaml
services:
  concord-webui:
    image: frankie1024/concord-webui:latest
    # Alternative registry (GHCR):
    # image: ghcr.io/frankie1024/concord-webui:latest
    container_name: concord-webui
    restart: unless-stopped
    stop_grace_period: 15s
    ports:
      - "5080:5080" # Material You WebUI & control API
      - "7890:7890" # Concord Mixed proxy (HTTP + SOCKS5)
    volumes:
      - ./data:/data
      - ./config:/data/concord
    environment:
      - TZ=Asia/Shanghai
    logging:
      driver: "json-file"
      options:
        max-size: "10m"
        max-file: "3"
```

```bash
docker compose up -d
```

Open **`http://<host-ip>:5080`** → **Profiles** → paste your Clash subscription URL (or drop an existing `config.yaml` into `./config/config.yaml` before starting) and activate.

### Option 2: NAS / Linux Transparent Gateway (Host Network + Rust TUN)

Use the included [`docker-compose.gateway.yml`](docker-compose.gateway.yml) preset (`network_mode: host`, `NET_ADMIN`, `NET_RAW`, `/dev/net/tun`, and `stop_grace_period: 15s`):

```bash
# Enable kernel IP forwarding on the host
sudo sysctl -w net.ipv4.ip_forward=1
sudo sysctl -w net.ipv6.conf.all.forwarding=1

# Launch transparent gateway container
docker compose -f docker-compose.gateway.yml up -d
```

Then open **Dashboard** or **Settings** — the built-in Docker TUN checker verifies `/dev/net/tun` and `NET_ADMIN` permissions so you can toggle Rust TUN directly.

### Option 3: `docker run` One-Liner

```bash
docker run -d --name concord-webui --restart unless-stopped \
  --stop-timeout 15 \
  -p 5080:5080 -p 7890:7890 \
  -e TZ=Asia/Shanghai \
  -v $(pwd)/data:/data \
  -v $(pwd)/config:/data/concord \
  frankie1024/concord-webui:latest
```

### Option 4: Pure Static `external-ui` (Zero Backend)

Already running standalone `concord` on a 64–128 MB router and want **0 MB extra RAM**?

1. Download `concord-webui-static.tar.gz` (~160 KB) from the [latest GitHub Release](https://github.com/frankie1024/Concord-WebUI/releases/latest) and extract it to `<concord-home>/ui`.
2. Add `external-ui: ui` to your Concord `config.yaml`.
3. Visit `http://<host-ip>:9090/ui/` (append `?secret=your-secret` if needed). Concord WebUI auto-detects `external-ui` mode and talks directly to Concord.

---

## 📦 NAS & Homelab Notes

<details>
<summary><b>Synology DSM · FnOS · UGREEN · Unraid · Proxmox LXC quick tips</b></summary>

- **Synology DSM**: Option 1 (`bridge`) boots cleanly without `/dev/net/tun`. For TUN gateway mode on older DSM kernels lacking `/dev/net/tun`, add a boot task:
  ```bash
  insmod /lib/modules/tun.ko && mkdir -p /dev/net && mknod /dev/net/tun c 10 200
  ```
- **FnOS / UGREEN / Unraid**: Paste Option 1 into Docker Compose for instant HTTP/SOCKS5 proxy (`:7890`) + WebUI (`:5080`), or switch to `docker-compose.gateway.yml` for host IPv6 + TUN transparent proxying.
- **Proxmox Unprivileged LXC**: Append the following to `/etc/pve/lxc/<CTID>.conf` and restart the container to expose `/dev/net/tun`:
  ```text
  lxc.cgroup2.devices.allow: c 10:200 rwm
  lxc.mount.entry: /dev/net/tun dev/net/tun none bind,create=file
  ```
- **Migrating from mihomo / Clash.Meta**: Copy your existing `config.yaml` into `./config/config.yaml` before first start; Concord WebUI auto-imports it as the active profile.

</details>

---

## 🧭 Architecture & Data Layout

```mermaid
flowchart LR
    Browser["Browser (Desktop / Mobile)<br/>Material You WebUI · Brotli/Gzip"]

    subgraph Docker["All-in-One Alpine Container (~28 MB compressed)"]
        Go["Go Control Plane (~10 MB RSS)<br/>Auth · Subscriptions · compose · Dual Updater<br/>Multiplexed /api/stream WS (Delta diff)"]
        Core["Concord Rust Core (linux-musl)<br/>Proxy Engine · QuickJS · TUN · SIGHUP"]
        Go -- "127.0.0.1:9090 + SIGHUP" --> Core
    end

    Browser -- "HTTP / WS :5080" --> Go

    subgraph Static["Zero-Backend Static Mode (~160 KB)"]
        Standalone["Standalone Concord<br/>external-ui: ui (0 MB extra RAM)"]
    end

    Browser -. "Direct :9090/ui/" .-> Standalone
```

<details>
<summary><b>Persistent directory layout (<code>/data</code> &amp; <code>/data/concord</code>)</b></summary>

```text
./data/                          # Mounted to /data
├── auth.json                    # Optional WebUI username/password credentials (delete & restart to reset)
├── settings.json                # Update schedules, GitHub mirror prefix & control-plane preferences
├── profiles/                    # Imported subscriptions, Rule/YAML/JS overrides & rollback snapshots
├── bin/concord                  # In-UI hot-updated Concord Rust binary (SHA-256 verified)
└── webui/                       # In-UI hot-updated Concord WebUI bundle (in-place Unix exec)

./config/                        # Mounted to /data/concord
└── config.yaml                  # Validated active Concord runtime configuration
```

</details>

### Keeping WebUI & Core Up to Date

- **Docker Images**: GitHub Actions checks upstream `concord-net/concord` every 2 hours (`docker compose pull && docker compose up -d`, or pair with Watchtower). Newer image binaries automatically supersede older hot-updated bundles.
- **In-UI Dual Hot Updater**: Under **Settings → General & Updates**, update both **Concord WebUI** (in-place Unix `exec` without exiting the container) and **Concord Core** with SHA-256 verification, version pinning, rollback, schedules, proxy routing, and custom GitHub mirrors.

---

## ⚙️ Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `WEB_HOST` | `0.0.0.0` | Bind address for the WebUI and control API |
| `WEB_PORT` | `5080` | WebUI listening port |
| `DATA_DIR` | `/data` | Persistent data directory (profiles, auth, settings, hot-updated binaries) |
| `CONCORD_HOME` | `/data/concord` | Concord working directory (contains `config.yaml`) |
| `CONCORD_BIN` | `/usr/local/bin/concord` | Path to the bundled Concord binary |
| `CONCORD_CONTROLLER` | `127.0.0.1:9090` | Loopback-only controller by default (proxied via `:5080`; set `0.0.0.0:9090` + `CONCORD_SECRET` only if external clients need direct access) |
| `CONCORD_SECRET` | _(empty)_ | Optional secret for Concord `external-controller` |
| `WEB_AUTH_TOKEN` | _(empty)_ | Optional Bearer token for WebUI/API (also compatible with password login in **Settings → Connection & Security**) |
| `AUTO_START` | `true` | Automatically start the Concord core on container boot |
| `DISABLE_CORE_UPDATER` | `false` | Set `true` to disable online Concord core update/rollback endpoints |
| `DISABLE_APP_UPDATER` | `false` | Set `true` to disable online WebUI self-update/rollback endpoints |
| `BLOCK_PRIVATE_SUBSCRIPTIONS` | `false` | Set `true` to block LAN/loopback subscription URLs (keep `false` for local Sub-Store) |
| `CONCORD_MEMORY_LIMIT` | _(auto)_ | Optional manual memory limit (e.g. `256MiB`); auto-enabled only on `<= 512 MiB` containers |
| `CONCORD_MEMORY_WATCHDOG` | _(auto)_ | Explicit `true` / `false` override for Concord's `--memory-watchdog` |

---

## ❓ FAQ

<details>
<summary><b>How do I reset a forgotten WebUI login password?</b></summary>

Remove `./data/auth.json` and restart the container:

```bash
rm -f ./data/auth.json && docker compose restart
```

</details>

<details>
<summary><b>Does it work with local Sub-Store or LAN subscription links?</b></summary>

Yes. `BLOCK_PRIVATE_SUBSCRIPTIONS` defaults to `false` so local Sub-Store and LAN subscription URLs work out of the box. Enable `BLOCK_PRIVATE_SUBSCRIPTIONS=true` if exposing the UI to untrusted users.

</details>

<details>
<summary><b>Can I upgrade in-place from older v0.1.x Node-based containers?</b></summary>

Yes. The Alpine image retains lightweight shims for legacy `docker-entrypoint.sh`, `CMD ["node", ...]`, and `node -e` healthchecks preserved by some Docker panels during in-place upgrades.

</details>

<details>
<summary><b>Local Development (Go 1.24+ &amp; Node.js 22+)</b></summary>

```bash
npm run install:all
npm run dev:go        # Go control plane on :5080
npm run dev:web       # Vite frontend dev server on :5173

npm run test:go
npm run build         # web/dist (.br/.gz), web/dist-static, and backend/bin/concord-webui
npm run build:demo    # standalone interactive demo bundle (web/dist-demo)
```

</details>

---

## 🙏 Acknowledgements

- [concord-net/concord](https://github.com/concord-net/concord) — High-performance Rust proxy core
- [concord-net/FlClash](https://github.com/concord-net/FlClash) — Material You UI design inspiration

Released under the [MIT License](LICENSE).
