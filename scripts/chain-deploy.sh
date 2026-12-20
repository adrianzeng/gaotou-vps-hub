#!/usr/bin/env bash
# 模式 B（服务端转发）链式代理一键幂等编排脚本（中转机 → 落地机）
# 1. 中转机配置持久化内核 nftables 无损转发至落地机 Reality 443（全程端到端加密，落地机零改动）
# 2. 若中转机具备正规 Let's Encrypt IP 证书，自动在中转机 2096 端口托管正规 HTTPS 链式订阅（Clash + Shadowrocket）
# 3. 安全铁律：stdout 绝不回显任何 UUID、Token、密码或订阅链接；凭据仅写本机权限 600 的桌面文件。
set -euo pipefail

ACTION="${1:?用法: chain-deploy.sh <create|delete|test|merge> [参数]}"
shift

NAME="" NAMES="" RELAY="" LANDING="" PROTOCOL="vless" RELAY_PORT="" LANDING_PORT="" ONLY="" HEALTH_URL=""
while [ $# -gt 0 ]; do
  case "$1" in
    --name) NAME="$2"; shift 2 ;;
    --names) NAMES="$2"; shift 2 ;;
    --relay) RELAY="$2"; shift 2 ;;
    --landing) LANDING="$2"; shift 2 ;;
    --protocol) PROTOCOL="$2"; shift 2 ;;
    --relay-port) RELAY_PORT="$2"; shift 2 ;;
    --landing-port) LANDING_PORT="$2"; shift 2 ;;
    --only) ONLY="$2"; shift 2 ;;
    --health-url) HEALTH_URL="$2"; shift 2 ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done

SSH_OPTS=(-o BatchMode=yes -o ConnectTimeout=15 -o ConnectionAttempts=3)
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

get_public_ip() {
  ssh "${SSH_OPTS[@]}" "$1" "curl -4 -sS --max-time 8 https://api.ipify.org" | tr -d '[:space:]'
}

resolve_desktop_dir() {
  local dir="$HOME/Desktop"
  if command -v powershell.exe >/dev/null 2>&1; then
    local win
    win=$(powershell.exe -NoProfile -Command "[Environment]::GetFolderPath('Desktop')" 2>/dev/null | tr -d '\r')
    if [ -n "$win" ] && command -v cygpath >/dev/null 2>&1; then
      local d
      d=$(cygpath -u "$win")
      [ -d "$d" ] && dir="$d"
    fi
  fi
  [ -d "$dir" ] || dir="$HOME"
  printf '%s' "$dir"
}

find_gaotou_remote_sh() {
  local cand
  for cand in \
    "${GAOTOU_AI_VPS_DIR:-}/scripts/local/remote.sh" \
    "${GAOTOU_AI_VPS_DIR:-}/skills/gaotou-ai-vps/scripts/local/remote.sh" \
    "$SCRIPT_DIR/../../gaotou-ai-vps/skills/gaotou-ai-vps/scripts/local/remote.sh"; do
    if [ -f "$cand" ]; then
      printf '%s' "$cand"
      return 0
    fi
  done
  return 1
}

case "$ACTION" in
  create)
    [ -n "$NAME" ] && [ -n "$RELAY" ] && [ -n "$LANDING" ] || { echo "缺少 --name / --relay / --landing" >&2; exit 2; }
    RELAY_IP=$(get_public_ip "$RELAY")
    LANDING_IP=$(get_public_ip "$LANDING")
    [ -n "$RELAY_IP" ] && [ -n "$LANDING_IP" ] || { echo "无法获取中转机或落地机公网 IP" >&2; exit 1; }

    [ -n "$LANDING_PORT" ] || LANDING_PORT="443"
    [ -n "$RELAY_PORT" ] || RELAY_PORT="10443"

    # 1. 校验落地机目标端口已在监听（零改动落地机）
    ssh "${SSH_OPTS[@]}" "$LANDING" "ss -Hlnt | grep -Eq ':${LANDING_PORT}[[:space:]]'" \
      || { echo "落地机 ${LANDING} 的端口 ${LANDING_PORT} 未在监听" >&2; exit 1; }

    # 2. 若中转机尚无正规 IP 证书，尝试自动用 gaotou-ai-vps 初始化 base + cert（只装基础加固与证书，不装 3x-ui）
    HAS_RELAY_CERT=$(ssh "${SSH_OPTS[@]}" "$RELAY" "[ -s /etc/letsencrypt/live/${RELAY_IP}/fullchain.pem ] && echo 1 || echo 0")
    if [ "$HAS_RELAY_CERT" != "1" ]; then
      if REMOTE_SH=$(find_gaotou_remote_sh); then
        bash "$REMOTE_SH" "$RELAY" upload >/dev/null 2>&1 || true
        bash "$REMOTE_SH" "$RELAY" init --ip "$RELAY_IP" --alias "$RELAY" --timezone Asia/Hong_Kong >/dev/null 2>&1 || true
        bash "$REMOTE_SH" "$RELAY" base >/dev/null 2>&1 || true
        bash "$REMOTE_SH" "$RELAY" cert >/dev/null 2>&1 || true
        HAS_RELAY_CERT=$(ssh "${SSH_OPTS[@]}" "$RELAY" "[ -s /etc/letsencrypt/live/${RELAY_IP}/fullchain.pem ] && echo 1 || echo 0")
      fi
    fi

    # 3. 在中转机配置持久化内核 nftables 无损转发（独立 table ip gaotou_chain）
    ssh "${SSH_OPTS[@]}" "$RELAY" "python3 - $(printf '%q ' "$NAME" "$RELAY_PORT" "$LANDING_IP" "$LANDING_PORT")" <<'PY'
