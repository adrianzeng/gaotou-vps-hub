import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

export interface SshHostEntry {
  alias: string;
  hostName: string;
  port: number;
  user: string;
  identityFile?: string;
}

export const ALIAS_RE = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;

export function isValidAlias(alias: string): boolean {
  return ALIAS_RE.test(alias);
}

export function getDefaultSshConfigPath(): string {
  return path.join(os.homedir(), ".ssh", "config");
}

export function parseSshConfigContent(content: string): SshHostEntry[] {
  const entries: SshHostEntry[] = [];
  let current: Partial<SshHostEntry>[] = [];

  const flush = () => {
    for (const item of current) {
      if (item.alias && item.hostName && isValidAlias(item.alias)) {
        entries.push({
          alias: item.alias,
          hostName: item.hostName,
          port: item.port ?? 22,
          user: item.user ?? "root",
          identityFile: item.identityFile,
        });
      }
    }
    current = [];
  };

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;

    const match = line.match(/^(\S+)\s+(.+)$/);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const value = match[2].trim();

    if (key === "host") {
      flush();
      const patterns = value.split(/\s+/).filter((p) => p && !/[*?!]/.test(p));
      current = patterns.map((alias) => ({ alias }));
      continue;
    }

    if (current.length === 0) continue;

    for (const item of current) {
      if (key === "hostname") item.hostName = value;
      else if (key === "port") {
        const parsed = Number.parseInt(value, 10);
        if (Number.isFinite(parsed) && parsed > 0 && parsed <= 65535) {
          item.port = parsed;
        }
      } else if (key === "user") item.user = value;
      else if (key === "identityfile") item.identityFile = value;
    }
  }

  flush();
  return entries;
}

export function readSshConfig(configPath = getDefaultSshConfigPath()): SshHostEntry[] {
  if (!fs.existsSync(configPath)) return [];
  const raw = fs.readFileSync(configPath, "utf8");
  return parseSshConfigContent(raw);
}

export function findSshHost(
  alias: string,
  configPath = getDefaultSshConfigPath()
): SshHostEntry | undefined {
  return readSshConfig(configPath).find((e) => e.alias === alias);
}

export interface SshHostRemovalResult {
  removed: boolean;
  backupPath?: string;
  reason?: string;
}

/**
 * 从 ~/.ssh/config 里删掉 `Host <alias>` 整段（含紧贴其上的注释），
 * 否则删掉面板卡片后该别名会继续出现在「尚未纳管」提示里。
 * 只删独占一个 Host 段的别名；与其他主机共用段时一律不动。
 */
export function removeSshHostBlock(
  alias: string,
  configPath = getDefaultSshConfigPath()
): SshHostRemovalResult {
  if (!isValidAlias(alias)) {
    throw new Error(`非法 SSH 别名: ${alias}`);
  }
  if (!fs.existsSync(configPath)) {
    return { removed: false, reason: "本机没有 ~/.ssh/config，无需处理" };
  }

  const raw = fs.readFileSync(configPath, "utf8");
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const kept: string[] = [];
  let dropping = false;
  let found = false;
  let shared = false;

  for (const line of raw.split(/\r?\n/)) {
    const bare = line.replace(/#.*$/, "").trim();
    const hostMatch = bare.match(/^host\s+(.+)$/i);

    if (hostMatch) {
      const patterns = hostMatch[1].trim().split(/\s+/).filter(Boolean);
      dropping = patterns.length === 1 && patterns[0] === alias;
      if (dropping) {
        found = true;
        while (kept.length > 0 && /^#/.test(kept[kept.length - 1])) kept.pop();
        continue;
      }
      if (patterns.includes(alias)) shared = true;
      kept.push(line);
      continue;
    }

    if (/^match\s/i.test(bare)) {
      dropping = false;
      kept.push(line);
      continue;
    }

    if (!dropping) kept.push(line);
  }

  if (!found) {
    return {
      removed: false,
      reason: shared
        ? `别名 ${alias} 与其他主机共用同一个 Host 段，为避免误删未做改动`
        : `~/.ssh/config 里没有找到 Host ${alias} 段`,
    };
  }

  const backupPath = `${configPath}.gaotou-bak`;
  fs.copyFileSync(configPath, backupPath);

  const mode = fs.statSync(configPath).mode;
  const tmp = `${configPath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, kept.join(eol).replace(/\s+$/, "") + eol, { mode });
  fs.renameSync(tmp, configPath);

  return { removed: true, backupPath };
}

export function resolvePortableGitBash(): string | undefined {
  const candidates = [
    process.env.GAOTOU_BASH_PATH,
    path.join(os.homedir(), ".local", "dsh-tools", "PortableGit", "bin", "bash.exe"),
    "C:\\Program Files\\Git\\bin\\bash.exe",
    "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
    path.join(os.homedir(), "AppData", "Local", "Programs", "Git", "bin", "bash.exe"),
  ].filter((p): p is string => Boolean(p));

  return candidates.find((p) => fs.existsSync(p));
}

export function openSystemTerminal(alias: string): { launched: boolean; command: string } {
  if (!isValidAlias(alias)) {
    throw new Error(`非法 SSH 别名: ${alias}`);
  }

  const platform = process.platform;
  if (platform === "win32") {
    const bash = resolvePortableGitBash();
    if (bash) {
      // Use cmd /c start to reliably open a visible independent terminal window without PowerShell quote stripping
      const child = spawn(
        "cmd.exe",
        ["/c", "start", `SSH - ${alias}`, bash, "-lc", `ssh ${alias}; exec bash`],
        { detached: true, stdio: "ignore", windowsVerbatimArguments: false }
      );
      child.unref();
    } else {
      const child = spawn(
        "cmd.exe",
        ["/c", "start", `SSH - ${alias}`, "powershell.exe", "-NoExit", "-Command", `ssh ${alias}`],
        { detached: true, stdio: "ignore" }
      );
      child.unref();
    }
    return { launched: true, command: `ssh ${alias}` };
  }

  if (platform === "darwin") {
    const script = `tell application "Terminal" to do script "ssh ${alias}"`;
    const child = spawn("osascript", ["-e", script], { detached: true, stdio: "ignore" });
    child.unref();
    return { launched: true, command: `ssh ${alias}` };
  }

  const child = spawn("x-terminal-emulator", ["-e", "ssh", alias], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();
  return { launched: true, command: `ssh ${alias}` };
}
