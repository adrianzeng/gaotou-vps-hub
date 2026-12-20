import { isValidAlias } from "../store/ssh-config.js";
import { runSshScript } from "./ssh-exec.js";

export interface IncidentWindowInput {
  monitorAlias?: string;
  targetAlias?: string;
  start: string;
  end?: string;
}

function parseClockOrDate(raw: string, base: Date): number {
  const s = raw.trim();
  const hm = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (hm) {
    const dt = new Date(
      base.getFullYear(),
      base.getMonth(),
      base.getDate(),
      Number(hm[1]),
      Number(hm[2]),
      Number(hm[3] || "0"),
      0
    );
    if (dt.getTime() > base.getTime() + 60_000) {
      dt.setDate(dt.getDate() - 1);
    }
    return dt.getTime();
  }
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(s) ? s.replace(" ", "T") : s;
  const ts = Date.parse(normalized);
  if (Number.isNaN(ts)) {
    throw new Error(`无法解析时间 "${raw}"，请使用 HH:MM、YYYY-MM-DD HH:MM 或 ISO 8601 格式`);
  }
  return ts;
}

export function parseTimeWindow(
  start: string,
  end?: string,
  now = new Date()
): { startMs: number; endMs: number; startIso: string; endIso: string } {
  const startMs = parseClockOrDate(start, now);
  let endMs = end ? parseClockOrDate(end, now) : startMs + 15 * 60_000;
  if (end && /^\d{1,2}:\d{2}/.test(end.trim()) && endMs <= startMs) {
    endMs += 86_400_000;
  }
  if (endMs <= startMs) {
    throw new Error("结束时间必须晚于开始时间");
  }
  if (endMs - startMs > 7 * 86_400_000) {
    throw new Error("单次导出时间窗不能超过 7 天");
  }
  return {
    startMs,
    endMs,
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
  };
}

