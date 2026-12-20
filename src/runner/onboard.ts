import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { isValidAlias } from "../store/ssh-config.js";
import { HubStore, ServerRole } from "../store/state.js";
import { importDesktopExportsIntoStore } from "../store/desktop-import.js";
import { deployDirectServer, exportDirectDesktopFile, resolveGaotouRemoteScript } from "./direct.js";
import { runBashFile, toPosixPath } from "./ssh-exec.js";
import { fetchXuiLiveSnapshot } from "./xui-api.js";

export interface OnboardServerInput {
  alias: string;
  host: string;
  port?: number;
  user?: string;
  password?: string;
  keyPath?: string;
  provider?: string;
  role?: ServerRole;
  billingDay?: number;
  quotaGb?: number;
  resetDay?: number;
  timezone?: string;
  autoDeploy?: boolean;
  withHy2?: boolean;
}

export function resolveGaotouConnectScript(): string {
  const remoteSh = resolveGaotouRemoteScript();
  const connectSh = path.join(path.dirname(remoteSh), "connect.sh");
  if (!fs.existsSync(connectSh)) {
    throw new Error(`未找到 connect.sh: ${connectSh}`);
  }
  return connectSh;
}

export async function onboardServer(
  store: HubStore,
  input: OnboardServerInput,
  onProgress?: (step: string) => void
): Promise<{
  alias: string;
  sshConnected: boolean;
  deployed: boolean;
  savedPath?: string;
}> {
  const alias = input.alias.trim();
  const host = input.host.trim();
  const port = input.port ?? 22;
  const user = (input.user || "root").trim();

  if (!isValidAlias(alias)) {
    throw new Error("别名只能用字母、数字、点、连字符或下划线，且以字母开头");
  }
  if (!net.isIPv4(host)) {
    throw new Error("请输入合法的服务器公网 IPv4 地址");
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("SSH 端口必须是 1-65535 之间的整数");
  }
  if (!input.password && !input.keyPath) {
    throw new Error("请提供服务器初始密码或本机私钥路径");
  }

  onProgress?.(`正在与 ${host}:${port} 建立免密 SSH 连接...`);
  const connectSh = resolveGaotouConnectScript();
  const args = [
    "--alias",
    alias,
    "--host",
    host,
    "--port",
    String(port),
    "--user",
    user,
  ];

  // If password is provided, write to a mode-0600 temp file and let connect.sh burn it immediately
  let tmpDir: string | undefined;
  try {
    if (input.keyPath) {
      args.push("--key", toPosixPath(input.keyPath));
    } else if (input.password) {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gt-pw-"));
      const pwFile = path.join(tmpDir, "pw");
      fs.writeFileSync(pwFile, input.password, { mode: 0o600 });
      args.push("--password-file", toPosixPath(pwFile));
    }

    const res = await runBashFile(connectSh, args, 60_000);
    if (res.code !== 0) {
      throw new Error(res.stderr.trim() || res.stdout.trim() || `SSH 配对失败（exit ${res.code}）`);
    }
  } finally {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // Register non-sensitive metadata immediately
  store.upsertServer({
    alias,
    hostName: host,
    port,
    user,
    provider: input.provider,
    role: input.role ?? "direct",
    billingDay: input.billingDay,
    quotaGb: input.quotaGb,
    resetDay: input.resetDay,
  });

  if (!input.autoDeploy) {
    // Try pulling live 3x-ui stats if already deployed on that server
    try {
      await fetchXuiLiveSnapshot(store, alias);
    } catch {
      // brand-new server may not have 3x-ui yet
    }
    return { alias, sshConnected: true, deployed: false };
  }

  onProgress?.(`免密连接成功，正在一键部署 gaotou-ai-vps 到 ${alias}...`);
  await deployDirectServer(store, {
    alias,
    ip: host,
    timezone: input.timezone || "America/Los_Angeles",
    withHy2: Boolean(input.withHy2),
    quotaGb: input.quotaGb,
    resetDay: input.resetDay,
    stage: "all",
  });

  onProgress?.(`部署完成，正在安全导出桌面凭据文件并自动同步 3x-ui 状态...`);
  const exported = await exportDirectDesktopFile(alias, "zh");
  importDesktopExportsIntoStore(store);
  try {
    await fetchXuiLiveSnapshot(store, alias);
  } catch {
    // non-fatal
  }

  onProgress?.(`全部完成：${alias} 已上线`);
  return {
    alias,
    sshConnected: true,
    deployed: true,
    savedPath: exported.savedPath,
  };
}
