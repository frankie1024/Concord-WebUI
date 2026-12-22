# Concord WebUI

基于 FlClash 新一代 Rust 内核 **[Concord](https://github.com/concord-net/concord)** 构建的一体化 Docker 代理容器与 Web 面板，界面参考新版 Rust FlClash 的 **Material You** 设计语言。

## 核心特性

- **原生 Rust 内核（Concord）**：内置 `concord-net/concord` 官方 Linux 预编译二进制（支持 `linux/amd64` 与 `linux/arm64`），低 CPU 与低内存占用，原生支持 Rust TUN 栈与 IPv6。
- **仿新版 FlClash Material You WebUI**：
  - 支持 6 套 Material You 动态主色调 + 浅色 / 深色 / 跟随系统模式，桌面端侧边导航栏 + 移动端底部导航栏自适应。
  - **仪表盘**：仿新版 FlClash App 模块化 Bento 网格，支持自由增减、拖拽/按钮排序与一键恢复默认卡片，内置内核状态/电源按钮、实时上传/下载波峰图、Rust 内核与服务内存监控、内网代理地址一键复制、活跃/最近连接概览、策略组快捷预览，以及可独立开关的「多维度流量统计（节点/域名/规则）」与「出口 IP 及站点连通性检测」。
  - **代理**：仿新版 FlClash App 双列独立瀑布流折叠策略组卡片、节点搜索与延迟排序、隐藏超时节点、自定义测速 URL/超时时间、单节点/整组测速与 Proxy Providers 更新。
  - **配置**：仿 FlClash App 订阅卡片与悬浮菜单（编辑、扩展、同步、运行时配置、复制链接、二维码分享、导出文件、删除），支持 Clash 订阅链接导入、本地文件上传与 YAML 编辑、**规则 / YAML / JS 脚本三合一扩展覆写**（同步远程订阅时自动保留生效）、单配置/全局后台定时自动更新（自动解析 `Subscription-Userinfo` 流量与到期时间），并支持调用 `concord -t` 原生校验配置。
  - **连接 / 规则 / DNS 诊断 / 日志**：实时 WebSocket 连接流（支持已关闭连接历史、按域名/节点分组聚合、详情抽屉与一键断开）、规则搜索与 Rule Providers 更新、内置 `/dns/query` 解析诊断工具、分级实时日志及 Docker 容器标准输出连接日志透传。
  - **Docker 环境适配与模块化功能开关**：自动检测容器 `/dev/net/tun` 与 `NET_ADMIN` 能力并在「设置」提供完整的 Docker YAML 配置指引；8 项社区增强功能（流量统计、出口检测、DNS 诊断、已关闭连接、连接聚合、订阅自动更新、节点扩展徽标、内核输出终端）均提供独立开关，按需启停。
- **双连接模式**：默认「内置托管模式」零配置即开即用；也可在「设置」切换为「远程外部控制器模式」直连任意外部 Concord / mihomo 实例。

## 快速部署（Docker Compose）

```yaml
services:
  concord-webui:
    image: ghcr.io/frankie1024/concord-webui:latest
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

打开浏览器访问 `http://<宿主机IP>:5080`，进入「配置」页面导入你的 Clash 订阅链接并启用即可。

### 从现有 mihomo 配置迁移

如果你已有现成的 `config.yaml`，可直接放入 `./config/config.yaml`（容器内挂载至 `/data/concord/config.yaml`）后启动容器，系统会自动将其识别为默认配置并接管。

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

- [concord-net/concord](https://github.com/concord-net/concord) — 高性能 Rust 代理内核
- [concord-net/FlClash](https://github.com/concord-net/FlClash) — 界面设计灵感来源