import os, re, shutil, subprocess, sys

NAME, RELAY_PORT_S, LANDING_IP, LANDING_PORT_S = sys.argv[1:5]
RELAY_PORT = int(RELAY_PORT_S)
LANDING_PORT = int(LANDING_PORT_S)
TAG = f"chain:{NAME}"

def sh(cmd, check=True):
    res = subprocess.run(cmd, check=False, text=True, capture_output=True)
    if check and res.returncode != 0:
        sys.stderr.write(f"CMD FAILED ({res.returncode}): {' '.join(cmd)}\n{res.stderr}\n")
        sys.exit(res.returncode)
    return res

if not shutil.which("nft"):
    sh(["apt-get", "update", "-qq"])
    sh(["apt-get", "install", "-y", "-qq", "nftables"])

with open("/etc/sysctl.d/99-gaotou-forward.conf", "w", encoding="utf-8") as f:
    f.write("net.ipv4.ip_forward = 1\n")
sh(["sysctl", "-w", "net.ipv4.ip_forward=1"])

if sh(["nft", "list", "table", "ip", "gaotou_chain"], check=False).returncode != 0:
    sh(["nft", "add", "table", "ip", "gaotou_chain"])
    sh(["nft", "add", "chain", "ip", "gaotou_chain", "prerouting", "{ type nat hook prerouting priority dstnat; policy accept; }"])
    sh(["nft", "add", "chain", "ip", "gaotou_chain", "postrouting", "{ type nat hook postrouting priority srcnat; policy accept; }"])

for ch in ("prerouting", "postrouting"):
    out = sh(["nft", "-a", "list", "chain", "ip", "gaotou_chain", ch]).stdout
    for line in out.splitlines():
        if f'comment "{TAG}"' in line:
            m = re.search(r"# handle (\d+)", line)
            if m:
                sh(["nft", "delete", "rule", "ip", "gaotou_chain", ch, "handle", m.group(1)], check=False)

for proto in ("tcp", "udp"):
    sh(["nft", "add", "rule", "ip", "gaotou_chain", "prerouting",
        proto, "dport", str(RELAY_PORT), "dnat", "to", f"{LANDING_IP}:{LANDING_PORT}",
        "comment", f'"{TAG}"'])
    sh(["nft", "add", "rule", "ip", "gaotou_chain", "postrouting",
        "ip", "daddr", LANDING_IP, proto, "dport", str(LANDING_PORT), "masquerade",
        "comment", f'"{TAG}"'])

os.makedirs("/etc/nftables.d", exist_ok=True)
dump = sh(["nft", "list", "table", "ip", "gaotou_chain"]).stdout
with open("/etc/nftables.d/gaotou-chain.nft", "w", encoding="utf-8") as f:
    f.write("table ip gaotou_chain\nflush table ip gaotou_chain\n" + dump)

conf_path = "/etc/nftables.conf"
inc_line = 'include "/etc/nftables.d/gaotou-chain.nft"'
conf_txt = open(conf_path, encoding="utf-8").read() if os.path.exists(conf_path) else "#!/usr/sbin/nft -f\n"
if inc_line not in conf_txt:
    with open(conf_path, "a", encoding="utf-8") as f:
        f.write("\n" + inc_line + "\n")
sh(["systemctl", "enable", "nftables"], check=False)

ufw_st = sh(["ufw", "status"], check=False) if shutil.which("ufw") else None
if ufw_st and ufw_st.returncode == 0 and "Status: active" in ufw_st.stdout:
    sh(["ufw", "allow", f"{RELAY_PORT}/tcp", "comment", TAG], check=False)
    sh(["ufw", "allow", f"{RELAY_PORT}/udp", "comment", TAG], check=False)
    sh(["ufw", "allow", "2096/tcp", "comment", "gaotou-chain-sub"], check=False)
    ufw_def = "/etc/default/ufw"
    if os.path.exists(ufw_def):
        txt = open(ufw_def, encoding="utf-8").read()
        if 'DEFAULT_FORWARD_POLICY="DROP"' in txt:
            open(ufw_def, "w", encoding="utf-8").write(txt.replace('DEFAULT_FORWARD_POLICY="DROP"', 'DEFAULT_FORWARD_POLICY="ACCEPT"'))
            sh(["ufw", "reload"], check=False)
PY

    # 4. 在本地 0700 临时目录组装完整防泄露 Clash YAML 与 Shadowrocket 订阅，不经 stdout 回显
    umask 077
    TMP_DIR=$(mktemp -d)
    trap 'rm -rf "$TMP_DIR"' EXIT
    DESKTOP=$(resolve_desktop_dir)
    OUT_FILE="$DESKTOP/链式代理-${NAME}.md"
    OUT_YAML="$DESKTOP/链式代理-${NAME}.yaml"

    ssh "${SSH_OPTS[@]}" "$LANDING" "python3 - $(printf '%q ' "$NAME" "$RELAY" "$LANDING" "$RELAY_IP" "$RELAY_PORT" "$LANDING_IP" "$LANDING_PORT")" <<'PY' > "$TMP_DIR/bundle.json"
