import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HealthSnapshot, HealthStatus, HubStore } from "../store/state.js";
import { isValidAlias } from "../store/ssh-config.js";
import { runBashFile, runSshScript } from "./ssh-exec.js";
import { fetchXuiLiveSnapshot } from "./xui-api.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function resolveGaotouRemoteScript(): string {
  const candidates = [
    process.env.GAOTOU_AI_VPS_DIR
      ? path.join(process.env.GAOTOU_AI_VPS_DIR, "scripts", "local", "remote.sh")
      : undefined,
    process.env.GAOTOU_AI_VPS_DIR
      ? path.join(process.env.GAOTOU_AI_VPS_DIR, "skills", "gaotou-ai-vps", "scripts", "local", "remote.sh")
      : undefined,
    path.resolve(__dirname, "../../../gaotou-ai-vps/skills/gaotou-ai-vps/scripts/local/remote.sh"),
  ].filter((p): p is string => Boolean(p));

  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    throw new Error(
      "未找到 gaotou-ai-vps 的 remote.sh，请设置环境变量 GAOTOU_AI_VPS_DIR 指向 gaotou-ai-vps 仓库路径"
    );
  }
  return found;
}

export function parseVerifyOutput(stdout: string): {
  passCount: number;
  failCount: number;
  totalCount: number;
  issues: string[];
} {
  let passCount = 0;
  let failCount = 0;
  const issues: string[] = [];

  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("PASS ")) {
      passCount += 1;
    } else if (line.startsWith("FAIL ")) {
      failCount += 1;
      issues.push(line.replace(/^FAIL\s+/, ""));
    }
  }
  return {
    passCount,
    failCount,
    totalCount: passCount + failCount,
    issues,
  };
}

