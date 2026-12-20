import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseSshConfigContent, removeSshHostBlock } from "../src/store/ssh-config.js";
import { assertNoSecretFields, calcDaysUntilDay, HubStore } from "../src/store/state.js";
import { parseExportMarkdown, importDesktopExportsIntoStore } from "../src/store/desktop-import.js";
import { parseVerifyOutput } from "../src/runner/direct.js";
import { parseTimeWindow, redactIncidentText } from "../src/runner/komari.js";
import { normalizePanelUrl } from "../src/web/server.js";

test("parseSshConfigContent extracts valid hosts and ignores wildcards", () => {
  const sample = `
# gaotou-ai-vps: us-node-01
Host us-node-01
  HostName 203.0.113.10
  Port 23559
  User root
  IdentityFile ~/.ssh/gaotou-ai-vps/us-node-01/id_ed25519

Host *
  ServerAliveInterval 30
`;
  const entries = parseSshConfigContent(sample);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].alias, "us-node-01");
  assert.equal(entries[0].hostName, "203.0.113.10");
  assert.equal(entries[0].port, 23559);
  assert.equal(entries[0].user, "root");
});

test("removeSshHostBlock drops the whole Host block and keeps the others", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gt-sshcfg-test-"));
  const cfg = path.join(tmpDir, "config");
  fs.writeFileSync(
    cfg,
    [
      "# gaotou-ai-vps: us-node-01",
      "Host us-node-01",
      "  HostName 203.0.113.10",
      "  Port 23559",
      "",
      "# gaotou-ai-vps: us-node-02",
      "Host us-node-02",
      "  HostName 203.0.113.20",
      "  Port 23559",
      "",
      "Host *",
      "  ServerAliveInterval 30",
      "",
    ].join("\n"),
    "utf8"
  );

  try {
    const result = removeSshHostBlock("us-node-02", cfg);
    assert.equal(result.removed, true);
    assert.ok(result.backupPath && fs.existsSync(result.backupPath));

    const after = fs.readFileSync(cfg, "utf8");
    assert.equal(/us-node-02/.test(after), false);
    assert.equal(/gaotou-ai-vps: us-node-02/.test(after), false);
    assert.equal(/Host us-node-01/.test(after), true);
    assert.equal(/Host \*/.test(after), true);
    assert.deepEqual(
      parseSshConfigContent(after).map((e) => e.alias),
      ["us-node-01"]
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("removeSshHostBlock refuses to touch a shared Host block", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gt-sshcfg-test-"));
  const cfg = path.join(tmpDir, "config");
  const original = ["Host a b", "  HostName 203.0.113.10", ""].join("\n");
  fs.writeFileSync(cfg, original, "utf8");

  try {
    const result = removeSshHostBlock("a", cfg);
    assert.equal(result.removed, false);
    assert.match(result.reason || "", /共用/);
    assert.equal(fs.readFileSync(cfg, "utf8"), original);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("calcDaysUntilDay handles same-month and cross-month billing dates", () => {
  const dec2 = new Date(2026, 11, 2); // 2026-12-02
  assert.equal(calcDaysUntilDay(6, dec2), 4);
  assert.equal(calcDaysUntilDay(2, dec2), 0);
  assert.equal(calcDaysUntilDay(1, dec2), 30); // Jan 1, 2027
});

test("assertNoSecretFields rejects secret keys before disk persistence", () => {
  assert.throws(() => assertNoSecretFields({ alias: "us1", password: "123" }), /安全拦截/);
  assert.doesNotThrow(() => assertNoSecretFields({ alias: "us1", role: "landing" }));
});

test("HubStore upserts servers and computes snapshot fields", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gt-store-test-"));
  try {
    const store = new HubStore(tmpDir);
    store.upsertServer({
      alias: "us1",
      hostName: "1.2.3.4",
      provider: "英云",
      role: "landing",
      billingDay: 6,
      quotaGb: 1000,
      resetDay: 6,
    });
    store.updateHealth("us1", {
      status: "healthy",
      checkedAt: "2026-12-02T00:00:00Z",
      usedGb: 120,
      summary: "服务正常",
      issues: [],
    });
    const snap = store.getSnapshot(path.join(tmpDir, "nonexistent_ssh_cfg"), new Date(2026, 11, 2));
    assert.equal(snap.servers.length, 1);
    assert.equal(snap.servers[0].daysUntilBilling, 4);
    assert.equal(snap.servers[0].trafficPercent, 12);
    assert.equal(store.deleteServer("us1"), true);
    assert.equal(store.listServers().length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("parseVerifyOutput counts PASS and FAIL lines accurately", () => {
  const sample = `
PASS  服务 x-ui
PASS  UFW 防火墙已启用
FAIL  TCP 端口 443 未监听
验收：2/3 通过
`;
  const parsed = parseVerifyOutput(sample);
  assert.equal(parsed.passCount, 2);
  assert.equal(parsed.failCount, 1);
  assert.equal(parsed.totalCount, 3);
  assert.deepEqual(parsed.issues, ["TCP 端口 443 未监听"]);
});

test("parseExportMarkdown extracts non-sensitive metadata without secrets", () => {
  const md = `
# us-node-01 服务器登录与订阅信息（糕头 AI VPS）
| 项目 | 内容 |
| --- | --- |
| SSH 免密登录 | \`ssh us-node-01\` |
| 服务器 IP | \`203.0.113.10\` |
| 时区 | \`America/Los_Angeles\` |

## 3x-ui 管理面板
| 项目 | 内容 |
| --- | --- |
| 地址 | \`https://203.0.113.10:53998/abc123/\` |
| 用户名 | \`admin\` |
| 密码 | \`supersecret\` |
`;
  const parsed = parseExportMarkdown(md, "/tmp/我的服务器-us-node-01-订阅和账号.md");
  assert.ok(parsed);
  assert.equal(parsed.alias, "us-node-01");
  assert.equal(parsed.ip, "203.0.113.10");
  assert.equal(parsed.panelUrl, "https://203.0.113.10:53998/abc123/");
  assert.equal("password" in parsed, false);
});

test("已删除的别名不会被桌面部署文件自动同步回来", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gt-import-test-"));
  const desktop = path.join(tmpDir, "desktop");
  fs.mkdirSync(desktop);
  fs.writeFileSync(
    path.join(desktop, "我的服务器-us1-订阅和账号.md"),
    "| SSH 免密登录 | `ssh us1` |\n| 服务器 IP | `203.0.113.10` |\n",
    "utf8"
  );

  try {
    const store = new HubStore(path.join(tmpDir, "hub"));
    assert.equal(importDesktopExportsIntoStore(store, desktop).length, 1);
    assert.equal(store.listServers().length, 1);

    assert.equal(store.deleteServer("us1"), true);
    assert.equal(store.isDismissed("us1"), true);
    assert.equal(importDesktopExportsIntoStore(store, desktop).length, 0);
    assert.equal(store.listServers().length, 0);

    assert.equal(importDesktopExportsIntoStore(store, desktop, { includeDismissed: true }).length, 1);
    assert.equal(store.listServers().length, 1);
    assert.equal(store.isDismissed("us1"), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("parseExportMarkdown 兼容 Phase 2 隧道地址字段且不泄露密码", () => {
  const md = `
## 3x-ui 管理面板（仅本机回环 + SSH 隧道访问）
| 项目 | 内容 |
| --- | --- |
| 隧道地址 | \`https://127.0.0.1:53998/randpanel/\` |
| 用户名 | \`u_test\` |
| 密码 | \`secret_pw\` |
`;
  const parsed = parseExportMarkdown(md, "/tmp/我的服务器-us-node-02-订阅和账号.md");
  assert.ok(parsed);
  assert.equal(parsed.alias, "us-node-02");
  assert.equal(parsed.panelUrl, "https://127.0.0.1:53998/randpanel/");
  assert.equal("password" in parsed, false);
});

test("parseTimeWindow 支持 HH:MM 短写法并校验证据范围", () => {
  const ref = new Date(2026, 11, 18, 23, 10, 0, 0);
  const w1 = parseTimeWindow("22:40", "22:55", ref);
  assert.equal(w1.endMs - w1.startMs, 15 * 60_000);

  const w2 = parseTimeWindow("22:40", undefined, ref);
  assert.equal(w2.endMs - w2.startMs, 15 * 60_000);

  assert.throws(() => parseTimeWindow("not-a-time", "22:55", ref));
  assert.throws(() => parseTimeWindow("2026-12-01T00:00:00Z", "2026-12-20T00:00:00Z", ref));
});

test("redactIncidentText 与安全校验拦截敏感信息及非法协议", () => {
  const red = redactIncidentText(
    "url=https://open.feishu.cn/open-apis/bot/v2/hook/abc-123 uuid=0c7a1c4d-fd1c-4ab2-91c4-599c665d7e7e Bearer secretTok"
  );
  assert.equal(red.includes("abc-123"), false);
  assert.equal(red.includes("0c7a1c4d-fd1c-4ab2-91c4-599c665d7e7e"), false);
  assert.equal(red.includes("secretTok"), false);
  assert.ok(red.includes("<REDACTED_WEBHOOK>") && red.includes("<UUID>"));

  assert.equal(normalizePanelUrl("https://127.0.0.1:53998/p/"), "https://127.0.0.1:53998/p/");
  assert.throws(() => normalizePanelUrl("javascript:alert(1)"));
  assert.throws(() => assertNoSecretFields({ nested: { uuid: "1234", apiToken: "tok" } }));
});
