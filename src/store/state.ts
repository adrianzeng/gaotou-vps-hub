import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isValidAlias, readSshConfig } from "./ssh-config.js";

export type ServerRole = "direct" | "relay" | "landing";
export type HealthStatus = "healthy" | "warning" | "error" | "unknown";
export type ChainProtocol = "vless" | "ss" | "socks5";

export interface AiAccessProbe {
  claude: boolean;
  openai: boolean;
  gemini: boolean;
}

export interface HealthSnapshot {
  status: HealthStatus;
  checkedAt: string;
  passCount?: number;
  totalCount?: number;
  usedGb?: number;
  certDaysLeft?: number;
  exitIp?: string;
  aiAccess?: AiAccessProbe;
  summary: string;
  issues: string[];
}

export interface XuiInboundSummary {
  id: number;
  remark: string;
  protocol: string;
  port: number;
  enable: boolean;
  upBytes: number;
  downBytes: number;
  clientCount: number;
}

export interface TelemetryPoint {
  ts: number;
  cpu: number;
  memPct: number;
  swapPct: number;
  diskPct: number;
  netUpBps: number;
  netDownBps: number;
  sockets: number;
}

export interface XuiLiveSnapshot {
  fetchedAt: string;
  cpuPercent?: number;
  cpuCores?: number;
  logicalPro?: number;
  cpuSpeedMhz?: number;
  memUsedMb?: number;
  memTotalMb?: number;
  swapUsedMb?: number;
  swapTotalMb?: number;
  diskUsedGb?: number;
  diskTotalGb?: number;
  netUpBps?: number;
  netDownBps?: number;
  netSentBytes?: number;
  netRecvBytes?: number;
  tcpCount?: number;
  udpCount?: number;
  uptimeSec?: number;
  xrayUptimeSec?: number;
  xrayState?: string;
  xrayVersion?: string;
  appMemMb?: number;
  appThreads?: number;
  history?: TelemetryPoint[];
  inbounds: XuiInboundSummary[];
}

export interface ServerRecord {
  alias: string;
  hostName?: string;
  port?: number;
  user?: string;
  provider?: string;
  role: ServerRole;
  billingDay?: number;
  quotaGb?: number;
  resetDay?: number;
  panelUrl?: string;
  note?: string;
  lastCheck?: HealthSnapshot;
  xuiLive?: XuiLiveSnapshot;
  updatedAt: string;
}

export interface ChainTestSnapshot {
  status: HealthStatus;
  testedAt: string;
  localToRelayMs?: number;
  relayToLandingMs?: number;
  exitIp?: string;
  matchesLandingIp?: boolean;
  summary: string;
}

export interface ChainRecord {
  name: string;
  relayAlias: string;
  landingAlias: string;
  protocol: ChainProtocol;
  relayPort?: number;
  landingPort?: number;
  whitelistEnabled: boolean;
  createdAt: string;
  updatedAt: string;
  lastTest?: ChainTestSnapshot;
}

export interface HubStateSnapshot {
  servers: Array<
    ServerRecord & {
      daysUntilBilling?: number;
      daysUntilReset?: number;
      trafficPercent?: number;
    }
  >;
  chains: ChainRecord[];
  unmanagedSshAliases: string[];
  updatedAt: string;
}

const FORBIDDEN_SECRET_KEYS = new Set([
  "password",
  "passwd",
  "privateKey",
  "private_key",
  "secret",
  "token",
  "apiToken",
  "api_token",
  "apiKey",
  "api_key",
  "managementKey",
  "uuid",
  "subscriptionUrl",
  "subscription_url",
]);

export function assertNoSecretFields(obj: unknown, trail = "root"): void {
  if (!obj || typeof obj !== "object") return;
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => assertNoSecretFields(v, `${trail}[${i}]`));
    return;
  }
  for (const [k, v] of Object.entries(obj)) {
    if (FORBIDDEN_SECRET_KEYS.has(k)) {
      throw new Error(`安全拦截：禁止在本地状态中持久化敏感字段 ${trail}.${k}`);
    }
    assertNoSecretFields(v, `${trail}.${k}`);
  }
}