import base64, copy, json, pathlib, sqlite3, sys, urllib.parse, urllib.request

NAME, RELAY, LANDING, RELAY_IP, RELAY_PORT_S, LANDING_IP, LANDING_PORT_S = sys.argv[1:8]
RELAY_PORT = int(RELAY_PORT_S)
LANDING_PORT = int(LANDING_PORT_S)
relay_node_name = f"Chain-{NAME}-{RELAY}"

base_yaml = ""
orig_reality_name = ""
creds_path = pathlib.Path("/etc/gaotou-ai-vps/credentials.json")
if creds_path.exists():
    try:
        c = json.loads(creds_path.read_text(encoding="utf-8"))
        orig_reality_name = c.get("reality_name", "")
        url = "http://127.0.0.1:2097" + c["clash_path"] + c["sub_id_clash"]
        req = urllib.request.Request(url, headers={"User-Agent": "clash.meta"})
        with urllib.request.urlopen(req, timeout=10) as r:
            base_yaml = r.read().decode("utf-8")
    except Exception:
        base_yaml = ""

conn = sqlite3.connect("/etc/x-ui/x-ui.db")
row = conn.execute(
    "SELECT remark, settings, stream_settings FROM inbounds WHERE port = ? AND protocol = 'vless' LIMIT 1",
    (LANDING_PORT,),
).fetchone()
conn.close()

proxy_dict = None
vless_clash = ""
vless_mobile = ""
if row:
    db_remark, s_raw, st_raw = row
    if not orig_reality_name:
        orig_reality_name = db_remark or ""
    settings = json.loads(s_raw or "{}")
    stream = json.loads(st_raw or "{}")
    clients = settings.get("clients") or []
    rs = stream.get("realitySettings") or {}
    rs_inner = rs.get("settings") or {}
    pbk = rs_inner.get("publicKey") or ""
    sid = (rs.get("shortIds") or [""])[0]
    fp = rs_inner.get("fingerprint") or "chrome"
    if clients and pbk:
        c_clash = next((x for x in clients if x.get("flow")), clients[0])
        c_mobile = next((x for x in clients if not x.get("flow")), clients[0])
        proxy_dict = {
            "name": relay_node_name,
            "type": "vless",
            "server": RELAY_IP,
            "port": RELAY_PORT,
            "uuid": c_clash["id"],
            "network": "tcp",
            "tls": True,
            "udp": True,
            "flow": c_clash.get("flow") or "xtls-rprx-vision",
            "servername": LANDING_IP,
            "client-fingerprint": fp,
            "reality-opts": {
                "public-key": pbk,
                "short-id": sid,
            },
        }
        def mk_uri(cl, label):
            q = {"type": "tcp", "encryption": "none", "security": "reality", "pbk": pbk, "fp": fp, "sni": LANDING_IP, "sid": sid}
            if cl.get("flow"):
                q["flow"] = cl["flow"]
            return f"vless://{cl['id']}@{RELAY_IP}:{RELAY_PORT}?{urllib.parse.urlencode(q)}#{urllib.parse.quote(label)}"
        vless_clash = mk_uri(c_clash, relay_node_name)
        vless_mobile = mk_uri(c_mobile, f"{relay_node_name}-iOS")

out_yaml = ""
try:
    import yaml
except ImportError:
    yaml = None

if base_yaml and yaml is not None:
    doc = yaml.safe_load(base_yaml)
    proxies = doc.get("proxies") or []
    # Clone the original Reality proxy entry so all modern fields (e.g. ML-KEM768) are preserved
    orig_entry = next(
        (p for p in proxies if isinstance(p, dict) and (p.get("name") == orig_reality_name or int(p.get("port", 0)) == LANDING_PORT)),
        None,
    )
    if orig_entry:
        relayed = copy.deepcopy(orig_entry)
        relayed["name"] = relay_node_name
        relayed["server"] = RELAY_IP
        relayed["port"] = RELAY_PORT
        orig_name_actual = orig_entry.get("name") or orig_reality_name
    elif proxy_dict:
        relayed = proxy_dict
        orig_name_actual = orig_reality_name
    else:
        relayed = None
        orig_name_actual = orig_reality_name

    if relayed:
        proxies = [p for p in proxies if not (isinstance(p, dict) and p.get("name") == relay_node_name)]
        proxies.insert(0, relayed)
        doc["proxies"] = proxies
        for g in doc.get("proxy-groups") or []:
            if isinstance(g, dict) and isinstance(g.get("proxies"), list):
                gp = [x for x in g["proxies"] if x != relay_node_name]
                if orig_name_actual and orig_name_actual in gp:
                    gp.insert(0, relay_node_name)
                    g["proxies"] = gp
    out_yaml = yaml.safe_dump(doc, allow_unicode=True, sort_keys=False)
    # Self-check: ensure output YAML parses cleanly
    yaml.safe_load(out_yaml)
elif proxy_dict and yaml is not None:
    doc = {
        "mixed-port": 7890,
        "allow-lan": False,
        "mode": "rule",
        "log-level": "info",
        "proxies": [proxy_dict],
        "proxy-groups": [{"name": "PROXY", "type": "select", "proxies": [relay_node_name, "DIRECT"]}],
        "rules": ["GEOIP,CN,DIRECT", "MATCH,PROXY"],
    }
    out_yaml = yaml.safe_dump(doc, allow_unicode=True, sort_keys=False)
    yaml.safe_load(out_yaml)

