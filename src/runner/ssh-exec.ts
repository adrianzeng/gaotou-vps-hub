import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isValidAlias, resolvePortableGitBash } from "../store/ssh-config.js";

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export function toPosixPath(winPath: string): string {
  if (process.platform !== "win32") return winPath;
  const resolved = path.resolve(winPath).replace(/\\/g, "/");
  return resolved.replace(/^([A-Za-z]):/, (_, d: string) => `/${d.toLowerCase()}`);
}

export function resolveBashExecutable(): string {
  if (process.platform === "win32") {
    const bash = resolvePortableGitBash();
    if (!bash) {
      throw new Error(
        "未找到可用的 bash.exe（请安装 Git for Windows 或设置环境变量 GAOTOU_BASH_PATH）"
      );
    }
    return bash;
  }
  return "/usr/bin/env";
}

function killProcessTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // ignore exited process
    }
  }
}

function spawnCapture(
  cmd: string,
  args: string[],
  timeoutMs: number,
  stdinData?: string
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const child = spawn(cmd, args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      killProcessTree(child.pid);
      resolve({
        code: 124,
        stdout,
        stderr: `${stderr}\n[timeout after ${timeoutMs}ms]`.trim(),
        durationMs: Date.now() - start,
      });
    }, timeoutMs);

    child.stdout.on("data", (d: Buffer) => {
      stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString("utf8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      resolve({
        code: code ?? 1,
        stdout,
        stderr,
        durationMs: Date.now() - start,
      });
    });

    if (stdinData !== undefined) {
      child.stdin.write(stdinData);
    }
    child.stdin.end();
  });
}

export async function runBashFile(
  scriptPath: string,
  scriptArgs: string[],
  timeoutMs = 180_000
): Promise<ExecResult> {
  if (!fs.existsSync(scriptPath)) {
    throw new Error(`脚本不存在: ${scriptPath}`);
  }
  const posixScript = toPosixPath(scriptPath);
  if (process.platform === "win32") {
    const bash = resolveBashExecutable();
    return spawnCapture(bash, ["-l", posixScript, ...scriptArgs], timeoutMs);
  }
  return spawnCapture("bash", [posixScript, ...scriptArgs], timeoutMs);
}

export async function runSshScript(
  alias: string,
  remoteBashScript: string,
  timeoutMs = 30_000
): Promise<ExecResult> {
  if (!isValidAlias(alias)) {
    throw new Error(`非法 SSH 别名: ${alias}`);
  }

  // Write a tiny local wrapper script to avoid Windows shell quote stripping
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gt-hub-"));
  const wrapper = path.join(tmpDir, "run.sh");
  const payload = path.join(tmpDir, "remote.sh");
  try {
    fs.writeFileSync(payload, remoteBashScript.replace(/\r\n/g, "\n"), { mode: 0o600 });
    const wrapperBody = [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      `ssh -o BatchMode=yes -o ConnectTimeout=12 "${alias}" "bash -s" < "${toPosixPath(payload)}"`,
      "",
    ].join("\n");
    fs.writeFileSync(wrapper, wrapperBody, { mode: 0o700 });
    return await runBashFile(wrapper, [], timeoutMs);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
