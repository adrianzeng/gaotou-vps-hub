const ROLE_LABELS = { direct: "直连节点", relay: "中转入口", landing: "双ISP落地" };
const COFFEE_STYLES = [
  ["galaxy", "星河（Galaxy）"],
  ["aurora", "极光（Aurora）"],
  ["terminal", "终端黑客（Terminal）"],
  ["cyber", "赛博朋克（Cyber）"],
  ["neon", "霓虹（Neon）"],
  ["meteor", "流星雨（Meteor）"],
  ["starry", "星空（Starry）"],
  ["laser", "镭射（Laser）"],
  ["ocean", "深海（Ocean）"],
  ["passport", "护照金（Passport）"],
  ["minimal", "极简（Minimal）"],
  ["vapor", "蒸汽波（Vapor）"],
  ["pixel", "像素（Pixel）"],
  ["sunset", "日落（Sunset）"],
  ["firefly", "萤火（Firefly）"],
  ["rainy", "雨夜（Rainy）"],
  ["snowy", "雪景（Snowy）"],
  ["paper", "牛皮纸（Paper）"],
  ["cafe", "咖啡馆（Cafe）"],
  ["bubble", "气泡（Bubble）"],
  ["anime-sky", "二次元晴空"],
  ["anime-pink", "樱花粉"],
];

const COFFEE_STICKERS = [
  ["ghost", "👻 幽灵"],
  ["none", "无贴图"],
  ["rainbow", "🌈 彩虹"],
  ["sakura", "🌸 樱花"],
  ["rocket", "🚀 火箭"],
  ["fire", "🔥 火焰"],
  ["light", "⚡ 闪电"],
  ["alien", "👾 外星人"],
  ["robot", "🤖 机器人"],
  ["dragon", "🐉 龙"],
  ["dino", "🦖 恐龙"],
  ["shark", "🦈 鲨鱼"],
  ["skull", "💀 骷髅"],
  ["ufo", "🛸 UFO"],
  ["crown", "👑 皇冠"],
  ["trophy", "🏆 奖杯"],
  ["cat", "🐱 猫咪"],
  ["fox", "🦊 狐狸"],
  ["unicorn", "🦄 独角兽"],
  ["panda", "🐼 熊猫"],
  ["moon", "🌙 月亮"],
  ["sparkle", "🌟 星星"],
  ["gem", "💎 钻石"],
  ["coffee", "☕ 咖啡"],
  ["st-vip", "印章 · VIP"],
  ["st-ok", "印章 · YES"],
  ["st-boss", "印章 · BOSS"],
  ["st-cof", "印章 · COF"],
  ["st-ns", "印章 · NODESEEK"],
  ["st-lnx", "印章 · LINUX"],
  ["st-code", "印章 · 来了老弟"],
  ["st-dev", "印章 · DEVELOPER"],
  ["st-pass", "印章 · PASSED"],
  ["st-666", "印章 · 666"],
  ["st-secret", "印章 · 绝密"],
  ["st-good", "印章 · 好评+1"],
  ["st-3net", "印章 · 三网优化"],
  ["st-gen2", "印章 · GEN2"],
  ["st-cn2", "印章 · CN2"],
  ["st-9929", "印章 · 9929"],
  ["st-cmin2", "印章 · CMIN2"],
  ["st-dmit", "印章 · DMIT"],
];

let currentState = null;
const maskedIps = new Set();
let globalHideIp = localStorage.getItem("gaotou_hide_ips") === "1";
let pollTimer = null;
let pollBusy = false;

function escHtml(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeHttpUrl(raw) {
  if (!raw) return "";
  try {
    const u = new URL(String(raw));
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : "";
  } catch {
    return "";
  }
}

function maskIpv4(text, force = false) {
  if (!text) return text;
  if (!globalHideIp && !force) return String(text);
  return String(text).replace(/\b(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}\b/g, "$1.$2.*.*");
}

function syncGlobalPrivacyUi() {
  const btn = document.getElementById("btn-toggle-ip-mask");
  const img = document.getElementById("coffee-embed-img");
  const mask = document.getElementById("coffee-privacy-mask");
  if (btn) {
    btn.textContent = globalHideIp ? "🙈 IP 已脱敏" : "👁 隐藏 IP";
    btn.classList.toggle("btn-privacy-on", globalHideIp);
  }
  if (img) img.classList.toggle("coffee-img-blurred", globalHideIp);
  if (mask) mask.classList.toggle("hidden", !globalHideIp);
}

function showToast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => el.classList.add("hidden"), 3200);
}

function setProgress(step, active) {
  const banner = document.getElementById("progress-banner");
  const text = document.getElementById("progress-text");
  if (active && step) {
    text.textContent = step;
    banner.classList.remove("hidden");
  } else {
    banner.classList.add("hidden");
  }
}

function fmtBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(2)} KB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(2)} MB`;
  return `${(n / 1073741824).toFixed(2)} GB`;
}

function fmtSpeed(bps) {
  return `${fmtBytes(bps)}/s`;
}

function fmtUptime(sec) {
  if (!sec || sec <= 0) return null;
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${Math.max(1, m)}m`;
}