sub_b64 = base64.b64encode((vless_mobile + "\n").encode("utf-8")).decode("ascii") if vless_mobile else ""
print(json.dumps({"yaml": out_yaml, "sub_b64": sub_b64, "vless_clash": vless_clash, "vless_mobile": vless_mobile}))
PY

    node -e '
      const fs = require("node:fs");
      const b = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      fs.writeFileSync(process.argv[2], b.yaml || "", { mode: 0o600 });
      fs.writeFileSync(process.argv[3], b.sub_b64 || "", { mode: 0o600 });
    ' "$TMP_DIR/bundle.json" "$OUT_YAML" "$TMP_DIR/sub_b64"
    chmod 600 "$OUT_YAML"

    # 5. 若中转机具备正规 IP 证书，在中转机 2096 端口托管正规 HTTPS 链式订阅（国内直连中转机秒拉）
    SUB_URLS_FILE="$TMP_DIR/sub_urls.json"
    printf '{}' > "$SUB_URLS_FILE"
    if [ "$HAS_RELAY_CERT" = "1" ]; then
      ssh "${SSH_OPTS[@]}" "$RELAY" "umask 077; cat > /root/.gaotou_chain_bundle.json" < "$TMP_DIR/bundle.json"
      ssh "${SSH_OPTS[@]}" "$RELAY" "python3 - $(printf '%q ' "$NAME" "$RELAY_IP")" > "$SUB_URLS_FILE" <<'PY'
import json, os, pathlib, secrets, shutil, subprocess, sys

NAME, RELAY_IP = sys.argv[1:3]
bundle_file = pathlib.Path("/root/.gaotou_chain_bundle.json")
bundle = json.loads(bundle_file.read_text(encoding="utf-8")) if bundle_file.exists() else {}
bundle_file.unlink(missing_ok=True)

cert_dir = pathlib.Path(f"/etc/letsencrypt/live/{RELAY_IP}")
fullchain = cert_dir / "fullchain.pem"
privkey = cert_dir / "privkey.pem"
if not (fullchain.exists() and privkey.exists()):
    print("{}")
    sys.exit(0)

state_dir = pathlib.Path("/etc/gaotou-chain")
state_dir.mkdir(parents=True, exist_ok=True)
os.chmod(state_dir, 0o700)
tok_file = state_dir / "tokens.json"
tokens = json.loads(tok_file.read_text(encoding="utf-8")) if tok_file.exists() else {}
token = tokens.get(NAME) or secrets.token_urlsafe(24).replace("-", "").replace("_", "")[:32]
tokens[NAME] = token
tok_file.write_text(json.dumps(tokens, indent=2), encoding="utf-8")
os.chmod(tok_file, 0o600)

web_dir = pathlib.Path("/var/www/gaotou-chain") / token
web_dir.mkdir(parents=True, exist_ok=True)
(web_dir / "clash.yaml").write_text(bundle.get("yaml", ""), encoding="utf-8")
(web_dir / "sub").write_text(bundle.get("sub_b64", ""), encoding="utf-8")
os.chmod(web_dir, 0o755)
os.chmod(web_dir / "clash.yaml", 0o644)
os.chmod(web_dir / "sub", 0o644)

nginx_conf = f"""server {{
    listen 2096 ssl http2 default_server;
    server_name {RELAY_IP};
    access_log off;

    ssl_certificate {fullchain};
    ssl_certificate_key {privkey};
    ssl_protocols TLSv1.2 TLSv1.3;

    location ^~ /sub/ {{
        alias /var/www/gaotou-chain/;
        default_type text/plain;
        add_header Cache-Control "no-store";
        location ~ \\.yaml$ {{
            types {{ }}
            default_type "text/yaml; charset=utf-8";
            add_header profile-update-interval "12";
            add_header Cache-Control "no-store";
        }}
    }}

    location / {{
        return 404;
    }}
}}
"""
avail = pathlib.Path("/etc/nginx/sites-available/gaotou-chain-sub")
enabled = pathlib.Path("/etc/nginx/sites-enabled/gaotou-chain-sub")
avail.write_text(nginx_conf, encoding="utf-8")
if not enabled.exists():
    enabled.symlink_to(avail)

