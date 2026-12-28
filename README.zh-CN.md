<div align="center">

<img src="assets/logo.svg" alt="Concord WebUI Logo" width="92" height="92" />

# Concord WebUI

**面向 [Concord](https://github.com/concord-net/concord)（FlClash Rust 代理内核）的轻量 Alpine Docker 镜像与 Material You Web 面板**

*Rust 代理内核 · 约 28 MB 压缩镜像 · 约 10 MB Go 控制面 · 原生 QuickJS `compose` 覆写 · 约 160 KB 纯静态包*

[English](README.md) · **简体中文** · [在线交互演示](https://frankie1024.github.io/Concord-WebUI/)

[![Latest Release](https://img.shields.io/github/v/release/frankie1024/Concord-WebUI?style=flat-square&color=3b5bdb)](https://github.com/frankie1024/Concord-WebUI/releases/latest)
[![Live Demo](https://img.shields.io/badge/%E5%9C%A8%E7%BA%BF%E6%BC%94%E7%A4%BA-Live%20Demo-0ca678?style=flat-square&logo=githubpages&logoColor=white)](https://frankie1024.github.io/Concord-WebUI/)
[![Docker Pulls](https://img.shields.io/docker/pulls/frankie1024/concord-webui?style=flat-square&logo=docker&logoColor=white&color=2496ed)](https://hub.docker.com/r/frankie1024/concord-webui)
[![Image Size](https://img.shields.io/docker/image-size/frankie1024/concord-webui/latest?style=flat-square&label=%E9%95%9C%E5%83%8F%E4%BD%93%E7%A7%AF&color=0ca678)](https://hub.docker.com/r/frankie1024/concord-webui/tags)
[![Multi-Arch](https://img.shields.io/badge/%E6%9E%B6%E6%9E%84-amd64%20%7C%20arm64-5c7cfa?style=flat-square)](#-docker-快速部署)
[![Static UI](https://img.shields.io/badge/%E7%BA%AF%E9%9D%99%E6%80%81%20external--ui-~160%20KB-7950f2?style=flat-square)](#方式四纯静态-external-ui零后端模式)
[![Docker CI](https://img.shields.io/github/actions/workflow/status/frankie1024/Concord-WebUI/docker.yml?branch=main&style=flat-square&label=Docker%20CI)](https://github.com/frankie1024/Concord-WebUI/actions/workflows/docker.yml)
[![License](https://img.shields.io/github/license/frankie1024/Concord-WebUI?style=flat-square&color=495057)](LICENSE)

[界面预览](#-界面预览) · [为什么选择](#-为什么选择-concord-webui) · [Docker 快速部署](#-docker-快速部署) · [NAS 适配要点](#-常见-nas-与虚拟化适配要点) · [环境变量](#-环境变量) · [常见问题](#-常见问题)

</div>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/dashboard-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="assets/screenshots/dashboard-light.png" />
    <img src="assets/screenshots/dashboard-light.png" alt="Concord WebUI Material You 仪表盘（自动适配浅色与深色模式）" width="100%" />
  </picture>
</p>

---

## ✨ 为什么选择 Concord WebUI？

在 **NAS（群晖 / 飞牛 FnOS / 绿联 / 极空间 / Unraid）**、**PVE / Homelab**、**VPS** 或 **ARM 软路由** 上用 Docker 跑 Clash / mihomo / Concord，通常要在两种方案之间取舍：全功能镜像的体积和常驻内存偏高，而纯静态面板又管不了订阅更新、覆写编排、配置预检和热重载。

**Concord WebUI 把轻量容器和完整控制面放在了一起：约 28 MB 的 Alpine 镜像提供完整的 Docker 管理能力，同时附带约 160 KB、零额外内存占用的纯静态 `external-ui` 包。**

| 对比维度 | 传统全能代理 Docker 容器 | 独立纯静态面板 | **Concord WebUI** |
| :--- | :---: | :---: | :---: |
| **代理内核** | Go mihomo（常内置大体积规则库） | 需自行维护内核 | **Concord Rust 内核（`linux-musl`）** |
| **Docker 压缩体积** | 约 60–150+ MB | 仅前端文件 | **~28 MB Alpine 3.21（`amd64` / `arm64`）** |
| **控制面常驻内存** | 约 30–120 MB RSS | 0 MB（无控制面） | **~8–12 MB RSS**（静态模式 **0 MB**） |
| **订阅与覆写编排** | YAML / 自定义编译 | 不支持 | **原生 Rust `compose` + 内置 QuickJS 脚本** |
| **防改错断网机制** | 视项目而定 | 不支持 | **`concord -t` 预检 + `SIGHUP` 热重载自动回滚** |
| **低配防 OOM 调优** | 手动传参 | 不适用 | **自动识别 cgroup（`<= 512 MiB` 自动开 watchdog）** |
| **在线热更新** | 仅内核 / 依赖 Watchtower | 手动替换 | **WebUI + 内核双线 SHA-256 原地热更新** |

### 核心特色

- **低资源占用与高低配自适应**：压缩镜像约 **28 MB**（解压约 50 MB），Go 控制面常驻约 **8–12 MB RSS**。启动时自动读取容器 cgroup v1/v2 配额：内存在 `<= 512 MiB` 时自动启用 Concord `--memory-watchdog`、低 RSS jemalloc 与紧凑 Go GC 来防止 OOM；多核大内存宿主机则保持默认放开，不额外限速。
- **原生 Rust `compose` + QuickJS 覆写**：规则、YAML 与 JavaScript（`main(config, profileName)`）覆写直接交由上游 Concord 原生 `compose` 管线与内置 QuickJS 引擎执行，沿用 FlClash / Clash Verge 的覆写写法。
- **零停机事务化热重载**：每次订阅刷新或 YAML 编辑落盘前都会先跑 `concord -t` 校验（订阅异常时保留上一次可用快照），随后优先通过 `SIGHUP` 热重载，失败时自动回滚。
- **FlClash Material You 界面**：内置 6 套动态主题色，支持浅色、深色和跟随系统无闪烁切换，提供桌面侧边栏与移动端底部导航、16 个可拖拽排序的仪表盘卡片、单连接多路复用 `/api/stream`（Delta 差分推送），并针对 **5 万+ 规则** 做了虚拟滚动。
- **容器与纯静态双形态**：既可直接运行 **All-in-One Docker 容器**，也可单独取出约 **160 KB 的纯静态 `external-ui`** 放进独立 Concord（**0 额外进程、0 MB 额外内存**），适合 64–128 MB 内存的路由器环境。

---

## 🖼️ 界面预览

> 无需部署即可直接体验全部 8 个页面、6 套 Material You 配色与 52,480 条规则虚拟滚动：**[打开在线交互演示 →](https://frankie1024.github.io/Concord-WebUI/)**

<table>
  <tr>
    <td width="50%" align="center">
      <img src="assets/screenshots/proxies-dark.png" alt="代理策略组双列卡片与延迟测速" /><br/>
      <sub><b>代理 · 双列折叠策略组卡片、批量测速与 Material You 动态主题色</b></sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/screenshots/profiles-light.png" alt="多订阅管理与原生 compose QuickJS 覆写" /><br/>
      <sub><b>配置 · 多订阅流量余量、定时同步与原生 <code>compose</code> / QuickJS 覆写</b></sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="assets/screenshots/connections-dark.png" alt="实时连接 Delta 差分监控" /><br/>
      <sub><b>连接 · Delta 差分实时流、已关闭连接历史与域名/节点聚合视图</b></sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/screenshots/rules-light.png" alt="5万+规则虚拟滚动与规则集自动更新" /><br/>
      <sub><b>规则 · 5 万+ 规则毫秒级检索、虚拟滚动与规则集定时更新</b></sub>
    </td>
  </tr>
</table>

---

## 🐳 Docker 快速部署

镜像同步发布至 **Docker Hub** 与 **GitHub Container Registry (GHCR)**，支持 `linux/amd64` 与 `linux/arm64` 双架构，GitHub Actions **每 2 小时**自动追踪上游 [`concord-net/concord`](https://github.com/concord-net/concord) 新版本：

- **Docker Hub**：`frankie1024/concord-webui:latest`（同时提供 `:0.1.8`、`:concord-vX.Y.Z` 等版本标签）
- **GHCR（国内拉取通常更稳）**：`ghcr.io/frankie1024/concord-webui:latest`

### 方式一：标准 Docker Compose（Bridge 模式 · 推荐，全平台零报错首启）

默认不挂载 `/dev/net/tun`，只需设置 `TZ` 环境变量，在群晖、飞牛、绿联、Unraid 和 Docker Desktop 上都能直接启动：

```yaml
services:
  concord-webui:
    image: frankie1024/concord-webui:latest
    # 国内网络拉取更稳可改用 GHCR：
    # image: ghcr.io/frankie1024/concord-webui:latest
    container_name: concord-webui
    restart: unless-stopped
    stop_grace_period: 15s
    ports:
      - "5080:5080" # FlClash Material You WebUI 面板
      - "7890:7890" # Concord 混合代理端口（HTTP + SOCKS5）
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

浏览器打开 **`http://<宿主机或NAS_IP>:5080`** → 进入「**配置**」导入 Clash 订阅链接并启用（或直接将已有 `config.yaml` 放入 `./config/config.yaml` 启动自动导入）。

### 方式二：NAS / Linux 透明网关与 Rust TUN 旁路由（`host` 网络）

仓库已提供开箱即用的 [`docker-compose.gateway.yml`](docker-compose.gateway.yml)（内置 `network_mode: host`、`NET_ADMIN`、`NET_RAW`、`/dev/net/tun` 与 `stop_grace_period: 15s`）：

```bash
# 1. 开启宿主机内核转发
sudo sysctl -w net.ipv4.ip_forward=1
sudo sysctl -w net.ipv6.conf.all.forwarding=1

# 2. 启动透明网关容器
docker compose -f docker-compose.gateway.yml up -d
```

启动后在面板「**仪表盘**」或「**设置**」中，内置 Docker TUN 权限检测器会自动验证 `/dev/net/tun` 与 `NET_ADMIN` 状态，通过后一键开启 Rust TUN 即可。

### 方式三：`docker run` 一键启动

```bash
docker run -d --name concord-webui --restart unless-stopped \
  --stop-timeout 15 \
  -p 5080:5080 -p 7890:7890 \
  -e TZ=Asia/Shanghai \
  -v $(pwd)/data:/data \
  -v $(pwd)/config:/data/concord \
  frankie1024/concord-webui:latest
```

### 方式四：纯静态 `external-ui`（零后端模式）

已在软路由或宿主机独立运行 `concord`，希望 **0 MB 额外内存** 使用本面板：

1. 从 [最新 GitHub Release](https://github.com/frankie1024/Concord-WebUI/releases/latest) 下载 `concord-webui-static.tar.gz`（~160 KB）并解压到 `<concord-home>/ui`；
2. 在 Concord `config.yaml` 中添加 `external-ui: ui`；
3. 打开 `http://<宿主机IP>:9090/ui/`（如有密钥可附带 `?secret=你的密钥`），面板会自动识别纯静态模式并直连当前内核。

---

## 📦 常见 NAS 与虚拟化适配要点

<details>
<summary><b>飞牛OS（fnOS）· 群晖 DSM · 绿联 / 极空间 · Unraid · PVE LXC 速查</b></summary>

- **飞牛OS（fnOS） / 绿联 / 极空间**：在 Docker Compose 中直接粘贴「方式一」即可使用 `:7890` 混合代理与 `:5080` 面板；若需原生 IPv6 或 TUN 旁路由，切换为 [`docker-compose.gateway.yml`](docker-compose.gateway.yml)。
- **群晖 DSM**：默认「方式一」不依赖 `/dev/net/tun`，可直接启动；如需 TUN 旁路由且系统缺少 `/dev/net/tun`，在计划任务中添加开机脚本：
  ```bash
  insmod /lib/modules/tun.ko && mkdir -p /dev/net && mknod /dev/net/tun c 10 200
  ```
- **Unraid**：按「方式一」映射 `/data`、`/data/concord` 及 `5080` / `7890` 端口；旁路由切 `Host` 网络即可。
- **PVE 无特权 LXC**：在宿主机 `/etc/pve/lxc/<CTID>.conf` 追加以下两行并重启容器，即可开启 TUN：
  ```text
  lxc.cgroup2.devices.allow: c 10:200 rwm
  lxc.mount.entry: /dev/net/tun dev/net/tun none bind,create=file
  ```
- **从已有 mihomo / Clash.Meta 迁移**：启动前将原 `config.yaml` 放入 `./config/config.yaml`，首次启动会自动导入为当前激活配置。

</details>

---

## 🧭 架构一览与持久化目录

```mermaid
flowchart LR
    Browser["浏览器（桌面 / 移动端）<br/>Material You WebUI · Brotli/Gzip 预压缩"]

    subgraph Docker["一体化 Alpine Docker 容器（压缩 ~28 MB）"]
        Go["Go 静态控制面（~10 MB RSS）<br/>鉴权 · 订阅管理 · compose 覆写 · 双线热更新<br/>单连接多路复用 /api/stream（Delta 差分推送）"]
        Core["Concord Rust 内核（linux-musl）<br/>代理转发 · 内置 QuickJS · Rust TUN · SIGHUP"]
        Go -- "127.0.0.1:9090 + SIGHUP" --> Core
    end

    Browser -- "HTTP / WS :5080" --> Go

    subgraph Static["纯静态零后端模式（~160 KB）"]
        Standalone["独立运行的 Concord 内核<br/>external-ui: ui（0 MB 额外内存）"]
    end

    Browser -. "直连 :9090/ui/" .-> Standalone
```

<details>
<summary><b>持久化目录结构（<code>/data</code> 与 <code>/data/concord</code>）</b></summary>

```text
./data/                          # 挂载至容器 /data
├── auth.json                    # 可选网页账密登录凭据（忘记密码删文件重启即重置）
├── settings.json                # 定时更新计划、GitHub 镜像加速与控制面设置
├── profiles/                    # 导入的订阅、规则/YAML/JS 覆写与回滚快照
├── bin/concord                  # 面板内在线热更新的 Concord Rust 内核（SHA-256 校验）
└── webui/                       # 面板内在线热更新的 WebUI 与控制面（Unix 原地 exec）

./config/                        # 挂载至容器 /data/concord
└── config.yaml                  # 校验通过的当前 Concord 运行配置
```

</details>

### 保持 WebUI 与 Concord 内核最新

- **自动构建镜像**：GitHub Actions 每 2 小时检测上游 `concord-net/concord` 新版本，执行 `docker compose pull && docker compose up -d`（或搭配 Watchtower）即可升级；拉取新版镜像后自动优先使用新版内置二进制。
- **面板内双线一键热更新**：在「**设置 → 常规与更新 → 版本与更新**」中可分别热更新 **Concord WebUI 自身**（Unix 原地 `exec`，不退出容器）与 **Concord 内核**，均支持 SHA-256 校验、版本切换、一键回滚、定时更新、代理拉取与自定义 GitHub 镜像加速。

---

## ⚙️ 环境变量

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `WEB_HOST` | `0.0.0.0` | WebUI 与控制服务监听地址 |
| `WEB_PORT` | `5080` | WebUI 访问端口 |
| `DATA_DIR` | `/data` | 持久化数据目录（订阅、鉴权、设置与热更新产物） |
| `CONCORD_HOME` | `/data/concord` | Concord 工作目录（`config.yaml` 所在目录） |
| `CONCORD_BIN` | `/usr/local/bin/concord` | 内置 Concord 二进制路径 |
| `CONCORD_CONTROLLER` | `127.0.0.1:9090` | 默认仅回环监听，由 5080 统一代理；如需外部面板直连 9090，改为 `0.0.0.0:9090` 并务必配置 `CONCORD_SECRET` |
| `CONCORD_SECRET` | 空 | Concord `external-controller` 密钥（可选） |
| `WEB_AUTH_TOKEN` | 空 | WebUI 与管理 API 的 Bearer 令牌（亦可在「设置 → 连接与安全」开启网页账密登录） |
| `AUTO_START` | `true` | 容器启动时是否自动拉起 Concord 内核 |
| `DISABLE_CORE_UPDATER` | `false` | 设为 `true` 禁用面板内内核在线更新与回滚接口 |
| `DISABLE_APP_UPDATER` | `false` | 设为 `true` 禁用面板内 WebUI 在线热更新与回滚接口 |
| `BLOCK_PRIVATE_SUBSCRIPTIONS` | `false` | 设为 `true` 禁止订阅导入访问局域网/回环 IP（本地 Sub-Store 用户保持 `false`） |
| `CONCORD_MEMORY_LIMIT` | 自动 | 可选手动指定 Concord 内存上限（如 `256MiB`）；`<= 512 MiB` 容器自动启用保护 |
| `CONCORD_MEMORY_WATCHDOG` | 自动 | 显式 `true` / `false` 控制是否启用 Concord `--memory-watchdog` |

---

## ❓ 常见问题

<details>
<summary><b>忘记 WebUI 网页登录密码怎么办？</b></summary>

删除 `./data/auth.json` 并重启容器即可重置：

```bash
rm -f ./data/auth.json && docker compose restart
```

</details>

<details>
<summary><b>是否兼容本地 Sub-Store 或内网订阅地址？</b></summary>

完全兼容。`BLOCK_PRIVATE_SUBSCRIPTIONS` 默认为 `false`，开箱支持本地 Sub-Store 与局域网订阅；若部署给不可信用户使用，可设为 `true` 开启 SSRF 防护。

</details>

<details>
<summary><b>可以从旧版基于 Node.js 的 v0.1.x 容器直接原地升级吗？</b></summary>

支持。Alpine 镜像保留了兼容垫片，可继续接管部分 Docker 面板在原地更新镜像时残留的旧版 `docker-entrypoint.sh`、`CMD ["node", ...]` 与 `node -e` 健康检查命令。

</details>

<details>
<summary><b>本地开发与构建（Go 1.24+ &amp; Node.js 22+）</b></summary>

```bash
npm run install:all
npm run dev:go        # 启动 Go 控制面 (:5080)
npm run dev:web       # 启动 Vite 前端开发服务器 (:5173)

npm run test:go
npm run build         # 构建 web/dist (.br/.gz)、web/dist-static 与 backend/bin/concord-webui
npm run build:demo    # 构建纯静态交互演示包 (web/dist-demo)
```

</details>

---

## 🙏 致谢

- [concord-net/concord](https://github.com/concord-net/concord) — 高性能 Rust 代理内核
- [concord-net/FlClash](https://github.com/concord-net/FlClash) — Material You 界面设计参考

本项目基于 [MIT License](LICENSE) 开源。