async function apiReq(url, method = "POST", body) {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function copyAiPrompt(text) {
  await navigator.clipboard.writeText(text);
  showToast("已复制排障指令，直接粘贴发给你的 AI 工具即可");
}

/* ---------- Smooth SVG Area Sparkline Generator (3x-ui style) ---------- */
function buildSparkSvg(values, opts = {}) {
  const { color = "#3b82f6", height = 54, dashedAvg = true, secondValues = null, secondColor = "#94a3b8", floor = 1 } = opts;
  const w = 300;
  const h = height;
  const padY = 5;
  const arr = values && values.length > 0 ? values : [0];
  const padded = arr.length === 1 ? [arr[0], arr[0]] : arr;
  const allVals = secondValues && secondValues.length > 0 ? [...padded, ...secondValues] : padded;
  const peak = Math.max(...allVals, 0);
  const low = Math.min(...allVals);
  // 自适应纵轴：按本卡峰值放大 1.35 倍，平稳值不会把下方填成一整块色块
  const ceilVarying = Math.max(peak * 1.35, floor);
  // 数值完全平稳时只留一条居中的线，不画面积填充，避免读成"进度条"
  const flat = peak - low <= ceilVarying * 0.02;
  const ceil = flat ? Math.max(peak * 2, floor) : ceilVarying;

  const toPoints = (series) =>
    series.map((v, i) => {
      const x = (i / Math.max(1, series.length - 1)) * w;
      const ratio = Math.max(0, Math.min(1, v / ceil));
      const y = h - padY - ratio * (h - padY * 2);
      return [Number(x.toFixed(1)), Number(y.toFixed(1))];
    });

  const pts1 = toPoints(padded);
  const line1 = pts1.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x},${y}`).join(" ");
  const area1 = `${line1} L${w},${h} L0,${h} Z`;
  const gradId = `g_${Math.random().toString(36).slice(2, 8)}`;

  let avgLine = "";
  if (dashedAvg) {
    const avg = padded.reduce((a, b) => a + b, 0) / padded.length;
    const avgY = (h - padY - Math.min(1, avg / ceil) * (h - padY * 2)).toFixed(1);
    avgLine = `<line x1="0" y1="${avgY}" x2="${w}" y2="${avgY}" stroke="rgba(148,163,184,0.28)" stroke-width="1" stroke-dasharray="3,3" />`;
  }

  let secondPath = "";
  if (secondValues && secondValues.length > 0) {
    const p2Src = secondValues.length === 1 ? [secondValues[0], secondValues[0]] : secondValues;
    const pts2 = toPoints(p2Src);
    const line2 = pts2.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x},${y}`).join(" ");
    secondPath = `<path d="${line2}" fill="none" stroke="${secondColor}" stroke-width="1.5" opacity="0.85" />`;
  }

  return `
    <svg class="${height > 80 ? "spark-svg-lg" : "spark-svg"}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
      <defs>
        <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${color}" stop-opacity="0.11" />
          <stop offset="100%" stop-color="${color}" stop-opacity="0" />
        </linearGradient>
      </defs>
      ${avgLine}
      ${flat ? "" : `<path d="${area1}" fill="url(#${gradId})" />`}
      <path d="${line1}" fill="none" stroke="${color}" stroke-width="1.8" />
      ${secondPath}
    </svg>
  `;
}

/* ---------- Net.Coffee Local Exit IP Card (pure browser direct request) ---------- */
function setCoffeeVerdict(ok) {
  const el = document.getElementById("coffee-verdict");
  el.className = `coffee-verdict ${ok ? "coffee-verdict-ok" : "coffee-verdict-err"}`;
  el.textContent = ok
    ? "✔ 卡片加载正常 · 本机代理已生效"
    : "✖ 卡片加载失败 · 本机代理可能未生效";
}

function updateCoffeeCardImg(bust = false) {
  const style = document.getElementById("coffee-style-select").value || "galaxy";
  const sticker = document.getElementById("coffee-sticker-select").value || "ghost";
  localStorage.setItem("gaotou_coffee_style", style);
  localStorage.setItem("gaotou_coffee_sticker", sticker);

  const img = document.getElementById("coffee-embed-img");
  const fb = document.getElementById("coffee-fallback");

  fb.classList.add("hidden");
  img.classList.remove("hidden");

  img.onload = () => {
    fb.classList.add("hidden");
    img.classList.remove("hidden");
    setCoffeeVerdict(true);
  };
  img.onerror = () => {
    img.classList.add("hidden");
    fb.classList.remove("hidden");
    setCoffeeVerdict(false);
  };

  const params = new URLSearchParams({ style, w: "480" });
  if (sticker && sticker !== "none") params.set("sticker", sticker);
  if (bust) params.set("t", String(Date.now()));
  img.src = `https://card.net.coffee/v1/card.svg?${params.toString()}`;
}

function initCoffeeCard() {
  const styleSelect = document.getElementById("coffee-style-select");
  const stickerSelect = document.getElementById("coffee-sticker-select");
  const savedStyle = localStorage.getItem("gaotou_coffee_style") || "galaxy";
  const savedSticker = localStorage.getItem("gaotou_coffee_sticker") || "ghost";

  for (const [id, label] of COFFEE_STYLES) {
    const opt = document.createElement("option");
    opt.value = id;
    opt.textContent = label;
    if (id === savedStyle) opt.selected = true;
    styleSelect.appendChild(opt);
  }
  for (const [id, label] of COFFEE_STICKERS) {
    const opt = document.createElement("option");
    opt.value = id;
    opt.textContent = label;
    if (id === savedSticker) opt.selected = true;
    stickerSelect.appendChild(opt);
  }

  styleSelect.onchange = () => updateCoffeeCardImg(false);
  stickerSelect.onchange = () => updateCoffeeCardImg(false);
  document.getElementById("btn-random-coffee").onclick = () => {
    const pickStyle = COFFEE_STYLES[Math.floor(Math.random() * COFFEE_STYLES.length)][0];
    const realStickers = COFFEE_STICKERS.filter(([id]) => id !== "none");
    const pickSticker = realStickers[Math.floor(Math.random() * realStickers.length)][0];
    styleSelect.value = pickStyle;
    stickerSelect.value = pickSticker;
    updateCoffeeCardImg(false);
  };
  document.getElementById("btn-refresh-coffee").onclick = () => {
    updateCoffeeCardImg(true);
    showToast("已刷新本机出口 IP 卡片");
  };

  // 默认折叠成一行结论，需要看卡片细节时再展开
  const body = document.getElementById("coffee-body");
  const toggle = document.getElementById("btn-toggle-coffee");
  const applyExpanded = (expanded) => {
    body.classList.toggle("hidden", !expanded);
    toggle.textContent = expanded ? "收起卡片 ▴" : "展开卡片 ▾";
    localStorage.setItem("gaotou_coffee_expanded", expanded ? "1" : "0");
  };
  toggle.onclick = () => applyExpanded(body.classList.contains("hidden"));
  applyExpanded(localStorage.getItem("gaotou_coffee_expanded") === "1");

  updateCoffeeCardImg(false);
}

function renderOverallBadge(state) {
  const badge = document.getElementById("overall-badge");
  const allHealth = [
    ...state.servers.map((s) => s.lastCheck?.status || "unknown"),
    ...state.chains.map((c) => c.lastTest?.status || "unknown"),
  ];
  if (allHealth.length === 0) {
    badge.className = "badge badge-neutral";
    badge.textContent = "待纳管服务器";
    return;
  }
  if (allHealth.includes("error")) {
    badge.className = "badge badge-err";
    badge.textContent = "存在异常 · 建议排查";
  } else if (allHealth.includes("warning") || allHealth.includes("unknown")) {
    badge.className = "badge badge-warn";
    badge.textContent = "部分待体检或需注意";
  } else {
    badge.className = "badge badge-ok";
    badge.textContent = `全部健康（${state.servers.length} 台机 · ${state.chains.length} 条链）`;
  }
}

