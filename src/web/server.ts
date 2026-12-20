import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HubStore } from "../store/state.js";
import { openSystemTerminal, removeSshHostBlock } from "../store/ssh-config.js";
import { importDesktopExportsIntoStore } from "../store/desktop-import.js";
import { checkServerHealth } from "../runner/direct.js";
import { manageChain, testChain } from "../runner/chain.js";
import { fetchXuiLiveSnapshot, toggleXuiInbound } from "../runner/xui-api.js";
import { onboardServer } from "../runner/onboard.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolvePublicDir(): string {
  const candidates = [
    path.resolve(__dirname, "public"),
    path.resolve(__dirname, "../../src/web/public"),
  ];
  const found = candidates.find((p) => fs.existsSync(path.join(p, "index.html")));
  if (!found) throw new Error("未找到 Web 面板静态目录 public/");
  return found;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(body));
}

export function normalizePanelUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const parsed = new URL(trimmed);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("panelUrl 只允许 http:// 或 https:// 协议");
  }
  return parsed.toString();
}

function isLoopbackHostHeader(host: string | undefined, port: number): boolean {
  if (!host) return false;
  return new RegExp(`^(?:127\\.0\\.0\\.1|localhost)(?::${port})?$`, "i").test(host.trim());
}

function isAllowedLoopbackOrigin(origin: string | undefined, port: number): boolean {
  if (!origin) return true;
  return new RegExp(`^https?://(?:127\\.0\\.0\\.1|localhost)(?::${port})?$`, "i").test(origin.trim());
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 1024 * 1024) throw new Error("请求体过大");
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

