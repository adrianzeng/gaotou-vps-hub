import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { HubStore } from "../store/state.js";
import { importDesktopExportsIntoStore } from "../store/desktop-import.js";
import {
  checkServerHealth,
  deployDirectServer,
  exportDirectDesktopFile,
} from "../runner/direct.js";
import { manageChain, testChain } from "../runner/chain.js";
import { exportIncidentWindow } from "../runner/komari.js";

function jsonResult(data: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

export function createHubMcpServer(store: HubStore): McpServer {
  const server = new McpServer({
    name: "gaotou-vps-hub",
    version: "1.0.0",
  });

  // 1. list_servers
  server.tool(
    "list_servers",
    "列出当前纳管的所有海外服务器（含续费倒计时、月流量进度、健康状态）以及链式隧道配置。",
    {
      include_ssh_unmanaged: z
        .boolean()
        .optional()
        .describe("是否同时列出 ~/.ssh/config 中尚未纳管的 SSH 别名，默认 true"),
    },
    async ({ include_ssh_unmanaged = true }) => {
      importDesktopExportsIntoStore(store);
      const snap = store.getSnapshot();
      return jsonResult({
        servers: snap.servers,
        chains: snap.chains,
        unmanagedSshAliases: include_ssh_unmanaged ? snap.unmanagedSshAliases : [],
        updatedAt: snap.updatedAt,
      });
    }
  );

  // 2. upsert_server
  server.tool(
    "upsert_server",
    "纳管或更新一台服务器的元数据（服务商、角色、月付续费日、月流量配额、重置日、3x-ui 面板地址）。不存储任何密码或私钥。",
    {
      alias: z.string().describe("SSH 别名（对应 ~/.ssh/config 中的 Host）"),
      provider: z.string().optional().describe("服务商名称，如 英云 / 搬瓦工"),
      role: z.enum(["direct", "relay", "landing"]).optional().describe("服务器角色"),
      billing_day: z.number().int().min(1).max(31).optional().describe("每月续费日（1-31）"),
      quota_gb: z.number().positive().optional().describe("月流量配额（GB）"),
      reset_day: z.number().int().min(1).max(31).optional().describe("每月流量重置日（1-31）"),
      panel_url: z.string().url().optional().describe("3x-ui 面板地址（不含账号密码）"),
      note: z.string().optional().describe("备注信息"),
    },
    async (args) => {
      const record = store.upsertServer({
        alias: args.alias,
        provider: args.provider,
        role: args.role,
        billingDay: args.billing_day,
        quotaGb: args.quota_gb,
        resetDay: args.reset_day,
        panelUrl: args.panel_url,
        note: args.note,
      });
      return jsonResult({ ok: true, server: record });
    }
  );

  // 3. check_server_health
  server.tool(
    "check_server_health",
    "对单台或全部服务器执行按需只读健康体检（出口 IP、证书剩余天数、已用流量、x-ui 状态；deep=true 时执行全量 28 项校验），结果自动同步到面板。",
    {
      alias: z.string().optional().describe("指定服务器别名；不传则体检全部纳管服务器"),
      deep: z.boolean().optional().describe("是否执行全量 verify --full，默认 false"),
    },
    async ({ alias, deep = false }) => {
      const targets = alias ? [alias] : store.listServers().map((s) => s.alias);
      if (targets.length === 0) {
        return jsonResult({ ok: true, results: [], note: "当前暂无纳管服务器" });
      }
      const results = [];
      for (const target of targets) {
        const health = await checkServerHealth(store, target, deep);
        results.push({ alias: target, health });
      }
      return jsonResult({ ok: true, results });
    }
  );

  // 4. deploy_server
  server.tool(
    "deploy_server",
    "调用 gaotou-ai-vps 直连脚本对指定服务器执行全量部署或单阶段修复（绝不回显任何凭据）。",
    {
      alias: z.string().describe("已配好免密登录的 SSH 别名"),
      ip: z.string().optional().describe("服务器公网 IPv4（未纳管时必填）"),
      timezone: z.string().optional().describe("时区，默认 America/Los_Angeles"),
      with_hy2: z.boolean().optional().describe("是否同时开启 Hysteria2，默认 false"),
      quota_gb: z.number().positive().optional().describe("月流量配额（GB）"),
      reset_day: z.number().int().min(1).max(31).optional().describe("每月流量重置日"),
      stage: z
        .enum(["all", "base", "cert", "xui", "sub", "maint"])
        .optional()
        .describe("执行阶段，默认 all"),
    },
    async (args) => {
      const result = await deployDirectServer(store, {
        alias: args.alias,
        ip: args.ip,
        timezone: args.timezone,
        withHy2: args.with_hy2,
        quotaGb: args.quota_gb,
        resetDay: args.reset_day,
        stage: args.stage,
      });
      return jsonResult({ ok: true, alias: args.alias, ...result });
    }
  );

  // 5. manage_chain
  server.tool(
    "manage_chain",
    "创建、更新或删除服务端转发链式隧道（模式 B：中转机 → 落地机，固定基于现有 VLESS 入站转发），自动写入中转防泄露规则。",
    {
      action: z.enum(["create", "update", "delete"]).describe("操作类型"),
      name: z.string().describe("链路名称（字母、数字、连字符、下划线）"),
      relay_alias: z.string().describe("中转机 SSH 别名"),
      landing_alias: z.string().describe("落地机 SSH 别名"),
      protocol: z.enum(["vless"]).optional().describe("落地协议（当前脚本仅实现 vless）"),
      relay_port: z.number().int().min(1024).max(65535).optional().describe("中转监听端口"),
      landing_port: z.number().int().min(1024).max(65535).optional().describe("落地入站端口"),
    },
    async (args) => {
      const result = await manageChain(store, {
        action: args.action,
        name: args.name,
        relayAlias: args.relay_alias,
        landingAlias: args.landing_alias,
        protocol: args.protocol,
        relayPort: args.relay_port,
        landingPort: args.landing_port,
      });
      return jsonResult({ ok: true, ...result });
    }
  );

  // 6. test_chain
  server.tool(
    "test_chain",
    "对指定或全部链式隧道执行分段连通与延迟检测（本机→中转、中转→落地、最终出口 IP），结果同步到底部电路总览。",
    {
      name: z.string().optional().describe("链路名称；省略时测试全部链路"),
    },
    async ({ name }) => {
      const names = name ? [name] : store.listChains().map((c) => c.name);
      if (names.length === 0) {
        return jsonResult({ ok: true, results: [], note: "当前暂无已配置的链式隧道" });
      }
      const results = [];
      for (const n of names) {
        const test = await testChain(store, n);
        results.push({ name: n, test });
      }
      return jsonResult({ ok: true, results });
    }
  );

  // 7. export_client_config
  server.tool(
    "export_client_config",
    "把指定服务器的订阅与账号信息安全导出到本地桌面文件（权限 600），返回值只告知文件路径，绝不回显任何密码或订阅链接。",
    {
      alias: z.string().describe("服务器 SSH 别名"),
      lang: z.enum(["zh", "en"]).optional().describe("导出语言，默认 zh"),
    },
    async ({ alias, lang = "zh" }) => {
      const res = await exportDirectDesktopFile(alias, lang);
      return jsonResult({
        ok: true,
        alias,
        saved_path: res.savedPath,
        note: "凭据已安全写入本机桌面文件，请直接打开该文件查看，切勿外传。",
      });
    }
  );

  // 8. export_incident_window
  server.tool(
    "export_incident_window",
    "只读导出指定时间段内的 Komari 探针时序指标（三网延迟/丢包、吞吐、TCP连接数、CPU/内存）与节点 Xray error.log / journalctl 切片，用于排障分析。",
    {
      start: z.string().describe("开始时间，如 22:40、2026-12-18 22:40 或 ISO 8601"),
      end: z.string().optional().describe("结束时间，省略时默认开始时间后 15 分钟"),
      monitor_alias: z.string().optional().describe("运行 Komari 服务端的监控主机 SSH 别名（如 hk-new）"),
      target_alias: z.string().optional().describe("要拉取 Xray error.log 与 journalctl 的节点 SSH 别名"),
    },
    async ({ start, end, monitor_alias, target_alias }) => {
      const report = await exportIncidentWindow({
        start,
        end,
        monitorAlias: monitor_alias,
        targetAlias: target_alias,
      });
      return jsonResult(report);
    }
  );

  return server;
}

export async function startMcpStdio(store: HubStore): Promise<void> {
  const server = createHubMcpServer(store);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