function renderUnmanagedBanner(state) {
  const banner = document.getElementById("unmanaged-banner");
  if (!state.unmanagedSshAliases || state.unmanagedSshAliases.length === 0) {
    banner.classList.add("hidden");
    return;
  }
  banner.classList.remove("hidden");
  banner.innerHTML = "";
  const text = document.createElement("span");
  text.textContent = `检测到本机 ~/.ssh/config 中有尚未纳管的服务器：${state.unmanagedSshAliases.join("、")}`;
  const actions = document.createElement("div");
  actions.className = "actions";
  for (const alias of state.unmanagedSshAliases) {
    const adopt = document.createElement("button");
    adopt.className = "btn btn-xs";
    adopt.textContent = `一键纳管 ${alias}`;
    adopt.onclick = async () => {
      adopt.disabled = true;
      try {
        await apiReq("/api/servers", "POST", { alias });
        showToast(`已纳管 ${alias}`);
      } catch (e) {
        showToast(`纳管失败：${e.message}`);
        adopt.disabled = false;
      }
    };

    const drop = document.createElement("button");
    drop.className = "btn btn-xs btn-ghost";
    drop.textContent = "从 SSH 配置移除";
    drop.title = `删除 ~/.ssh/config 里的 Host ${alias} 段，这台机不再出现在提示里`;
    drop.onclick = async () => {
      drop.disabled = true;
      try {
        const res = await apiReq("/api/ssh-config/remove", "POST", { alias });
        showToast(
          res.sshConfig?.removed
            ? `已从 ~/.ssh/config 移除 ${alias}`
            : `未改动：${res.sshConfig?.reason || "未知原因"}`
        );
      } catch (e) {
        showToast(`移除失败：${e.message}`);
        drop.disabled = false;
      }
    };

    actions.append(adopt, drop);
  }
  banner.append(text, actions);
}

function openEditDialog(server) {
  const dlg = document.getElementById("edit-dialog");
  const form = document.getElementById("edit-form");
  document.getElementById("edit-title").textContent = `编辑服务器：${server.alias}`;
  form.alias.value = server.alias;
  form.provider.value = server.provider || "";
  form.role.value = server.role || "direct";
  form.billingDay.value = server.billingDay ?? "";
  form.resetDay.value = server.resetDay ?? "";
  form.quotaGb.value = server.quotaGb ?? "";
  form.panelUrl.value = server.panelUrl || "";
  dlg.showModal();
}

let pendingDeleteAlias = "";

function openDeleteDialog(server) {
  const dlg = document.getElementById("delete-dialog");
  const form = document.getElementById("delete-form");
  document.getElementById("delete-title").textContent = `移除服务器卡片：${server.alias}`;
  form.removeSshConfig.checked = true;
  const errEl = document.getElementById("delete-error");
  errEl.textContent = "";
  errEl.classList.add("hidden");
  pendingDeleteAlias = server.alias;
  dlg.showModal();
}

