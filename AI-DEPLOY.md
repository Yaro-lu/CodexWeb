# 交给 AI 部署 CodexWeb

以下命令在目标 Linux 服务器、运行 Codex 的普通用户终端执行。需要 Git、已登录的 Codex CLI 和可用的 Docker Compose v2。如果仓库已经下载，请跳过克隆。两种入口只选一种。

```bash
git clone https://github.com/Yaro-lu/CodexWeb.git
cd CodexWeb
```

## A · Tailscale 私网

```bash
codex '请按本仓库 AI-DEPLOY.md 的操作清单实际部署 CodexWeb，采用 Tailscale Serve 私网方案。先检查现有 Serve 和 Funnel 路由，不覆盖其他服务。运行 bash deploy.sh tailscale，验证结果并给我 iPhone 访问地址。'
```

## B · 独立域名

把下面的 `codex.example.com` 替换为实际域名。

```bash
codex '请按本仓库 AI-DEPLOY.md 的操作清单实际部署 CodexWeb，使用独立域名 codex.example.com。运行 bash deploy.sh domain codex.example.com。检查现有 Cloudflare Tunnel 或 HTTPS 代理，给出精确的路由填写值。确认外部配置后验证 HTTPS 和匿名拦截，最后给我 iPhone 绑定步骤。'
```

使用其他 AI 运维工具时，复制单引号内的中文指令，附上本仓库地址。以上命令以交互模式运行，保留终端原有的审批设置。想手动执行时，按照 [README](README.md) 直接运行部署脚本即可。

## 操作清单

1. 阅读 README、deploy.sh、Dockerfile 和 compose.yaml。确认用户选定的模式、运行账号、工作目录、主机名和端口。记录已有服务，不能用测试环境覆盖生产容器。不要打印认证材料、聊天内容或设备密钥。
2. 在目标主机检查 `docker compose version`、`docker info`、`codex --version`、`codex login status`。确认 socket 可用。没有 daemon 时先运行 `codex app-server daemon start`，已有服务不重启。没有登录时由用户在本机完成登录。
3. 默认工作目录为 `$HOME/CodexProjects`。按用户要求设置 CW_ROOT。不要把整个家目录、根目录、密钥目录当作项目根。初次部署保持完全访问关闭。检查端口和已有 .env，避免重复部署。
4. 按所选模式运行脚本。仅在用户指定的主机和服务范围内操作。Tailscale 不开启 Funnel，不重置其他 Serve 配置。域名方案先检查 cloudflared 运行位置，再按 README 给出回环或 Docker 网络地址。没有 DNS 或隧道管理权限时，明确说明缺少哪一步，不索要聊天中的令牌。
5. 运行 `docker compose ps` 和 `bash deploy.sh status`。手机未登记时应为未绑定。检查入口 HTML、HTTPS 证书及未授权请求。不要用跳过证书验证的方式验收。无公网路由时分别报告本机和外网结果。
6. 让用户在 Safari 添加到主屏幕，从图标申请绑定。仅收到用户本人当前手机提供的核对码后才能执行 `bash deploy.sh approve`。不要自动批准第一台设备，也不要主动撤销已绑定设备。
7. 报告入口 URL、实际健康状态、测试结果、权限、数据目录和待操作项。失败时保留原站点和原有数据。只回退本次新建的服务和路由。

### 外部验收命令

在可以访问该入口的设备上，将变量改成实际 HTTPS 地址。Tailscale 方案从已加入 tailnet 的设备测试。

```bash
URL=https://codex.example.com
curl -fsS "$URL/" | grep -q 'id="gate"' && echo '页面可用'
curl -sS -o /dev/null -w '匿名配置请求 %{http_code}\n' "$URL/codex/api/config"
curl -sS -o /dev/null -w '匿名聊天请求 %{http_code}\n' "$URL/chat.js"
```

正常情况下页面可用，后两条均为 401。若上游还配置了额外身份认证，请先通过该层再核验网关。最终以手机实际连接、读取模型和一次用户授权的无副作用对话为准。
