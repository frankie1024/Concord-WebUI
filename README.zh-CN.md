# Concord WebUI

[English](README.md) | **简体中文**

基于 [Concord](https://github.com/concord-net/concord)（FlClash 的 Rust 内核）的极简 Alpine Docker 一体化镜像（~50 MB）与 FlClash Material You Web 面板。后端采用超薄静态 Go 控制面（~8–12 MB RSS），同时额外发布 ~152 KB 的纯静态 `external-ui` 零后端包。

## 核心特性

- **极简高性能架构（Alpine + Go 控制面 + Concord `musl` 内核）**：
  - 内置 `linux/amd64` 与 `linux/arm64` 官方 `linux-musl` 预编译二进制，搭配零依赖静态 Go 控制面与亚毫秒级原生 `healthcheck`，整镜像缩减至 ~50 MB、控制面空闲内存仅 ~8–12 MB。
  - **高低配硬件自适应**：启动时自动探测容器 cgroup 内存与 CPU 规格——在低配容器（≤ 512 MiB 内存）自动开启 Concord `--memory-watchdog` / `--memory-limit` 与低 RSS jemalloc 防止 OOM；在中高配多核宿主机（> 2 核且 > 1 GiB / 无限制）完全不设硬限速，并自动解锁 jemalloc 线程缓存发挥满血多核吞吐。
  - **原生上游 `compose` 覆写与事务化 `SIGHUP` 热重载**：规则 / YAML / JS 脚本覆写直接编译为上游 Concord 原生 `compose` 配方，由 Concord 内置 Rust + QuickJS 引擎执行；变更与订阅刷新落盘前先经 `concord -t` 候选校验（坏订阅自动保留旧快照），优先发送 `SIGHUP` 零停机热重载并在异常时自动回滚。
- **极致流畅的 Material You 界面**：
  - 6 套动态配色与浅色/深色/跟随系统主题，适配桌面端侧边栏与移动端底部导航。
  - 细粒度外置状态存储（零无关重渲染）、单条多路复用 `/api/stream` WebSocket（服务端 Delta 差分连接推送）、5 万+ 规则与连接列表虚拟滚动、按需 `/logs` 日志流、零依赖轻量 YAML 语法高亮编辑器、路由/弹窗懒加载与构建期 Brotli/Gzip 预压缩。
  - **仪表盘 / 代理 / 配置 / 连接 / 规则 / DNS 诊断 / 日志 / 设置**：支持自定义卡片布局、双列折叠策略组、订阅导入与自动更新、历史连接与聚合视图、HTTPS 多源出口 IP 与真实站点状态探测、`/dns/query` 诊断、Docker TUN 权限检测与一键复制容器代理环境变量、可选网页账密登录（`/data/auth.json`，兼容 `WEB_AUTH_TOKEN`）及面板内内核在线热更新与自动回滚。
- **零后端纯静态 `external-ui` 模式**：
  - 同步发布 `concord-webui-static.tar.gz`（~152 KB），可直接解压至 Concord 原生 `external-ui` 目录由内核自身托管——**0 额外进程、0 MB 额外内存**，适合 64–128 MB 极限软路由与嵌入式设备。

## 快速部署（Docker Compose）

镜像同步发布至 **Docker Hub** 与 **GitHub Container Registry (GHCR)**，支持 `linux/amd64` 与 `linux/arm64` 双架构：

- Docker Hub：`frankie1024/concord-webui:latest`（也提供如 `:0.1.5` 等版本标签）
- GHCR：`ghcr.io/frankie1024/concord-webui:latest`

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
    # 如需开启 TUN 模式，取消下面注释：
    # cap_add:
    #   - NET_ADMIN
    # devices:
    #   - /dev/net/tun:/dev/net/tun
```

启动服务：

```bash
docker compose up -d
```

也可直接用 `docker run` 启动：

```bash
docker run -d --name concord-webui --restart unless-stopped \
  --network host \
  -e TZ=Asia/Shanghai \
  -e WEB_PORT=5080 \
  -v $(pwd)/data:/data \
  -v $(pwd)/config:/data/concord \
  frankie1024/concord-webui:latest
```

打开浏览器访问 `http://<宿主机IP>:5080`，进入「配置」页面导入你的 Clash 订阅链接并启用即可。

### 纯静态 `external-ui` 部署（零后端模式）

如果你已经独立运行了 `concord`，希望以零额外内存占用使用本面板：

1. 从 GitHub Release 下载 `concord-webui-static.tar.gz`（~152 KB）并解压到 `<concord-home>/ui`；
2. 在 Concord `config.yaml` 中添加 `external-ui: ui`；
3. 访问 `http://<宿主机IP>:9090/ui/`（如有密钥可附带 `?secret=你的密钥` 自动鉴权），面板会自动识别并直连当前 Concord 实例。

### 从现有 mihomo 配置迁移

将已有 `config.yaml` 放入 `./config/config.yaml`（容器内对应 `/data/concord/config.yaml`）后启动容器，服务会自动导入为默认配置。

### 更新 Concord 内核

- **镜像升级**：预构建镜像每 2 小时自动跟踪上游 `concord-net/concord` 发布，执行 `docker compose pull && docker compose up -d`（或配合 Watchtower）即可升级。
- **面板内热更新**：在「设置 → Concord 内核更新」中可直接拉取上游 `linux-musl.tar.gz` 在线热更新、切换历史版本或回滚，无需重建容器（支持 SHA-256 校验、配置兼容检查、失败自动回滚、定时更新与自定义 GitHub 镜像加速）。

## 环境变量

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `WEB_HOST` | `0.0.0.0` | WebUI 与控制服务监听地址 |
| `WEB_PORT` | `5080` | WebUI 访问端口 |
| `DATA_DIR` | `/data` | 持久化数据目录（订阅、配置与热更新内核） |
| `CONCORD_HOME` | `/data/concord` | Concord 工作目录（`config.yaml` 所在目录） |
| `CONCORD_BIN` | `/usr/local/bin/concord` | 内置 Concord 二进制路径 |
| `CONCORD_CONTROLLER` | `127.0.0.1:9090` | Concord `external-controller` 监听地址（默认仅本机回环，由 5080 统一代理；如需外部直连 9090，设为 `0.0.0.0:9090` 并配置 `CONCORD_SECRET`） |
| `CONCORD_SECRET` | 空 | Concord `external-controller` 密钥（可选） |
| `WEB_AUTH_TOKEN` | 空 | WebUI 与管理 API 的 Bearer 访问令牌（同时兼容在「设置 → 网页账号与访问安全」中开启网页账密登录，凭据存放在 `/data/auth.json`，忘密删除该文件并重启即可重置） |
| `AUTO_START` | `true` | 容器启动时是否自动拉起 Concord 内核 |
| `DISABLE_CORE_UPDATER` | `false` | 设为 `true` 可禁用面板内的内核在线更新与回滚接口 |
| `BLOCK_PRIVATE_SUBSCRIPTIONS` | `false` | 设为 `true` 禁止订阅导入访问局域网/回环 IP（使用本地 Sub-Store 时保持 `false`） |
| `CONCORD_MEMORY_LIMIT` | 自动 | 可选手动指定 Concord 内存上限（如 `256MiB`）；仅在容器限额 ≤ 512 MiB 时自动启用 |
| `CONCORD_MEMORY_WATCHDOG` | 自动 | 显式 `true`/`false` 控制是否启用 Concord `--memory-watchdog` |

## 本地开发

需要 **Go 1.24+** 与 **Node.js 22+**：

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

## 致谢

- [concord-net/concord](https://github.com/concord-net/concord) — Rust 代理内核
- [concord-net/FlClash](https://github.com/concord-net/FlClash) — 界面设计参考