function renderTelemetryBlock(server) {
  const wrap = document.createElement("div");
  wrap.className = "telemetry-wrap";
  const xui = server.xuiLive;

  if (!xui) {
    wrap.innerHTML = `
      <div class="tel-card">
        <div class="tel-card-head"><strong>实时监控仪表盘</strong><span>尚未采集</span></div>
        <div class="hint">点击右上角「刷新」或「快速体检」，即可直接从后台读取 CPU、内存、交换空间、磁盘、实时网速、TCP/UDP 连接数与节点列表。</div>
      </div>
    `;
    return wrap;
  }

  const hist = xui.history && xui.history.length > 0 ? xui.history : [];
  const cpuSeries = hist.map((p) => p.cpu);
  const memSeries = hist.map((p) => p.memPct);
  const swapSeries = hist.map((p) => p.swapPct);
  const diskSeries = hist.map((p) => p.diskPct);
  const upSeries = hist.map((p) => p.netUpBps);
  const downSeries = hist.map((p) => p.netDownBps);
  const sockSeries = hist.map((p) => p.sockets);

  const avgOf = (arr, fallback = 0) =>
    arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : fallback;
  const maxOf = (arr, fallback = 0) => (arr.length ? Math.max(...arr) : fallback);

  const cpuPct = xui.cpuPercent ?? 0;
  const memPct = xui.memTotalMb ? Math.round(((xui.memUsedMb ?? 0) / xui.memTotalMb) * 1000) / 10 : 0;
  const swapPct = xui.swapTotalMb ? Math.round(((xui.swapUsedMb ?? 0) / xui.swapTotalMb) * 1000) / 10 : 0;
  const diskPct = xui.diskTotalGb ? Math.round(((xui.diskUsedGb ?? 0) / xui.diskTotalGb) * 1000) / 10 : 0;
  const diskFreeGb =
    xui.diskTotalGb !== undefined && xui.diskUsedGb !== undefined
      ? Math.max(0, xui.diskTotalGb - xui.diskUsedGb).toFixed(2)
      : "未采集";

  const cpuGhz = xui.cpuSpeedMhz ? `${(xui.cpuSpeedMhz / 1000).toFixed(2)} GHz` : "";
  const coresText = `${xui.cpuCores ?? 1} Core / ${xui.logicalPro ?? xui.cpuCores ?? 1}T${cpuGhz ? ` · ${cpuGhz}` : ""}`;
  const totalSockets = (xui.tcpCount ?? 0) + (xui.udpCount ?? 0);
  const peakNet = Math.max(maxOf(upSeries, xui.netUpBps ?? 0), maxOf(downSeries, xui.netDownBps ?? 0));
  const avgUp = avgOf(upSeries, xui.netUpBps ?? 0);
  const avgDown = avgOf(downSeries, xui.netDownBps ?? 0);
  const isMasked = globalHideIp || maskedIps.has(server.alias);
  const rawIp = server.lastCheck?.exitIp || server.hostName || "未采集";
  const ipDisplay = isMasked ? maskIpv4(rawIp, true) : rawIp;
  const xrayUptime = fmtUptime(xui.xrayUptimeSec);
  const osUptime = fmtUptime(xui.uptimeSec);

  // swap 总量为 0 时整张卡不渲染，剩余卡片自动撑满一行
  const topCards = [
    `
      <div class="tel-card">
        <div class="tel-card-head"><span>⚡ CPU</span><span>Xray ${xui.xrayVersion || ""}</span></div>
        <div class="tel-big">${cpuPct.toFixed(1)}<small>%</small></div>
        <div class="tel-sub">${coresText}</div>
        <div class="tel-stat-row"><span>均值 ${avgOf(cpuSeries, cpuPct)}%</span><span>峰值 ${maxOf(cpuSeries, cpuPct)}%</span></div>
        ${buildSparkSvg(cpuSeries.length ? cpuSeries : [cpuPct], { floor: 5 })}
      </div>
    `,
    `
      <div class="tel-card">
        <div class="tel-card-head"><span>▣ 内存</span></div>
        <div class="tel-big">${memPct.toFixed(1)}<small>%</small></div>
        <div class="tel-sub">${xui.memUsedMb ?? 0} MB / ${xui.memTotalMb ?? 0} MB</div>
        <div class="tel-stat-row"><span>均值 ${avgOf(memSeries, memPct)}%</span><span>峰值 ${maxOf(memSeries, memPct)}%</span></div>
        ${buildSparkSvg(memSeries.length ? memSeries : [memPct], { floor: 5 })}
      </div>
    `,
  ];

  if ((xui.swapTotalMb ?? 0) > 0) {
    topCards.push(`
      <div class="tel-card">
        <div class="tel-card-head"><span>⇄ 交换空间</span></div>
        <div class="tel-big">${swapPct.toFixed(1)}<small>%</small></div>
        <div class="tel-sub">${xui.swapUsedMb ?? 0} MB / ${xui.swapTotalMb ?? 0} MB</div>
        <div class="tel-stat-row"><span>均值 ${avgOf(swapSeries, swapPct)}%</span><span>峰值 ${maxOf(swapSeries, swapPct)}%</span></div>
        ${buildSparkSvg(swapSeries.length ? swapSeries : [swapPct], { floor: 5 })}
      </div>
    `);
  }

  topCards.push(`
      <div class="tel-card">
        <div class="tel-card-head"><span>▤ 存储</span></div>
        <div class="tel-big">${diskPct.toFixed(1)}<small>%</small></div>
        <div class="tel-sub">${xui.diskUsedGb ?? 0} GB / ${xui.diskTotalGb ?? 0} GB</div>
        <div class="tel-stat-row"><span>剩余 ${diskFreeGb} GB</span><span>均值 ${avgOf(diskSeries, diskPct)}%</span></div>
        ${buildSparkSvg(diskSeries.length ? diskSeries : [diskPct], { floor: 5 })}
      </div>
  `);

  wrap.innerHTML = `
    <div class="tel-top-grid" style="--cols:${topCards.length}">
      ${topCards.join("")}
    </div>

    <div class="tel-mid-grid">
      <div class="tel-card">
        <div class="tel-card-head">
          <span><strong>整体速度</strong> · 网卡总计 · 峰值 ${fmtSpeed(peakNet)}</span>
          <span>↑ 上传 ${fmtSpeed(xui.netUpBps ?? 0)} &nbsp;&nbsp; ↓ 下载 ${fmtSpeed(xui.netDownBps ?? 0)}</span>
        </div>
        ${buildSparkSvg(upSeries.length ? upSeries : [xui.netUpBps ?? 0], {
          height: 116,
          floor: 1024,
          secondValues: downSeries.length ? downSeries : [xui.netDownBps ?? 0],
        })}
        <div class="tel-net-foot">
          <div><div class="tel-kv-label">已发送</div><div class="val">${fmtBytes(xui.netSentBytes ?? 0)}</div></div>
          <div><div class="tel-kv-label">已接收</div><div class="val">${fmtBytes(xui.netRecvBytes ?? 0)}</div></div>
          <div><div class="tel-kv-label">窗口均值</div><div class="val">↑ ${fmtSpeed(avgUp)} ↓ ${fmtSpeed(avgDown)}</div></div>
        </div>
      </div>

      <div class="tel-card">
        <div class="tel-card-head"><span>连接数</span><span>打开的套接字</span></div>
        <div class="tel-big">${totalSockets}</div>
        <div class="tel-sub">
          <span style="color:#3b82f6">━</span> TCP <strong>${xui.tcpCount ?? 0}</strong> &nbsp;&nbsp;
          <span style="color:#94a3b8">━</span> UDP <strong>${xui.udpCount ?? 0}</strong>
        </div>
        ${buildSparkSvg(sockSeries.length ? sockSeries : [totalSockets], {
          height: 116,
          floor: 10,
        })}
      </div>
    </div>

    <div class="tel-bottom-bar">
      <div class="tel-bottom-col">
        <div class="tel-kv-label">⏱ 运行时间</div>
        <div class="tel-kv-row">
          <div><div class="tel-kv-label">XRAY</div><div class="tel-kv-val${xrayUptime ? "" : " is-muted"}">${xrayUptime || "未采集"}</div></div>
          <div><div class="tel-kv-label">OS</div><div class="tel-kv-val${osUptime ? "" : " is-muted"}">${osUptime || "未采集"}</div></div>
        </div>
      </div>
      <div class="tel-bottom-col">
        <div class="tel-kv-label">🖥 面板</div>
        <div class="tel-kv-row">
          <div><div class="tel-kv-label">内存</div><div class="tel-kv-val${xui.appMemMb !== undefined ? "" : " is-muted"}">${xui.appMemMb !== undefined ? `${xui.appMemMb} MB` : "未采集"}</div></div>
          <div><div class="tel-kv-label">线程</div><div class="tel-kv-val${xui.appThreads !== undefined ? "" : " is-muted"}">${xui.appThreads ?? "未采集"}</div></div>
        </div>
      </div>
      <div class="tel-bottom-col">
        <div class="tel-card-head">
          <span>🌐 IP 地址</span>
          <button class="eye-btn" data-eye="${escHtml(server.alias)}" title="隐藏/显示 IP">${isMasked ? "👁 显示" : "🙈 隐藏"}</button>
        </div>
        <div class="tel-kv-val">${escHtml(ipDisplay)}</div>
      </div>
    </div>
  `;

  const eyeBtn = wrap.querySelector(`[data-eye]`);
  if (eyeBtn) {
    eyeBtn.onclick = () => {
      if (maskedIps.has(server.alias)) maskedIps.delete(server.alias);
      else maskedIps.add(server.alias);
      render(currentState);
    };
  }

  // Inbounds sub-panel
  const ibWrap = document.createElement("div");
  ibWrap.className = "inbounds-wrap";
  ibWrap.innerHTML = `<div class="tel-card-head"><strong>入站节点（${xui.inbounds.length} 个）</strong><span class="hint">点击右侧按钮可直接启停节点</span></div><div class="inbounds-grid"></div>`;
  const ibGrid = ibWrap.querySelector(".inbounds-grid");
  for (const ib of xui.inbounds) {
    const row = document.createElement("div");
    row.className = "inbound-row";
    row.innerHTML = `
      <div class="inbound-info">
        <span class="inbound-name">${escHtml(ib.remark)}</span>
        <span class="inbound-meta">${escHtml(ib.protocol.toUpperCase())} · 端口 ${Number(ib.port) || 0} · ↑${fmtBytes(ib.upBytes)} ↓${fmtBytes(ib.downBytes)}</span>
      </div>
    `;
    if (ib.protocol === "forward") {
      const tag = document.createElement("span");
      tag.className = "btn-toggle btn-toggle-on";
      tag.style.cursor = "default";
      tag.textContent = "转发中";
      row.appendChild(tag);
    } else {
      const toggle = document.createElement("button");
      toggle.className = `btn-toggle ${ib.enable ? "btn-toggle-on" : "btn-toggle-off"}`;
      toggle.textContent = ib.enable ? "运行中" : "已停用";
      toggle.onclick = async () => {
        toggle.disabled = true;
        toggle.textContent = "切换中...";
        try {
          await apiReq(
            `/api/servers/${encodeURIComponent(server.alias)}/inbounds/${ib.id}/toggle`,
            "POST",
            { enable: !ib.enable }
          );
          showToast(`${ib.remark} 已${ib.enable ? "停用" : "启用"}`);
        } catch (e) {
          showToast(`切换失败：${e.message}`);
          toggle.disabled = false;
        }
      };
      row.appendChild(toggle);
    }
    ibGrid.appendChild(row);
  }
  wrap.appendChild(ibWrap);
  return wrap;
}

