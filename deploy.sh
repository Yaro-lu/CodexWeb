#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
umask 077
fail(){ echo "$*" >&2; exit 1; }
mode=${1:-help}
case "$mode" in
  status|approve|revoke)
    [[ -f .env ]] || fail '请先部署'
    code=${2:-}
    if [[ $mode == approve ]]; then
      [[ $code =~ ^[A-Fa-f0-9]{10}$ ]] || fail '需要手机显示的 10 位核对码'
      code=${code^^}
    elif [[ $mode == revoke ]]; then
      [[ $code =~ ^[a-f0-9]{64}$ ]] || fail '需要 status 返回的完整设备 ID'
    fi
    docker compose exec -T gateway node /app/admin.mjs "$mode" "$code"
    echo; exit ;;
  tailscale|domain) ;;
  *) echo 'bash deploy.sh tailscale | domain <hostname> | status | approve <code> | revoke <device-id>'; exit 2 ;;
esac
[[ $(uname -s) == Linux && $EUID != 0 ]] || fail '请以运行 Codex 的 Linux 普通用户部署'
for cmd in docker python3 curl realpath; do command -v "$cmd" >/dev/null || fail "缺少 $cmd"; done
docker compose version >/dev/null
docker info >/dev/null
port=${CW_PORT:-18765}
[[ $port =~ ^[1-9][0-9]{3,4}$ ]] && (( port < 65536 && port >= 1024 )) || fail 'CW_PORT 应为 1024–65535'
if [[ $mode == tailscale ]]; then
  host=$(tailscale status --json | python3 -c 'import sys,json; d=json.load(sys.stdin); assert d["BackendState"]=="Running"; print(d["Self"]["DNSName"].rstrip("."))')
  [[ $host == *.ts.net ]] || fail '请检查 Tailscale 和 MagicDNS'
  # Do not overwrite an existing Serve or Funnel mapping.
  serve=$(tailscale serve status --json)
  action=$(python3 - "$host" "$port" "$serve" <<'PY'
import json,sys
host,port,raw=sys.argv[1:]
d=json.loads(raw) or {}
web=(d.get("Web") or {}).get(host+":443") or {}
proxy=((web.get("Handlers") or {}).get("/") or {}).get("Proxy")
if (d.get("AllowFunnel") or {}).get(host+":443"): sys.exit("443 正由 Funnel 使用，已停止")
if proxy=="http://127.0.0.1:"+port: print("existing")
elif "443" in (d.get("TCP") or {}) or web: sys.exit("已有 443 服务，未覆盖。请换用独立节点或域名方案")
else: print("add")
PY
)
else
  host=${2:-}
  [[ $host =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] || fail '请填写小写域名，例如 codex.example.com，不带协议、端口或路径'
fi
root=${CW_ROOT:-$HOME/CodexProjects}
data=${CW_DATA:-$HOME/.local/share/codexweb}
socket=${CW_SOCKET:-${CODEX_HOME:-$HOME/.codex}/app-server-control/app-server-control.sock}
[[ -S $socket ]] || fail '找不到 Codex socket。先运行 codex app-server daemon start 或指定 CW_SOCKET'
socket=$(realpath "$socket")
dir=$(dirname "$socket")
[[ $dir != / && $dir != /tmp && $dir != /run && $dir != "$HOME" ]] || fail '请使用独立的 socket 目录'
root=$(realpath -e "$root")
data=$(realpath -m "$data")
[[ -d $root && $root != / && $root != "$HOME" && "$data/" != "$root/"* ]] || fail '请选择独立工作目录，将状态保存在工作目录外'
for path in "$root" "$data" "$socket"; do
  [[ $path =~ ^/[[:alnum:]_./-]+$ ]] || fail '路径仅支持字母、数字、点、斜线、下划线和短横线'
done
if [[ -e .env ]]; then
  grep -Fxq "PUBLIC_HOST=$host" .env && grep -Fxq "CW_DATA=$data" .env && grep -Fxq "CW_PORT=$port" .env && grep -Fxq "CW_ROOT=$root" .env || fail '已有不同的 .env，请先检查原部署，未覆盖'
else
  [[ -z $(docker ps -aq --filter label=com.docker.compose.project=codexweb) ]] || fail '已存在另一套 codexweb 容器'
  python3 - "$port" <<'PY'
import socket,sys
with socket.socket() as s: s.bind(("127.0.0.1",int(sys.argv[1])))
PY
fi
mkdir -p "$data/device" "$data/attachments" "$data/outputs" "$data/visualizations"
[[ -s $data/chat-token ]] || python3 - "$data/chat-token" <<'PY'
import secrets,sys
with open(sys.argv[1],"x") as f: f.write(secrets.token_hex(32))
PY
printf '%s\n' "PUBLIC_HOST=$host" "CW_PORT=$port" "CW_UID=$(id -u)" "CW_GID=$(id -g)" "CW_SOCKET=$socket" "CW_SOCKET_DIR=$dir" "CW_ROOT=$root" "CW_DATA=$data" > .env.new
if [[ -f .env ]]; then
  grep -E '^(CW_OUTPUTS|CW_VISUALS)=/' .env >>.env.new || true
  grep -E '^ALLOW_FULL_ACCESS=(true|false)$' .env >>.env.new || true
fi
mv .env.new .env
docker compose config --quiet
docker compose up -d --build --wait --wait-timeout 120
origin=http://127.0.0.1:$port
curl --noproxy '*' -fsS --max-time 5 -H "Host: $host" "$origin/" >/dev/null
[[ $(curl --noproxy '*' -sS --max-time 5 -H "Host: $host" -o /dev/null -w '%{http_code}' "$origin/codex/api/config") == 401 ]] || fail '匿名请求检查失败'
if [[ $mode == tailscale ]]; then
  if [[ $action == add ]]; then tailscale serve --bg "$origin"; fi
  tailscale serve status
else
  echo "请将 HTTPS 入口 $host 转发到 $origin，保留 Host 和 WebSocket。"
fi
echo "本机检查通过。外部入口配置完成后访问 https://$host/"