export function calcDaysUntilDay(dayOfMonth?: number, now = new Date()): number | undefined {
  if (!dayOfMonth || dayOfMonth < 1 || dayOfMonth > 31) return undefined;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const daysInMonth = (y: number, m: number) => new Date(y, m + 1, 0).getDate();

  let targetYear = today.getFullYear();
  let targetMonth = today.getMonth();
  let targetDay = Math.min(dayOfMonth, daysInMonth(targetYear, targetMonth));
  let target = new Date(targetYear, targetMonth, targetDay);

  if (target < today) {
    targetMonth += 1;
    if (targetMonth > 11) {
      targetMonth = 0;
      targetYear += 1;
    }
    targetDay = Math.min(dayOfMonth, daysInMonth(targetYear, targetMonth));
    target = new Date(targetYear, targetMonth, targetDay);
  }

  return Math.round((target.getTime() - today.getTime()) / 86_400_000);
}

export function getDefaultHubDir(): string {
  return process.env.GAOTOU_HUB_DIR || path.join(os.homedir(), ".gaotou-hub");
}

export class HubStore extends EventEmitter {
  readonly hubDir: string;
  readonly serversFile: string;
  readonly chainsFile: string;
  readonly dismissedFile: string;

  constructor(hubDir = getDefaultHubDir()) {
    super();
    this.hubDir = hubDir;
    this.serversFile = path.join(hubDir, "servers.json");
    this.chainsFile = path.join(hubDir, "chains.json");
    this.dismissedFile = path.join(hubDir, "dismissed.json");
  }

  private ensureDir(): void {
    if (!fs.existsSync(this.hubDir)) {
      fs.mkdirSync(this.hubDir, { recursive: true, mode: 0o700 });
    }
  }