function renderServers(state) {
  const grid = document.getElementById("servers-grid");
  grid.innerHTML = "";
  if (state.servers.length === 0) {
    grid.innerHTML = `<div class="empty">还没有纳管服务器。点击右上角「+ 连接 / 部署新机」或「读取桌面部署文件」即可一键导入。</div>`;
    return;
  }

  for (const s of state.servers) {
    const status = s.lastCheck?.status || "unknown";
    const card = document.createElement("div");
    card.className = `card card-${status}`;

    const billingText =
      s.daysUntilBilling !== undefined ? `剩余 ${s.daysUntilBilling} 天（每月 ${s.billingDay} 日）` : "未设置";
    const billingWarn = s.daysUntilBilling !== undefined && s.daysUntilBilling <= 5;
    const usedGb = s.lastCheck?.usedGb;
    const trafficText =
      usedGb !== undefined && s.quotaGb
        ? `${usedGb} / ${s.quotaGb} GB (${s.trafficPercent ?? 0}%)`
        : s.quotaGb
          ? `配额 ${s.quotaGb} GB`
          : "未设置";
    const certText =
      s.lastCheck?.certDaysLeft !== undefined ? `剩余 ${s.lastCheck.certDaysLeft} 天` : "待体检";

    const headerBar = document.createElement("div");
    headerBar.className = "card-header-bar";
    headerBar.innerHTML = `
      <div class="card-title-group">
        <div class="card-title">
          <span class="dot dot-${status}"></span>
          <span>${escHtml(s.alias)}</span>
        </div>
        <span class="tag">${escHtml(ROLE_LABELS[s.role] || s.role)}</span>
        ${s.provider ? `<span class="tag">${escHtml(s.provider)}</span>` : ""}
        ${billingWarn ? `<span class="tag tag-warn">即将续费</span>` : ""}
        <span class="hint">${s.lastCheck ? escHtml(maskIpv4(s.lastCheck.summary)) : "尚未体检"}</span>
      </div>
      <div class="actions"></div>
    `;

    const actions = headerBar.querySelector(".actions");
    const addBtn = (label, cls, onClick) => {
      const b = document.createElement("button");
      b.className = `btn ${cls}`;
      b.textContent = label;
      b.onclick = () => onClick(b);
      actions.appendChild(b);
    };

    addBtn("刷新", "btn-primary", async (b) => {
      b.disabled = true;
      b.textContent = "刷新中...";
      try {
        await apiReq(`/api/servers/${encodeURIComponent(s.alias)}/xui`, "POST", {});
        showToast(`${s.alias} 实时状态已刷新`);
      } catch (e) {
        showToast(`刷新失败：${e.message}`);
      } finally {
        b.disabled = false;
        b.textContent = "刷新";
      }
    });

    addBtn("快速体检", "", async (b) => {
      b.disabled = true;
      b.textContent = "体检中...";
      try {
        await apiReq(`/api/servers/${encodeURIComponent(s.alias)}/check`, "POST", { deep: false });
        showToast(`${s.alias} 快速体检完成`);
      } catch (e) {
        showToast(`体检失败：${e.message}`);
      } finally {
        b.disabled = false;
        b.textContent = "快速体检";
      }
    });

    addBtn("深度体检", "", async (b) => {
      b.disabled = true;
      b.textContent = "28项体检中...";
      try {
        await apiReq(`/api/servers/${encodeURIComponent(s.alias)}/check`, "POST", { deep: true });
        showToast(`${s.alias} 深度体检完成`);
      } catch (e) {
        showToast(`深度体检失败：${e.message}`);
      } finally {
        b.disabled = false;
        b.textContent = "深度体检";
      }
    });

    addBtn("打开终端", "", async () => {
      try {
        await apiReq(`/api/servers/${encodeURIComponent(s.alias)}/terminal`, "POST", {});
        showToast(`已弹出新终端窗口连接 ${s.alias}`);
      } catch (e) {
        showToast(`唤起终端失败：${e.message}`);
      }
    });

    const safePanel = safeHttpUrl(s.panelUrl);
    if (safePanel) {
      const link = document.createElement("a");
      link.className = "btn";
      link.href = safePanel;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "后台监视面板";
      actions.appendChild(link);
    }

    addBtn("编辑", "btn-ghost", () => openEditDialog(s));

    if (status === "error" || status === "warning") {
      addBtn("复制给 AI 排查", "btn-danger", () =>
        copyAiPrompt(
          `请用 gaotou-vps-hub MCP 的 check_server_health 工具深度排查服务器 ${s.alias}，当前面板显示异常：${s.lastCheck?.summary || "未知"}`
        )
      );
    }

    addBtn("删除", "btn-ghost", () => openDeleteDialog(s));

    card.appendChild(headerBar);

    const ai = s.lastCheck?.aiAccess;
    const aiHtml = ai
      ? [
          `<span class="tag ${ai.claude ? "tag-ok" : "tag-warn"}">Claude ${ai.claude ? "✔" : "✖"}</span>`,
          `<span class="tag ${ai.openai ? "tag-ok" : "tag-warn"}">OpenAI ${ai.openai ? "✔" : "✖"}</span>`,
          `<span class="tag ${ai.gemini ? "tag-ok" : "tag-warn"}">Gemini ${ai.gemini ? "✔" : "✖"}</span>`,
        ].join(" ")
      : `<span class="hint">点击「快速体检」执行服务器远端自检</span>`;

    const summary = document.createElement("div");
    summary.className = "summary-strip";
    summary.innerHTML = `
      <div class="summary-item">
        <div class="metric-label">月付续费倒计时</div>
        <div class="metric-val">${billingText}</div>
      </div>
      <div class="summary-item">
        <div class="metric-label">月流量进度${s.resetDay ? `（每月 ${s.resetDay} 日重置）` : ""}</div>
        <div class="metric-val">${trafficText}</div>
        <div class="bar"><div class="bar-fill" style="width:${s.trafficPercent ?? 0}%"></div></div>
      </div>
      <div class="summary-item">
        <div class="metric-label">服务器远端自检（AI 可达性 · 证书 ${certText}）</div>
        <div class="metric-val" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px;">${aiHtml}</div>
      </div>
    `;
    card.appendChild(summary);
    card.appendChild(renderTelemetryBlock(s));
    grid.appendChild(card);
  }
}