export function redactIncidentText(msg: string): string {
  return msg
    .replace(/https:\/\/[^\s"']*hook\/[^\s"']+/gi, "<REDACTED_WEBHOOK>")
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 <REDACTED>")
    .replace(/\b(password|passwd|token|secret|api_key|apiToken)\s*[:=]\s*\S+/gi, "$1=<REDACTED>")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<UUID>");
}

export async function exportIncidentWindow(input: IncidentWindowInput) {
  const monitor = input.monitorAlias || input.targetAlias;
  if (!monitor) {
    throw new Error("至少需要提供 monitor_alias 或 target_alias");
  }
  if (!isValidAlias(monitor)) {
    throw new Error(`非法 SSH 别名: ${monitor}`);
  }
  if (input.targetAlias && !isValidAlias(input.targetAlias)) {
    throw new Error(`非法 SSH 别名: ${input.targetAlias}`);
  }

  const win = parseTimeWindow(input.start, input.end);
  const reqB64 = Buffer.from(
    JSON.stringify({ startMs: win.startMs, endMs: win.endMs }),
    "utf8"
  ).toString("base64");

  const komariScript = `
set -euo pipefail
GT_WIN_B64='${reqB64}' python3 - <<'PY'
import base64, datetime, json, os, pathlib, re, sqlite3

w = json.loads(base64.b64decode(os.environ["GT_WIN_B64"]).decode("utf-8"))
start_ms, end_ms = int(w["startMs"]), int(w["endMs"])
kdb = pathlib.Path("/opt/komari/data/komari.db")
mdb = pathlib.Path("/opt/komari/data/metrics.db")
if not kdb.exists() or not mdb.exists():
    print(json.dumps({"available": False, "reason": "komari database not found"}))
    raise SystemExit(0)

def redact(msg):
    msg = re.sub(r'https://[^\\s"\\x27]*hook/[^\\s"\\x27]+', '<REDACTED_WEBHOOK>', msg)
    msg = re.sub(r'\\b(Bearer)\\s+[A-Za-z0-9._~+/=-]+', r'\\1 <REDACTED>', msg, flags=re.I)
    msg = re.sub(r'\\b(password|passwd|token|secret|api_key|apiToken)\\s*[:=]\\s*\\S+', r'\\1=<REDACTED>', msg, flags=re.I)
    msg = re.sub(r'\\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\b', '<UUID>', msg, flags=re.I)
    return msg

kc = sqlite3.connect(f"file:{kdb}?mode=ro", uri=True)
raw_clients = kc.execute("SELECT uuid, name, region FROM clients").fetchall()
client_names = {r[0]: (r[1] or f"client-{idx+1}") for idx, r in enumerate(raw_clients)}
clients = [{"name": client_names[r[0]], "region": r[2]} for r in raw_clients]
tasks = {str(r[0]): {"name": r[1], "type": r[2], "target": r[3]} for r in kc.execute("SELECT id, name, type, target FROM ping_tasks")}
start_iso = datetime.datetime.fromtimestamp(start_ms / 1000, datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
end_iso = datetime.datetime.fromtimestamp(end_ms / 1000, datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
logs = [{"time": r[0], "type": r[1], "message": redact(r[2])} for r in kc.execute(
    "SELECT time, msg_type, message FROM logs WHERE time >= ? AND time <= ? ORDER BY id DESC LIMIT 40",
    (start_iso, end_iso),
)]
kc.close()

mc = sqlite3.connect(f"file:{mdb}?mode=ro", uri=True)
wanted = ("cpu.usage", "memory.used", "net.in.rate", "net.out.rate", "connections.tcp", "connections.udp", "ping.latency_ms", "ping.loss")
q = f"""
SELECT s.entity_id, s.metric_name, s.tags, r.bucket_milli, r.count, r.sum, r.min_val, r.max_val, r.last_val
FROM metric_rollups r
JOIN metric_series s ON s.id = r.series_id
WHERE s.metric_name IN ({','.join('?' * len(wanted))})
  AND r.bucket_milli >= ? AND r.bucket_milli <= ?
ORDER BY r.bucket_milli ASC
LIMIT 1200
"""
rows = mc.execute(q, (*wanted, start_ms, end_ms)).fetchall()
mc.close()

series = []
for entity_id, metric_name, tags, bucket_ms, cnt, total, mn, mx, last_v in rows:
    avg_val = round(total / cnt, 3) if cnt else None
    series.append({
        "client": client_names.get(entity_id, "unknown"),
        "metric": metric_name,
        "tags": json.loads(tags or "{}"),
        "at": datetime.datetime.fromtimestamp(bucket_ms / 1000, datetime.timezone.utc).isoformat(),
        "avg": avg_val,
        "min": round(mn, 3),
        "max": round(mx, 3),
        "last": round(last_v, 3),
    })

print(json.dumps({
    "available": True,
    "clients": clients,
    "ping_tasks": tasks,
    "logs": logs,
    "points": len(series),
    "truncated": len(rows) >= 1200,
    "series": series,
}))
PY
`;

  const komariRes = await runSshScript(monitor, komariScript, 30_000);
  const komariLine = komariRes.stdout.trim().split(/\r?\n/).filter(Boolean).pop() || "{}";
  const komari =
    komariRes.code === 0
      ? JSON.parse(komariLine)
      : { available: false, error: redactIncidentText(komariRes.stderr.trim() || `ssh exit ${komariRes.code}`) };

  let targetLogs: Record<string, unknown> | undefined;
  if (input.targetAlias) {
    const logScript = `
set -euo pipefail
GT_WIN_B64='${reqB64}' python3 - <<'PY'
import base64, datetime, json, os, pathlib, re, subprocess

w = json.loads(base64.b64decode(os.environ["GT_WIN_B64"]).decode("utf-8"))
since = datetime.datetime.fromtimestamp(int(w["startMs"]) / 1000, datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
until = datetime.datetime.fromtimestamp(int(w["endMs"]) / 1000, datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")

def redact(msg):
    msg = re.sub(r'https://[^\\s"\\x27]*hook/[^\\s"\\x27]+', '<REDACTED_WEBHOOK>', msg)
    msg = re.sub(r'\\b(Bearer)\\s+[A-Za-z0-9._~+/=-]+', r'\\1 <REDACTED>', msg, flags=re.I)
    msg = re.sub(r'\\b(password|passwd|token|secret|api_key|apiToken)\\s*[:=]\\s*\\S+', r'\\1=<REDACTED>', msg, flags=re.I)
    msg = re.sub(r'\\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\b', '<UUID>', msg, flags=re.I)
    return msg

def read_tail(p):
    fp = pathlib.Path(p)
    if not fp.exists():
        return []
    return [redact(l) for l in fp.read_text(encoding="utf-8", errors="replace").splitlines()[-80:]]

journal = [redact(l) for l in subprocess.run(
    ["journalctl", "-u", "x-ui", "--since", since, "--until", until, "--no-pager", "-n", "100"],
    capture_output=True, text=True, check=False
).stdout.splitlines()]

ss_summary = subprocess.run(["ss", "-s"], capture_output=True, text=True, check=False).stdout.splitlines()[:8]

print(json.dumps({
    "xui_error_tail": read_tail("/var/log/x-ui/error.log"),
    "xray_error_tail": read_tail("/var/log/xray/error.log"),
    "journal_xui": journal,
    "ss_summary": ss_summary,
}))
PY
`;
    const logRes = await runSshScript(input.targetAlias, logScript, 30_000);
    const logLine = logRes.stdout.trim().split(/\r?\n/).filter(Boolean).pop() || "{}";
    targetLogs =
      logRes.code === 0
        ? JSON.parse(logLine)
        : { error: redactIncidentText(logRes.stderr.trim() || `ssh exit ${logRes.code}`) };
  }

  return {
    ok: true,
    window: { start: win.startIso, end: win.endIso },
    monitorAlias: monitor,
    targetAlias: input.targetAlias,
    komari,
    targetLogs,
  };
}
