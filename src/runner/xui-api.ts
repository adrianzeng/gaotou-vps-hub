import { HubStore, TelemetryPoint, XuiInboundSummary, XuiLiveSnapshot } from "../store/state.js";
import { isValidAlias } from "../store/ssh-config.js";
import { runSshScript } from "./ssh-exec.js";

// In-memory only: never persisted to disk, never exposed in API/MCP output
interface CachedXuiSession {
  token: string;
  port: number;
  webPath: string;
  host: string;
  panelUrl: string;
  expiresAt: number;
}
const tokenCache = new Map<string, CachedXuiSession>();
const inflightSessions = new Map<string, Promise<CachedXuiSession>>();

async function resolveXuiSession(
  store: HubStore,
  alias: string
): Promise<CachedXuiSession> {
  if (!isValidAlias(alias)) throw new Error(`非法 SSH 别名: ${alias}`);

  const cached = tokenCache.get(alias);
  if (cached && cached.expiresAt > Date.now()) {
    return cached;
  }

  const inflight = inflightSessions.get(alias);
  if (inflight) return inflight;

  const task = (async () => {
    const script = `
set -euo pipefail
if [ ! -x /usr/local/x-ui/x-ui ] || [ ! -f /etc/x-ui/x-ui.db ]; then
  echo "GT_NO_XUI=1"
  exit 0
fi
TOKEN_OUT=$(/usr/local/x-ui/x-ui setting -getApiToken -tokenName gaotou-vps-hub 2>/dev/null || true)
TOKEN=$(printf '%s' "$TOKEN_OUT" | sed -nE 's/.*apiToken:[[:space:]]*([^[:space:]]+).*/\\1/p' | head -n 1)
META=$(python3 - <<'PY'
import json, sqlite3
c = sqlite3.connect("/etc/x-ui/x-ui.db")
rows = dict(c.execute("SELECT key, value FROM settings WHERE key IN ('webPort', 'webBasePath', 'webListen')").fetchall())
print(json.dumps({"port": rows.get("webPort", "53998"), "path": rows.get("webBasePath", "/"), "listen": rows.get("webListen", "")}))
PY
)
IP=$(curl -4 -sS --max-time 6 https://api.ipify.org 2>/dev/null || echo "")
echo "GT_TOKEN=$TOKEN"
echo "GT_META=$META"
echo "GT_IP=$IP"
`;
    const res = await runSshScript(alias, script, 20_000);
    if (res.code !== 0) {
      throw new Error(`无法通过 SSH 获取 3x-ui API 令牌（exit ${res.code}）: ${res.stderr.trim()}`);
    }

    let token = "";
    let metaJson = "{}";
    let ip = "";
    let noXui = false;
    for (const line of res.stdout.split(/\r?\n/)) {
      if (line === "GT_NO_XUI=1") noXui = true;
      else if (line.startsWith("GT_TOKEN=")) token = line.slice("GT_TOKEN=".length).trim();
      else if (line.startsWith("GT_META=")) metaJson = line.slice("GT_META=".length).trim();
      else if (line.startsWith("GT_IP=")) ip = line.slice("GT_IP=".length).trim();
    }

    if (noXui || !token) throw new Error("服务器未返回有效的 3x-ui API Token（请确认 3x-ui 已运行）");

    const meta = JSON.parse(metaJson) as { port?: string; path?: string; listen?: string };
    const port = Number(meta.port || "53998") || 53998;
    const srv = store.getServer(alias);
    const host = srv?.hostName || ip || "127.0.0.1";
    let webPath = meta.path || "/";
    if (!webPath.startsWith("/")) webPath = `/${webPath}`;
    if (!webPath.endsWith("/")) webPath = `${webPath}/`;

    const isLoopback = meta.listen === "127.0.0.1" || meta.listen === "::1";
    const defaultUrl = isLoopback
      ? `https://127.0.0.1:${port}${webPath}`
      : `https://${host}:${port}${webPath}`;
    const rawPanelUrl = srv?.panelUrl || defaultUrl;
    const panelUrl = rawPanelUrl.endsWith("/") ? rawPanelUrl : `${rawPanelUrl}/`;

    if (!srv?.panelUrl) {
      store.upsertServer({ alias, panelUrl, hostName: ip || srv?.hostName || undefined });
    }

    const session: CachedXuiSession = {
      token,
      port,
      webPath,
      host,
      panelUrl,
      expiresAt: Date.now() + 20 * 60_000,
    };
    tokenCache.set(alias, session);
    return session;
  })();

  inflightSessions.set(alias, task);
  try {
    return await task;
  } finally {
    inflightSessions.delete(alias);
  }
}