function renderChains(state) {
  const list = document.getElementById("chains-list");
  list.innerHTML = "";
  if (state.chains.length === 0) {
    list.innerHTML = `
      <div class="chains-empty-inline">
        <span>当前没有链式代理，全部流量走直出节点。需要「入口中转 → 多出口落地」时再新建。</span>
        <span class="hint">电脑与手机可直接导入直出订阅</span>
      </div>
    `;
    return;
  }

  const serverMap = new Map((state.servers || []).map((s) => [s.alias, s]));

  // Group chains sharing the same relay entry into a single 1-relay -> N-landing branching topology
  const groups = new Map();
  for (const c of state.chains) {
    if (!groups.has(c.relayAlias)) groups.set(c.relayAlias, []);
    groups.get(c.relayAlias).push(c);
  }

  const pillCls = (st, ms) => {
    if (st === "error") return "topo-pill topo-pill-err";
    if (ms === undefined) return "topo-pill";
    return ms <= 60 ? "topo-pill topo-pill-fast" : "topo-pill topo-pill-mid";
  };

  for (const [relayAlias, branches] of groups.entries()) {
    const relaySrv = serverMap.get(relayAlias);
    const relayIp = relaySrv?.hostName || "中转 IP";
    const statuses = branches.map((b) => b.lastTest?.status || "unknown");
    const groupStatus = statuses.includes("error")
      ? "error"
      : statuses.every((s) => s === "healthy")
        ? "healthy"
        : "unknown";

    const relayMsList = branches
      .map((b) => b.lastTest?.localToRelayMs)
      .filter((v) => typeof v === "number");
    const avgRelayMs = relayMsList.length
      ? Math.round(relayMsList.reduce((a, b) => a + b, 0) / relayMsList.length)
      : undefined;

    const statusBadge =
      groupStatus === "healthy"
        ? `<span class="badge badge-ok">全部畅通 · 1 入口 → ${branches.length} 出口</span>`
        : groupStatus === "error"
          ? `<span class="badge badge-err">部分分支异常</span>`
          : `<span class="badge badge-neutral">待测速 · 1 入口 → ${branches.length} 出口</span>`;

    const card = document.createElement("div");
    card.className = "chain-card";
    card.innerHTML = `
      <div class="chain-card-head">
        <div class="chain-title-group">
          <span class="dot dot-${groupStatus}"></span>
          <span class="chain-title">${escHtml(relayAlias)} 多出口链式拓扑</span>
          ${statusBadge}
          <span class="tag">全程加密转发</span>
        </div>
        <div class="actions"></div>
      </div>

      <div class="topo-stage">
        <div class="topo-node">
          <div class="topo-node-kicker"><span>💻 我的设备</span><span>起点</span></div>
          <div class="topo-node-name">电脑 / 手机</div>
          <div class="topo-node-addr">Clash / Shadowrocket</div>
        </div>

        <div class="topo-link">
          <span class="${pillCls(groupStatus, avgRelayMs)}">${avgRelayMs !== undefined ? `⚡ ${avgRelayMs} ms` : "待测"}</span>
          <div class="topo-line ${groupStatus === "error" ? "topo-line-err" : ""}"></div>
        </div>

        <div class="topo-node topo-node-relay">
          <div class="topo-node-kicker"><span>🚀 中转入口</span><span>${escHtml(relaySrv?.provider || "中转机")}</span></div>
          <div class="topo-node-name">${escHtml(relayAlias)}</div>
          <div class="topo-node-addr">${escHtml(maskIpv4(relayIp))} (${branches.length} 端口)</div>
        </div>

        <div class="topo-link">
          <div class="topo-line ${groupStatus === "error" ? "topo-line-err" : ""}"></div>
        </div>

        <div class="topo-branches ${branches.length === 1 ? "topo-branches-single" : ""}"></div>
      </div>

      <div class="chain-foot">
        <span>已聚合 <strong>${branches.length}</strong> 个落地出口；${branches.length > 1 ? `桌面合集订阅：<code>链式代理-${escHtml(relayAlias)}-多出口合集.md</code>` : `桌面导入说明：<code>链式代理-${escHtml(branches[0].name)}.md</code>`}</span>
        <span>${branches.some((b) => b.lastTest?.testedAt) ? `最近检测：${new Date(branches.map((b) => b.lastTest?.testedAt || "").sort().pop()).toLocaleTimeString()}` : "点击「全部测速」验证每条出口链路"}</span>
      </div>
    `;

    // Head actions: test all branches + add another exit on same relay
    const headActions = card.querySelector(".actions");
    const testAllBtn = document.createElement("button");
    testAllBtn.className = "btn btn-primary";
    testAllBtn.textContent = branches.length > 1 ? "全部测速" : "测速体检";
    testAllBtn.onclick = async () => {
      testAllBtn.disabled = true;
      testAllBtn.textContent = "测速中...";
      try {
        for (const b of branches) {
          await apiReq(`/api/chains/${encodeURIComponent(b.name)}/test`, "POST", {});
        }
        showToast(`${relayAlias} 下全部 ${branches.length} 条出口链路测速完成`);
      } catch (e) {
        showToast(`测速失败：${e.message}`);
      } finally {
        testAllBtn.disabled = false;
        testAllBtn.textContent = branches.length > 1 ? "全部测速" : "测速体检";
      }
    };
    headActions.appendChild(testAllBtn);

    const addExitBtn = document.createElement("button");
    addExitBtn.className = "btn";
    addExitBtn.textContent = "+ 添加落地出口";
    addExitBtn.onclick = () => document.getElementById("btn-new-chain").click();
    headActions.appendChild(addExitBtn);

    // Render each landing exit branch
    const branchesEl = card.querySelector(".topo-branches");
    branches.forEach((c, idx) => {
      const st = c.lastTest?.status || "unknown";
      const landingSrv = serverMap.get(c.landingAlias);
      const landingIp = c.lastTest?.exitIp || landingSrv?.hostName || "落地 IP";
      const ms2 = c.lastTest?.relayToLandingMs;
      const roleTag = idx === 0 ? "主出口" : `备用出口 #${idx}`;

      const row = document.createElement("div");
      row.className = "topo-branch-row";
      row.innerHTML = `
        <div class="topo-link">
          <span class="${pillCls(st, ms2)}">:${c.relayPort || "?"} · ${ms2 !== undefined ? `${ms2}ms` : "待测"}</span>
          <div class="topo-line ${st === "error" ? "topo-line-err" : ""}"></div>
        </div>

        <div class="topo-node topo-node-landing">
          <div class="topo-node-kicker"><span>🛡️ ${roleTag}</span><span>${escHtml(landingSrv?.provider || "落地机")}</span></div>
          <div class="topo-node-name">${escHtml(c.landingAlias)}</div>
          <div class="topo-node-addr">${escHtml(maskIpv4(landingIp))}:${c.landingPort || "?"}</div>
        </div>

        <div class="topo-link">
          <span class="topo-pill ${st === "healthy" ? "topo-pill-fast" : ""}">🔒 加密</span>
          <div class="topo-line ${st === "error" ? "topo-line-err" : ""}"></div>
        </div>

        <div class="topo-node topo-node-exit">
          <div class="topo-node-kicker"><span>🌐 出口 IP</span><span>${escHtml(c.name)}</span></div>
          <div class="topo-node-name">${escHtml(maskIpv4(landingIp))}</div>
          <div class="topo-node-addr">${st === "healthy" ? "链路畅通" : st === "error" ? "异常" : "待检测"}</div>
        </div>

        <div class="topo-branch-actions"></div>
      `;

      const bActions = row.querySelector(".topo-branch-actions");
      const oneTestBtn = document.createElement("button");
      oneTestBtn.className = "btn btn-xs";
      oneTestBtn.textContent = "测速";
      oneTestBtn.onclick = async () => {
        oneTestBtn.disabled = true;
        oneTestBtn.textContent = "...";
        try {
          await apiReq(`/api/chains/${encodeURIComponent(c.name)}/test`, "POST", {});
          showToast(`${c.name} 测速完成`);
        } catch (e) {
          showToast(`测速失败：${e.message}`);
        } finally {
          oneTestBtn.disabled = false;
          oneTestBtn.textContent = "测速";
        }
      };
      bActions.appendChild(oneTestBtn);

      const oneDelBtn = document.createElement("button");
      oneDelBtn.className = "btn btn-danger btn-xs";
      oneDelBtn.textContent = "拆除";
      oneDelBtn.onclick = async () => {
        if (!confirm(`确认从拓扑拆除出口「${c.landingAlias}」（${c.name}）吗？`)) return;
        oneDelBtn.disabled = true;
        try {
          await apiReq(`/api/chains/${encodeURIComponent(c.name)}`, "DELETE");
          showToast(`已拆除出口 ${c.name}`);
        } catch (e) {
          showToast(`拆除失败：${e.message}`);
          oneDelBtn.disabled = false;
        }
      };
      bActions.appendChild(oneDelBtn);

      branchesEl.appendChild(row);
    });

    list.appendChild(card);
  }
}