export async function checkServerHealth(
  store: HubStore,
  alias: string,
  deep = false
): Promise<HealthSnapshot> {
  if (!isValidAlias(alias)) {
    throw new Error(`非法 SSH 别名: ${alias}`);
  }

  // Lightweight probe via SSH: exit IP, cert days left, traffic counter (if gaotou-vps-sub exists)
  const probeScript = `
set -u
EXIT_IP=$(curl -4 -sS --max-time 6 https://api.ipify.org 2>/dev/null || echo "")
CERT_DAYS=""
CERT_FILE=$(ls /etc/letsencrypt/live/*/fullchain.pem 2>/dev/null | head -n 1 || true)
if [ -n "$CERT_FILE" ] && command -v openssl >/dev/null 2>&1; then
  END_DATE=$(openssl x509 -enddate -noout -in "$CERT_FILE" 2>/dev/null | cut -d= -f2 || true)
  if [ -n "$END_DATE" ]; then
    END_TS=$(date -d "$END_DATE" +%s 2>/dev/null || echo 0)
    NOW_TS=$(date +%s)
    if [ "$END_TS" -gt 0 ]; then
      CERT_DAYS=$(( (END_TS - NOW_TS) / 86400 ))
    fi
  fi
fi
USED_GB=""
if [ -f /var/lib/gaotou-vps/traffic.json ]; then
  USED_GB=$(python3 -c 'import json; d=json.load(open("/var/lib/gaotou-vps/traffic.json")); print(round(d.get("used_bytes",0)/1073741824, 2))' 2>/dev/null || true)
fi
XUI_INSTALLED=$([ -x /usr/local/x-ui/x-ui ] && echo "1" || echo "0")
XUI_ACTIVE=$(systemctl is-active x-ui 2>/dev/null || echo "inactive")
IP_FWD=$(sysctl -n net.ipv4.ip_forward 2>/dev/null || echo "0")
NFT_RULES=$(nft list table ip gaotou_chain 2>/dev/null | grep -c 'dnat to' || echo "0")
probe_ai() {
  code=$(curl -4 -sS -o /dev/null -w '%{http_code}' --max-time 6 "$1" 2>/dev/null || true)
  [ -n "$code" ] || code="000"
  if [ "$code" != "000" ] && [ "$code" != "403" ] && [ "$code" != "451" ]; then echo "1"; else echo "0"; fi
}
AI_CLAUDE=$(probe_ai "https://api.anthropic.com/")
AI_OPENAI=$(probe_ai "https://api.openai.com/v1/models")
AI_GEMINI=$(probe_ai "https://generativelanguage.googleapis.com/")
echo "EXIT_IP=$EXIT_IP"
echo "CERT_DAYS=$CERT_DAYS"
echo "USED_GB=$USED_GB"
echo "XUI_INSTALLED=$XUI_INSTALLED"
echo "XUI_ACTIVE=$XUI_ACTIVE"
echo "IP_FWD=$IP_FWD"
echo "NFT_RULES=$NFT_RULES"
echo "AI_CLAUDE=$AI_CLAUDE"
echo "AI_OPENAI=$AI_OPENAI"
echo "AI_GEMINI=$AI_GEMINI"
`;

  const probe = await runSshScript(alias, probeScript, 25_000);
  if (probe.code !== 0) {
    const failed: HealthSnapshot = {
      status: "error",
      checkedAt: new Date().toISOString(),
      summary: `SSH 连接失败（exit ${probe.code}）`,
      issues: [probe.stderr.trim() || "无法通过免密 SSH 连接服务器"],
    };
    store.updateHealth(alias, failed);
    return failed;
  }

  const kv: Record<string, string> = {};
  for (const line of probe.stdout.split(/\r?\n/)) {
    const idx = line.indexOf("=");
    if (idx > 0) kv[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }

  const exitIp = kv.EXIT_IP || undefined;
  const certDaysLeft = kv.CERT_DAYS ? Number.parseInt(kv.CERT_DAYS, 10) : undefined;
  const usedGb = kv.USED_GB ? Number.parseFloat(kv.USED_GB) : undefined;
  const aiAccess =
    kv.AI_CLAUDE !== undefined
      ? {
          claude: kv.AI_CLAUDE === "1",
          openai: kv.AI_OPENAI === "1",
          gemini: kv.AI_GEMINI === "1",
        }
      : undefined;
  const srv = store.getServer(alias);
  const isRelay = srv?.role === "relay";
  const hasChains = store.listChains().some((c) => c.relayAlias === alias);
  const hasXui = kv.XUI_INSTALLED === "1";
  const ipFwdOk = kv.IP_FWD === "1";
  const nftRules = Number.parseInt(kv.NFT_RULES || "0", 10);
  const issues: string[] = [];

  if (isRelay && hasChains) {
    if (!ipFwdOk) {
      issues.push("中转机内核转发未开启（net.ipv4.ip_forward=0）");
    }
    if (nftRules <= 0) {
      issues.push("中转机尚未配置链式转发规则");
    }
  }
  if (hasXui && kv.XUI_ACTIVE && kv.XUI_ACTIVE !== "active") {
    issues.push(`x-ui 服务状态异常: ${kv.XUI_ACTIVE}`);
  }
  if (certDaysLeft !== undefined && certDaysLeft <= 1) {
    issues.push(`IP 证书即将过期（剩余 ${certDaysLeft} 天）`);
  }

  let passCount: number | undefined;
  let totalCount: number | undefined;

  // 中转机的 2096 端口托管链式订阅，不跑 gaotou-ai-vps 的 sub 阶段，全量验收不适用
  if (deep && hasXui && !isRelay) {
    const remoteSh = resolveGaotouRemoteScript();
    const res = await runBashFile(remoteSh, [alias, "verify", "--full"], 90_000);
    const parsed = parseVerifyOutput(res.stdout);
    passCount = parsed.passCount;
    totalCount = parsed.totalCount;
    issues.push(...parsed.issues);
    if (parsed.totalCount === 0) {
      issues.push("verify --full 未返回有效检查项");
    }
    if (res.code !== 0 && parsed.issues.length === 0) {
      issues.push(res.stderr.trim() || `verify --full 退出码 ${res.code}`);
    }
  }

  let status: HealthStatus = "healthy";
  if (issues.length > 0) {
    const fatal =
      (isRelay && hasChains && !ipFwdOk) ||
      (hasXui && kv.XUI_ACTIVE !== "active") ||
      (deep && (passCount ?? 0) < (totalCount ?? 0));
    status = fatal ? "error" : "warning";
  }

  const summary =
    deep && totalCount
      ? `深度体检 ${passCount}/${totalCount} 通过`
      : status !== "healthy"
        ? issues[0]
        : isRelay && hasChains
          ? `中转机正常（已激活 ${nftRules} 条转发规则${hasXui ? " · 本机直出节点运行中" : ""} · 出口 ${exitIp ?? "未知"}）`
          : isRelay
            ? `直出节点正常（无链式转发${hasXui ? " · 本机直出节点运行中" : ""} · 出口 ${exitIp ?? "未知"}）`
            : `服务正常（出口 ${exitIp ?? "未知"}）`;

  const snapshot: HealthSnapshot = {
    status,
    checkedAt: new Date().toISOString(),
    passCount,
    totalCount,
    usedGb: Number.isFinite(usedGb) ? usedGb : undefined,
    certDaysLeft: Number.isFinite(certDaysLeft) ? certDaysLeft : undefined,
    exitIp,
    aiAccess,
    summary,
    issues,
  };

  store.updateHealth(alias, snapshot);

  // Also pull live 3x-ui stats (CPU/Mem/Inbounds) via official Bearer API
  try {
    await fetchXuiLiveSnapshot(store, alias);
  } catch {
    // non-fatal if 3x-ui is not installed yet
  }

  return snapshot;
}

export interface DeployDirectParams {
  alias: string;
  ip?: string;
  timezone?: string;
  withHy2?: boolean;
  quotaGb?: number;
  resetDay?: number;
  stage?: "all" | "base" | "cert" | "xui" | "sub" | "maint";
}

export async function deployDirectServer(
  store: HubStore,
  params: DeployDirectParams
): Promise<{ stages: Array<{ stage: string; ok: boolean; note: string }> }> {
  if (!isValidAlias(params.alias)) {
    throw new Error(`非法 SSH 别名: ${params.alias}`);
  }
  const remoteSh = resolveGaotouRemoteScript();
  const stagesOut: Array<{ stage: string; ok: boolean; note: string }> = [];

  const runStage = async (stage: string, extraArgs: string[] = []) => {
    const res = await runBashFile(remoteSh, [params.alias, stage, ...extraArgs], 300_000);
    const ok = res.code === 0;
    const tail = (ok ? res.stdout : res.stderr || res.stdout)
      .split(/\r?\n/)
      .filter((l) => l.trim() && !l.includes("/etc/msystem"))
      .slice(-3)
      .join(" | ");
    stagesOut.push({ stage, ok, note: tail || (ok ? "完成" : `exit ${res.code}`) });
    if (!ok) {
      throw new Error(`阶段 ${stage} 失败: ${tail}`);
    }
  };

  const target = params.stage ?? "all";
  if (target === "all") {
    const srv = store.getServer(params.alias);
    const ip = params.ip ?? srv?.hostName;
    if (!ip) throw new Error("全量部署缺少服务器 IP，请传入 ip 或先录入服务器信息");
    await runStage("upload");
    const initArgs = [
      "--ip",
      ip,
      "--alias",
      params.alias,
      "--timezone",
      params.timezone ?? "America/Los_Angeles",
    ];
    if (params.withHy2) initArgs.push("--with-hy2");
    if (params.quotaGb) initArgs.push("--quota-gb", String(params.quotaGb));
    if (params.resetDay) initArgs.push("--reset-day", String(params.resetDay));
    await runStage("init", initArgs);
    await runStage("base");
    await runStage("cert");
    await runStage("xui");
    await runStage("sub");
    if (params.withHy2) await runStage("hy2");
    await runStage("maint");
    await checkServerHealth(store, params.alias, true);
  } else {
    await runStage("upload");
    await runStage(target);
    await checkServerHealth(store, params.alias, false);
  }

  return { stages: stagesOut };
}

export async function exportDirectDesktopFile(
  alias: string,
  lang: "zh" | "en" = "zh"
): Promise<{ savedPath: string }> {
  if (!isValidAlias(alias)) {
    throw new Error(`非法 SSH 别名: ${alias}`);
  }
  const remoteSh = resolveGaotouRemoteScript();
  const res = await runBashFile(remoteSh, [alias, "save", "--lang", lang], 60_000);
  if (res.code !== 0) {
    throw new Error(`导出失败: ${res.stderr.trim() || res.stdout.trim()}`);
  }
  const match = res.stdout.match(/已保存[：:]\s*([^\s（(]+)/);
  return { savedPath: match ? match[1] : "Desktop" };
}
