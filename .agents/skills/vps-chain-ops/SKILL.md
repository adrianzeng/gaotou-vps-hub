---
name: vps-chain-ops
description: >-
  Troubleshooting and implementation runbook for gaotou-vps-hub across Windows
  PowerShell/PortableGit, remote Linux VPS nftables forwarding, 3x-ui v3.8.5
  Bearer API, and Clash/Shadowrocket HTTPS subscription generation. Use when
  editing scripts/chain-deploy.sh, src/runner/*, or debugging SSH/YAML/3x-ui
  issues on Windows or Ubuntu/Debian servers.
---

# VPS 链式运维与跨平台防坑手册

## 1. Windows PowerShell + PortableGit Bash 铁律
- **绝不在 PowerShell `-lc '...'` 或 `node -e '...'` 中嵌套双引号**：PowerShell 5.1 会剥离单引号内的双引号，复杂命令一律写成独立脚本文件或通过 `stdin` 管道执行。
- **经 `ssh` 向远端传多行/带引号 Python 一律 Base64 编码**：禁止 `ssh host "python3 -c '...'"`（PowerShell 5.1 会吃掉内部双引号导致 `SyntaxError`）；先 `[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(@' ... '@))`，再用 `ssh host "echo $b64 | base64 -d | python3 -"`。
- **开启 Clash TUN 时严禁在本机测域名真实 IP 或双网卡分流**：Clash Fake-IP 会把域名解析成 `198.18.x.x`，`curl --interface` 在 Strict Route 下会 `curl (28)` 超时；域名真实 IP 核验必须在远端 VPS 上解析，测速 A/B 对比有线与 Wi-Fi 时必须物理拔掉另一条线。
- **路径转换**：传给 PortableGit `bash.exe` 的所有 Windows 路径（如 `--password-file`、`--key`）必须先经 `toPosixPath()` 转换为 `/c/...`。
- **弹出独立终端**：Windows 端用 `cmd.exe /c start "Title" <bash/powershell>`，避免 `Start-Process -ArgumentList` 嵌套引号闪退。
- **非交互后台会话**：不可调用 `--password-dialog`（WinForms 弹窗不可见），改用终端 `--password-prompt` 或 Web 端 `0600` 用完即焚 `--password-file`。

## 2. Shell / JS 内嵌脚本防坑
- **Heredoc 一律加单引号 `<<'PY'`**：禁止使用不带引号的 `<<PY`，防止 Bash 把 Markdown 反引号或 `$var` 当命令替换吃空内容；外部变量全部通过命令行参数 `python3 - $(printf '%q ' ...)` 传入。
- **禁止双 `stdin` 重定向冲突**：同一条 `ssh` 命令不可同时使用 `< data.json` 和 `<<'PY'`；需要传数据时先独立写入远端 `0600` 临时文件，读完立即 `unlink`。
- **TS/JS 内嵌 Python/Bash 源码必须用 `String.raw`**：防止 `\d`、`\"` 被 JS 模板字符串吞掉反斜杠。
- **跨国 SSH 防闪断**：脚本 `SSH_OPTS` 默认包含 `-o BatchMode=yes -o ConnectTimeout=15 -o ConnectionAttempts=3`。

## 3. Linux 中转机（`nftables` + UFW）规范
- `nft add rule` 的 `comment` 含冒号等字符时必须显式包在双引号内：`f'"{TAG}"'`。
- 精简 VPS 镜像未必预装 `ufw`，调用前必须 `shutil.which("ufw")` 判空；若 UFW 激活，除放行转发端口与 `2096` 外，须确保 `/etc/default/ufw` 中 `DEFAULT_FORWARD_POLICY="ACCEPT"` 并 `ufw reload`。
- 开启 `net.ipv4.ip_forward=1` 并持久化 `/etc/sysctl.d/99-gaotou-forward.conf` 与 `/etc/nftables.d/gaotou-chain.nft`。

## 4. 3x-ui v3.8.5 API 与 Clash YAML 生成
- **3x-ui 认证**：v3.8.5 `/login` 带 CSRF 防护，统一通过免密 SSH 调用 `/usr/local/x-ui/x-ui setting -getApiToken -tokenName gaotou-vps-hub` 获取官方 `Bearer` Token（仅存内存，并用 `inflightSessions` 对并发请求去重防 SQLite 锁冲突）。
- **YAML 合成**：禁止用正则往 Clash YAML 插入缩进文本；必须用 `PyYAML`（`yaml.safe_load` → 深拷贝原 Reality 节点对象只改 `name/server/port` → `yaml.safe_dump` → `yaml.safe_load` 反向校验），以完整保留缩进一致性与后量子字段（如 `support-x25519mlkem768`）。

## 5. 发布与验收最小清单
1. `npm run typecheck && npm test && npm run build` 全绿；
2. 停旧进程、启新版 `127.0.0.1:3789`，确认 `/api/state` 返回 `200`；
3. 链式托管订阅从本机实测：`clash.yaml` 与 `sub` 返回 `HTTP 200`、正文非空、`yaml.safe_load` 合法、根路径 `/` 返回 `404`；
4. 中转机 `POST /check` 返回 `healthy`、`POST /xui` 返回真实 CPU/内存与转发规则。