interface XuiBatchRequest {
  method: "GET" | "POST";
  endpoint: string;
  body?: unknown;
}

async function callXuiBatch(
  store: HubStore,
  alias: string,
  requests: XuiBatchRequest[]
): Promise<unknown[]> {
  const session = await resolveXuiSession(store, alias);
  const reqPayload = Buffer.from(
    JSON.stringify({
      port: session.port,
      basePath: `${session.webPath}panel/api/`,
      host: session.host,
      token: session.token,
      requests,
    }),
    "utf8"
  ).toString("base64");

  const script = `
set -euo pipefail
GT_REQ_B64='${reqPayload}' python3 - <<'PY'
import base64, http.client, json, os, socket, ssl

payload = json.loads(base64.b64decode(os.environ['GT_REQ_B64']).decode('utf-8'))
ctx = ssl.create_default_context()
sni = payload.get('host') or '127.0.0.1'
results = []
for req in payload['requests']:
    conn = http.client.HTTPSConnection(sni, int(payload['port']), timeout=12, context=ctx)
    conn.sock = ctx.wrap_socket(socket.create_connection(('127.0.0.1', int(payload['port'])), timeout=12), server_hostname=sni)
    try:
        headers = {'Authorization': 'Bearer ' + payload['token'], 'Accept': 'application/json'}
        raw_body = None
        if req.get('body') is not None:
            raw_body = json.dumps(req['body']).encode('utf-8')
            headers['Content-Type'] = 'application/json'
        conn.request(req['method'], payload['basePath'] + req['endpoint'], body=raw_body, headers=headers)
        r = conn.getresponse()
        data = r.read().decode('utf-8', 'replace')
        results.append({
            'endpoint': req['endpoint'],
            'status': r.status,
            'body': json.loads(data) if data.strip().startswith('{') else {'raw': data[:300]},
        })
    finally:
        conn.close()
print(json.dumps(results))
PY
`;

  const res = await runSshScript(alias, script, 30_000);
  if (res.code !== 0) {
    throw new Error(`经 SSH 批量调用 3x-ui API 失败（exit ${res.code}）: ${res.stderr.trim()}`);
  }
  const line = res.stdout.trim().split(/\r?\n/).filter(Boolean).pop() || "[]";
  const rows = JSON.parse(line) as Array<{
    endpoint: string;
    status: number;
    body: { success?: boolean; msg?: string; obj?: unknown };
  }>;
  return rows.map((row) => {
    if (row.status === 401 || row.status === 403) {
      tokenCache.delete(alias);
      throw new Error(`3x-ui API 鉴权失败（HTTP ${row.status}）`);
    }
    if (row.status >= 400) {
      throw new Error(`3x-ui API ${row.endpoint} 返回 HTTP ${row.status}`);
    }
    if (!row.body?.success) {
      throw new Error(`3x-ui API ${row.endpoint} 失败: ${row.body?.msg || "unknown"}`);
    }
    return row.body.obj;
  });
}

async function callXuiApi<T>(
  store: HubStore,
  alias: string,
  method: "GET" | "POST",
  endpoint: string,
  body?: unknown
): Promise<T> {
  const [obj] = await callXuiBatch(store, alias, [{ method, endpoint, body }]);
  return obj as T;
}

interface RawXuiInbound {
  id: number;
  remark: string;
  protocol: string;
  port: number;
  enable: boolean;
  up: number;
  down: number;
  total: number;
  listen?: string;
  expiryTime?: number;
  settings?: string;
  streamSettings?: string;
  sniffing?: string;
  tag?: string;
  trafficReset?: string;
  clientStats?: Array<{ email: string; enable: boolean; up: number; down: number }>;
}

