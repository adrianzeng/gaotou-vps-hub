#!/usr/bin/env node
import { HubStore } from "./store/state.js";
import { importDesktopExportsIntoStore } from "./store/desktop-import.js";
import { startMcpStdio } from "./mcp/server.js";
import { startWebServer } from "./web/server.js";

async function main() {
  const args = new Set(process.argv.slice(2));
  const webOnly = args.has("--web-only");
  const mcpOnly = args.has("--mcp-only");
  const portArgIdx = process.argv.indexOf("--port");
  const port =
    portArgIdx >= 0 && process.argv[portArgIdx + 1]
      ? Number.parseInt(process.argv[portArgIdx + 1], 10)
      : Number(process.env.GAOTOU_HUB_PORT || 3789);

  const store = new HubStore();
  // Auto-discover desktop deployment export files on startup (non-sensitive metadata only)
  const imported = importDesktopExportsIntoStore(store);
  if (imported.length > 0) {
    console.error(`[gaotou-vps-hub] 已从桌面部署文件自动同步 ${imported.length} 台服务器元数据`);
  }

  if (!mcpOnly) {
    try {
      const { url } = await startWebServer(store, port);
      // Always log to stderr so MCP stdio stdout stays pure JSON-RPC
      console.error(`[gaotou-vps-hub] 状态面板已启动: ${url}`);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "EADDRINUSE" && !webOnly) {
        console.error(`[gaotou-vps-hub] 面板端口 ${port} 已在运行，继续启动 MCP 服务`);
      } else {
        throw err;
      }
    }
  }

  if (!webOnly) {
    await startMcpStdio(store);
  }
}

main().catch((err) => {
  console.error("[gaotou-vps-hub] 启动失败:", err);
  process.exit(1);
});