export function startWebServer(
  store: HubStore,
  port = Number(process.env.GAOTOU_HUB_PORT || 3789)
): Promise<{ server: http.Server; url: string }> {
  const publicDir = resolvePublicDir();
  const sseClients = new Set<http.ServerResponse>();

  const broadcastEvent = (event: string, data: unknown) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      res.write(payload);
    }
  };

  const broadcastState = () => {
    broadcastEvent("message", store.getSnapshot());
  };
  store.on("change", broadcastState);

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || "/", `http://127.0.0.1:${port}`);
      const pathname = urlObj.pathname;
      const method = req.method || "GET";

      if (!isLoopbackHostHeader(req.headers.host, port)) {
        return sendJson(res, 403, { error: "仅允许通过本机回环 Host 访问控制面" });
      }
      if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
        if (!isAllowedLoopbackOrigin(req.headers.origin, port)) {
          return sendJson(res, 403, { error: "拒绝跨站写操作请求" });
        }
      }

      if (method === "GET" && pathname === "/api/state") {
        return sendJson(res, 200, store.getSnapshot());
      }

      if (method === "GET" && pathname === "/api/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        res.write(`data: ${JSON.stringify(store.getSnapshot())}\n\n`);
        sseClients.add(res);
        req.on("close", () => sseClients.delete(res));
        return;
      }

      if (method === "POST" && pathname === "/api/import-desktop") {
        const items = importDesktopExportsIntoStore(store, undefined, { includeDismissed: true });
        return sendJson(res, 200, { ok: true, count: items.length, aliases: items.map((i) => i.alias) });
      }

      if (method === "POST" && pathname === "/api/onboard") {
        const body = await readJsonBody(req);
        const result = await onboardServer(
          store,
          {
            alias: String(body.alias || ""),
            host: String(body.host || ""),
            port: typeof body.port === "number" ? body.port : Number(body.port || 22),
            user: typeof body.user === "string" ? body.user : "root",
            password: typeof body.password === "string" ? body.password : undefined,
            keyPath: typeof body.keyPath === "string" ? body.keyPath : undefined,
            provider: typeof body.provider === "string" ? body.provider : undefined,
            role:
              body.role === "relay" || body.role === "landing" || body.role === "direct"
                ? body.role
                : "direct",
            billingDay: body.billingDay ? Number(body.billingDay) : undefined,
            quotaGb: body.quotaGb ? Number(body.quotaGb) : undefined,
            resetDay: body.resetDay ? Number(body.resetDay) : undefined,
            timezone: typeof body.timezone === "string" ? body.timezone : undefined,
            autoDeploy: Boolean(body.autoDeploy),
            withHy2: Boolean(body.withHy2),
          },
          (step) => broadcastEvent("progress", { step, active: true })
        );
        broadcastEvent("progress", { step: "", active: false });
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (method === "POST" && pathname === "/api/servers") {
        const body = await readJsonBody(req);
        if (typeof body.alias !== "string" || !body.alias.trim()) {
          return sendJson(res, 400, { error: "缺少 alias" });
        }
        const saved = store.upsertServer({
          alias: body.alias.trim(),
          provider: typeof body.provider === "string" ? body.provider.trim() || undefined : undefined,
          role:
            body.role === "relay" || body.role === "landing" || body.role === "direct"
              ? body.role
              : undefined,
          billingDay: typeof body.billingDay === "number" ? body.billingDay : undefined,
          quotaGb: typeof body.quotaGb === "number" ? body.quotaGb : undefined,
          resetDay: typeof body.resetDay === "number" ? body.resetDay : undefined,
          panelUrl: normalizePanelUrl(body.panelUrl),
          note: typeof body.note === "string" ? body.note.trim() || undefined : undefined,
        });
        return sendJson(res, 200, { ok: true, server: saved });
      }

      const serverDeleteMatch = pathname.match(/^\/api\/servers\/([^/]+)$/);
      if (method === "DELETE" && serverDeleteMatch) {
        const alias = decodeURIComponent(serverDeleteMatch[1]);
        const body = await readJsonBody(req);
        if (!store.getServer(alias)) {
          return sendJson(res, 404, { ok: false, alias, error: "找不到该服务器卡片" });
        }
        let sshConfig: { removed: boolean; reason?: string; backupPath?: string } = { removed: false };
        if (body.removeSshConfig) {
          sshConfig = removeSshHostBlock(alias);
          if (!sshConfig.removed) {
            return sendJson(res, 400, { ok: false, alias, sshConfig, error: sshConfig.reason || "删除 SSH 配置失败" });
          }
        }
        store.deleteServer(alias);
        if (body.removeSshConfig) broadcastState();
        return sendJson(res, 200, { ok: true, alias, sshConfig });
      }

      if (method === "POST" && pathname === "/api/ssh-config/remove") {
        const body = await readJsonBody(req);
        const alias = typeof body.alias === "string" ? body.alias.trim() : "";
        if (!alias) {
          return sendJson(res, 400, { error: "缺少 alias" });
        }
        const result = removeSshHostBlock(alias);
        broadcastState();
        return sendJson(res, 200, { ok: result.removed, alias, sshConfig: result });
      }

      const checkMatch = pathname.match(/^\/api\/servers\/([^/]+)\/check$/);
      if (method === "POST" && checkMatch) {
        const alias = decodeURIComponent(checkMatch[1]);
        const body = await readJsonBody(req);
        const deep = Boolean(body.deep);
        broadcastEvent("progress", {
          step: `正在对 ${alias} 执行${deep ? "全量 28 项深度体检" : "快速体检与 3x-ui 同步"}...`,
          active: true,
        });
        try {
          const health = await checkServerHealth(store, alias, deep);
          return sendJson(res, 200, { ok: true, health });
        } finally {
          broadcastEvent("progress", { step: "", active: false });
        }
      }

      const xuiMatch = pathname.match(/^\/api\/servers\/([^/]+)\/xui$/);
      if (method === "POST" && xuiMatch) {
        const alias = decodeURIComponent(xuiMatch[1]);
        const xuiLive = await fetchXuiLiveSnapshot(store, alias);
        return sendJson(res, 200, { ok: true, xuiLive });
      }

      const toggleMatch = pathname.match(/^\/api\/servers\/([^/]+)\/inbounds\/(\d+)\/toggle$/);
      if (method === "POST" && toggleMatch) {
        const alias = decodeURIComponent(toggleMatch[1]);
        const inboundId = Number.parseInt(toggleMatch[2], 10);
        const body = await readJsonBody(req);
        const xuiLive = await toggleXuiInbound(store, alias, inboundId, Boolean(body.enable));
        return sendJson(res, 200, { ok: true, xuiLive });
      }

      const termMatch = pathname.match(/^\/api\/servers\/([^/]+)\/terminal$/);
      if (method === "POST" && termMatch) {
        const alias = decodeURIComponent(termMatch[1]);
        const out = openSystemTerminal(alias);
        return sendJson(res, 200, { ok: true, ...out });
      }

      if (method === "POST" && pathname === "/api/chains") {
        const body = await readJsonBody(req);
        const name = String(body.name || "").trim();
        const relayAlias = String(body.relayAlias || "").trim();
        const landingAlias = String(body.landingAlias || "").trim();
        broadcastEvent("progress", {
          step: `正在配置链式无损转发：${relayAlias} → ${landingAlias}...`,
          active: true,
        });
        try {
          const out = await manageChain(store, {
            action: "create",
            name,
            relayAlias,
            landingAlias,
            protocol: "vless",
            relayPort: body.relayPort ? Number(body.relayPort) : 10443,
            landingPort: body.landingPort ? Number(body.landingPort) : 443,
          });
          return sendJson(res, 200, { ok: true, ...out });
        } finally {
          broadcastEvent("progress", { step: "", active: false });
        }
      }

      const chainDeleteMatch = pathname.match(/^\/api\/chains\/([^/]+)$/);
      if (method === "DELETE" && chainDeleteMatch) {
        const name = decodeURIComponent(chainDeleteMatch[1]);
        const existing = store.getChain(name);
        if (!existing) return sendJson(res, 404, { error: "链路不存在" });
        const out = await manageChain(store, {
          action: "delete",
          name,
          relayAlias: existing.relayAlias,
          landingAlias: existing.landingAlias,
          relayPort: existing.relayPort,
          landingPort: existing.landingPort,
        });
        return sendJson(res, 200, { ok: true, ...out });
      }

      const chainTestMatch = pathname.match(/^\/api\/chains\/([^/]+)\/test$/);
      if (method === "POST" && chainTestMatch) {
        const name = decodeURIComponent(chainTestMatch[1]);
        const test = await testChain(store, name);
        return sendJson(res, 200, { ok: true, test });
      }

      const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      const filePath = path.resolve(publicDir, rel);
      if (!filePath.startsWith(publicDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        return sendJson(res, 404, { error: "Not Found" });
      }
      const ext = path.extname(filePath);
      res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
      fs.createReadStream(filePath).pipe(res);
    } catch (err) {
      broadcastEvent("progress", { step: "", active: false });
      const msg = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { error: msg });
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}
