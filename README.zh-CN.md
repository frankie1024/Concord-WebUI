# Concord WebUI

[English](README.md) | **简体中文**

基于 [Concord](https://github.com/concord-net/concord)（FlClash 的 Rust 内核）打包的 Docker 代理镜像与 Web 面板，界面参考新版 FlClash 的 Material You 风格。

## 核心特性

- **Concord Rust 内核**：内置 `concord-net/concord` 官方 Linux 预编译二进制（支持 `linux/amd64` 与 `linux/arm64`），资源占用较低，支持 Rust TUN 栈与 IPv6。
- **FlClash 风格 Material You 界面**：
  - 提供 6 套动态主色调，支持浅色、深色与跟随系统，自适应桌面端侧边栏与移动端底部导航栏。
  - **仪表盘**：模块化网格布局，支持增减卡片、拖拽或按钮排序以及恢复默认；内置内核状态与电源开关、实时上传/下载速率曲线、内核与服务内存占用、内网代理地址复制、活跃与最近连接概览、策略组快捷预览，以及可独立开关的多维度流量统计（节点/域名/规则）和出口 IP 与站点连通性检测。
  - **代理**：双列独立瀑布流折叠策略组卡片，支持节点搜索、按延迟或名称排序、隐藏超时节点、自定义测速 URL 与超时时间、单节点或整组测速，以及更新 Proxy Providers。
  - **配置**：支持 Clash 订阅链接导入、本地文件上传、YAML 编辑与 `concord -t` 校验；提供规则、YAML 与 JS 脚本三种扩展覆写（同步远程订阅时保留并重新应用）、单配置与全局定时自动更新（自动解析 `Subscription-Userinfo` 流量与到期时间），以及运行时配置查看、链接复制、二维码分享和文件导出。
  - **连接 / 规则 / DNS 诊断 / 日志**：实时 WebSocket 连接流（支持已关闭连接历史、按域名或节点聚合、详情抽屉与断开连接）、规则搜索与 Rule Providers 更新、`/dns/query` 解析诊断、分级实时日志，以及内核标准输出日志查看。
  - **Docker 环境适配与功能开关**：自动检测容器的 `/dev/net/tun` 与 `NET_ADMIN` 权限，并在「设置」页提供对应的 Docker 与 YAML 配置说明；8 项增强功能（流量统计、出口检测、DNS 诊断、已关闭连接、连接聚合、订阅自动更新、节点扩展详情、内核输出终端）均可单独开关。
- **双连接模式**：默认使用内置托管模式，开箱即可管理容器内内核；也可在「设置」页切换为远程外部控制器模式，直连外部 Concord 或 mihomo 实例。

## 快速部署（Docker Compose）

镜像同步发布至 **Docker Hub** 与 **GitHub Container Registry (GHCR)**，支持 `linux/amd64` 与 `linux/arm64` 双架构：

- Docker Hub：`frankie1024/concord-webui:latest`（也支持指定版本标签如 `:0.1.3`）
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
      - CONCORD_CONTROLLER=0.0.0.0:9090
      # - CONCORD_SECRET=your-controller-secret
      # - WEB_AUTH_TOKEN=your-web-access-token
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

也可直接用 `docker run` 拉取启动：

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

打开浏览器访问 `http://<宿主机IP>:5080`，进入「配置」页面导入你的 Clash 订阅链接并启用即可。

### 从现有 mihomo 配置迁移

如果已有 `config.yaml`，直接放入 `./config/config.yaml`（容器内对应 `/data/concord/config.yaml`）再启动容器，服务会自动识别为默认配置。

### 内核自动跟随上游更新（CI 自动化构建 + 面板内置更新系统）

本项目提供镜像重建与面板内热更新两种方式，让 Concord 内核及时跟进上游 `concord-net/concord` 版本：

1. **GitHub Actions 自动追踪构建**（[`.github/workflows/docker.yml`](.github/workflows/docker.yml)）：
   - **每 2 小时检查上游**：比对 `concord-net/concord` 最新 Release 与 GHCR `:latest` 镜像的 OCI 标签（`org.concord.version` 与二进制资产指纹），无更新时直接跳过。
   - **多架构构建与双仓同步**：上游发布新版本且 `linux/amd64` 与 `linux/arm64` 资产上传完成后，自动下载并执行 `SHA256SUMS` 校验，一次构建同时推送至 **Docker Hub**（`frankie1024/concord-webui`）与 **GHCR**（`ghcr.io/frankie1024/concord-webui`），包含 `:latest`、`:main`、语义版本标签（如 `:0.1.3`）以及对应的内核版本标签（如 `:concord-v0.1.1-3`，便于锁定版本或回退）。
   - **手动指定版本构建**：可在仓库 Actions 中手动触发 `Build and Publish Docker Image`，填写任意 `concord_version`（如 `v0.1.1+3` 或 `latest`）。
   - **宿主机镜像升级**：执行 `docker compose pull && docker compose up -d`（或配合 Watchtower 自动拉取 `:latest`）即可更新镜像。
2. **WebUI 内置内核更新**（「设置 → Concord 内核更新」）：
   - **在线更新（无需重建容器）**：在面板中检查并下载上游预编译二进制到持久化卷 `/data/bin/concord`，自动完成 `SHA256SUMS` 校验、`--version` 可执行性验证与 `config.yaml` 兼容检查后重启切换内核。
   - **备份与失败回滚**：切换前自动备份旧版二进制，新内核启动失败时自动回滚并恢复旧版；也可以随时切换历史版本、回滚上一版或恢复镜像内置内核。
   - **定时更新与网络加速**：可开启服务端按周期自动更新内核；默认优先通过 Concord 本地代理访问 GitHub（失败后回退直连），并支持填写自定义 GitHub 下载加速镜像前缀。
   - **兼容镜像升级**：若后续拉取的新版 Docker 镜像内置了更新的内核，服务会自动切换到镜像内置内核，不会被旧的热更新二进制覆盖。

## 环境变量说明

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `WEB_HOST` | `0.0.0.0` | WebUI 与控制服务监听地址 |
| `WEB_PORT` | `5080` | WebUI 访问端口 |
| `DATA_DIR` | `/data` | 持久化数据目录（存放订阅、配置与 Concord 数据） |
| `CONCORD_HOME` | `/data/concord` | Concord 内核工作目录（`config.yaml` 所在目录） |
| `CONCORD_BIN` | `/usr/local/bin/concord` | Concord 二进制路径 |
| `CONCORD_CONTROLLER` | `0.0.0.0:9090` | Concord REST API 监听地址 |
| `CONCORD_SECRET` | 空 | Concord `external-controller` 密钥（可选） |
| `WEB_AUTH_TOKEN` | 空 | WebUI 与管理 API 的 Bearer 访问令牌（公网暴露建议设置） |
| `AUTO_START` | `true` | 容器启动时是否自动拉起 Concord 内核 |

## 本地开发

需要 Node.js 22+：

```bash
npm run install:all

# 终端 1：启动后端控制服务 (默认 5080 端口)
npm run dev:server

# 终端 2：启动前端 Vite 开发服务器 (默认 5173 端口，自动代理 /api)
npm run dev:web
```

生产构建：

```bash
npm run build
npm start
```

## 致谢

- [concord-net/concord](https://github.com/concord-net/concord) — Rust 代理内核
- [concord-net/FlClash](https://github.com/concord-net/FlClash) — 界面设计参考
