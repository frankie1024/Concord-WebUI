<div align="center">

<img src="assets/logo.svg" alt="Concord WebUI Logo" width="96" height="96" />

# Concord WebUI

**面向 [Concord](https://github.com/concord-net/concord)（FlClash Rust 代理内核）的极简 Alpine Docker 一体化镜像与 Material You Web 面板**

*专为 NAS、软路由、Homelab 与 VPS 打造 —— Docker 镜像压缩仅 ~28 MB、Go 控制面内存 ~10 MB RSS，另附 ~160 KB 零后端纯静态 `external-ui` 包。*

[English](README.md) · **简体中文**

[![Latest Release](https://img.shields.io/github/v/release/frankie1024/Concord-WebUI?style=flat-square&color=3b5bdb)](https://github.com/frankie1024/Concord-WebUI/releases/latest)
[![Docker CI](https://img.shields.io/github/actions/workflow/status/frankie1024/Concord-WebUI/docker.yml?branch=main&style=flat-square&label=Docker%20CI)](https://github.com/frankie1024/Concord-WebUI/actions/workflows/docker.yml)
[![Docker Pulls](https://img.shields.io/docker/pulls/frankie1024/concord-webui?style=flat-square&logo=docker&logoColor=white&color=2496ed)](https://hub.docker.com/r/frankie1024/concord-webui)
[![Image Size](https://img.shields.io/docker/image-size/frankie1024/concord-webui/latest?style=flat-square&label=%E9%95%9C%E5%83%8F%E4%BD%93%E7%A7%AF&color=0ca678)](https://hub.docker.com/r/frankie1024/concord-webui/tags)
[![Multi-Arch](https://img.shields.io/badge/%E6%9E%B6%E6%9E%84-amd64%20%7C%20arm64-5c7cfa?style=flat-square)](#-快速部署)
[![Static UI](https://img.shields.io/badge/%E7%BA%AF%E9%9D%99%E6%80%81%20external--ui-~160%20KB-7950f2?style=flat-square)](#纯静态-external-ui-部署零后端模式)
[![License](https://img.shields.io/github/license/frankie1024/Concord-WebUI?style=flat-square&color=495057)](LICENSE)
[![Stars](https://img.shields.io/github/stars/frankie1024/Concord-WebUI?style=flat-square&color=f59f00)](https://github.com/frankie1024/Concord-WebUI/stargazers)

[为什么选择](#-为什么选择-concord-webui) · [核心特性](#-核心特性) · [快速部署](#-快速部署) · [纯静态模式](#纯静态-external-ui-部署零后端模式) · [环境变量](#-环境变量) · [常见问题](#-常见问题)

</div>

---

## ✨ 为什么选择 Concord WebUI？

在 **NAS（群晖 / 飞牛 FnOS / 绿联 / 极空间 / Unraid）**、**PVE / Homelab**、**VPS** 或 **ARM 软路由** 上用 Docker 部署 **Clash / mihomo / Concord** 时，常常要二选一：要么背上臃肿的运行环境白白吃内存，要么只用纯静态面板却缺了订阅管理、覆写编排、安全热重载与内核一键升级。

**Concord WebUI 把「极致轻量」与「完整控制面」合二为一：**

| 亮点 | 实际体验 |
| :--- | :--- |
| 🪶 **极致轻量体积与内存** | 基于 Alpine 3.21，压缩镜像仅 **~28 MB**（解压约 ~50 MB）；零依赖静态 Go 控制面常驻仅 **~8–12 MB RSS**，内置亚毫秒级原生 `healthcheck`。 |
| ⚡ **Rust 内核 + 高低配硬件自适应** | 内置 `amd64` / `arm64` 官方 `linux-musl` Concord 内核。启动自动探测容器 cgroup：`≤ 512 MiB` 小内存自动开启 `--memory-watchdog` 与低 RSS jemalloc 防止 OOM；多核大内存宿主机完全不限速、满血吞吐。 |
| 🔄 **零停机事务化热重载** | 规则 / YAML / JS 覆写直通 Concord 原生 `compose` + QuickJS 引擎；订阅刷新与配置修改前先做 `concord -t` 校验（坏订阅自动保留旧快照），优先 `SIGHUP` 零断流热重载并在异常时自动回滚。 |
| 🎨 **FlClash Material You 体验** | 6 套 Material You 动态配色、浅色/深色/跟随系统主题、桌面端侧边栏 + 移动端底部导航、16 个可自定义仪表盘卡片，**5 万+ 规则**虚拟滚动丝滑不卡顿。 |
| 🧩 **一鱼两吃：全功能容器 & 纯静态包** | 既可一键跑**全功能 Docker 一体化容器**，也可只取 **~160 KB 纯静态 `external-ui`** 塞进独立 Concord（**0 额外进程、0 MB 额外内存**），64–128 MB 极限路由器也能用。 |
| 🔒 **默认安全加固** | `external-controller` 默认仅回环监听 `127.0.0.1:9090`，支持网页账密登录 + Bearer 令牌、内核在线热更新 SHA-256 校验与可选 SSRF 防护。 |

---

## 🧭 架构一览

```mermaid
flowchart LR
    Browser["浏览器（桌面 / 移动端）<br/>Material You WebUI · Brotli/Gzip 预压缩"]

    subgraph Docker["一体化 Alpine Docker 容器（压缩 ~28 MB）"]
        Go["Go 静态控制面（~10 MB RSS）<br/>鉴权 · 订阅管理 · compose 覆写 · 内核热更新<br/>单连接多路复用 /api/stream（Delta 差分推送）"]
        Core["Concord Rust 内核（linux-musl）<br/>代理转发 · 内置 QuickJS · Rust TUN · SIGHUP"]
        Go -- "127.0.0.1:9090 + SIGHUP" --> Core
    end

    Browser -- "HTTP / WS :5080" --> Go

    subgraph Static["纯静态零后端模式（~160 KB）"]
        Standalone["独立运行的 Concord 内核<br/>external-ui: ui（0 MB 额外内存）"]
    end

    Browser -. "直连 :9090/ui/" .-> Standalone
```

### 两种部署模式对比

| 功能特性 | Docker 一体化模式（含 Go 控制面） | 纯静态 `external-ui` 模式（~160 KB） |
| :--- | :---: | :---: |
| Material You 仪表盘、代理、连接、规则、DNS 诊断、日志 | ✅ | ✅ |
| 多订阅导入、定时自动更新、二维码分享 | ✅ | — |
| 规则 / YAML / JS（原生 `compose` + QuickJS）覆写 | ✅ | — |
| 内置 YAML 语法高亮编辑器 & `concord -t` 预检校验 | ✅ | — |
| `SIGHUP` 零停机事务化热重载与失败自动回滚 | ✅ | — |
| 面板内在线热更新 Concord 内核（SHA-256 + 镜像加速 + 回滚） | ✅ | — |
| 网页账密登录（`/data/auth.json`）与 `WEB_AUTH_TOKEN` | ✅ | Secret 鉴权 |
| 额外进程与内存占用 | ~8–12 MB RSS | **0 进程 · 0 MB 内存** |
| 推荐场景 | NAS、飞牛、群晖、VPS、Homelab | 64–128 MB OpenWrt / 嵌入式软路由 |

---

## 🚀 核心特性

### 1. 超薄 Go 控制面 × Concord Rust 内核
- **双架构官方 `linux-musl` 预编译**：支持 `linux/amd64` 与 `linux/arm64`，GitHub Actions **每 2 小时**自动检查上游 [`concord-net/concord`](https://github.com/concord-net/concord) 新版本并构建推送。
- **高低配硬件自适应**：自动识别容器 cgroup v1/v2 内存与 CPU 规格——低配容器（`≤ 512 MiB`）自动启用 Concord `--memory-watchdog` / `--memory-limit`、低 RSS jemalloc 与紧凑 Go GC（`GOGC=50`、`GOMEMLIMIT=24MiB`）；中高配多核宿主机（`> 2 核` 且 `> 1 GiB`/无限制）完全零限速、释放满血多核吞吐。
- **原生上游 `compose` 覆写**：规则 / YAML / JS（`main(config, profileName)`）覆写直接编译为上游 Concord 原生 `compose` 配方，由 Concord 内置 Rust + QuickJS 引擎执行。
- **事务化 `SIGHUP` 热重载**：配置修改与订阅更新落盘前先通过 `concord -t` 候选校验（坏订阅自动保留最后一次可用快照），优先发送 `SIGHUP` 零断流热重载并在异常时自动回滚。

### 2. 极致流畅的 FlClash Material You Web 面板
- **质感与适配兼顾**：6 套 Material You 动态种子配色，浅色 / 深色 / 跟随系统三模式，自适应桌面端导航栏与移动端底部导航。
- **深度前端性能优化**：细粒度外置状态存储（零无关重渲染）、单条多路复用 `/api/stream` WebSocket（服务端 Delta 差分连接推送）、**5 万+ 规则**与海量连接虚拟滚动、按需 `/logs` 日志流、路由/弹窗懒加载、构建期 Brotli/Gzip 预压缩。
- **完整 8 大功能模块**：
  - **仪表盘**：16 个可自由开关/排序的模块化卡片（内核电源与出口 IP、实时上下行波峰曲线、出站模式、IPv6 / TUN / TCP 并发开关、局域网 IP、内存监控、活跃连接、策略组快捷切换、流量统计、Fake-IP 清理、内核控制台）。
  - **代理**：双列折叠策略组卡片、批量延迟测速与一键节点切换。
  - **配置**：Clash 订阅导入、定时自动更新、规则/YAML/JS 覆写、零依赖 YAML 语法高亮编辑器、订阅二维码分享。
  - **连接**：实时连接与历史已关闭连接、按域名/进程聚合视图、快速筛选与一键断开。
  - **规则 & DNS 诊断**：数万条规则毫秒级搜索 + 交互式 `/dns/query` 查询诊断。
  - **日志 & 网络探测**：按需实时日志流、HTTPS 多源出口 IP 与真实目标站点可达性检测。
  - **设置 & 运维工具**：Docker TUN 权限自动检测、一键复制容器代理环境变量、网页安全认证、面板内内核热更新。

### 3. 安全加固与省心运维
- **安全默认配置**：`CONCORD_CONTROLLER` 默认仅监听 `127.0.0.1:9090`，避免裸露 9090 控制端口绕过鉴权，由 5080 控制面统一代理。
- **灵活鉴权机制**：支持 `WEB_AUTH_TOKEN` 访问令牌，亦可在「设置 → 网页账号与访问安全」中开启网页账密登录（保存在 `/data/auth.json`，忘记密码删文件重启即重置）。
- **可信内核在线热更新**：直接从上游拉取 `linux-musl.tar.gz` 热更新 `/data/bin/concord`，内置 **SHA-256 校验**、配置兼容预检、失败自动回滚、定时更新、代理拉取与自定义 GitHub 镜像加速前缀。

---

## ⚡ 快速部署

镜像同步发布至 **Docker Hub** 与 **GitHub Container Registry (GHCR)**，支持 `linux/amd64` 与 `linux/arm64` 双架构：

- **Docker Hub**：`frankie1024/concord-webui:latest`（也提供如 `:0.1.8`、`:concord-vX.Y.Z` 等版本标签）
- **GHCR**：`ghcr.io/frankie1024/concord-webui:latest`

### 方式一：Docker Compose（推荐）

创建 `docker-compose.yml`：

```yaml
services:
  concord-webui:
    image: frankie1024/concord-webui:latest
    # 备用镜像源（GHCR）：
    # image: ghcr.io/frankie1024/concord-webui:latest
    container_name: concord-webui
    restart: unless-stopped
    network_mode: host  # 直接使用宿主机网络，原生支持 IPv6
    environment:
      - TZ=Asia/Shanghai
      - WEB_PORT=5080
      - CONCORD_CONTROLLER=127.0.0.1:9090
      # - CONCORD_SECRET=your-controller-secret
      # - WEB_AUTH_TOKEN=your-web-access-token
      # - CONCORD_MEMORY_LIMIT=256MiB  # 可选手动内存上限（仅 <=512MiB 容器会自动启用保护）
    volumes:
      - ./data:/data
      - ./config:/data/concord
    # 如需开启 Rust TUN 模式，取消下面 4 行注释：
    # cap_add:
    #   - NET_ADMIN
    # devices:
    #   - /dev/net/tun:/dev/net/tun
```

启动服务：

```bash
docker compose up -d
```

### 方式二：`docker run` 一键启动

```bash
docker run -d --name concord-webui --restart unless-stopped \
  --network host \
  -e TZ=Asia/Shanghai \
  -e WEB_PORT=5080 \
  -v $(pwd)/data:/data \
  -v $(pwd)/config:/data/concord \
  frankie1024/concord-webui:latest
```

浏览器打开 **`http://<宿主机IP>:5080`** → 进入「**配置**」页面 → 导入你的 Clash 订阅链接并启用即可。

### 纯静态 `external-ui` 部署（零后端模式）

如果你已经在软路由或宿主机独立运行了 `concord`，希望以 **0 MB 额外内存** 使用本面板：

1. 从 [最新 GitHub Release](https://github.com/frankie1024/Concord-WebUI/releases/latest) 下载 `concord-webui-static.tar.gz`（~160 KB）并解压到 `<concord-home>/ui`；
2. 在 Concord `config.yaml` 中添加 `external-ui: ui`；
3. 访问 `http://<宿主机IP>:9090/ui/`（如有密钥可附带 `?secret=你的密钥` 自动鉴权），面板会自动识别 `external-ui` 模式并直连当前 Concord 实例。

### 从现有 mihomo / Clash.Meta 配置迁移

将已有 `config.yaml` 放入 `./config/config.yaml`（容器内对应 `/data/concord/config.yaml`）后启动容器，服务会自动导入为默认配置。

### 保持 WebUI 与 Concord 内核最新

- **镜像自动升级**：GitHub Actions 每 2 小时自动跟踪上游 `concord-net/concord` 新版本，执行 `docker compose pull && docker compose up -d`（或搭配 Watchtower）即可升级；拉取新版镜像后会自动优先运行新版内置版本。
- **面板内双线一键热更新**：在「设置 → 常规与更新 → 版本与更新」中可同时在线热更新 **Concord WebUI 自身**（`/data/webui`，Unix 原地 `exec` 重启，不退出容器）与 **Concord 内核**（`/data/bin/concord`），均支持 SHA-256 完整性校验、历史版本切换、一键回滚、定时更新与自定义 GitHub 镜像加速。

---

## ⚙️ 环境变量

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `WEB_HOST` | `0.0.0.0` | WebUI 与控制服务监听地址 |
| `WEB_PORT` | `5080` | WebUI 访问端口 |
| `DATA_DIR` | `/data` | 持久化数据目录（订阅、配置与热更新内核） |
| `CONCORD_HOME` | `/data/concord` | Concord 工作目录（`config.yaml` 所在目录） |
| `CONCORD_BIN` | `/usr/local/bin/concord` | 内置 Concord 二进制路径 |
| `CONCORD_CONTROLLER` | `127.0.0.1:9090` | Concord `external-controller` 监听地址（默认仅本机回环，由 5080 统一代理；如需外部面板直连 9090，设为 `0.0.0.0:9090` 并务必配置 `CONCORD_SECRET`） |
| `CONCORD_SECRET` | 空 | Concord `external-controller` 密钥（可选） |
| `WEB_AUTH_TOKEN` | 空 | WebUI 与管理 API 的 Bearer 访问令牌（同时兼容「设置 → 连接与安全」中的账密登录，凭据位于 `/data/auth.json`，忘密删除该文件并重启即可重置） |
| `AUTO_START` | `true` | 容器启动时是否自动拉起 Concord 内核 |
| `DISABLE_CORE_UPDATER` | `false` | 设为 `true` 可禁用面板内的内核在线更新与回滚接口 |
| `DISABLE_APP_UPDATER` | `false` | 设为 `true` 可禁用面板内的 WebUI 自身在线热更新与回滚接口 |
| `BLOCK_PRIVATE_SUBSCRIPTIONS` | `false` | 设为 `true` 禁止订阅导入访问局域网/回环 IP（使用本地 Sub-Store 时保持 `false`） |
| `CONCORD_MEMORY_LIMIT` | 自动 | 可选手动指定 Concord 内存上限（如 `256MiB`）；仅在容器限额 `≤ 512 MiB` 时自动启用 |
| `CONCORD_MEMORY_WATCHDOG` | 自动 | 显式 `true` / `false` 控制是否启用 Concord `--memory-watchdog` |

---

## ❓ 常见问题

<details>
<summary><b>如何在 Docker 中开启 TUN 透明代理模式？</b></summary>

1. 取消 `docker-compose.yml` 中 `cap_add: [NET_ADMIN]` 与 `devices: [/dev/net/tun:/dev/net/tun]` 的注释并重建容器；
2. 打开面板「仪表盘」或「设置」，内置的 Docker TUN 检测器会自动验证 `/dev/net/tun` 与 `NET_ADMIN` 权限，确认通过后一键开启 Rust TUN 即可。

</details>

<details>
<summary><b>忘记 WebUI 网页登录密码怎么办？</b></summary>

删除宿主机挂载目录下的 `./data/auth.json`（容器内 `/data/auth.json`）并重启容器即可清除登录凭据：

```bash
rm -f ./data/auth.json && docker compose restart
```

</details>

<details>
<summary><b>是否兼容本地 Sub-Store 或内网订阅地址？</b></summary>

完全兼容。`BLOCK_PRIVATE_SUBSCRIPTIONS` 默认为 `false`，开箱即支持本地 Sub-Store 与局域网订阅源；若部署在多人共享或公网环境，可设为 `true` 启用 SSRF 防护。

</details>

<details>
<summary><b>可以从旧版基于 Node.js 的 v0.1.x 容器直接原地升级吗？</b></summary>

支持。Alpine 镜像内置了轻量兼容垫片，可无缝接管部分 Docker 面板在原地更新镜像时残留的旧版 `docker-entrypoint.sh`、`CMD ["node", ...]` 与 `node -e` 健康检查命令。

</details>

---

## 🛠️ 本地开发

<details>
<summary><b>从源码构建与运行（需要 Go 1.24+ 与 Node.js 22+）</b></summary>

```bash
npm run install:all

# 终端 1：启动 Go 控制面服务 (默认 5080 端口)
npm run dev:go

# 终端 2：启动前端 Vite 开发服务器 (默认 5173 端口，自动代理 /api)
npm run dev:web
```

生产构建与测试：

```bash
npm run test:go
npm run build        # 构建 web/dist（含 .br/.gz 预压缩）、web/dist-static 与 backend/bin/concord-webui
npm start
```

</details>

---

## 🙏 致谢与支持

- [concord-net/concord](https://github.com/concord-net/concord) — 高性能 Rust 代理内核
- [concord-net/FlClash](https://github.com/concord-net/FlClash) — Material You 界面设计参考

如果 **Concord WebUI** 让你的 NAS、软路由或 Homelab 跑得更轻更快，欢迎点一颗 **⭐ Star** 支持一下，让更多朋友看到它！

本项目基于 [MIT License](LICENSE) 开源。