subprocess.run(["nginx", "-t"], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
subprocess.run(["systemctl", "reload", "nginx"], check=True)

print(json.dumps({
    "clash_url": f"https://{RELAY_IP}:2096/sub/{token}/clash.yaml",
    "mobile_url": f"https://{RELAY_IP}:2096/sub/{token}/sub",
}))
PY
    fi

    # 6. 生成桌面说明文件（含 HTTPS 订阅地址 + 本地 YAML 备用 + 小火箭单节点链接）
    node -e '
      const fs = require("node:fs");
      const [bundlePath, urlsPath, outMd, name, relay, landing, relayIp, relayPort, landingIp, landingPort] = process.argv.slice(1);
      const b = JSON.parse(fs.readFileSync(bundlePath, "utf8"));
      const u = JSON.parse(fs.readFileSync(urlsPath, "utf8") || "{}");
      const lines = [
        `# 链式代理订阅与使用说明：${name}`,
        "",
        "> 仅保存在你自己的电脑上（权限 600），请勿发群、截图或外传。",
        "",
        `- **流量路径**：\`本机 → ${relay} (${relayIp}:${relayPort}) → ${landing} (${landingIp}:${landingPort}) → 外网\``,
        "- **加密方式**：全程 VLESS + Reality 端到端加密（国内直连香港中转拉取订阅与上网，出口为美国双 ISP 原生 IP）",
        "",
      ];
      if (u.clash_url) {
        lines.push(
          "## 1. 一键远程 HTTPS 订阅地址（挂在中转机，国内直连秒开）",
          "",
          "| 适用客户端 | 正规 HTTPS 订阅地址（直接粘贴导入） |",
          "| --- | --- |",
          `| **电脑 Clash Verge Rev / Mihomo** | \`${u.clash_url}\` |`,
          `| **iPhone Shadowrocket（小火箭）** | \`${u.mobile_url}\` |`,
          "",
          "> 导入 Clash Verge Rev 后切到 **「规则（Rule）」模式** 并开启 **「虚拟网卡模式（TUN）」**，在代理页确认默认选中 `Chain-" + name + "-" + relay + "`。",
          ""
        );
      }
      lines.push(
        "## 2. 备用导入方式（本地文件 & 单节点）",
        "",
        `- **本地完整 Clash 配置**：桌面同名的 \`链式代理-${name}.yaml\`（可直接拖进 Clash Verge Rev 窗口）`
      );
      if (b.vless_mobile) {
        lines.push(`- **iPhone Shadowrocket 单节点**：\`${b.vless_mobile}\``);
      }
      if (b.vless_clash) {
        lines.push(`- **v2rayN 单节点**：\`${b.vless_clash}\``);
      }
      fs.writeFileSync(outMd, lines.join("\n") + "\n", { mode: 0o600 });
    ' "$TMP_DIR/bundle.json" "$SUB_URLS_FILE" "$OUT_FILE" "$NAME" "$RELAY" "$LANDING" "$RELAY_IP" "$RELAY_PORT" "$LANDING_IP" "$LANDING_PORT"
    chmod 600 "$OUT_FILE"

    HAS_HTTPS_SUB=$(node -e 'const u=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")||"{}"); console.log(Boolean(u.clash_url))' "$SUB_URLS_FILE")
    printf '{"ok":true,"name":"%s","relayIp":"%s","landingIp":"%s","relayPort":%s,"landingPort":%s,"whitelistEnabled":false,"httpsSubHosted":%s,"savedPath":"%s"}\n' \
      "$NAME" "$RELAY_IP" "$LANDING_IP" "$RELAY_PORT" "$LANDING_PORT" "$HAS_HTTPS_SUB" "$OUT_FILE"
    ;;

  delete)
    [ -n "$NAME" ] && [ -n "$RELAY" ] || { echo "缺少 --name / --relay" >&2; exit 2; }
    ssh "${SSH_OPTS[@]}" "$RELAY" "python3 - $(printf '%q ' "$NAME" "$RELAY_PORT")" <<'PY'
import json, os, pathlib, re, shutil, subprocess, sys
NAME, RELAY_PORT = sys.argv[1:3]
TAG = f"chain:{NAME}"
def sh(cmd):
    return subprocess.run(cmd, check=False, text=True, capture_output=True)
if sh(["nft", "list", "table", "ip", "gaotou_chain"]).returncode == 0:
    for ch in ("prerouting", "postrouting"):
        out = sh(["nft", "-a", "list", "chain", "ip", "gaotou_chain", ch]).stdout
        for line in out.splitlines():
            if f'comment "{TAG}"' in line:
                m = re.search(r"# handle (\d+)", line)
                if m:
                    sh(["nft", "delete", "rule", "ip", "gaotou_chain", ch, "handle", m.group(1)])
    dump = sh(["nft", "list", "table", "ip", "gaotou_chain"]).stdout
    os.makedirs("/etc/nftables.d", exist_ok=True)
    with open("/etc/nftables.d/gaotou-chain.nft", "w", encoding="utf-8") as f:
        f.write("table ip gaotou_chain\nflush table ip gaotou_chain\n" + dump)
if RELAY_PORT and shutil.which("ufw"):
    remaining_chain = sh(["nft", "list", "table", "ip", "gaotou_chain"]).stdout
    if f"dport {RELAY_PORT} " not in remaining_chain:
        sh(["ufw", "delete", "allow", f"{RELAY_PORT}/tcp"])
        sh(["ufw", "delete", "allow", f"{RELAY_PORT}/udp"])

# Clean up hosted subscription directory for this chain
tok_file = pathlib.Path("/etc/gaotou-chain/tokens.json")
if tok_file.exists():
    tokens = json.loads(tok_file.read_text(encoding="utf-8"))
    tok = tokens.pop(NAME, None)
    if tok:
        shutil.rmtree(pathlib.Path("/var/www/gaotou-chain") / tok, ignore_errors=True)
        tok_file.write_text(json.dumps(tokens, indent=2), encoding="utf-8")
