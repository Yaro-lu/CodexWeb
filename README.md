# CodexWeb

在 iPhone 上操作自己服务器里的 Codex。支持 Tailscale 私网和独立 HTTPS 域名，提供单设备免密绑定、历史续聊、流式回复、附件和剩余额度查询。

[交给 AI 部署](AI-DEPLOY.md) · [Tailscale](#方案一-tailscale) · [独立域名](#方案二-独立域名) · [绑定手机](#绑定手机) · [排查问题](#排查问题)

## 选哪一种

| | 方案一 · Tailscale | 方案二 · 独立域名 |
|---|---|---|
| 适合 | 只在自己的私网内访问 | 希望随时用蜂窝网络直接打开 |
| 手机端 | 加入同一 tailnet，保持 Tailscale 连接 | 无需 VPN，使用 Safari |
| 地址 | 服务器的 `https://…ts.net/` | 自己的 `https://codex.example.com/` |
| 入口 | Tailscale Serve | Cloudflare Tunnel 或现有 HTTPS 反向代理 |
| 访问控制 | tailnet 访问策略 + 设备白名单 | 设备白名单，可叠加入站限流 |

**每次部署选一种入口。** 两种方案运行相同的代码。浏览器密钥与网站来源绑定，切换域名时需撤销旧登记并重新绑定。

## 手机能做什么

- 解锁或切回前台时，如果页面仍在内存中，会先显示之前的对话和草稿，后台检查连接。此时可继续输入，确认通过后可发送和审批。短时离开会优先复用原连接，连接失效时自动重连。

- 从主屏幕打开，查找服务器历史对话，继续上次任务。支持流式回复、停止和审批。
- 选择模型和思考强度。默认只读审批。管理员可单独开放完全访问选项。
- 每条消息最多添加 5 个附件。PNG、JPEG、WebP 每张最多 8 MiB，UTF-8 文本、日志、代码每份最多 1 MiB。
- 点顶部剩余百分比查看额度窗口和重置时间。仅展示当前账号实际返回的数据，未提供时可以手动重试。
- 设备验证通过后，优先显示本机加密的最近文字，再同步服务器历史。最多缓存 8 个对话，每个 10 条，每条截取 6000 字符。可在侧栏清除。

## 部署前准备

目标环境为 Linux、Bash、Python 3、curl、Git、Docker Engine 和 Docker Compose v2。需要能使用 Docker 的普通用户，该用户也应是运行 Codex 的用户。当前适配支持本地 App Server Unix socket 的 Codex CLI，参考开发环境为 0.177.3。手机使用支持 Web Crypto 和 IndexedDB 的 Safari。

在服务器运行以下命令。已登录 Codex、已有工作目录或守护进程时，可复用现有环境。

```bash
git clone https://github.com/Yaro-lu/CodexWeb.git
cd CodexWeb
docker compose version
codex --version
codex login status
# 如果尚未登录，执行 codex login 后再继续
mkdir -p "$HOME/CodexProjects"
codex app-server daemon start
```

已有其他工作目录时，在部署前执行 `export CW_ROOT="/实际项目目录"`。默认读取 `$CODEX_HOME/app-server-control/app-server-control.sock`，未设置时使用 `~/.codex`。可用 `CW_SOCKET` 指向已运行的兼容服务。请使用独立 socket 目录，不要把整个用户家目录挂入容器。

## 方案一 Tailscale

手机和服务器加入同一 tailnet。开启 MagicDNS 和 HTTPS 证书，确认当前用户有权限管理 Serve，且 443 没有其他服务。详见 [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve)。

```bash
tailscale status
tailscale serve status
bash deploy.sh tailscale
```

按终端提示完成首次 HTTPS 授权。脚本读取节点域名，启动本地服务并运行 `tailscale serve --bg http://127.0.0.1:18765`。使用终端打印的 HTTPS 地址，避免直接打开 HTTP IP 地址。脚本遇到已有的其他 443 路由会停止，不会清空 Serve 配置。请勿开启 Funnel。

## 方案二 独立域名

将示例域名替换成自己的小写域名。不要附加协议、端口或路径。

```bash
bash deploy.sh domain codex.example.com
```

脚本只启动本机服务。接下来选择一个 HTTPS 入口。

**使用 Cloudflare Tunnel** 时，在服务器上运行的 cloudflared 所属隧道里添加一条已发布应用路由。参见 [Cloudflare 隧道部署指南](https://developers.cloudflare.com/tunnel/get-started/)。

| 字段 | 示例值 |
|---|---|
| 子域名 | `codex` |
| 域 | `example.com` |
| 路径 | 留空 |
| Service URL | `http://127.0.0.1:18765` |
| HTTP Host Header | 保留原始域名，通常留空 |

这条回环地址适用于宿主机上的连接器。如果 cloudflared 运行在 Docker 中，可以将连接器加入 `codexweb_default` 网络，使用 `http://gateway:8080`。将该网络配置持久化到连接器的 Compose 文件。不要把隧道指向内部的 chat 服务。请为该主机启用 HTTPS，避免设置整站强制缓存。

**已有宿主机 Caddy** 时，也可将域名 DNS 指向服务器，在 Caddyfile 中加入以下站点。确保 Caddy 可签发证书。

```caddy
codex.example.com {
    reverse_proxy 127.0.0.1:18765
}
```

两种方式都需要保留原始 Host、Origin 和 WebSocket 升级。以 HTTPS 根路径访问。不要将 18765、8080、8899 或 Codex 控制 socket 直接发布到公网。

## 绑定手机

1. 用 iPhone Safari 打开部署后的 HTTPS 地址，点「分享 → 添加到主屏幕」。如有「作为 Web App 打开」，保持开启。
2. 从主屏幕图标打开 Codex，点「申请绑定此 iPhone」。
3. 在服务器仓库目录运行下面的命令，按提示输入自己手机显示的 10 位核对码。核对码 10 分钟有效，大小写均可。
4. 等待手机自动进入聊天页。首次建议发送「仅告诉我当前项目目录，不修改文件」验证。

```bash
bash deploy.sh status
read -r -p '输入手机核对码 ' code
bash deploy.sh approve "$code"
```

不要在公开 Issue 里发布核对码。申请数量不能作为确认身份的依据。绑定后无需 NAS 密码或手动输入 API Key。

丢失手机、清除站点数据、换机或更换域名时，在服务端先运行 `bash deploy.sh status`，核实已绑定设备，再执行 `bash deploy.sh revoke <完整设备ID>`。撤销会断开该网关的现有会话。新手机需重新申请。

## 配置和维护

| 变量 | 默认值 | 用途 |
|---|---|---|
| `CW_ROOT` | `~/CodexProjects` | 默认工作目录和可续聊的起始目录范围 |
| `CW_PORT` | `18765` | 仅监听 127.0.0.1 |
| `CW_DATA` | `~/.local/share/codexweb` | 设备登记、内部令牌、附件，须在工作目录之外 |
| `CW_SOCKET` | 自动解析 CLI socket | 部署时解析实际路径，daemon 更换 socket 后重跑部署 |
| `ALLOW_FULL_ACCESS` | `false` | 在生成的 .env 中显式设为 true 后重建 chat 才显示完全访问选项 |

```bash
docker compose ps
docker compose logs --tail=80 gateway chat
# 拉取新版，保留现有 .env 和数据
git pull --ff-only
docker compose up -d --build --wait
# 停止两个容器，保留宿主机数据
docker compose down
```

停用前请先在 Tailscale 或域名代理中移除本项目专属路由。避免在共享节点上执行全局重置。使用外部容器接入时先解除网络连接。备份数据目录时按敏感信息处理。

## 助手回复里的图片

手机端可预览、点开放大、下载 PNG、JPEG、GIF、WebP，单张最多 8 MiB。允许同源已授权的图片附件和两个专用导出目录。外站图片不会自动加载，失效的图片显示提示。设备登录过期时请重新打开主屏幕应用。

在部署目录的 `.env` 可选设置 `CW_OUTPUTS` 和 `CW_VISUALS`。前者指定 `sandbox:/mnt/data/图.png` 对应的宿主机输出目录，后者指定 Codex 的 `.codex/visualizations` 目录。填写绝对路径，只挂载允许当前设备读取的图片目录。未配置时使用 `CW_DATA` 下的 `outputs` 和 `visualizations` 子目录。目录更新后重建 gateway。不要挂载整个家目录、Codex 状态目录或项目根目录。

网关以只读方式访问目录，拒绝隐藏文件、软硬链接和类型不符的图片。图片沿用设备会话，响应禁止缓存。目录里的文件没有自动过期时间，登录码等临时凭据应使用单独的限时附件。可用 `node --test tests/output.test.mjs` 检查读取边界。

## 权限与隐私

- 单设备白名单绑定主屏幕 Web App 的浏览器密钥，不提供物理硬件身份证明。私钥以不可导出形式存在本机 IndexedDB。每次验证使用一次性挑战，短会话自动续期。管理接口只通过容器内 Unix socket 提供。
- 最近聊天正文使用 AES-GCM 加密，验证后才能获取解密密钥。草稿、偏好和附件引用仍保存在本机浏览器存储。上传的附件保留在服务器，清空本机缓存不会删除它们。
- Codex 通过宿主机账号执行任务。容器的只读项目挂载不能限制宿主机 Codex 的实际权限。完全访问允许命令执行、写文件和联网，并会跳过逐次审批。建议使用专用低权限账号，保持默认权限。
- 工作目录检查只约束启动与续聊。已有会话列表和历史可能包含该账号的其他项目。这是个人工具，不适合多租户共享。不要上传 `.env`、设备记录、令牌、附件或 Codex 私有目录。

## 排查问题

| 现象 | 检查 |
|---|---|
| 只显示添加到主屏幕 | 从桌面图标进入，检查 HTTPS 证书 |
| 502 | 查看容器健康、代理地址和连接器所在网络 |
| 403 / 404 | 对比 .env 的 PUBLIC_HOST 和实际域名，保留 Host、Origin |
| 无法连接 Codex | 检查 CLI 登录状态、socket 实际路径和运行 UID，查看 chat 日志 |
| 额度为空 | 账号或当前 CLI 可能未返回额度，点击刷新 |
| 构建依赖超时 | 检查 Docker 构建环境能否访问镜像仓库和 npm registry |

## 开发与许可

前端入口在 `gateway/phone.html`，手机验证在 `gateway/server.mjs`，聊天交互在 `public/embed.js`，桥接策略在 `embed-policy.ts`。构建镜像时会运行单元测试。使用 Bun 本地检查可执行 `bun install --frozen-lockfile --ignore-scripts && bun test tests && bun run build`。

基于 [lezi-fun/codex-webui](https://github.com/lezi-fun/codex-webui/tree/1085d93190586fa70bc56de2e3b71cf77c0853c0) 改造，沿用 [MIT 许可](LICENSE)。CodexWeb 是独立社区项目，与 OpenAI 无官方隶属关系。