interface RawXuiStatus {
  cpu?: number;
  cpuCores?: number;
  logicalPro?: number;
  cpuSpeedMhz?: number;
  mem?: { current?: number; total?: number };
  swap?: { current?: number; total?: number };
  disk?: { current?: number; total?: number };
  uptime?: number;
  tcpCount?: number;
  udpCount?: number;
  xray?: { state?: string; version?: string; uptime?: number };
  netIO?: { up?: number; down?: number };
  netTraffic?: { sent?: number; recv?: number };
  appStats?: { mem?: number; threads?: number; uptime?: number };
}

export async function fetchNativeLinuxTelemetry(
  store: HubStore,
  alias: string,
  persist = true
): Promise<XuiLiveSnapshot> {
  if (!isValidAlias(alias)) throw new Error(`非法 SSH 别名: ${alias}`);

  const script = String.raw`
python3 - <<'PY'
import json, os, re, shutil, subprocess, time

def read_cpu():
    with open("/proc/stat") as f:
        parts = [int(x) for x in f.readline().split()[1:8]]
    return parts[3] + parts[4], sum(parts)

def read_net():
    rx = tx = 0
    with open("/proc/net/dev") as f:
        for line in f.readlines()[2:]:
            if ":" not in line: continue
            iface, data = line.split(":", 1)
            if iface.strip() == "lo": continue
            cols = data.split()
            rx += int(cols[0])
            tx += int(cols[8])
    return rx, tx

idle1, tot1 = read_cpu()
rx1, tx1 = read_net()
time.sleep(0.5)
idle2, tot2 = read_cpu()
rx2, tx2 = read_net()

dt = max(1, tot2 - tot1)
cpu_pct = round((1.0 - (idle2 - idle1) / dt) * 100.0, 1)
net_down = max(0, int((rx2 - rx1) * 2))
net_up = max(0, int((tx2 - tx1) * 2))

mem = {}
with open("/proc/meminfo") as f:
    for line in f:
        k, v = line.split(":", 1)
        mem[k.strip()] = int(v.strip().split()[0]) * 1024

mem_tot = mem.get("MemTotal", 0)
mem_avail = mem.get("MemAvailable", mem.get("MemFree", 0))
mem_used = max(0, mem_tot - mem_avail)
swap_tot = mem.get("SwapTotal", 0)
swap_used = max(0, swap_tot - mem.get("SwapFree", 0))

du = shutil.disk_usage("/")
uptime = int(float(open("/proc/uptime").read().split()[0]))

cpu_cores = os.cpu_count() or 1
mhz = 0.0
try:
    for line in open("/proc/cpuinfo"):
        if line.lower().startswith("cpu mhz"):
            mhz = float(line.split(":")[1].strip())
            break
except Exception:
    pass

tcp_cnt = udp_cnt = 0
try:
    ss_t = subprocess.check_output(["ss", "-Htan"], text=True)
    tcp_cnt = len([l for l in ss_t.splitlines() if l.strip()])
    ss_u = subprocess.check_output(["ss", "-Huan"], text=True)
    udp_cnt = len([l for l in ss_u.splitlines() if l.strip()])
except Exception:
    pass

forwards = []
try:
    out = subprocess.check_output(["nft", "list", "table", "ip", "gaotou_chain"], text=True, stderr=subprocess.DEVNULL)
    seen = set()
    idx = 1
    for line in out.splitlines():
        m = re.search(r'(tcp|udp) dport (\d+) dnat to ([0-9.]+:\d+)(?: comment "([^"]+)")?', line)
        if m:
            proto, port_s, target, cmt = m.groups()
            key = (port_s, target)
            if key in seen: continue
            seen.add(key)
            forwards.append({
                "id": idx,
                "remark": (cmt or f"forward-{port_s}").replace("chain:", "中转 "),
                "protocol": "forward",
                "port": int(port_s),
                "enable": True,
                "upBytes": tx2,
                "downBytes": rx2,
                "clientCount": 0,
            })
            idx += 1
except Exception:
    pass

print(json.dumps({
    "cpuPercent": cpu_pct,
    "cpuCores": cpu_cores,
    "logicalPro": cpu_cores,
    "cpuSpeedMhz": mhz,
    "memUsedMb": round(mem_used / 1048576, 2),
    "memTotalMb": round(mem_tot / 1048576, 2),
    "swapUsedMb": round(swap_used / 1048576, 2),
    "swapTotalMb": round(swap_tot / 1048576, 2),
    "diskUsedGb": round(du.used / 1073741824, 2),
    "diskTotalGb": round(du.total / 1073741824, 2),
    "netUpBps": net_up,
    "netDownBps": net_down,
    "netSentBytes": tx2,
    "netRecvBytes": rx2,
    "tcpCount": tcp_cnt,
    "udpCount": udp_cnt,
    "uptimeSec": uptime,
    "xrayState": "relay",
    "xrayVersion": "nftables",
    "inbounds": forwards,
}))
PY
`;
  const res = await runSshScript(alias, script, 20_000);
  if (res.code !== 0) {
    throw new Error(`采集服务器遥测失败（exit ${res.code}）: ${res.stderr.trim()}`);
  }
  const jsonLine = res.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith("{") && l.endsWith("}"))
    .pop();
  if (!jsonLine) {
    throw new Error("未收到有效的系统遥测 JSON");
  }
  const raw = JSON.parse(jsonLine) as Omit<XuiLiveSnapshot, "fetchedAt" | "history">;
  const prevHistory = persist ? store.getServer(alias)?.xuiLive?.history || [] : [];
  const nextPoint: TelemetryPoint = {
    ts: Date.now(),
    cpu: raw.cpuPercent ?? 0,
    memPct: raw.memTotalMb ? Math.round(((raw.memUsedMb ?? 0) / raw.memTotalMb) * 1000) / 10 : 0,
    swapPct: raw.swapTotalMb ? Math.round(((raw.swapUsedMb ?? 0) / raw.swapTotalMb) * 1000) / 10 : 0,
    diskPct: raw.diskTotalGb ? Math.round(((raw.diskUsedGb ?? 0) / raw.diskTotalGb) * 1000) / 10 : 0,
    netUpBps: raw.netUpBps ?? 0,
    netDownBps: raw.netDownBps ?? 0,
    sockets: (raw.tcpCount ?? 0) + (raw.udpCount ?? 0),
  };
  const snapshot: XuiLiveSnapshot = {
    ...raw,
    fetchedAt: new Date().toISOString(),
    history: [...prevHistory, nextPoint].slice(-30),
  };
  if (persist) {
    store.upsertServer({ alias, xuiLive: snapshot });
  }
  return snapshot;
}