PY
    printf '{"ok":true,"deleted":true,"name":"%s"}\n' "$NAME"
    ;;

  test)
    [ -n "$RELAY" ] && [ -n "$LANDING" ] && [ -n "$LANDING_PORT" ] || { echo "缺少 --relay / --landing / --landing-port" >&2; exit 2; }
    [ -n "$RELAY_PORT" ] || RELAY_PORT="10443"
    RELAY_IP=$(get_public_ip "$RELAY")
    LANDING_IP=$(get_public_ip "$LANDING")

    HOP1=$(node -e '
      const net = require("node:net");
      const t0 = Date.now();
      const s = net.createConnection({ host: process.argv[1], port: Number(process.argv[2]), timeout: 6000 }, () => {
        const ms = Date.now() - t0; s.destroy(); console.log(JSON.stringify({ ok: true, ms }));
      });
      s.on("timeout", () => { s.destroy(); console.log(JSON.stringify({ ok: false, ms: Date.now() - t0 })); });
      s.on("error", () => { s.destroy(); console.log(JSON.stringify({ ok: false, ms: Date.now() - t0 })); });
    ' "$RELAY_IP" "$RELAY_PORT")
    HOP1_OK=$(node -e "console.log(JSON.parse(process.argv[1]).ok)" "$HOP1")
    HOP1_MS=$(node -e "console.log(JSON.parse(process.argv[1]).ms)" "$HOP1")

    HOP2=$(ssh "${SSH_OPTS[@]}" "$RELAY" "python3 - $(printf '%q ' "$LANDING_IP" "$LANDING_PORT")" <<'PY'
import json, socket, sys, time
ip, port = sys.argv[1], int(sys.argv[2])
t0 = time.monotonic()
ok = False
try:
    with socket.create_connection((ip, port), timeout=8):
        ok = True
except Exception:
    ok = False
print(json.dumps({"ok": ok, "ms": int((time.monotonic() - t0) * 1000)}))
PY
)
    HOP2_OK=$(node -e "console.log(JSON.parse(process.argv[1]).ok)" "$HOP2")
    HOP2_MS=$(node -e "console.log(JSON.parse(process.argv[1]).ms)" "$HOP2")

    BOTH_OK=false
    if [ "$HOP1_OK" = "true" ] && [ "$HOP2_OK" = "true" ]; then BOTH_OK=true; fi
    printf '{"ok":%s,"hop1Ok":%s,"hop2Ok":%s,"relayIp":"%s","landingIp":"%s","localToRelayMs":%s,"relayToLandingMs":%s,"exitIp":"%s"}\n' \
      "$BOTH_OK" "$HOP1_OK" "$HOP2_OK" "$RELAY_IP" "$LANDING_IP" "$HOP1_MS" "$HOP2_MS" "$LANDING_IP"
    ;;

  merge)
    [ -n "$RELAY" ] && [ -n "$NAMES" ] || { echo "缺少 --relay / --names" >&2; exit 2; }
    RELAY_IP=$(get_public_ip "$RELAY")
    DESKTOP=$(resolve_desktop_dir)
    umask 077
    TMP_DIR=$(mktemp -d)
    trap 'rm -rf "$TMP_DIR"' EXIT

    IFS=',' read -r -a NAME_ARR <<< "$NAMES"
    UPLOADED=()
    idx=0
    for cname in "${NAME_ARR[@]}"; do
      yf="$DESKTOP/链式代理-${cname}.yaml"
      if [ -s "$yf" ]; then
        idx=$((idx + 1))
        rpath="/root/.gt_merge_${idx}.yaml"
        ssh "${SSH_OPTS[@]}" "$RELAY" "umask 077; cat > ${rpath}" < "$yf"
        UPLOADED+=("$rpath")
      fi
    done
    [ "${#UPLOADED[@]}" -ge 2 ] || { echo "有效单链 YAML 不足 2 份，跳过合并" >&2; exit 0; }

    ssh "${SSH_OPTS[@]}" "$RELAY" "python3 - $(printf '%q ' "$RELAY" "$RELAY_IP" "$NAMES" "$ONLY" "$HEALTH_URL" "${UPLOADED[@]}")" > "$TMP_DIR/merge_result.json" <<'PY'
import base64, json, os, pathlib, secrets, sqlite3, sys, urllib.parse, yaml

RELAY, RELAY_IP, NAMES_CSV, ONLY_CSV, HEALTH_URL = sys.argv[1:6]
CHAIN_NAMES = [x for x in NAMES_CSV.split(",") if x]
files = [pathlib.Path(p) for p in sys.argv[6:]]
docs = []
for f in files:
    if f.exists():
        docs.append(yaml.safe_load(f.read_text(encoding="utf-8")))
        f.unlink(missing_ok=True)
if len(docs) < 2:
    sys.exit("NEED_AT_LEAST_2_DOCS")

base = docs[0]
by_name = {}
relay_names = []
direct_names = []
for d in docs:
    for item in (d.get("proxies") or []):
        if isinstance(item, dict) and item.get("name") and item["name"] not in by_name:
            name = item["name"]
            by_name[name] = item
            if name.startswith("Chain-"):
                relay_names.append(name)
            else:
                direct_names.append(name)

final_names = relay_names + direct_names
base["proxies"] = [by_name[n] for n in final_names]

# Safe same-IP sticky fallback order: first doc's relay + directs, then subsequent docs' relays + directs
fallback_order = []
for d in docs:
    for item in (d.get("proxies") or []):
        if isinstance(item, dict) and item.get("name") and item["name"] not in fallback_order:
            fallback_order.append(item["name"])

