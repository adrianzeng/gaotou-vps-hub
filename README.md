# Gaotou VPS Hub

**面向跨境电商、外贸独立站、出海运营与海外 AI 办公的多机运维与网络隧道可视化中枢（MCP-Ready）**

> 本项目为 [**gaotou-ai-vps**](https://github.com/adrianzeng/gaotou-ai-vps) 的官方姊妹篇：
> - **单台海外云主机自动化部署** → 使用 `gaotou-ai-vps`
> - **多台海外云主机集中监控、固定出口隔离、多出口隧道拓扑编排与 AI 协同运维** → 使用 **`gaotou-vps-hub`**

---

## 为什么做这个工具？（高价值出海业务痛点）

对于跨境电商卖家（Amazon / Shopify / TikTok Shop / Meta & Google 广告投放）、外贸独立站团队以及重度海外 AI 办公用户，当业务扩展到 **2~5 台海外云主机**时，会立刻面临四个棘手问题：

1. **固定纯净出口与防关联隔离**：跨境店铺后台、广告账户与海外 AI 平台极度看重 IP 纯净度与稳定性。随机负载均衡会让同一个业务会话在多个 IP 间横跳触发风控；你需要的是**「1 个低延迟近端入口 → 多个独立固定原生出口」**，平时 100% 锁死主出口 IP，仅在整机宕机时自动主备切换（`Fallback`），或按店铺/业务清晰分流。
2. **多机资产失控与忘续费停服**：分散在不同云厂商的月付主机，很容易因为漏续费被删机或月流量耗尽导致业务突然中断。
3. **黑盒命令行运维门槛高**：非专职运维人员面对多台 Linux 主机、证书续期、端口转发与故障定位，往往无从下手，不知道何时该让 AI 介入排查。
4. **外网出口验真与团队分享泄露风险**：开着客户端以为走了海外纯净住宅 IP，实际上规则漏配或断线回了本地直连；截图给同事或社群交流时又容易把真实服务器 IP 暴露出去。

**Gaotou VPS Hub 的核心理念：AI 通过 MCP 动手干活，人类看可视化面板掌握全局。**
<img width="1288" height="914" alt="image" src="https://github.com/user-attachments/assets/2cde31fd-c040-4e5f-8e02-f4cee0e1e0e1" />
<img width="1275" height="433" alt="image" src="https://github.com/user-attachments/assets/91d29b0d-4e2e-47ed-8f72-07f0fe84b0bf" />


---

## 核心特性（v1.0.0）

- **单机资产与实时遥测仪表盘（免常驻探针）**
  - 一屏汇总每台主机的 **月付续费倒计时（≤5 天高亮预警）**、**月流量消耗与重置日**、**Let's Encrypt IP 证书剩余有效期** 与 **远端 AI 平台可达性自检（Claude / OpenAI / Gemini）**。
  - 节点机直连后台官方 Bearer API，中转机自动回退原生 Linux `/proc` 采集，统一呈现 **CPU / 内存 / 交换空间 / 存储 / 整体网速双线图 / TCP&UDP 连接数 / 运行时间** 实时趋势曲线，支持直接在面板启停入站服务，服务器端零重型探针负担。
- **「1 入口 → 多出口」可视化分叉网络拓扑**
  - 同一中转入口机下挂载的 1~3 台海外落地机自动聚合成一张树状分叉拓扑图，实时显示每条分支的端口、两跳延迟与最终出口 IP。
  - 一键打通中转机内核级持久化转发（落地机零改动、全程端到端加密），并在中转机 `2096` 端口签发正规受信任 IP 证书托管 `https://` 订阅（国内直连近端入口秒拉）；挂载 ≥2 个出口时自动合成**同 IP 优先的 `Fallback` 安全多出口合集订阅**。
- **本机出口验真 & 一键全局 IP 脱敏截图**
  - 顶部内嵌纯浏览器直连的 Net.Coffee 动态出口 IP 卡片（22 种风格 + 42 种贴图印章），专门验证本机出口是否真实生效，点击直达完整防泄露检测。
  - 顶栏配备 **「👁 隐藏 IP」** 全局脱敏开关，一键把整页所有 IP 脱敏为 `前两段.*.*` 并自动遮罩外部出口卡片，安心截图汇报或分享。
- **不内置大模型，标准 MCP 接口兼容所有主流 AI 客户端**
  - 原生支持 `stdio` MCP 协议，兼容 DeepSeek / WorkBuddy / DSH 等国产工具以及 Claude Code / Codex / Antigravity / Cursor；起步用国产工具配通网络，后续零成本无缝切换任意客户端。
- **极简书签复用，不重造终端轮子**
  - 直接复用本机 `~/.ssh/config` 与 `gaotou-ai-vps` 桌面导出文件（启动自动同步非敏感元数据），需要命令行时一键唤起系统自带终端。

---

## 安全铁律

- **仅本机监听**：Web 状态面板严格绑定 `127.0.0.1`，绝不暴露至公网。
- **零敏感落盘**：`~/.gaotou-hub/{servers,chains}.json` 内置敏感字段拦截器，严禁写入密码、私钥、Token、UUID 或订阅地址。
- **零明文回显**：MCP 工具与脚本 `stdout` 绝不向大模型或终端日志打印任何凭据；订阅与连接信息仅写入本机权限 `600` 的桌面文件，后台 API 令牌仅缓存在内存中。

---

## 快速开始

### 环境要求
- **Node.js** `>= 20`（推荐 Node 22 / 24 LTS）
- **OpenSSH** 与 **Bash**（macOS / Linux 原生自带；Windows 需安装 Git for Windows 或 PortableGit）
- 建议将姊妹篇 [**gaotou-ai-vps**](https://github.com/adrianzeng/gaotou-ai-vps) 克隆在同级目录（用于解锁 Web 端一键免密接入、单机全量部署与空白中转机自动签发 IP 证书；若只做多机监控与已有主机拓扑编排，也可独立运行）：

```bash
# 推荐目录布局（同级放置姊妹篇仓库）
git clone https://github.com/adrianzeng/gaotou-ai-vps.git
git clone https://github.com/adrianzeng/gaotou-vps-hub.git

cd gaotou-vps-hub
npm install
npm run build
```

*(如果 `gaotou-ai-vps` 放在自定义路径，设置环境变量 `GAOTOU_AI_VPS_DIR=/your/path/to/gaotou-ai-vps` 即可。)*

### 1. 启动本地可视化状态面板
```bash
npm run start:web
```
浏览器打开 `http://127.0.0.1:3789`（可通过 `--port` 或 `GAOTOU_HUB_PORT` 修改端口）。

### 2. 接入任意支持 MCP 的 AI 客户端
在你的 AI 客户端 MCP 配置文件中添加以下条目（将路径替换为本机实际路径）：

```json
{
  "mcpServers": {
    "gaotou-vps-hub": {
      "command": "node",
      "args": ["/path/to/gaotou-vps-hub/dist/index.js"]
    }
  }
}
```

> 默认启动模式会同时提供 MCP `stdio` 接口并在 `http://127.0.0.1:3789` 启动状态面板（若面板已在运行则自动复用端口）。AI 每次调用 MCP 工具后，页面通过 SSE 实时刷新状态。

---

## 内置 8 个 MCP 工具

| 工具名 | 作用 |
| :--- | :--- |
| `list_servers` | 列出所有纳管主机（含续费倒计时、月流量进度、健康度）与链式拓扑，自动同步桌面导出元数据 |
| `upsert_server` | 纳管或更新主机元数据（服务商、角色、月付续费日、月流量配额、后台入口地址） |
| `check_server_health` | 按角色执行按需只读体检（节点机支持全量 28 项校验 + AI 可达性自检；中转机查内核转发与规则） |
| `deploy_server` | 调用姊妹篇 `gaotou-ai-vps` 脚本执行单机全量部署或单阶段修复 |
| `manage_chain` | 创建 / 更新 / 拆除服务端无损转发链路，在中转机托管正规 HTTPS 订阅，多出口时自动合成安全 `Fallback` 合集订阅 |
| `test_chain` | 分段实测「本机 → 中转入口 → 落地出口」延迟与最终出口 IP，实时同步拓扑图 |
| `export_client_config` | 将凭据安全导出至本机权限 `600` 的桌面文件（MCP 仅返回文件路径，绝不回显明文） |
| `export_incident_window` | 按时间窗只读导出 Komari 探针时序指标与目标节点 Xray/3x-ui 脱敏日志切片 |

---

## 开发与验证

```bash
npm run typecheck
npm test
npm run build
```

## License

[MIT](./LICENSE)
