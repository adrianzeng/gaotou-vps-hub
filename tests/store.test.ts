import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseSshConfigContent } from "../src/store/ssh-config.js";
import { assertNoSecretFields, calcDaysUntilDay, HubStore } from "../src/store/state.js";
import { parseExportMarkdown } from "../src/store/desktop-import.js";
import { parseVerifyOutput } from "../src/runner/direct.js";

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