def relay_direct_proxies():
    """中转机本机 3x-ui 的 Reality 443 入站 → 中转地直出节点。"""
    db_path = pathlib.Path("/etc/x-ui/x-ui.db")
    if not db_path.exists():
        return []
    try:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
        row = conn.execute(
            "SELECT settings, stream_settings FROM inbounds WHERE port = 443 AND protocol = 'vless' AND enable = 1 LIMIT 1"
        ).fetchone()
        conn.close()
    except sqlite3.Error:
        return []
    if not row:
        return []
    settings = json.loads(row[0] or "{}")
    stream = json.loads(row[1] or "{}")
    rs = stream.get("realitySettings") or {}
    inner = rs.get("settings") or {}
    pbk = inner.get("publicKey") or ""
    clients = [c for c in (settings.get("clients") or []) if c.get("enable", True) and c.get("id")]
    if stream.get("security") != "reality" or not pbk or not clients:
        return []
    client = next((c for c in clients if c.get("flow")), clients[0])
    return [{
        "name": f"HK-{RELAY}-Reality",
        "type": "vless",
        "server": RELAY_IP,
        "port": 443,
        "uuid": client["id"],
        "network": "tcp",
        "tls": True,
        "udp": True,
        "flow": client.get("flow") or "xtls-rprx-vision",
        "servername": inner.get("serverName") or RELAY_IP,
        "client-fingerprint": inner.get("fingerprint") or "chrome",
        "reality-opts": {"public-key": pbk, "short-id": (rs.get("shortIds") or [""])[0]},
    }]


def mobile_uri(p):
    if p.get("type") != "vless" or not p.get("uuid") or not p.get("server"):
        return ""
    q = {"type": p.get("network") or "tcp", "encryption": "none", "fp": p.get("client-fingerprint") or "chrome"}
    if p.get("reality-opts"):
        q.update({
            "security": "reality",
            "pbk": p["reality-opts"].get("public-key", ""),
            "sid": p["reality-opts"].get("short-id", ""),
            "sni": p.get("servername") or p["server"],
        })
    elif p.get("tls"):
        q.update({"security": "tls", "sni": p.get("servername") or p["server"]})
    else:
        q["security"] = "none"
    return f"vless://{p['uuid']}@{p['server']}:{p['port']}?{urllib.parse.urlencode(q)}#{urllib.parse.quote(str(p['name']))}"


# 中转地直出只能进 PROXY-代理 手选：香港 IP 会被 Claude / OpenAI 锁区，
# 放进 AI 组或自动切换组会在美国机抖动时把 AI 流量切去香港。
hk_proxies = relay_direct_proxies()
hk_names = [p["name"] for p in hk_proxies]
base["proxies"] = base["proxies"] + hk_proxies

# --only：只保留指定节点（用于把合集收敛成"纯直出"订阅）
if ONLY_CSV:
    keep = {x for x in ONLY_CSV.split(",") if x}
    base["proxies"] = [p for p in base["proxies"] if p.get("name") in keep]
    final_names = [n for n in final_names if n in keep]
    hk_names = [n for n in hk_names if n in keep]
    fallback_order = [n for n in fallback_order if n in keep]
    if not base["proxies"]:
        sys.exit("ONLY_FILTER_EMPTY")

strict_ai_groups = {"AI-人工智能", "GOOGLE-谷歌", "OPS-外贸独立站"}
auto_fallback_name = "AUTO-兜底切换"
new_groups = []
has_fallback_group = bool(hk_names)
base_auto_url = HEALTH_URL or "https://cp.cloudflare.com/generate_204"

for g in base.get("proxy-groups") or []:
    if not isinstance(g, dict):
        continue
    gtype = g.get("type")
    gname = str(g.get("name") or "")
    if gname == auto_fallback_name:
        continue
    if gtype == "fallback" or "AUTO" in gname.upper():
        g["type"] = "fallback"
        g["proxies"] = list(fallback_order)
        g["interval"] = 30
        if HEALTH_URL:
            g["url"] = HEALTH_URL
        new_groups.append(g)
        if has_fallback_group and gname == "AUTO-自动切换":
            fb_proxies = []
            for x in list(fallback_order) + list(hk_names):
                if x not in fb_proxies:
                    fb_proxies.append(x)
            new_groups.append({
                "name": auto_fallback_name,
                "type": "fallback",
                "proxies": fb_proxies,
                "url": g.get("url") or base_auto_url,
                "interval": 30,
                "lazy": True,
            })
    elif gtype == "select":
        existing = list(g.get("proxies") or [])
        auto_names = [x for x in existing if "AUTO" in str(x).upper() and x != auto_fallback_name]
        has_direct = "DIRECT" in existing
        if has_fallback_group and gname not in strict_ai_groups:
            lead = [auto_fallback_name] + auto_names
        else:
            lead = auto_names
        next_list = lead + final_names + (hk_names if gname == "PROXY-代理" else [])
        if has_direct:
            next_list.append("DIRECT")
        seen = set()
        g["proxies"] = [x for x in next_list if not (x in seen or seen.add(x))]
        if HEALTH_URL:
            g["url"] = HEALTH_URL
        new_groups.append(g)
    else:
        if HEALTH_URL:
            g["url"] = HEALTH_URL
        new_groups.append(g)

base["proxy-groups"] = new_groups

# 补齐 Antigravity 漏网域名，避免落进 GOOGLE-谷歌
rules_list = list(base.get("rules") or [])
for extra_rule in ("DOMAIN-KEYWORD,jetski,AI-人工智能", "DOMAIN-KEYWORD,cloudcode,AI-人工智能"):
    if extra_rule not in rules_list:
        idx = next((i + 1 for i, r in enumerate(rules_list) if "antigravity" in str(r).lower()), 0)
        rules_list.insert(idx, extra_rule)