function render(state) {
  currentState = state;
  renderOverallBadge(state);
  renderUnmanagedBanner(state);
  renderServers(state);
  renderChains(state);
}

/* ---------- Auto-poll live 3x-ui metrics every 5s to populate smooth charts ---------- */
function setupAutoPoll() {
  const chk = document.getElementById("chk-auto-poll");
  const start = () => {
    clearInterval(pollTimer);
    pollTimer = setInterval(async () => {
      if (!chk.checked || pollBusy || document.hidden || !currentState) return;
      const healthyTargets = currentState.servers.filter((s) => s.xuiLive || s.panelUrl || s.role === "relay");
      if (healthyTargets.length === 0) return;
      pollBusy = true;
      try {
        for (const s of healthyTargets) {
          await apiReq(`/api/servers/${encodeURIComponent(s.alias)}/xui`, "POST", {}).catch(() => {});
        }
      } finally {
        pollBusy = false;
      }
    }, 5000);
  };
  chk.onchange = () => {
    if (chk.checked) start();
    else clearInterval(pollTimer);
  };
  start();
}

// Chain create modal
document.getElementById("btn-new-chain").onclick = () => {
  const servers = currentState?.servers || [];
  if (servers.length < 2) {
    showToast("请先至少纳管 2 台服务器（一台入口中转机 + 一台落地出口机）");
    return;
  }
  const relaySel = document.getElementById("chain-relay-select");
  const landingSel = document.getElementById("chain-landing-select");
  relaySel.innerHTML = "";
  landingSel.innerHTML = "";
  for (const s of servers) {
    const o1 = document.createElement("option");
    o1.value = s.alias;
    o1.textContent = `${s.alias} (${maskIpv4(s.hostName || "")})`;
    relaySel.appendChild(o1);
    const o2 = document.createElement("option");
    o2.value = s.alias;
    o2.textContent = `${s.alias} (${maskIpv4(s.hostName || "")})`;
    landingSel.appendChild(o2);
  }
  const prefRelay = servers.find((s) => s.role === "relay") || servers[servers.length - 1];
  const prefLanding = servers.find((s) => s.alias !== prefRelay.alias && s.role === "landing") || servers.find((s) => s.alias !== prefRelay.alias);
  if (prefRelay) relaySel.value = prefRelay.alias;
  if (prefLanding) landingSel.value = prefLanding.alias;
  const errEl = document.getElementById("chain-error");
  errEl.textContent = "";
  errEl.classList.add("hidden");
  document.getElementById("chain-dialog").showModal();
};
document.getElementById("btn-cancel-chain").onclick = () => {
  document.getElementById("chain-dialog").close();
};
document.getElementById("chain-form").onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target;
  const btn = document.getElementById("btn-submit-chain");
  const errEl = document.getElementById("chain-error");
  errEl.textContent = "";
  errEl.classList.add("hidden");
  btn.disabled = true;
  btn.textContent = "配置中...";
  try {
    const res = await apiReq("/api/chains", "POST", {
      name: f.name.value,
      relayAlias: f.relayAlias.value,
      landingAlias: f.landingAlias.value,
      relayPort: Number(f.relayPort.value || 10443),
      landingPort: Number(f.landingPort.value || 443),
    });
    document.getElementById("chain-dialog").close();
    showToast(`链式转发已配置完成！导入链接已写入桌面文件`);
    if (res.chain?.name) {
      apiReq(`/api/chains/${encodeURIComponent(res.chain.name)}/test`, "POST", {}).catch(() => {});
    }
  } catch (err) {
    errEl.textContent = `配置失败：${err.message}`;
    errEl.classList.remove("hidden");
    showToast(`配置失败：${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "一键配置并导出节点";
  }
};

// Onboard modal
document.getElementById("btn-onboard").onclick = () => {
  const errEl = document.getElementById("onboard-error");
  errEl.textContent = "";
  errEl.classList.add("hidden");
  document.getElementById("onboard-dialog").showModal();
};
document.getElementById("btn-cancel-onboard").onclick = () => {
  document.getElementById("onboard-dialog").close();
};
document.getElementById("onboard-form").onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target;
  const submitBtn = document.getElementById("btn-submit-onboard");
  const errEl = document.getElementById("onboard-error");
  errEl.textContent = "";
  errEl.classList.add("hidden");
  submitBtn.disabled = true;
  submitBtn.textContent = "执行中...";
  try {
    const res = await apiReq("/api/onboard", "POST", {
      alias: f.alias.value,
      host: f.host.value,
      port: Number(f.port.value || 22),
      user: f.user.value || "root",
      password: f.password.value,
      provider: f.provider.value,
      role: f.role.value,
      billingDay: f.billingDay.value ? Number(f.billingDay.value) : undefined,
      resetDay: f.resetDay.value ? Number(f.resetDay.value) : undefined,
      quotaGb: f.quotaGb.value ? Number(f.quotaGb.value) : undefined,
      autoDeploy: f.autoDeploy.checked,
      withHy2: f.withHy2.checked,
    });
    f.password.value = "";
    document.getElementById("onboard-dialog").close();
    showToast(
      res.deployed
        ? `${res.alias} 连接并部署完成！凭据已保存到桌面`
        : `${res.alias} SSH 免密连接已配好`
    );
  } catch (err) {
    errEl.textContent = `配置失败：${err.message}`;
    errEl.classList.remove("hidden");
    showToast(`配置失败：${err.message}`);
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = "开始连接并配置";
  }
};

document.getElementById("btn-import-desktop").onclick = async () => {
  try {
    const res = await apiReq("/api/import-desktop", "POST", {});
    showToast(
      res.count > 0
        ? `已从桌面部署文件同步 ${res.count} 台服务器：${res.aliases.join("、")}`
        : "桌面暂未发现「我的服务器-*-订阅和账号.md」文件"
    );
  } catch (e) {
    showToast(`读取失败：${e.message}`);
  }
};

document.getElementById("btn-cancel-edit").onclick = () => {
  document.getElementById("edit-dialog").close();
};
document.getElementById("edit-form").onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target;
  await apiReq("/api/servers", "POST", {
    alias: f.alias.value,
    provider: f.provider.value,
    role: f.role.value,
    billingDay: f.billingDay.value ? Number(f.billingDay.value) : undefined,
    resetDay: f.resetDay.value ? Number(f.resetDay.value) : undefined,
    quotaGb: f.quotaGb.value ? Number(f.quotaGb.value) : undefined,
    panelUrl: f.panelUrl.value,
  });
  document.getElementById("edit-dialog").close();
  showToast("已保存服务器信息");
};

document.getElementById("btn-cancel-delete").onclick = () => {
  document.getElementById("delete-dialog").close();
};
document.getElementById("delete-form").onsubmit = async (e) => {
  e.preventDefault();
  const alias = pendingDeleteAlias;
  if (!alias) return;
  const f = e.target;
  const btn = document.getElementById("btn-submit-delete");
  const errEl = document.getElementById("delete-error");
  errEl.textContent = "";
  errEl.classList.add("hidden");
  btn.disabled = true;
  btn.textContent = "移除中...";
  try {
    const res = await apiReq(`/api/servers/${encodeURIComponent(alias)}`, "DELETE", {
      removeSshConfig: f.removeSshConfig.checked,
    });
    document.getElementById("delete-dialog").close();
    const sc = res.sshConfig;
    showToast(
      sc?.removed
        ? `已移除卡片 ${alias}，并清理了本机 ~/.ssh/config 里的这段配置`
        : sc?.reason
          ? `已移除卡片 ${alias}（SSH 配置未改动：${sc.reason}）`
          : `已移除卡片 ${alias}`
    );
  } catch (err) {
    errEl.textContent = `移除失败：${err.message}`;
    errEl.classList.remove("hidden");
  } finally {
    btn.disabled = false;
    btn.textContent = "确认移除";
  }
};

document.getElementById("btn-check-all").onclick = async () => {
  if (!currentState || currentState.servers.length === 0) return;
  showToast("开始全部服务器快速体检...");
  for (const s of currentState.servers) {
    try {
      await apiReq(`/api/servers/${encodeURIComponent(s.alias)}/check`, "POST", { deep: false });
    } catch {
      // card shows error
    }
  }
  showToast("全部体检完成");
};

document.getElementById("btn-toggle-ip-mask").onclick = () => {
  globalHideIp = !globalHideIp;
  localStorage.setItem("gaotou_hide_ips", globalHideIp ? "1" : "0");
  syncGlobalPrivacyUi();
  if (currentState) render(currentState);
  showToast(globalHideIp ? "已开启全局 IP 脱敏（后两位隐藏），可放心截图" : "已恢复显示完整 IP");
};

async function boot() {
  syncGlobalPrivacyUi();
  initCoffeeCard();
  const res = await fetch("/api/state");
  render(await res.json());
  const es = new EventSource("/api/events");
  es.onmessage = (ev) => render(JSON.parse(ev.data));
  es.addEventListener("progress", (ev) => {
    const p = JSON.parse(ev.data);
    setProgress(p.step, p.active);
  });
  setupAutoPoll();
}

boot();