export async function fetchXuiLiveSnapshot(
  store: HubStore,
  alias: string
): Promise<XuiLiveSnapshot> {
  const srv = store.getServer(alias);
  const isRelay = srv?.role === "relay";
  let inboundsRaw: RawXuiInbound[];
  let statusRaw: RawXuiStatus;
  try {
    const [inb, st] = await callXuiBatch(store, alias, [
      { method: "GET", endpoint: "inbounds/list" },
      { method: "GET", endpoint: "server/status" },
    ]);
    inboundsRaw = inb as RawXuiInbound[];
    statusRaw = st as RawXuiStatus;
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg.includes("未返回有效的 3x-ui API Token")) {
      return fetchNativeLinuxTelemetry(store, alias);
    }
    throw err;
  }

  const inbounds: XuiInboundSummary[] = (inboundsRaw || []).map((ib) => ({
    id: ib.id,
    remark: ib.remark || `${ib.protocol}-${ib.port}`,
    protocol: ib.protocol,
    port: ib.port,
    enable: Boolean(ib.enable),
    upBytes: Number(ib.up || 0),
    downBytes: Number(ib.down || 0),
    clientCount: Array.isArray(ib.clientStats) ? ib.clientStats.length : 0,
  }));

  if (isRelay) {
    // 中转机同时装了 3x-ui：nftables 转发规则仍需在面板可见
    const native = await fetchNativeLinuxTelemetry(store, alias, false).catch(() => null);
    if (native?.inbounds) {
      inbounds.push(...native.inbounds);
    }
  }

  const cpuPercent =
    typeof statusRaw?.cpu === "number" ? Math.round(statusRaw.cpu * 10) / 10 : undefined;
  const memUsedMb =
    statusRaw?.mem?.current !== undefined
      ? Math.round((statusRaw.mem.current / 1048576) * 100) / 100
      : undefined;
  const memTotalMb =
    statusRaw?.mem?.total !== undefined
      ? Math.round((statusRaw.mem.total / 1048576) * 100) / 100
      : undefined;
  const swapUsedMb =
    statusRaw?.swap?.current !== undefined
      ? Math.round((statusRaw.swap.current / 1048576) * 100) / 100
      : undefined;
  const swapTotalMb =
    statusRaw?.swap?.total !== undefined
      ? Math.round((statusRaw.swap.total / 1048576) * 100) / 100
      : undefined;
  const diskUsedGb =
    statusRaw?.disk?.current !== undefined
      ? Math.round((statusRaw.disk.current / 1073741824) * 100) / 100
      : undefined;
  const diskTotalGb =
    statusRaw?.disk?.total !== undefined
      ? Math.round((statusRaw.disk.total / 1073741824) * 100) / 100
      : undefined;

  const netUpBps = statusRaw?.netIO?.up ?? 0;
  const netDownBps = statusRaw?.netIO?.down ?? 0;
  const tcpCount = statusRaw?.tcpCount ?? 0;
  const udpCount = statusRaw?.udpCount ?? 0;

  const prevHistory = store.getServer(alias)?.xuiLive?.history || [];
  const nextPoint: TelemetryPoint = {
    ts: Date.now(),
    cpu: cpuPercent ?? 0,
    memPct: memTotalMb ? Math.round(((memUsedMb ?? 0) / memTotalMb) * 1000) / 10 : 0,
    swapPct: swapTotalMb ? Math.round(((swapUsedMb ?? 0) / swapTotalMb) * 1000) / 10 : 0,
    diskPct: diskTotalGb ? Math.round(((diskUsedGb ?? 0) / diskTotalGb) * 1000) / 10 : 0,
    netUpBps,
    netDownBps,
    sockets: tcpCount + udpCount,
  };
  const history = [...prevHistory, nextPoint].slice(-30);

  const snapshot: XuiLiveSnapshot = {
    fetchedAt: new Date().toISOString(),
    cpuPercent,
    cpuCores: statusRaw?.cpuCores,
    logicalPro: statusRaw?.logicalPro,
    cpuSpeedMhz: statusRaw?.cpuSpeedMhz,
    memUsedMb,
    memTotalMb,
    swapUsedMb,
    swapTotalMb,
    diskUsedGb,
    diskTotalGb,
    netUpBps,
    netDownBps,
    netSentBytes: statusRaw?.netTraffic?.sent,
    netRecvBytes: statusRaw?.netTraffic?.recv,
    tcpCount,
    udpCount,
    uptimeSec: statusRaw?.uptime,
    xrayUptimeSec: statusRaw?.xray?.uptime,
    xrayState: statusRaw?.xray?.state,
    xrayVersion: statusRaw?.xray?.version,
    appMemMb:
      statusRaw?.appStats?.mem !== undefined
        ? Math.round((statusRaw.appStats.mem / 1048576) * 100) / 100
        : undefined,
    appThreads: statusRaw?.appStats?.threads,
    history,
    inbounds,
  };

  store.upsertServer({ alias, xuiLive: snapshot });
  return snapshot;
}

export async function toggleXuiInbound(
  store: HubStore,
  alias: string,
  inboundId: number,
  enable: boolean
): Promise<XuiLiveSnapshot> {
  const list = await callXuiApi<RawXuiInbound[]>(store, alias, "GET", "inbounds/list");
  const target = (list || []).find((i) => i.id === inboundId);
  if (!target) {
    throw new Error(`找不到入站 ID ${inboundId}`);
  }

  await callXuiApi(store, alias, "POST", `inbounds/update/${inboundId}`, {
    up: target.up,
    down: target.down,
    total: target.total,
    remark: target.remark,
    enable,
    expiryTime: target.expiryTime ?? 0,
    listen: target.listen ?? "",
    port: target.port,
    protocol: target.protocol,
    settings: target.settings ?? "{}",
    streamSettings: target.streamSettings ?? "{}",
    sniffing: target.sniffing ?? "{}",
  });

  return fetchXuiLiveSnapshot(store, alias);
}