base["rules"] = rules_list

merged_yaml = yaml.safe_dump(base, allow_unicode=True, sort_keys=False)
yaml.safe_load(merged_yaml)

uris = [u for u in (mobile_uri(p) for p in base["proxies"]) if u]
sub_b64 = base64.b64encode(("\n".join(uris) + "\n").encode("utf-8")).decode("ascii") if uris else ""

state_dir = pathlib.Path("/etc/gaotou-chain")
state_dir.mkdir(parents=True, exist_ok=True)
tok_file = state_dir / "tokens.json"
tokens = json.loads(tok_file.read_text(encoding="utf-8")) if tok_file.exists() else {}
key = f"multi-{RELAY}"
tokens[key] = tokens.get(key) or secrets.token_urlsafe(24).replace("-", "").replace("_", "")[:32]
# 旧合集 key（非单链）同步刷新，用户现有 Clash 链接无需更换
targets = [(key, tokens[key])]
for k, v in tokens.items():
    if k != key and k not in CHAIN_NAMES and (pathlib.Path("/var/www/gaotou-chain") / v).is_dir():
        targets.append((k, v))
tok_file.write_text(json.dumps(tokens, indent=2), encoding="utf-8")
os.chmod(tok_file, 0o600)

clash_url = ""
mobile_url = ""
cert_file = pathlib.Path(f"/etc/letsencrypt/live/{RELAY_IP}/fullchain.pem")
if cert_file.exists():
    for _, tok in targets:
        web_dir = pathlib.Path("/var/www/gaotou-chain") / tok
        web_dir.mkdir(parents=True, exist_ok=True)
        (web_dir / "clash.yaml").write_text(merged_yaml, encoding="utf-8")
        os.chmod(web_dir, 0o755)
        os.chmod(web_dir / "clash.yaml", 0o644)
        if sub_b64:
            (web_dir / "sub").write_text(sub_b64, encoding="utf-8")
            os.chmod(web_dir / "sub", 0o644)
    clash_url = f"https://{RELAY_IP}:2096/sub/{tokens[key]}/clash.yaml"
    mobile_url = f"https://{RELAY_IP}:2096/sub/{tokens[key]}/sub"

print(json.dumps({
    "clash_url": clash_url,
    "mobile_url": mobile_url,
    "proxy_names": final_names + hk_names,
    "hk_names": hk_names,
    "fallback_order": fallback_order,
    "yaml": merged_yaml,
}))
PY

    OUT_YAML="$DESKTOP/链式代理-${RELAY}-多出口合集.yaml"
    OUT_MD="$DESKTOP/链式代理-${RELAY}-多出口合集.md"
    node -e '
      const fs = require("node:fs");
      const [resPath, outYaml, outMd, relay] = process.argv.slice(1);
      const r = JSON.parse(fs.readFileSync(resPath, "utf8"));
      fs.writeFileSync(outYaml, r.yaml || "", { mode: 0o600 });
      const lines = [
        `# 链式代理多出口合集订阅（入口：${relay}）`,
        "",
        "> 仅保存在你自己的电脑上（权限 600），请勿发群、截图或外传。",
        "",
      ];
      if (r.clash_url) {
        lines.push(
          "## 一键导入（挂在中转机，国内直连秒开）",
          "",
          "| 适用客户端 | 正规 HTTPS 订阅地址（直接粘贴导入） |",
          "| --- | --- |",
          `| **电脑 Clash Verge Rev / Mihomo** | \`${r.clash_url}\` |`,
          `| **iPhone Shadowrocket（小火箭）** | \`${r.mobile_url}\` |`,
          ""
        );
      }
      lines.push(
        `## 内置 ${r.proxy_names.length} 个节点（可在 PROXY-代理 中自由手选）`,
        "",
        ...r.proxy_names.map((n, i) => `${i + 1}. \`${n}\``),
        ""
      );
      if (r.hk_names && r.hk_names.length > 0) {
        lines.push(
          "## 中转地直出节点（仅在 PROXY-代理 里手动选）",
          "",
          `${r.hk_names.map((n) => `\`${n}\``).join("、")} 的出口就是中转机本机 IP。`,
          "",
          "> 香港 IP 会被 Claude / OpenAI 锁区，所以该节点**不会**出现在 `AI-人工智能` 和 `AUTO-自动切换` 里，AI 流量不会误走香港。",
          ""
        );
      }
      lines.push(
        "## 安全故障切换顺序（AUTO-自动切换 · Fallback 模式，不乱跳 IP）",
        "",
        `\`${r.fallback_order.join(" → ")}\``,
        "",
        "## 备用本地文件",
        "",
        `- 桌面同名文件：\`链式代理-${relay}-多出口合集.yaml\`（可直接拖进 Clash 窗口）。`,
        ""
      );
      fs.writeFileSync(outMd, lines.join("\n"), { mode: 0o600 });
      console.log(JSON.stringify({ ok: true, count: r.proxy_names.length, httpsHosted: Boolean(r.clash_url), savedPath: outMd }));
    ' "$TMP_DIR/merge_result.json" "$OUT_YAML" "$OUT_MD" "$RELAY"
    chmod 600 "$OUT_YAML" "$OUT_MD"
    ;;

  *)
    echo "未知动作: $ACTION" >&2
    exit 2
    ;;
esac
