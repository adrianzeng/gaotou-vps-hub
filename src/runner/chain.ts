import path from "node:path";
import { fileURLToPath } from "node:url";
import { ChainProtocol, ChainRecord, ChainTestSnapshot, HubStore } from "../store/state.js";
import { isValidAlias } from "../store/ssh-config.js";
import { runBashFile } from "./ssh-exec.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const CHAIN_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;

export interface ManageChainInput {
  action: "create" | "update" | "delete";
  name: string;
  relayAlias: string;
  landingAlias: string;
  protocol?: ChainProtocol;
  relayPort?: number;
  landingPort?: number;
}

export function validateChainInput(input: ManageChainInput): void {
  if (!CHAIN_NAME_RE.test(input.name)) {
    throw new Error(`非法链路名称: ${input.name}（仅允许字母、数字、下划线和连字符）`);
  }
  if (!isValidAlias(input.relayAlias)) {
    throw new Error(`非法中转机别名: ${input.relayAlias}`);
  }
  if (!isValidAlias(input.landingAlias)) {
    throw new Error(`非法落地机别名: ${input.landingAlias}`);
  }
  if (input.relayAlias === input.landingAlias) {
    throw new Error("中转机与落地机不能是同一台服务器");
  }
  for (const [label, p] of [
    ["relayPort", input.relayPort],
    ["landingPort", input.landingPort],
  ] as const) {
    const minPort = label === "landingPort" ? 1 : 1024;
    if (p !== undefined && (!Number.isInteger(p) || p < minPort || p > 65535)) {
      throw new Error(`${label} 必须是 ${minPort}-65535 之间的整数`);
    }
  }
}

export function buildChainScriptArgs(input: ManageChainInput): string[] {
  validateChainInput(input);
  const cmd = input.action === "update" ? "create" : input.action;
  const args = [
    cmd,
    "--name",
    input.name,
    "--relay",
    input.relayAlias,
    "--landing",
    input.landingAlias,
  ];
  if (input.protocol) args.push("--protocol", input.protocol);
  if (input.relayPort) args.push("--relay-port", String(input.relayPort));
  if (input.landingPort) args.push("--landing-port", String(input.landingPort));
  return args;
}

function getChainScriptPath(): string {
  return path.resolve(__dirname, "../../scripts/chain-deploy.sh");
}

function extractLastJson<T>(stdout: string): T {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith("{") && l.endsWith("}"));
  if (lines.length === 0) {
    throw new Error(`链式脚本未返回 JSON 结果: ${stdout.slice(-200)}`);
  }
  return JSON.parse(lines[lines.length - 1]) as T;
}

export async function manageChain(
  store: HubStore,
  input: ManageChainInput
): Promise<{ chain?: ChainRecord; deleted?: boolean; savedPath?: string }> {
  const existing = store.getChain(input.name);
  const resolvedInput: ManageChainInput = {
    ...input,
    relayPort: input.relayPort ?? existing?.relayPort,
    landingPort: input.landingPort ?? existing?.landingPort,
  };
  const args = buildChainScriptArgs(resolvedInput);
  const res = await runBashFile(getChainScriptPath(), args, 180_000);
  if (res.code !== 0) {
    throw new Error(`链式编排失败: ${res.stderr.trim() || res.stdout.trim()}`);
  }

  if (input.action === "delete") {
    store.deleteChain(input.name);
    const remaining = store.listChains().filter((c) => c.relayAlias === input.relayAlias);
    if (remaining.length >= 2) {
      await runBashFile(
        getChainScriptPath(),
        ["merge", "--relay", input.relayAlias, "--names", remaining.map((c) => c.name).join(",")],
        60_000
      ).catch(() => {});
    }
    return { deleted: true };
  }

  const parsed = extractLastJson<{
    relayPort: number;
    landingPort: number;
    whitelistEnabled: boolean;
    savedPath?: string;
  }>(res.stdout);

  // Sync roles in server metadata
  store.upsertServer({ alias: input.relayAlias, role: "relay" });
  store.upsertServer({ alias: input.landingAlias, role: "landing" });

  const chain = store.upsertChain({
    name: input.name,
    relayAlias: input.relayAlias,
    landingAlias: input.landingAlias,
    protocol: input.protocol ?? "vless",
    relayPort: parsed.relayPort,
    landingPort: parsed.landingPort,
    whitelistEnabled: parsed.whitelistEnabled,
  });

  // If this relay now serves >= 2 exits, automatically publish a safe multi-exit merged subscription
  const sameRelayChains = store.listChains().filter((c) => c.relayAlias === input.relayAlias);
  let mergedSavedPath: string | undefined;
  if (sameRelayChains.length >= 2) {
    try {
      const mRes = await runBashFile(
        getChainScriptPath(),
        ["merge", "--relay", input.relayAlias, "--names", sameRelayChains.map((c) => c.name).join(",")],
        60_000
      );
      if (mRes.code === 0) {
        const mj = extractLastJson<{ savedPath?: string }>(mRes.stdout);
        mergedSavedPath = mj.savedPath;
      }
    } catch {
      // non-fatal: single-chain export already succeeded
    }
  }

  return { chain, savedPath: mergedSavedPath ?? parsed.savedPath };
}

export async function testChain(
  store: HubStore,
  name: string
): Promise<ChainTestSnapshot> {
  const chain = store.getChain(name);
  if (!chain) {
    throw new Error(`找不到链式配置: ${name}`);
  }
  if (!chain.landingPort) {
    throw new Error(`链式配置 ${name} 缺少落地端口信息`);
  }

  const res = await runBashFile(
    getChainScriptPath(),
    [
      "test",
      "--relay",
      chain.relayAlias,
      "--landing",
      chain.landingAlias,
      "--relay-port",
      String(chain.relayPort || 10443),
      "--landing-port",
      String(chain.landingPort),
    ],
    60_000
  );

  const testedAt = new Date().toISOString();
  if (res.code !== 0) {
    const failed: ChainTestSnapshot = {
      status: "error",
      testedAt,
      summary: `链路检测失败: ${res.stderr.trim() || res.stdout.trim()}`,
    };
    store.upsertChain({ ...chain, lastTest: failed });
    return failed;
  }

  const parsed = extractLastJson<{
    ok: boolean;
    landingIp: string;
    localToRelayMs: number;
    relayToLandingMs: number;
    exitIp: string;
  }>(res.stdout);

  const snapshot: ChainTestSnapshot = {
    status: parsed.ok ? "healthy" : "error",
    testedAt,
    localToRelayMs: parsed.localToRelayMs,
    relayToLandingMs: parsed.relayToLandingMs,
    exitIp: parsed.exitIp,
    matchesLandingIp: parsed.exitIp === parsed.landingIp,
    summary: parsed.ok
      ? `链路畅通（本机→中转 ${parsed.localToRelayMs}ms，中转→落地 ${parsed.relayToLandingMs}ms，出口 ${parsed.exitIp}）`
      : `中转机无法连通落地机端口 ${chain.landingPort}，请检查防火墙白名单或 3x-ui 入站`,
  };

  store.upsertChain({ ...chain, lastTest: snapshot });
  return snapshot;
}
