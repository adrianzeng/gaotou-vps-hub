import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isValidAlias } from "./ssh-config.js";
import { HubStore } from "./state.js";

export interface ParsedDesktopExport {
  filePath: string;
  alias: string;
  ip?: string;
  timezone?: string;
  panelUrl?: string;
}

export function getDefaultDesktopDir(): string {
  return process.env.GAOTOU_DESKTOP_DIR || path.join(os.homedir(), "Desktop");
}

/**
 * 仅解析非敏感元数据（别名、IP、时区、3x-ui 面板 URL），严禁提取或落盘密码与订阅链接。
 */
export function parseExportMarkdown(
  content: string,
  filePath: string
): ParsedDesktopExport | undefined {
  const sshMatch = content.match(/\|\s*(?:SSH 免密登录|SSH Login)\s*\|\s*`ssh\s+([^`]+)`/);
  let alias = sshMatch?.[1]?.trim();

  if (!alias) {
    const base = path.basename(filePath);
    const zh = base.match(/^我的服务器-(.+)-订阅和账号\.md$/);
    const en = base.match(/^my-server-(.+)-subscriptions-and-accounts(?:-[a-z]+)?\.md$/i);
    alias = (zh?.[1] || en?.[1])?.trim();
  }

  if (!alias || !isValidAlias(alias)) return undefined;

  const ipMatch = content.match(/\|\s*(?:服务器 IP|Server IP)\s*\|\s*`([^`]+)`/);
  const tzMatch = content.match(/\|\s*(?:时区|Time Zone)\s*\|\s*`([^`]+)`/);
  const panelSection = content.split(/##\s*3x-ui/i)[1] || "";
  const urlMatch = panelSection.match(/\|\s*(?:地址|URL|隧道地址|Tunnel URL)\s*\|\s*`(https?:\/\/[^`]+)`/);

  return {
    filePath,
    alias,
    ip: ipMatch?.[1]?.trim(),
    timezone: tzMatch?.[1]?.trim(),
    panelUrl: urlMatch?.[1]?.trim(),
  };
}

export function scanDesktopExports(desktopDir = getDefaultDesktopDir()): ParsedDesktopExport[] {
  if (!fs.existsSync(desktopDir)) return [];
  const files = fs
    .readdirSync(desktopDir)
    .filter(
      (f) =>
        /^我的服务器-.+-订阅和账号\.md$/.test(f) ||
        /^my-server-.+-subscriptions-and-accounts(?:-[a-z]+)?\.md$/i.test(f)
    );

  const results: ParsedDesktopExport[] = [];
  for (const name of files) {
    const full = path.join(desktopDir, name);
    try {
      const text = fs.readFileSync(full, "utf8");
      const parsed = parseExportMarkdown(text, full);
      if (parsed) results.push(parsed);
    } catch {
      // ignore unreadable files
    }
  }
  return results;
}

export function importDesktopExportsIntoStore(
  store: HubStore,
  desktopDir = getDefaultDesktopDir(),
  opts: { includeDismissed?: boolean } = {}
): ParsedDesktopExport[] {
  const imported: ParsedDesktopExport[] = [];
  for (const item of scanDesktopExports(desktopDir)) {
    if (!opts.includeDismissed && store.isDismissed(item.alias)) continue;
    store.upsertServer({
      alias: item.alias,
      hostName: item.ip,
      panelUrl: item.panelUrl,
    });
    imported.push(item);
  }
  return imported;
}