  private writeJsonAtomic(filePath: string, data: unknown): void {
    assertNoSecretFields(data);
    this.ensureDir();
    const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, filePath);
  }

  listServers(): ServerRecord[] {
    if (!fs.existsSync(this.serversFile)) return [];
    const raw = JSON.parse(fs.readFileSync(this.serversFile, "utf8")) as ServerRecord[];
    return Array.isArray(raw) ? raw : [];
  }

  /** 用户手动删掉的别名：启动时不再被桌面部署文件自动同步回来 */
  listDismissed(): string[] {
    if (!fs.existsSync(this.dismissedFile)) return [];
    const raw = JSON.parse(fs.readFileSync(this.dismissedFile, "utf8")) as string[];
    return Array.isArray(raw) ? raw.filter((a) => typeof a === "string" && isValidAlias(a)) : [];
  }

  isDismissed(alias: string): boolean {
    return this.listDismissed().includes(alias);
  }

  dismissAlias(alias: string): void {
    const list = this.listDismissed();
    if (list.includes(alias)) return;
    this.writeJsonAtomic(this.dismissedFile, [...list, alias]);
  }

  undismissAlias(alias: string): void {
    const list = this.listDismissed();
    if (!list.includes(alias)) return;
    this.writeJsonAtomic(
      this.dismissedFile,
      list.filter((a) => a !== alias)
    );
  }

  getServer(alias: string): ServerRecord | undefined {
    return this.listServers().find((s) => s.alias === alias);
  }

  upsertServer(
    input: Partial<ServerRecord> & { alias: string },
    sshConfigPath?: string
  ): ServerRecord {
    if (!isValidAlias(input.alias)) {
      throw new Error(`非法 SSH 别名: ${input.alias}`);
    }
    this.undismissAlias(input.alias);
    const list = this.listServers();
    const sshMatch = readSshConfig(sshConfigPath).find((e) => e.alias === input.alias);
    const idx = list.findIndex((s) => s.alias === input.alias);
    const prev = idx >= 0 ? list[idx] : undefined;

    const next: ServerRecord = {
      alias: input.alias,
      hostName: input.hostName ?? prev?.hostName ?? sshMatch?.hostName,
      port: input.port ?? prev?.port ?? sshMatch?.port,
      user: input.user ?? prev?.user ?? sshMatch?.user,
      provider: input.provider ?? prev?.provider,
      role: input.role ?? prev?.role ?? "direct",
      billingDay: input.billingDay ?? prev?.billingDay,
      quotaGb: input.quotaGb ?? prev?.quotaGb,
      resetDay: input.resetDay ?? prev?.resetDay,
      panelUrl: input.panelUrl ?? prev?.panelUrl,
      note: input.note ?? prev?.note,
      lastCheck: input.lastCheck ?? prev?.lastCheck,
      xuiLive: input.xuiLive ?? prev?.xuiLive,
      updatedAt: new Date().toISOString(),
    };

    if (idx >= 0) list[idx] = next;
    else list.push(next);

    this.writeJsonAtomic(this.serversFile, list);
    this.emit("change", { type: "server", alias: next.alias });
    return next;
  }

  updateHealth(alias: string, health: HealthSnapshot): ServerRecord {
    return this.upsertServer({ alias, lastCheck: health });
  }

  deleteServer(alias: string): boolean {
    const list = this.listServers();
    const filtered = list.filter((s) => s.alias !== alias);
    if (filtered.length === list.length) return false;
    this.writeJsonAtomic(this.serversFile, filtered);
    this.dismissAlias(alias);
    this.emit("change", { type: "server", alias, deleted: true });
    return true;
  }

  listChains(): ChainRecord[] {
    if (!fs.existsSync(this.chainsFile)) return [];
    const raw = JSON.parse(fs.readFileSync(this.chainsFile, "utf8")) as ChainRecord[];
    return Array.isArray(raw) ? raw : [];
  }

  getChain(name: string): ChainRecord | undefined {
    return this.listChains().find((c) => c.name === name);
  }

  upsertChain(
    input: Omit<ChainRecord, "createdAt" | "updatedAt"> & { createdAt?: string }
  ): ChainRecord {
    const list = this.listChains();
    const idx = list.findIndex((c) => c.name === input.name);
    const now = new Date().toISOString();
    const prev = idx >= 0 ? list[idx] : undefined;
    const next: ChainRecord = {
      ...prev,
      ...input,
      createdAt: prev?.createdAt ?? input.createdAt ?? now,
      updatedAt: now,
    };
    if (idx >= 0) list[idx] = next;
    else list.push(next);

    this.writeJsonAtomic(this.chainsFile, list);
    this.emit("change", { type: "chain", name: next.name });
    return next;
  }

  deleteChain(name: string): boolean {
    const list = this.listChains();
    const filtered = list.filter((c) => c.name !== name);
    if (filtered.length === list.length) return false;
    this.writeJsonAtomic(this.chainsFile, filtered);
    this.emit("change", { type: "chain", name, deleted: true });
    return true;
  }

  getSnapshot(sshConfigPath?: string, now = new Date()): HubStateSnapshot {
    const sshEntries = readSshConfig(sshConfigPath);
    const sshMap = new Map(sshEntries.map((e) => [e.alias, e]));
    const servers = this.listServers().map((s) => {
      const ssh = sshMap.get(s.alias);
      const usedGb = s.lastCheck?.usedGb;
      const trafficPercent =
        usedGb !== undefined && s.quotaGb && s.quotaGb > 0
          ? Math.min(100, Math.round((usedGb / s.quotaGb) * 1000) / 10)
          : undefined;
      return {
        ...s,
        hostName: s.hostName ?? ssh?.hostName,
        port: s.port ?? ssh?.port,
        user: s.user ?? ssh?.user,
        daysUntilBilling: calcDaysUntilDay(s.billingDay, now),
        daysUntilReset: calcDaysUntilDay(s.resetDay, now),
        trafficPercent,
      };
    });

    const managed = new Set(servers.map((s) => s.alias));
    const unmanagedSshAliases = sshEntries
      .map((e) => e.alias)
      .filter((alias) => !managed.has(alias));

    return {
      servers,
      chains: this.listChains(),
      unmanagedSshAliases,
      updatedAt: now.toISOString(),
    };
  }
}
