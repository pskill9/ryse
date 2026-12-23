/* =============================================================
   [RYsE] Rise of Dominion (Server 2254) — Public HQ Application
   ============================================================= */
(() => {
  const CFG = window.ALLIANCE_CONFIG || {};
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  const CACHE_KEY = "ryse_hq_cache_v1";
  const API_STORAGE_KEY = "ryse_api_url";
  const PUSH_USER_KEY = "ryse_push_username";

  const state = {
    tab: "overview",
    alliance: {},
    members: [],
    memberById: new Map(),
    memberByName: new Map(),
    shoutouts: [],
    hallOfFame: [],
    excused: [],
    latestSummary: {},
    powerHistory: { dates: [], members: [], thpDates: [], thpMembers: [] },
    modules: {}, // lazy-loaded cache: vs, donations, kills, exercise, desert_storm, zombie_siege, trains, alliance_star

    // UI controls
    allianceRange: 30,
    projHorizon: 0, // 0=off, 7, 30, or custom
    moversWindow: 7,
    rosterStatus: "active",
    rosterRank: "all",
    rosterSort: { key: "power", dir: "desc" },
    dossierId: null,
    compareIds: [],
    compareMode: "power", // power | indexed
    activeEventSub: "alliance_star",
    selectedServerHour: null,
  };

  const PUSH = {
    reg: null,
    sub: null,
    username: localStorage.getItem(PUSH_USER_KEY) || "",
    memberId: "",
    state: "idle", // idle | ios | unlinked
    busy: false,
    switching: false,
    wired: false,
  };

  // ---------------- FORMATTERS & HELPERS ----------------

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function parsePower(val) {
    if (val === null || val === undefined || val === "") return 0;
    if (typeof val === "number") return isNaN(val) ? 0 : val;
    const s = String(val).trim().replace(/,/g, "").toUpperCase();
    const m = s.match(/^([0-9]*\.?[0-9]+)\s*([KMB])?$/);
    if (!m) return Number(s) || 0;
    const n = parseFloat(m[1]);
    if (m[2] === "B") return Math.round(n * 1e9);
    if (m[2] === "M") return Math.round(n * 1e6);
    if (m[2] === "K") return Math.round(n * 1e3);
    return n;
  }

  function fmtCompact(n) {
    if (n === null || n === undefined || isNaN(n)) return "—";
    const abs = Math.abs(n);
    const sign = n < 0 ? "-" : "";
    if (abs >= 1e9) return sign + (abs / 1e9).toFixed(2) + "B";
    if (abs >= 1e6) return sign + (abs / 1e6).toFixed(1) + "M";
    if (abs >= 1e3) return sign + (abs / 1e3).toFixed(1) + "K";
    return sign + Math.round(abs).toLocaleString();
  }

  function fmtDelta(n) {
    if (n === null || n === undefined || isNaN(n)) return "—";
    if (n === 0) return "0";
    return (n > 0 ? "+" : "") + fmtCompact(n);
  }

  function fmtNum(n) {
    const v = Number(n);
    return isNaN(v) ? "—" : Math.round(v).toLocaleString();
  }

  function dateOnly(s) {
    if (!s) return "";
    const m = String(s).match(/(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : String(s).slice(0, 10);
  }

  function normalizeKey(s) {
    return String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
  }

  const POSITION_META = {
    leader: { label: "Leader", icon: "👑", cls: "pos-leader", cardCls: "pos-card-leader" },
    warlord: { label: "Warlord", icon: "⚔️", cls: "pos-warlord", cardCls: "pos-card-warlord" },
    recruiter: { label: "Recruiter", icon: "📣", cls: "pos-recruiter", cardCls: "pos-card-recruiter" },
    muse: { label: "Muse", icon: "🎵", cls: "pos-muse", cardCls: "pos-card-muse" },
    butler: { label: "Butler", icon: "🎩", cls: "pos-butler", cardCls: "pos-card-butler" },
  };

  function resolvePositionKey(member) {
    const raw = String((member && member.position) || "").trim().toLowerCase();
    if (POSITION_META[raw]) return raw;
    if (member && String(member.rankNorm || member.rank || "").toUpperCase() === "R5") return "leader";
    return "";
  }

  function posBadgeHtml(member) {
    const key = resolvePositionKey(member);
    if (!key) return "";
    const meta = POSITION_META[key];
    return `<span class="pos-badge ${meta.cls}">${meta.icon} ${meta.label}</span>`;
  }

  function rankOrder(r) {
    return { R5: 5, R4: 4, R3: 3, R2: 2, R1: 1 }[String(r || "").toUpperCase()] || 0;
  }

  const ALLOWED_AVATAR_STYLES = new Set(["adventurer", "bottts", "pixel-art", "lorelei", "avataaars", "fun-emoji"]);

  function avatarHtml(name, size = "", avatarOverride = "") {
    const clean = String(name || "?").trim();
    const chars = [...clean.replace(/^\[[^\]]+\]\s*/, "")];
    const initials = (chars.slice(0, 2).join("") || "?").toUpperCase();
    let rawSpec = String(avatarOverride || "").trim();
    if (!rawSpec && clean) {
      const mem = state.memberByName.get(normalizeKey(clean));
      if (mem && mem.avatar) rawSpec = String(mem.avatar).trim();
    }
    let style = CFG.avatarStyle || "adventurer";
    let seed = clean.toLowerCase();
    if (rawSpec.includes(":")) {
      const idx = rawSpec.indexOf(":");
      const st = rawSpec.slice(0, idx).trim();
      const sd = rawSpec.slice(idx + 1).trim();
      if (ALLOWED_AVATAR_STYLES.has(st) && sd) {
        style = st;
        seed = sd;
      }
    }
    const hashSrc = rawSpec || clean;
    let hash = 0;
    for (let i = 0; i < hashSrc.length; i++) hash = ((hash << 5) - hash + hashSrc.charCodeAt(i)) | 0;
    const palettes = [
      ["#1e3a8a", "#3b82f6", "1e3a8a"],
      ["#92400e", "#f59e0b", "92400e"],
      ["#0f766e", "#10b981", "0f766e"],
      ["#5b21b6", "#8b5cf6", "5b21b6"],
      ["#075985", "#38bdf8", "075985"],
      ["#9f1239", "#fb7185", "9f1239"],
      ["#312e81", "#6366f1", "312e81"],
    ];
    const [c1, c2, bgHex] = palettes[Math.abs(hash) % palettes.length];
    const url = `https://api.dicebear.com/9.x/${encodeURIComponent(style)}/svg?seed=${encodeURIComponent(seed)}&backgroundColor=${bgHex}&scale=95`;
    const cls = size === "lg" || size === true ? " lg" : (size === "sm" ? " sm" : "");
    return `<span class="cmd-avatar${cls}" style="background:linear-gradient(135deg,${c1},${c2})"><span>${esc(initials)}</span><img src="${url}" alt="" loading="lazy" decoding="async" onerror="this.remove()"></span>`;
  }

  function getApiUrl() {
    const q = new URLSearchParams(location.search);
    if (q.get("api")) {
      const u = q.get("api").trim();
      localStorage.setItem(API_STORAGE_KEY, u);
      return u;
    }
    return (localStorage.getItem(API_STORAGE_KEY) || CFG.apiUrl || "").trim();
  }

  function setPill(mode, text) {
    const pill = $("#dataPill");
    if (!pill) return;
    pill.className = "data-pill " + mode;
    pill.textContent = text;
  }

  function showError(msg) {
    const b = $("#errorBanner");
    if (!msg) { b.classList.add("hidden"); b.textContent = ""; return; }
    b.textContent = msg;
    b.classList.remove("hidden");
  }

  async function apiGet(params) {
    const base = getApiUrl();
    if (!base) throw new Error("API URL is not configured yet. Open ?setup to set your Apps Script Web App URL.");
    const u = new URL(base, location.href);
    Object.entries(params || {}).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "") u.searchParams.set(k, String(v));
    });
    const res = await fetch(u.toString(), { redirect: "follow" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const json = await res.json();
    if (json && json.ok === false && json.error) throw new Error(json.error);
    return json;
  }

  async function apiPost(body) {
    const base = getApiUrl();
    if (!base) throw new Error("API URL not configured");
    const res = await fetch(base, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(body),
      redirect: "follow",
    });
    const json = await res.json();
    return json;
  }

  // ---------------- DATA INGESTION & INDEXING ----------------

  function ingestData(boot, powerHist) {
    if (boot) {
      state.alliance = boot.alliance || {};
      state.members = (boot.members || []).map((m) => ({
        ...m,
        powerNum: parsePower(m.power_level),
        thpNum: parsePower(m.current_total_hero_power),
        killsNum: Number(m.current_kills) || 0,
        statusNorm: String(m.status || "active").toLowerCase(),
        rankNorm: String(m.rank || "R1").toUpperCase(),
      }));
      state.shoutouts = boot.shoutouts || [];
      state.hallOfFame = boot.hallOfFame || [];
      state.excused = boot.excused || [];
      state.latestSummary = boot.latestSummary || {};
    }
    if (powerHist && powerHist.dates) {
      state.powerHistory = powerHist;
    }

    // Index members & enrich with latest VS, donations, and power deltas
    state.memberById.clear();
    state.memberByName.clear();
    const vsMap = new Map();
    for (const v of (state.latestSummary.vsByMember || [])) {
      if (v.member_id) vsMap.set(String(v.member_id), v.total || 0);
      if (v.member_name) vsMap.set(normalizeKey(v.member_name), v.total || 0);
    }
    const donMap = new Map();
    for (const d of (state.latestSummary.donByMember || [])) {
      if (d.member_id) donMap.set(String(d.member_id), d.amount || 0);
      if (d.member_name) donMap.set(normalizeKey(d.member_name), d.amount || 0);
    }

    const histById = new Map();
    const histByName = new Map();
    for (const hm of (state.powerHistory.members || [])) {
      if (hm.id) histById.set(String(hm.id), hm);
      if (hm.name) histByName.set(normalizeKey(hm.name), hm);
    }

    const dates = state.powerHistory.dates || [];
    for (const m of state.members) {
      const hm = (m.id && histById.get(String(m.id))) || histByName.get(normalizeKey(m.current_name));
      m.series = hm ? (hm.values || []).map((v) => (v !== null && v !== undefined && Number(v) > 0 ? Number(v) : null)) : [];
      if (m.powerNum <= 0 && m.series.length) {
        for (let si = m.series.length - 1; si >= 0; si--) {
          if (m.series[si] > 0) { m.powerNum = m.series[si]; break; }
        }
      }
      m.latestVs = vsMap.get(String(m.id)) ?? vsMap.get(normalizeKey(m.current_name)) ?? 0;
      m.latestDon = donMap.get(String(m.id)) ?? donMap.get(normalizeKey(m.current_name)) ?? 0;
      m.d1 = computeSeriesDelta(dates, m.series, 1);
      m.d7 = computeSeriesDelta(dates, m.series, 7);
      m.d30 = computeSeriesDelta(dates, m.series, 30);
      if (m.id) state.memberById.set(String(m.id), m);
      if (m.current_name) state.memberByName.set(normalizeKey(m.current_name), m);
    }

    // Populate datalists & dossier picker
    const activeSorted = state.members
      .filter((m) => m.statusNorm === "active")
      .sort((a, b) => b.powerNum - a.powerNum);

    const dlHtml = activeSorted.map((m) => `<option value="${esc(m.current_name)}">`).join("");
    $("#memberDatalist").innerHTML = dlHtml;
    const pushDl = $("#pushMemberList");
    if (pushDl) pushDl.innerHTML = dlHtml;

    const dosSel = $("#dossierSelect");
    const prevDos = state.dossierId || (activeSorted[0] && activeSorted[0].id);
    dosSel.innerHTML = state.members
      .slice()
      .sort((a, b) => a.current_name.localeCompare(b.current_name))
      .map((m) => `<option value="${esc(m.id)}">${esc(m.current_name)} (${esc(m.rankNorm)}${m.statusNorm !== "active" ? " · " + esc(m.statusNorm) : ""})</option>`)
      .join("");
    if (prevDos && state.memberById.has(String(prevDos))) {
      dosSel.value = String(prevDos);
      state.dossierId = String(prevDos);
    }

    if (!state.compareIds.length && activeSorted.length) {
      state.compareIds = activeSorted.slice(0, 3).map((m) => String(m.id));
    }
  }

  function computeSeriesDelta(dates, values, windowDays) {
    if (!dates || !values || values.length < 2) return null;
    let lastIdx = -1;
    for (let i = values.length - 1; i >= 0; i--) {
      if (values[i] !== null && values[i] !== undefined) { lastIdx = i; break; }
    }
    if (lastIdx <= 0) return null;
    const lastTs = Date.parse(dates[lastIdx] + "T00:00:00Z");
    const targetTs = lastTs - windowDays * 86400000;
    let baseIdx = -1;
    for (let i = lastIdx - 1; i >= 0; i--) {
      if (values[i] === null || values[i] === undefined) continue;
      const ts = Date.parse(dates[i] + "T00:00:00Z");
      baseIdx = i;
      if (ts <= targetTs) break;
    }
    if (baseIdx === -1) return null;
    return values[lastIdx] - values[baseIdx];
  }

  function addDaysIso(iso, days) {
    const d = new Date(dateOnly(iso) + "T12:00:00Z");
    if (isNaN(d.getTime())) return iso;
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  }

  /**
   * Check whether a member has a vacation / exemption record matching `type`
   * ("vs", "donations", "events", or null for any) that overlaps a week (`isWeek=true`)
   * or a specific date (`isWeek=false`).
   */
  function isExcused(memberId, type, weekOrDate, isWeek = true) {
    const startWin = dateOnly(weekOrDate);
    if (!startWin) return null;
    const endWin = isWeek ? addDaysIso(startWin, 6) : startWin;
    const want = String(type || "").toLowerCase();
    return state.excused.find((ex) => {
      if (String(ex.member_id) !== String(memberId)) return false;
      const rt = String(ex.record_type || "all").toLowerCase();
      if (want && rt !== "all" && rt !== "vacation" && rt !== want) return false;
      const s = dateOnly(ex.start_date || ex.period_date);
      const e = dateOnly(ex.end_date || ex.period_date || ex.start_date);
      if (!s) return false;
      return s <= endWin && (e || s) >= startWin;
    }) || null;
  }

  function getActiveOrUpcomingVacations() {
    const today = new Date().toISOString().slice(0, 10);
    const soon = addDaysIso(today, 14);
    return (state.excused || []).filter((ex) => {
      const s = dateOnly(ex.start_date || ex.period_date);
      const e = dateOnly(ex.end_date || ex.period_date || ex.start_date);
      if (!s) return false;
      return (e || s) >= today && s <= soon;
    }).sort((a, b) => dateOnly(a.start_date || a.period_date).localeCompare(dateOnly(b.start_date || b.period_date)));
  }

  // ---------------- LIVE ALERTS & SHOUTOUTS ----------------

  function activeCallouts() {
    const now = Date.now();
    return (state.shoutouts || []).filter((c) => {
      const exp = c.Expires ? Date.parse(c.Expires) : null;
      return !exp || exp > now;
    }).sort((a, b) => Date.parse(b.Created || 0) - Date.parse(a.Created || 0));
  }

  function renderAlertsAndShoutouts() {
    const active = activeCallouts();
    const alertKeys = new Map((CFG.alerts || []).map((a) => [a.key, a]));
    const liveAlerts = active.filter((c) => alertKeys.has(String(c.Type || "").toLowerCase()));
    const callouts = active.filter((c) => !alertKeys.has(String(c.Type || "").toLowerCase()));

    // Top live alert chips
    const bar = $("#alertBar");
    bar.innerHTML = liveAlerts.map((a) => {
      const def = alertKeys.get(String(a.Type || "").toLowerCase());
      const remMs = a.Expires ? Math.max(0, Date.parse(a.Expires) - Date.now()) : 0;
      const mins = Math.ceil(remMs / 60000);
      return `<div class="alert-chip">
        <div class="alert-chip-main">
          <span class="alert-chip-icon">${esc(def.icon)}</span>
          <div><strong>${esc(def.label)}:</strong> ${esc(a.Message || def.note)}</div>
        </div>
        <span class="alert-chip-time">${mins > 0 ? mins + "m left" : "Live"}</span>
      </div>`;
    }).join("");

    // Shoutouts & announcements
    const sec = $("#shoutoutsSection");
    const list = $("#shoutoutList");
    if (!callouts.length) {
      sec.classList.add("hidden");
      list.innerHTML = "";
      return;
    }
    sec.classList.remove("hidden");
    const badgeMap = new Map(((CFG.callouts && CFG.callouts.badges) || []).map((b) => [b.key, b]));
    list.innerHTML = callouts.map((c) => {
      const isAnn = String(c.Type || "").toLowerCase() === "announcement";
      const badge = badgeMap.get(String(c.Badge || ""));
      const who = isAnn ? "📢 Announcement" : ("⭐ " + (c.Commander || "Alliance"));
      const badgeHtml = badge ? `<span class="pill-tag pill-info">${esc(badge.icon)} ${esc(badge.label)}</span>` : "";
      const meta = [c.Author ? "by " + c.Author : "", c.Created ? dateOnly(c.Created) : ""].filter(Boolean).join(" · ");
      return `<div class="ribbon-item ${isAnn ? "announcement" : ""}">
        <div class="ribbon-item-main">
          <span class="ribbon-who">${esc(who)}</span>
          ${badgeHtml}
          <span class="ribbon-msg">${esc(c.Message)}</span>
        </div>
        ${meta ? `<span class="ribbon-meta">${esc(meta)}</span>` : ""}
      </div>`;
    }).join("");
  }

  // ---------------- SVG CHARTS ----------------

  function bindTooltip(svg, points) {
    const tip = $("#chartTip");
    svg.addEventListener("mousemove", (e) => {
      const t = e.target.closest("[data-tip]");
      if (!t) { tip.classList.add("hidden"); return; }
      tip.innerHTML = t.getAttribute("data-tip");
      tip.classList.remove("hidden");
      tip.style.left = Math.min(window.innerWidth - 220, e.clientX + 12) + "px";
      tip.style.top = Math.max(8, e.clientY - 38) + "px";
    });
    svg.addEventListener("mouseleave", () => tip.classList.add("hidden"));
  }

  function renderSparkline(values) {
    const pts = (values || []).filter((v) => v !== null && v !== undefined);
    if (pts.length < 2) return `<span class="muted">—</span>`;
    const min = Math.min(...pts), max = Math.max(...pts), span = max - min || 1;
    const w = 78, h = 24;
    const coords = pts.map((v, i) => {
      const x = (i / (pts.length - 1)) * (w - 4) + 2;
      const y = h - 3 - ((v - min) / span) * (h - 6);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(" ");
    const col = pts[pts.length - 1] >= pts[0] ? "#34d399" : "#f87171";
    return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><polyline fill="none" stroke="${col}" stroke-width="1.8" points="${coords}"/></svg>`;
  }

  /** Compute daily total alliance power + least-squares projection band (kWcl pattern). */
  function computeAllianceTotals() {
    const dates = state.powerHistory.dates || [];
    const members = state.powerHistory.members || [];
    const daily = dates.map((d, di) => {
      let sum = 0, count = 0;
      for (const m of members) {
        if (m.status && String(m.status).toLowerCase() !== "active") continue;
        const v = m.values[di];
        if (v !== null && v !== undefined) { sum += v; count++; }
      }
      return { date: d, total: sum, count };
    }).filter((x) => x.count > 0);
    return daily;
  }

  function linearProjection(series, horizonDays) {
    const pCfg = CFG.projection || {};
    const maxCount = Math.max(...series.map((s) => s.count), 1);
    const minCount = maxCount * (pCfg.minCompleteness || 0.6);
    const win = pCfg.windowDays || 30;
    const lastTs = Date.parse(series[series.length - 1].date + "T00:00:00Z");
    let ignored = 0;
    const fitPts = [];
    for (const s of series) {
      const ts = Date.parse(s.date + "T00:00:00Z");
      if (win > 0 && (lastTs - ts) / 86400000 > win) continue;
      if (s.count < minCount) { ignored++; continue; }
      fitPts.push({ x: (ts - Date.parse(series[0].date + "T00:00:00Z")) / 86400000, y: s.total, ts });
    }
    if (fitPts.length < (pCfg.minPoints || 4)) return null;

    const n = fitPts.length;
    const mx = fitPts.reduce((a, p) => a + p.x, 0) / n;
    const my = fitPts.reduce((a, p) => a + p.y, 0) / n;
    let sxx = 0, sxy = 0;
    for (const p of fitPts) { sxx += (p.x - mx) ** 2; sxy += (p.x - mx) * (p.y - my); }
    if (!sxx) return null;
    const slope = sxy / sxx;
    const intercept = my - slope * mx;
    const sse = fitPts.reduce((a, p) => a + (p.y - (intercept + slope * p.x)) ** 2, 0);
    const se = Math.sqrt(sse / Math.max(1, n - 2));
    const z = 1.2816; // ~80% prediction interval

    const lastPt = fitPts[fitPts.length - 1];
    const future = [];
    const steps = Math.min(horizonDays, 30);
    for (let i = 1; i <= steps; i++) {
      const dayOffset = Math.round((horizonDays * i) / steps);
      const x = lastPt.x + dayOffset;
      const yhat = intercept + slope * x;
      const half = z * se * Math.sqrt(1 + 1 / n + ((x - mx) ** 2) / sxx);
      const d = new Date(lastPt.ts + dayOffset * 86400000).toISOString().slice(0, 10);
      future.push({ date: d, y: yhat, lo: yhat - half, hi: yhat + half });
    }
    return { slope, future, ignored, fitCount: n };
  }

  function renderAllianceChart() {
    const el = $("#allianceChart");
    const note = $("#projNote");
    const allDaily = computeAllianceTotals();
    if (!allDaily.length) {
      el.innerHTML = `<p class="muted" style="padding:24px 0;text-align:center;">No power history snapshots found yet.</p>`;
      return;
    }

    const cutoffTs = state.allianceRange > 0
      ? Date.parse(allDaily[allDaily.length - 1].date + "T00:00:00Z") - state.allianceRange * 86400000
      : 0;
    const visible = allDaily.filter((d) => Date.parse(d.date + "T00:00:00Z") >= cutoffTs);
    const proj = state.projHorizon > 0 ? linearProjection(allDaily, state.projHorizon) : null;

    const allPoints = [
      ...visible.map((v) => ({ date: v.date, y: v.total, count: v.count, kind: "actual" })),
      ...(proj ? proj.future.map((f) => ({ date: f.date, y: f.y, lo: f.lo, hi: f.hi, kind: "proj" })) : []),
    ];

    const W = 900, H = 250, pad = { t: 16, r: 20, b: 30, l: 64 };
    const vals = [];
    for (const p of allPoints) {
      vals.push(p.y);
      if (p.lo !== undefined) vals.push(p.lo, p.hi);
    }
    const minY = Math.min(...vals) * 0.985;
    const maxY = Math.max(...vals) * 1.015;
    const spanY = maxY - minY || 1;

    const xAt = (i) => pad.l + (i / Math.max(1, allPoints.length - 1)) * (W - pad.l - pad.r);
    const yAt = (v) => pad.t + (1 - (v - minY) / spanY) * (H - pad.t - pad.b);

    let grid = "";
    for (let g = 0; g <= 4; g++) {
      const val = minY + (spanY * g) / 4;
      const y = yAt(val);
      grid += `<line x1="${pad.l}" y1="${y}" x2="${W - pad.r}" y2="${y}" stroke="rgba(148,163,184,0.14)"/>`;
      grid += `<text x="${pad.l - 8}" y="${y + 4}" text-anchor="end" fill="#8ea0bc" font-size="11" font-family="JetBrains Mono, monospace">${fmtCompact(val)}</text>`;
    }

    const actualPts = visible.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v.total).toFixed(1)}`);
    const areaPath = actualPts.length > 1
      ? `M ${actualPts[0]} L ${actualPts.join(" L ")} L ${xAt(visible.length - 1).toFixed(1)},${H - pad.b} L ${xAt(0).toFixed(1)},${H - pad.b} Z`
      : "";

    let projSvg = "";
    if (proj && proj.future.length) {
      const startIdx = visible.length - 1;
      const linePts = [
        `${xAt(startIdx).toFixed(1)},${yAt(visible[startIdx].total).toFixed(1)}`,
        ...proj.future.map((f, k) => `${xAt(startIdx + 1 + k).toFixed(1)},${yAt(f.y).toFixed(1)}`),
      ];
      const upper = [
        `${xAt(startIdx).toFixed(1)},${yAt(visible[startIdx].total).toFixed(1)}`,
        ...proj.future.map((f, k) => `${xAt(startIdx + 1 + k).toFixed(1)},${yAt(f.hi).toFixed(1)}`),
      ];
      const lower = proj.future.slice().reverse().map((f, k) => {
        const idx = startIdx + proj.future.length - k;
        return `${xAt(idx).toFixed(1)},${yAt(f.lo).toFixed(1)}`;
      });
      projSvg = `
        <polygon points="${upper.concat(lower).join(" ")}" fill="rgba(230,179,61,0.15)"/>
        <polyline fill="none" stroke="#e6b33d" stroke-width="2" stroke-dasharray="6 4" points="${linePts.join(" ")}"/>
      `;
      const end = proj.future[proj.future.length - 1];
      note.textContent = `+${state.projHorizon}d projection: ${fmtCompact(end.y)} (${fmtCompact(end.lo)} – ${fmtCompact(end.hi)}, ${fmtDelta(proj.slope)}/day from ${proj.fitCount} snapshots${proj.ignored ? `, ${proj.ignored} partial ignored` : ""}).`;
      note.classList.remove("hidden");
    } else {
      note.classList.add("hidden");
    }

    // X-axis labels (up to 6 evenly spaced)
    let xLabels = "";
    const step = Math.max(1, Math.floor(allPoints.length / 6));
    for (let i = 0; i < allPoints.length; i += step) {
      xLabels += `<text x="${xAt(i)}" y="${H - 8}" text-anchor="middle" fill="#8ea0bc" font-size="11" font-family="JetBrains Mono, monospace">${allPoints[i].date.slice(5)}</text>`;
    }

    const dots = allPoints.map((p, i) => {
      const tip = p.kind === "actual"
        ? `<strong>${p.date}</strong><br>Total Power: ${fmtCompact(p.y)}<br>${p.count} active recorded`
        : `<strong>${p.date} (Projected)</strong><br>Est: ${fmtCompact(p.y)}<br>80% band: ${fmtCompact(p.lo)} – ${fmtCompact(p.hi)}`;
      return `<circle cx="${xAt(i).toFixed(1)}" cy="${yAt(p.y).toFixed(1)}" r="4.5" fill="${p.kind === "actual" ? "#5cc8ff" : "#e6b33d"}" stroke="#070b16" stroke-width="1.5" data-tip="${esc(tip)}"/>`;
    }).join("");

    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}">
      <defs>
        <linearGradient id="ryseGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#3b82f6" stop-opacity="0.38"/>
          <stop offset="100%" stop-color="#3b82f6" stop-opacity="0.02"/>
        </linearGradient>
      </defs>
      ${grid}
      ${areaPath ? `<path d="${areaPath}" fill="url(#ryseGrad)"/>` : ""}
      ${actualPts.length > 1 ? `<polyline fill="none" stroke="#5cc8ff" stroke-width="2.4" points="${actualPts.join(" ")}"/>` : ""}
      ${projSvg}
      ${dots}
      ${xLabels}
    </svg>`;
    bindTooltip($("svg", el));
  }

  // ---------------- OVERVIEW RENDER ----------------

  function renderOverview() {
    renderAlertsAndShoutouts();

    const active = state.members.filter((m) => m.statusNorm === "active");
    const totalPower = active.reduce((s, m) => s + m.powerNum, 0);
    const avgPower = active.length ? totalPower / active.length : 0;
    const totalVs = (state.latestSummary.vsByMember || []).reduce((s, x) => s + (x.total || 0), 0);
    const totalDon = (state.latestSummary.donByMember || []).reduce((s, x) => s + (x.amount || 0), 0);

    const allDaily = computeAllianceTotals();
    const d7Alliance = allDaily.length >= 2
      ? allDaily[allDaily.length - 1].total - allDaily[Math.max(0, allDaily.length - 8)].total
      : null;

    const latestDate = allDaily.length ? allDaily[allDaily.length - 1].date : "—";
    $("#heroNote").textContent = `${active.length} active commanders · ${state.members.length} total on record · Latest snapshot ${latestDate}`;

    $("#heroStats").innerHTML = [
      { label: "Total Power", val: fmtCompact(totalPower), sub: d7Alliance !== null ? `<span class="${d7Alliance >= 0 ? "up" : "down"}">${fmtDelta(d7Alliance)}</span> recent` : "Active roster", gold: true },
      { label: "Active Commanders", val: String(active.length), sub: `Avg ${fmtCompact(avgPower)}` },
      { label: "Latest VS Week", val: fmtCompact(totalVs), sub: state.latestSummary.vsWeek ? `Week of ${state.latestSummary.vsWeek}` : "No VS data" },
      { label: "Latest Donations", val: fmtCompact(totalDon), sub: state.latestSummary.donWeek ? `Week of ${state.latestSummary.donWeek}` : "No donation data" },
    ].map((c) => `<div class="stat-card ${c.gold ? "gold" : ""}">
      <div class="stat-label">${c.label}</div>
      <div class="stat-val">${c.val}</div>
      <div class="stat-sub">${c.sub}</div>
    </div>`).join("");

    renderAllianceChart();

    // Alliance Command (R5 Leader + Warlord / Recruiter / Muse / Butler)
    const seatOrder = ["leader", "warlord", "recruiter", "muse", "butler"];
    const seatCards = [];
    for (const seat of seatOrder) {
      const m = active.find((x) => resolvePositionKey(x) === seat);
      if (!m) continue;
      const meta = POSITION_META[seat];
      seatCards.push(`
        <div class="leader-card ${meta.cardCls}" data-open-member="${esc(m.id)}">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:10px;">
            <span class="pos-badge ${meta.cls}">${meta.icon} ${meta.label}</span>
            <span class="rank-badge rank-${esc(m.rankNorm)}">${esc(m.rankNorm)}</span>
          </div>
          <div class="cmd-cell" style="margin-bottom:6px;">
            ${avatarHtml(m.current_name)}
            <strong style="font-size:15.5px;color:#fff;">${esc(m.current_name)}</strong>
          </div>
          <div class="hint" style="margin:0;display:flex;justify-content:space-between;gap:6px;flex-wrap:wrap;">
            <span>⚡ ${fmtCompact(m.powerNum)}</span>
            <span>${esc(m.timezone || m.location || "")}</span>
          </div>
        </div>`);
    }
    const leadSec = $("#leadershipSection");
    if (seatCards.length) {
      leadSec.classList.remove("hidden");
      $("#leadershipGrid").innerHTML = seatCards.join("");
    } else {
      leadSec.classList.add("hidden");
    }

    // Highlights
    renderBarList("#topVsList", (state.latestSummary.vsByMember || []).slice().sort((a, b) => b.total - a.total).slice(0, 7)
      .map((x) => ({ name: x.member_name, id: x.member_id, val: x.total, label: fmtCompact(x.total), cls: "gold" })));

    renderBarList("#topDonList", (state.latestSummary.donByMember || []).slice().sort((a, b) => b.amount - a.amount).slice(0, 7)
      .map((x) => ({ name: x.member_name, id: x.member_id, val: x.amount, label: fmtNum(x.amount), cls: "" })));

    renderBarList("#topKillsList", active.filter((m) => m.killsNum > 0).sort((a, b) => b.killsNum - a.killsNum).slice(0, 7)
      .map((m) => ({ name: m.current_name, id: m.id, val: m.killsNum, label: fmtCompact(m.killsNum), cls: "down" })));

    renderMovers();

    // Active & upcoming vacations
    const vacs = getActiveOrUpcomingVacations();
    const todayIsoStr = new Date().toISOString().slice(0, 10);
    if (vacs.length) {
      $("#vacationsSection").classList.remove("hidden");
      $("#vacationsList").innerHTML = vacs.map((v) => {
        const mem = state.memberById.get(String(v.member_id));
        const name = mem ? mem.current_name : v.member_id;
        const s = dateOnly(v.start_date || v.period_date);
        const e = dateOnly(v.end_date || v.period_date || v.start_date);
        const isNow = s <= todayIsoStr && e >= todayIsoStr;
        const scope = String(v.record_type || "all").toUpperCase();
        return `<span class="chip" style="cursor:pointer" data-open-member="${esc(v.member_id)}" title="${esc(v.reason || "Vacation / Exempt")}">
          ${avatarHtml(name, "sm")}
          <strong>${esc(name)}</strong>
          <span class="pill-tag ${isNow ? "pill-excused" : "pill-info"}">${isNow ? "AWAY" : "UPCOMING"} · ${esc(scope)}</span>
          <span class="muted mono">${esc(s)} → ${esc(e)}</span>
        </span>`;
      }).join("");
    } else {
      $("#vacationsSection").classList.add("hidden");
    }

    // New arrivals (joined in last 7 days)
    const cutoff = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
    const newcomers = active.filter((m) => m.join_date && dateOnly(m.join_date) >= cutoff);
    if (newcomers.length) {
      $("#newcomersSection").classList.remove("hidden");
      $("#newcomersList").innerHTML = newcomers.map((m) =>
        `<span class="chip" style="cursor:pointer" data-open-member="${esc(m.id)}">${avatarHtml(m.current_name, "sm")} ${esc(m.current_name)} <span class="muted">${esc(dateOnly(m.join_date))}</span></span>`
      ).join("");
    } else {
      $("#newcomersSection").classList.add("hidden");
    }

    // Hall of Fame
    if (state.hallOfFame.length) {
      $("#hofSection").classList.remove("hidden");
      $("#hofGrid").innerHTML = state.hallOfFame.slice().reverse().map((h) => `
        <div class="hof-card">
          <div class="muted" style="font-size:11px;text-transform:uppercase;letter-spacing:0.06em;">${esc(h.Event || h.Commendation || "MVP")} · ${esc(h.Week || "")}</div>
          <div style="display:flex;align-items:center;gap:10px;margin:8px 0 4px;">
            ${avatarHtml(h.Commander)}
            <div style="font-family:var(--font-display);font-size:17px;color:var(--gold-bright);">🏆 ${esc(h.Commander)}</div>
          </div>
          ${h.Notes ? `<div class="muted" style="font-size:12.5px;">${esc(h.Notes)}</div>` : ""}
        </div>`).join("");
    } else {
      $("#hofSection").classList.add("hidden");
    }

    // Charter
    const ch = CFG.charter;
    if (ch) {
      const vsMin = Number(state.alliance.vs_weekly_minimum) || (CFG.targets && CFG.targets.vsWeeklyMin) || 43000000;
      const donMin = Number(state.alliance.donation_weekly_minimum) || (CFG.targets && CFG.targets.donationWeeklyMin) || 30000;
      const rules = ch.rules.map((r) => {
        let val = r.value;
        if (r.label.toLowerCase().includes("vs")) val = fmtCompact(vsMin);
        if (r.label.toLowerCase().includes("donation")) val = fmtNum(donMin);
        return `<div class="charter-rule"><strong>${esc(r.label)}</strong><div class="val">${esc(val)}</div>${r.note ? `<div class="muted" style="font-size:12px;">${esc(r.note)}</div>` : ""}</div>`;
      }).join("");
      $("#charterBody").innerHTML = `<p class="charter-lead">${esc(ch.lead)}</p><div class="charter-rules">${rules}</div><p class="charter-join">${esc(ch.join)}</p>`;
    }
  }

  function renderBarList(selector, items) {
    const el = $(selector);
    if (!items.length) { el.innerHTML = `<p class="muted">No records yet.</p>`; return; }
    const max = Math.max(...items.map((x) => Math.abs(x.val)), 1);
    el.innerHTML = items.map((x) => {
      const pct = Math.max(4, Math.round((Math.abs(x.val) / max) * 100));
      return `<div class="bar-row" data-open-member="${esc(x.id || "")}" data-open-name="${esc(x.name)}">
        <span class="bar-name">${avatarHtml(x.name)}<span>${esc(x.name)}</span></span>
        <span class="bar-val ${x.cls || ""}">${esc(x.label)}</span>
        <div class="bar-track"><div class="bar-fill ${x.cls || ""}" style="width:${pct}%"></div></div>
      </div>`;
    }).join("");
  }

  function renderMovers() {
    const dates = state.powerHistory.dates || [];
    const active = state.members.filter((m) => m.statusNorm === "active");
    const scored = active.map((m) => {
      const delta = state.moversWindow === 0
        ? computeSeriesDelta(dates, m.series, 9999)
        : computeSeriesDelta(dates, m.series, state.moversWindow);
      return { id: m.id, name: m.current_name, delta };
    }).filter((x) => x.delta !== null && x.delta !== 0);

    const gainers = scored.filter((x) => x.delta > 0).sort((a, b) => b.delta - a.delta).slice(0, 8)
      .map((x) => ({ id: x.id, name: x.name, val: x.delta, label: fmtDelta(x.delta), cls: "up" }));
    const losers = scored.filter((x) => x.delta < 0).sort((a, b) => a.delta - b.delta).slice(0, 8)
      .map((x) => ({ id: x.id, name: x.name, val: x.delta, label: fmtDelta(x.delta), cls: "down" }));

    renderBarList("#gainersList", gainers);
    renderBarList("#losersList", losers);
  }

  // ---------------- MEMBERS, DOSSIER, COMPARE, TIERS ----------------

  function renderMembersView() {
    renderRoster();
    renderDossier();
    renderCompare();
    renderTiers();
  }

  function renderRoster() {
    const q = normalizeKey($("#rosterSearch").value);
    let rows = state.members.filter((m) => {
      if (state.rosterStatus !== "all" && m.statusNorm !== state.rosterStatus) return false;
      if (state.rosterRank !== "all" && m.rankNorm !== state.rosterRank) return false;
      if (q) {
        const hay = normalizeKey([m.current_name, m.position, m.location, m.timezone, m.notes].filter(Boolean).join(" "));
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const { key, dir } = state.rosterSort;
    const mul = dir === "asc" ? 1 : -1;
    rows.sort((a, b) => {
      if (key === "name") return mul * a.current_name.localeCompare(b.current_name);
      if (key === "rank") return mul * (rankOrder(a.rankNorm) - rankOrder(b.rankNorm));
      if (key === "location") {
        const la = [a.location, a.timezone].filter(Boolean).join(" ");
        const lb = [b.location, b.timezone].filter(Boolean).join(" ");
        return mul * la.localeCompare(lb);
      }
      const map = { power: "powerNum", d7: "d7", thp: "thpNum", kills: "killsNum", latestVs: "latestVs", latestDon: "latestDon", rankIdx: "powerNum" };
      const f = map[key] || "powerNum";
      return mul * ((a[f] || 0) - (b[f] || 0));
    });

    const tbody = $("#rosterTable tbody");
    const todayStr = new Date().toISOString().slice(0, 10);
    tbody.innerHTML = rows.map((m, idx) => {
      const locTz = [m.location, m.timezone].filter(Boolean).join(" · ");
      const noteTip = m.notes ? ` title="${esc(m.notes)}"` : "";
      const activeVac = isExcused(m.id, null, todayStr, false);
      return `
      <tr class="clickable" data-open-member="${esc(m.id)}"${noteTip}>
        <td class="num muted">${idx + 1}</td>
        <td><span class="cmd-cell">${avatarHtml(m.current_name)}<span><strong>${esc(m.current_name)}</strong>${posBadgeHtml(m) ? " " + posBadgeHtml(m) : ""}${activeVac ? ` <span class="pill-tag pill-excused" title="Exempt ${esc(dateOnly(activeVac.start_date))} → ${esc(dateOnly(activeVac.end_date))}: ${esc(activeVac.reason || "Vacation")}">🏖️ Away</span>` : ""}${m.notes ? ` <span title="${esc(m.notes)}" style="opacity:0.75;font-size:12px;">📝</span>` : ""}${m.statusNorm !== "active" ? ` <span class="pill-tag pill-fail">${esc(m.statusNorm)}</span>` : ""}</span></span></td>
        <td><span class="rank-badge rank-${esc(m.rankNorm)}">${esc(m.rankNorm)}</span></td>
        <td class="muted" style="font-size:12.5px;white-space:nowrap;">${locTz ? esc(locTz) : "—"}</td>
        <td class="num">${fmtCompact(m.powerNum)}</td>
        <td class="num ${m.d7 > 0 ? "up" : m.d7 < 0 ? "down" : "muted"}">${fmtDelta(m.d7)}</td>
        <td class="num">${m.thpNum ? fmtCompact(m.thpNum) : "—"}</td>
        <td class="num">${m.killsNum ? fmtCompact(m.killsNum) : "—"}</td>
        <td class="num">${m.latestVs ? fmtCompact(m.latestVs) : "—"}</td>
        <td class="num">${m.latestDon ? fmtNum(m.latestDon) : "—"}</td>
        <td>${renderSparkline(m.series)}</td>
      </tr>
    `;
    }).join("") || `<tr><td colspan="11" class="muted" style="text-align:center;">No matching commanders.</td></tr>`;
  }

  function renderDossier() {
    const m = state.memberById.get(String(state.dossierId));
    const el = $("#dossierBody");
    if (!m) { el.innerHTML = `<p class="muted">Select a commander to view their dossier.</p>`; return; }

    const dates = state.powerHistory.dates || [];
    const pts = dates.map((d, i) => ({ date: d, val: m.series[i] })).filter((p) => p.val !== null && p.val !== undefined);
    const totalGrowth = pts.length >= 2 ? pts[pts.length - 1].val - pts[0].val : null;

    let prevNames = [];
    try { prevNames = JSON.parse(m.previous_names || "[]"); } catch {}

    let localTimeStr = "";
    if (m.timezone) {
      try {
        localTimeStr = new Intl.DateTimeFormat("en-US", { timeZone: m.timezone, hour: "2-digit", minute: "2-digit", weekday: "short" }).format(new Date());
      } catch {
        // Parse UTC offset labels like "UTC-6 Chicago", "UTC-3:30 St. John's", "UTC+3 Istanbul"
        const om = String(m.timezone).match(/UTC\s*([+-])\s*(\d{1,2})(?::(\d{2}))?/i);
        if (om) {
          const sign = om[1] === "-" ? -1 : 1;
          const mins = sign * (parseInt(om[2], 10) * 60 + parseInt(om[3] || "0", 10));
          const shifted = new Date(Date.now() + mins * 60000);
          localTimeStr = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", hour: "2-digit", minute: "2-digit", weekday: "short" }).format(shifted);
        }
      }
    }
    const memVacs = (state.excused || []).filter((ex) => String(ex.member_id) === String(m.id))
      .sort((a, b) => dateOnly(b.start_date || b.period_date).localeCompare(dateOnly(a.start_date || a.period_date)));
    const todayDos = new Date().toISOString().slice(0, 10);
    const activeDosVac = isExcused(m.id, null, todayDos, false);

    el.innerHTML = `
      <div class="panel-head">
        <div style="display:flex;align-items:flex-start;gap:14px;">
          ${avatarHtml(m.current_name, true)}
          <div>
            <h3 style="margin:0;font-family:var(--font-display);font-size:21px;color:#fff;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              ${esc(m.current_name)} <span class="rank-badge rank-${esc(m.rankNorm)}">${esc(m.rankNorm)}</span>
              ${posBadgeHtml(m)}
              ${activeDosVac ? `<span class="pill-tag pill-excused">🏖️ On Vacation until ${esc(dateOnly(activeDosVac.end_date || activeDosVac.start_date))}</span>` : ""}
            </h3>
            <p class="hint" style="margin:5px 0 0;">
              Status: <strong>${esc(m.statusNorm)}</strong>
              ${m.location ? ` · 📍 ${esc(m.location)}` : ""}
              ${m.timezone ? ` · 🕒 ${esc(m.timezone)}${localTimeStr ? " (" + esc(localTimeStr) + ")" : ""}` : ""}
              ${m.join_date ? ` · Joined ${esc(dateOnly(m.join_date))}` : ""}
              ${prevNames.length ? ` · Prev names: ${esc(prevNames.join(", "))}` : ""}
              ${m.profession ? ` · ${esc(m.profession)}` : ""}
            </p>
            ${m.notes ? `<p style="margin:9px 0 0;padding:9px 12px;border-radius:10px;background:rgba(5,8,17,0.65);border:1px solid var(--border);font-size:13px;">📝 <strong>Notes:</strong> ${esc(m.notes)}</p>` : ""}
            ${memVacs.length ? `<div class="chips" style="margin:9px 0 0;">${memVacs.slice(0, 3).map((v) => `<span class="pill-tag pill-excused">🏖️ ${esc(dateOnly(v.start_date || v.period_date))} → ${esc(dateOnly(v.end_date || v.start_date))} (${esc(String(v.record_type || "all").toUpperCase())}${v.reason ? ": " + esc(v.reason) : ""})</span>`).join("")}</div>` : ""}
          </div>
        </div>
        <button type="button" class="btn-ghost btn-sm" id="addDossierToCompare">+ Compare</button>
      </div>
      <div class="stat-row">
        <div class="stat-card gold"><div class="stat-label">Current Power</div><div class="stat-val">${fmtCompact(m.powerNum)}</div><div class="stat-sub">7d: ${fmtDelta(m.d7)}</div></div>
        <div class="stat-card"><div class="stat-label">Total Hero Power</div><div class="stat-val">${m.thpNum ? fmtCompact(m.thpNum) : "—"}</div><div class="stat-sub">Total tracked growth: ${fmtDelta(totalGrowth)}</div></div>
        <div class="stat-card"><div class="stat-label">Kills</div><div class="stat-val">${m.killsNum ? fmtCompact(m.killsNum) : "—"}</div><div class="stat-sub">Latest VS: ${fmtCompact(m.latestVs)}</div></div>
        <div class="stat-card"><div class="stat-label">Latest Donations</div><div class="stat-val">${m.latestDon ? fmtNum(m.latestDon) : "—"}</div><div class="stat-sub">${pts.length} power snapshots</div></div>
      </div>
      <div class="chart" id="dossierChart"></div>
    `;

    $("#addDossierToCompare").onclick = () => {
      addCompareById(String(m.id));
    };

    const chartEl = $("#dossierChart");
    if (pts.length < 2) {
      chartEl.innerHTML = `<p class="muted" style="text-align:center;padding:18px 0;">Not enough snapshots to chart yet.</p>`;
      return;
    }
    const W = 860, H = 200, pad = { t: 14, r: 16, b: 26, l: 60 };
    const min = Math.min(...pts.map((p) => p.val)) * 0.99;
    const max = Math.max(...pts.map((p) => p.val)) * 1.01;
    const span = max - min || 1;
    const xAt = (i) => pad.l + (i / (pts.length - 1)) * (W - pad.l - pad.r);
    const yAt = (v) => pad.t + (1 - (v - min) / span) * (H - pad.t - pad.b);
    const line = pts.map((p, i) => `${xAt(i).toFixed(1)},${yAt(p.val).toFixed(1)}`).join(" ");
    const dots = pts.map((p, i) => `<circle cx="${xAt(i).toFixed(1)}" cy="${yAt(p.val).toFixed(1)}" r="4" fill="#e6b33d" data-tip="<strong>${p.date}</strong><br>Power: ${fmtCompact(p.val)}"/>`).join("");
    chartEl.innerHTML = `<svg viewBox="0 0 ${W} ${H}">
      <line x1="${pad.l}" y1="${pad.t}" x2="${W - pad.r}" y2="${pad.t}" stroke="rgba(148,163,184,0.12)"/>
      <line x1="${pad.l}" y1="${H - pad.b}" x2="${W - pad.r}" y2="${H - pad.b}" stroke="rgba(148,163,184,0.18)"/>
      <text x="${pad.l - 6}" y="${pad.t + 6}" text-anchor="end" fill="#8ea0bc" font-size="11">${fmtCompact(max)}</text>
      <text x="${pad.l - 6}" y="${H - pad.b}" text-anchor="end" fill="#8ea0bc" font-size="11">${fmtCompact(min)}</text>
      <polyline fill="none" stroke="#e6b33d" stroke-width="2.4" points="${line}"/>
      ${dots}
    </svg>`;
    bindTooltip($("svg", chartEl));
  }

  const COMPARE_COLORS = ["#e6b33d", "#5cc8ff", "#34d399", "#f87171", "#c084fc", "#fb923c"];

  function addCompareById(id) {
    if (!id || state.compareIds.includes(id) || state.compareIds.length >= 6) return;
    state.compareIds.push(id);
    renderCompare();
  }

  function renderCompare() {
    const chips = $("#compareChips");
    const legend = $("#compareLegend");
    const chartEl = $("#compareChart");
    const selected = state.compareIds.map((id) => state.memberById.get(id)).filter(Boolean);

    chips.innerHTML = selected.map((m, i) => `
      <span class="chip" style="border-color:${COMPARE_COLORS[i]}">
        <span class="legend-dot" style="background:${COMPARE_COLORS[i]}"></span>
        ${esc(m.current_name)}
        <button type="button" data-rm-compare="${esc(m.id)}" aria-label="Remove">×</button>
      </span>`).join("");

    legend.innerHTML = selected.map((m, i) => `
      <span class="legend-item"><span class="legend-dot" style="background:${COMPARE_COLORS[i]}"></span>${esc(m.current_name)} (${fmtCompact(m.powerNum)})</span>
    `).join("");

    const dates = state.powerHistory.dates || [];
    if (!selected.length || dates.length < 2) {
      chartEl.innerHTML = `<p class="muted" style="text-align:center;padding:24px 0;">Add commanders above to compare trajectories.</p>`;
      return;
    }

    const seriesList = selected.map((m, idx) => {
      const raw = dates.map((d, i) => ({ i, date: d, v: m.series[i] })).filter((p) => p.v !== null && p.v !== undefined);
      const base = raw.length ? raw[0].v : 1;
      return {
        member: m,
        color: COMPARE_COLORS[idx],
        pts: raw.map((p) => ({
          i: p.i,
          date: p.date,
          val: state.compareMode === "indexed" ? ((p.v - base) / (base || 1)) * 100 : p.v,
          raw: p.v,
        })),
      };
    });

    const allVals = seriesList.flatMap((s) => s.pts.map((p) => p.val));
    if (!allVals.length) { chartEl.innerHTML = `<p class="muted">No overlapping history.</p>`; return; }

    const W = 880, H = 240, pad = { t: 16, r: 20, b: 28, l: 64 };
    const min = Math.min(...allVals), max = Math.max(...allVals), span = max - min || 1;
    const xAt = (i) => pad.l + (i / Math.max(1, dates.length - 1)) * (W - pad.l - pad.r);
    const yAt = (v) => pad.t + (1 - (v - min) / span) * (H - pad.t - pad.b);

    let lines = "";
    for (const s of seriesList) {
      if (s.pts.length < 2) continue;
      const poly = s.pts.map((p) => `${xAt(p.i).toFixed(1)},${yAt(p.val).toFixed(1)}`).join(" ");
      lines += `<polyline fill="none" stroke="${s.color}" stroke-width="2.2" points="${poly}"/>`;
      lines += s.pts.map((p) => `<circle cx="${xAt(p.i).toFixed(1)}" cy="${yAt(p.val).toFixed(1)}" r="3.5" fill="${s.color}" data-tip="<strong>${esc(s.member.current_name)}</strong> · ${p.date}<br>${state.compareMode === "indexed" ? p.val.toFixed(1) + "% (" + fmtCompact(p.raw) + ")" : fmtCompact(p.val)}"/>`).join("");
    }

    const fmtY = (v) => state.compareMode === "indexed" ? (v >= 0 ? "+" : "") + v.toFixed(1) + "%" : fmtCompact(v);
    chartEl.innerHTML = `<svg viewBox="0 0 ${W} ${H}">
      <line x1="${pad.l}" y1="${pad.t}" x2="${W - pad.r}" y2="${pad.t}" stroke="rgba(148,163,184,0.12)"/>
      <line x1="${pad.l}" y1="${H - pad.b}" x2="${W - pad.r}" y2="${H - pad.b}" stroke="rgba(148,163,184,0.18)"/>
      <text x="${pad.l - 8}" y="${pad.t + 5}" text-anchor="end" fill="#8ea0bc" font-size="11">${fmtY(max)}</text>
      <text x="${pad.l - 8}" y="${H - pad.b}" text-anchor="end" fill="#8ea0bc" font-size="11">${fmtY(min)}</text>
      ${lines}
    </svg>`;
    bindTooltip($("svg", chartEl));
  }

  function renderTiers() {
    const active = state.members.filter((m) => m.statusNorm === "active");
    const total = active.reduce((s, m) => s + m.powerNum, 0) || 1;
    const tiers = ["R5", "R4", "R3", "R2", "R1"];
    const colors = { R5: "#e6b33d", R4: "#a855f7", R3: "#3b82f6", R2: "#34d399", R1: "#64748b" };

    const rows = tiers.map((t) => {
      const list = active.filter((m) => m.rankNorm === t);
      const sum = list.reduce((s, m) => s + m.powerNum, 0);
      return { tier: t, count: list.length, sum, avg: list.length ? sum / list.length : 0, share: (sum / total) * 100 };
    }).filter((r) => r.count > 0);

    $("#tierBar").innerHTML = rows.map((r) =>
      `<div style="width:${r.share.toFixed(2)}%;background:${colors[r.tier]}" title="${r.tier}: ${r.share.toFixed(1)}%"></div>`
    ).join("");
    $("#tierLegend").innerHTML = rows.map((r) =>
      `<span class="legend-item"><span class="legend-dot" style="background:${colors[r.tier]}"></span>${r.tier} (${r.count})</span>`
    ).join("");
    $("#tierTable tbody").innerHTML = rows.map((r) => `<tr>
      <td><span class="rank-badge rank-${r.tier}">${r.tier}</span></td>
      <td class="num">${r.count}</td>
      <td class="num">${fmtCompact(r.sum)}</td>
      <td class="num">${fmtCompact(r.avg)}</td>
      <td class="num">${r.share.toFixed(1)}%</td>
    </tr>`).join("");
  }

  // ---------------- LAZY MODULE LOADER ----------------

  async function ensureModule(name, extra = {}) {
    const cacheKey = name + ":" + JSON.stringify(extra);
    if (state.modules[cacheKey]) return state.modules[cacheKey];
    const data = await apiGet({ action: "module", name, ...extra });
    state.modules[cacheKey] = data;
    return data;
  }

  // ---------------- VS PERFORMANCE ----------------

  async function renderVsTab(selectedWeek) {
    const mod = await ensureModule("vs", { week: "all" });
    const weeks = mod.weeks || [];
    const sel = $("#vsWeekSelect");
    if (!sel.options.length) {
      sel.innerHTML = weeks.map((w) => `<option value="${esc(w)}">Week of ${esc(w)}</option>`).join("");
    }
    const wk = selectedWeek || sel.value || weeks[0] || "";
    if (wk) sel.value = wk;

    const minTarget = Number(state.alliance.vs_weekly_minimum) || CFG.targets.vsWeeklyMin || 43000000;
    const wkScores = (mod.scores || []).filter((s) => mondayOf(s.competition_id || s.recorded_date) === wk);

    // Opponent meta banner
    const meta = (mod.meta || []).find((m) => mondayOf(m.competition_date) === wk || dateOnly(m.competition_date) === wk);
    const metaEl = $("#vsMetaBanner");
    if (meta && (meta.opponent_name || meta.opponent_tag)) {
      metaEl.classList.remove("hidden");
      metaEl.innerHTML = `<strong>Opponent:</strong> [${esc(meta.opponent_tag || "?")}] ${esc(meta.opponent_name || "")} (Server ${esc(meta.opponent_server || "?")}) · Outcome: <span class="pill-tag pill-info">${esc(meta.outcome || "pending")}</span>`;
    } else {
      metaEl.classList.add("hidden");
    }

    // Group by member + weekday (Mon=0 .. Sat=5) using competition_id (the VS day)
    const byMember = new Map();
    for (const s of wkScores) {
      const id = String(s.member_id || normalizeKey(s.member_name));
      let rec = byMember.get(id);
      if (!rec) {
        const mem = state.memberById.get(id) || state.memberByName.get(normalizeKey(s.member_name));
        rec = { id: mem ? mem.id : id, name: mem ? mem.current_name : s.member_name, rank: mem ? mem.rankNorm : "", days: [0, 0, 0, 0, 0, 0], total: 0 };
        byMember.set(id, rec);
      }
      const vDay = dateOnly(s.competition_id || s.recorded_date);
      const d = new Date(vDay + "T12:00:00Z");
      const wd = (d.getUTCDay() + 6) % 7; // Mon=0..Sun=6
      const sc = Number(s.score) || 0;
      if (wd >= 0 && wd < 6) rec.days[wd] = Math.max(rec.days[wd], sc);
      rec.total = rec.days.reduce((a, b) => a + b, 0);
    }

    const q = normalizeKey($("#vsSearch").value);
    const rows = [...byMember.values()]
      .filter((r) => !q || normalizeKey(r.name).includes(q))
      .sort((a, b) => b.total - a.total);

    const totalAll = rows.reduce((s, r) => s + r.total, 0);
    const passed = rows.filter((r) => r.total >= minTarget).length;
    const excusedCnt = rows.filter((r) => r.total < minTarget && isExcused(r.id, "vs", wk, true)).length;

    $("#vsStats").innerHTML = `
      <div class="stat-card gold"><div class="stat-label">Alliance VS Total</div><div class="stat-val">${fmtCompact(totalAll)}</div><div class="stat-sub">Week of ${esc(wk || "—")}</div></div>
      <div class="stat-card"><div class="stat-label">Participants</div><div class="stat-val">${rows.length}</div><div class="stat-sub">Avg ${fmtCompact(rows.length ? totalAll / rows.length : 0)}</div></div>
      <div class="stat-card"><div class="stat-label">Met ${fmtCompact(minTarget)} Min</div><div class="stat-val up">${passed}${excusedCnt ? ` <span class="warn" style="font-size:16px;">+${excusedCnt} 🏖️</span>` : ""}</div><div class="stat-sub">${rows.length ? Math.round(((passed + excusedCnt) / rows.length) * 100) : 0}% compliant / exempt</div></div>
    `;

    $("#vsTable tbody").innerHTML = rows.map((r, i) => {
      const exc = isExcused(r.id, "vs", wk, true);
      const badge = r.total >= minTarget
        ? `<span class="pill-tag pill-pass">PASS</span>`
        : exc
          ? `<span class="pill-tag pill-excused" title="${esc(exc.reason || "Vacation / Exempt")} (${esc(dateOnly(exc.start_date))} → ${esc(dateOnly(exc.end_date))})">🏖️ EXCUSED</span>`
          : `<span class="pill-tag pill-fail">BELOW</span>`;
      return `<tr class="clickable" data-open-member="${esc(r.id)}">
        <td class="num muted">${i + 1}</td>
        <td><span class="cmd-cell">${avatarHtml(r.name)}<strong>${esc(r.name)}</strong></span></td>
        <td>${r.rank ? `<span class="rank-badge rank-${esc(r.rank)}">${esc(r.rank)}</span>` : "—"}</td>
        ${r.days.map((v) => `<td class="num">${v ? fmtCompact(v) : `<span class="muted">—</span>`}</td>`).join("")}
        <td class="num"><strong>${fmtCompact(r.total)}</strong></td>
        <td>${badge}</td>
      </tr>`;
    }).join("") || `<tr><td colspan="11" class="muted" style="text-align:center;">No VS scores for this week.</td></tr>`;
  }

  function mondayOf(dateStr) {
    const d = new Date(dateOnly(dateStr) + "T12:00:00Z");
    if (isNaN(d.getTime())) return "";
    const day = d.getUTCDay();
    d.setUTCDate(d.getUTCDate() + (day === 0 ? -6 : 1 - day));
    return d.toISOString().slice(0, 10);
  }

  // ---------------- DONATIONS & KILLS ----------------

  async function renderDonationsAndKills() {
    const [donMod, killMod] = await Promise.all([
      ensureModule("donations", { week: "all" }),
      ensureModule("kills"),
    ]);

    const donSel = $("#donWeekSelect");
    const dWeeks = donMod.weeks || [];
    if (!donSel.options.length) {
      donSel.innerHTML = dWeeks.map((w) => `<option value="${esc(w)}">Week of ${esc(w)}</option>`).join("");
    }
    renderDonationsTable(donMod, donSel.value || dWeeks[0] || "");

    const killSel = $("#killDateSelect");
    const kDates = killMod.dates || [];
    if (!killSel.options.length) {
      killSel.innerHTML = kDates.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join("");
    }
    renderKillsTable(killMod, killSel.value || kDates[0] || "");
  }

  function renderDonationsTable(mod, wk) {
    const target = Number(state.alliance.donation_weekly_minimum) || CFG.targets.donationWeeklyMin || 30000;
    // Dedupe MAX per (member, recorded_date) and SUM across all days in week_of
    const dayMax = new Map();
    for (const s of (mod.scores || [])) {
      const sw = dateOnly(s.week_of || mondayOf(s.recorded_date));
      if (sw !== wk) continue;
      const key = String(s.member_id || normalizeKey(s.member_name));
      const recDt = dateOnly(s.recorded_date) || wk;
      const dk = key + "|" + recDt;
      const amt = Number(s.amount) || 0;
      const cur = dayMax.get(dk);
      if (!cur || amt > cur.amount) {
        dayMax.set(dk, { key, id: s.member_id || key, name: s.member_name, amount: amt, date: recDt });
      }
    }
    const byMem = new Map();
    for (const entry of dayMax.values()) {
      const cur = byMem.get(entry.key) || { id: entry.id, name: entry.name, amount: 0, date: "", days: 0 };
      cur.amount += entry.amount;
      cur.days++;
      if (!cur.date || entry.date > cur.date) cur.date = entry.date;
      byMem.set(entry.key, cur);
    }
    const rows = [...byMem.values()].sort((a, b) => b.amount - a.amount);
    const total = rows.reduce((s, r) => s + r.amount, 0);
    const met = rows.filter((r) => r.amount >= target).length;
    const excDon = rows.filter((r) => r.amount < target && isExcused(r.id, "donations", wk, true)).length;

    $("#donStats").innerHTML = `
      <div class="stat-card gold"><div class="stat-label">Total Donated</div><div class="stat-val">${fmtCompact(total)}</div></div>
      <div class="stat-card"><div class="stat-label">Met ${fmtNum(target)} Min</div><div class="stat-val up">${met}${excDon ? ` <span class="warn" style="font-size:15px;">+${excDon} 🏖️</span>` : ""} / ${rows.length}</div></div>
    `;

    $("#donTable tbody").innerHTML = rows.map((r, i) => {
      const exc = isExcused(r.id, "donations", wk, true);
      const badge = r.amount >= target
        ? `<span class="pill-tag pill-pass">PASS</span>`
        : exc
          ? `<span class="pill-tag pill-excused" title="${esc(exc.reason || "Vacation / Exempt")} (${esc(dateOnly(exc.start_date))} → ${esc(dateOnly(exc.end_date))})">🏖️ EXCUSED</span>`
          : `<span class="pill-tag pill-fail">BELOW</span>`;
      return `
      <tr class="clickable" data-open-member="${esc(r.id)}">
        <td class="num muted">${i + 1}</td>
        <td><span class="cmd-cell">${avatarHtml(r.name)}<strong>${esc(r.name)}</strong></span></td>
        <td class="num">${fmtNum(r.amount)}</td>
        <td class="mono muted">${esc(r.date)}${r.days > 1 ? ` (${r.days}d)` : ""}</td>
        <td>${badge}</td>
      </tr>`;
    }).join("") || `<tr><td colspan="5" class="muted">No donation records.</td></tr>`;
  }

  function renderKillsTable(mod, dt) {
    const dates = mod.dates || [];
    const prevDate = dates[dates.indexOf(dt) + 1] || null;
    const prevMap = new Map();
    if (prevDate) {
      for (const s of (mod.scores || [])) {
        if (dateOnly(s.recorded_date) === prevDate) {
          prevMap.set(String(s.member_id || normalizeKey(s.member_name)), Number(s.score) || 0);
        }
      }
    }
    const rows = (mod.scores || [])
      .filter((s) => dateOnly(s.recorded_date) === dt)
      .map((s) => {
        const key = String(s.member_id || normalizeKey(s.member_name));
        const sc = Number(s.score) || 0;
        const prev = prevMap.get(key);
        return { id: s.member_id || key, name: s.member_name, score: sc, delta: prev !== undefined ? sc - prev : null };
      })
      .sort((a, b) => b.score - a.score);

    const total = rows.reduce((s, r) => s + r.score, 0);
    $("#killStats").innerHTML = `
      <div class="stat-card gold"><div class="stat-label">Alliance Kills</div><div class="stat-val">${fmtCompact(total)}</div></div>
      <div class="stat-card"><div class="stat-label">Tracked Members</div><div class="stat-val">${rows.length}</div></div>
    `;

    $("#killTable tbody").innerHTML = rows.map((r, i) => `
      <tr class="clickable" data-open-member="${esc(r.id)}">
        <td class="num muted">${i + 1}</td>
        <td><span class="cmd-cell">${avatarHtml(r.name)}<strong>${esc(r.name)}</strong></span></td>
        <td class="num">${fmtCompact(r.score)}</td>
        <td class="num ${r.delta > 0 ? "up" : "muted"}">${r.delta !== null ? fmtDelta(r.delta) : "—"}</td>
      </tr>`).join("") || `<tr><td colspan="4" class="muted">No kill scores for ${esc(dt)}.</td></tr>`;
  }

  // ---------------- EVENTS (EXERCISE, DESERT STORM, ZOMBIE SIEGE) ----------------

  const STAR_ICONS = {
    mvp: "👑", alliance_champion: "🏆", star_of_desert_storm: "🌪️",
    soldier_crusher: "⚔️", guardian_defender: "🛡️", divine_healer: "💚",
    grind_king: "⚡", alliance_exercise_mvp: "🔥", doom_elite_slayer: "💀",
    best_manager: "📋", alliance_sponsor: "💰", good_helper: "🤝",
    excavator_radar: "⛏️", shining_star: "🌟",
  };

  async function renderEventsTab() {
    const sub = state.activeEventSub;
    $$("#eventsSubTabs .seg-btn").forEach((b) => b.classList.toggle("active", b.dataset.ev === sub));
    ["alliance_star", "exercise", "desert_storm", "zombie_siege"].forEach((k) => {
      $("#ev-" + k).classList.toggle("hidden", k !== sub);
    });

    if (sub === "alliance_star") {
      const mod = await ensureModule("alliance_star");
      const allAwards = mod.awards || [];
      const dates = mod.dates || [];
      const sel = $("#starWeekSelect");

      if (!dates.length) {
        sel.innerHTML = `<option value="">No Alliance Star weeks synced yet</option>`;
        $("#starStats").innerHTML = "";
        $("#starAwardGrid").innerHTML = `<div class="panel" style="grid-column:1/-1;"><p class="muted" style="margin:0;">No Alliance Star awards uploaded yet. Scan the 5-page Alliance Star book in the Android app or upload screenshots in Admin Console → Screenshot AI OCR.</p></div>`;
        $("#starTrophyTable tbody").innerHTML = `<tr><td colspan="4" class="muted" style="text-align:center;">No trophies recorded yet.</td></tr>`;
        return;
      }

      if (!sel.options.length || sel.options[0].value === "") {
        sel.innerHTML = dates.map((dt) => {
          const sample = allAwards.find((a) => a.event_date === dt) || {};
          const evLbl = sample.event_number ? `Event #${sample.event_number} · ` : "";
          const wkLbl = sample.week_of ? ` (Week of ${sample.week_of})` : "";
          return `<option value="${esc(dt)}">${esc(evLbl + dt + wkLbl)}</option>`;
        }).join("");
      }

      const chosenDate = sel.value || dates[0];
      const wkAwards = allAwards
        .filter((a) => a.event_date === chosenDate)
        .sort((a, b) => (Number(a.page) || 99) - (Number(b.page) || 99));

      const mvp = wkAwards.find((a) => a.award_key === "mvp");
      const evNum = wkAwards[0] && wkAwards[0].event_number;

      $("#starStats").innerHTML = `
        <div class="stat-card gold"><div class="stat-label">Weekly MVP</div><div class="stat-val">${esc(mvp ? mvp.member_name : "—")}</div><div class="stat-sub">${evNum ? "Event #" + esc(evNum) + " · " : ""}${esc(chosenDate)}</div></div>
        <div class="stat-card"><div class="stat-label">Awards Recorded</div><div class="stat-val">${wkAwards.length} / 14</div><div class="stat-sub">Pages 1–5</div></div>
        <div class="stat-card"><div class="stat-label">Weeks Archived</div><div class="stat-val">${dates.length}</div><div class="stat-sub">${allAwards.length} total trophies</div></div>
      `;

      $("#starAwardGrid").innerHTML = wkAwards.map((a) => {
        const ico = STAR_ICONS[a.award_key] || "⭐";
        const isTop = a.award_key === "mvp" || a.award_key === "alliance_champion" || a.award_key === "shining_star";
        return `<div class="hof-card" style="cursor:pointer;${isTop ? "" : "border-color:var(--border);background:var(--glass);"}" data-open-member="${esc(a.member_id || "")}" data-open-name="${esc(a.member_name)}">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
            <span style="font-family:var(--font-mono);font-size:11px;text-transform:uppercase;letter-spacing:0.06em;color:${isTop ? "var(--gold-bright)" : "var(--cyan)"};">${ico} ${esc(a.award_title || a.award_key)}</span>
            <span class="pill-tag pill-info">P${esc(a.page || "?")}</span>
          </div>
          <div style="display:flex;align-items:center;gap:10px;margin:10px 0 6px;">
            ${avatarHtml(a.member_name)}
            <div style="font-family:var(--font-display);font-size:17px;font-weight:700;color:#fff;">${esc(a.member_name)}</div>
          </div>
          <div class="muted" style="font-size:12.5px;">${esc(a.stat_text || (a.stat_value !== "" ? "Score: " + a.stat_value : ""))}</div>
        </div>`;
      }).join("");

      // All-Time Trophy Count Leaderboard across all archived weeks
      const byCmd = new Map();
      for (const a of allAwards) {
        const key = a.member_id ? ("id:" + a.member_id) : ("n:" + normalizeKey(a.member_name));
        let rec = byCmd.get(key);
        if (!rec) {
          const mem = (a.member_id && state.memberById.get(String(a.member_id))) || state.memberByName.get(normalizeKey(a.member_name));
          rec = { id: mem ? mem.id : a.member_id, name: mem ? mem.current_name : a.member_name, count: 0, titles: {} };
          byCmd.set(key, rec);
        }
        rec.count++;
        const t = a.award_title || a.award_key;
        rec.titles[t] = (rec.titles[t] || 0) + 1;
      }
      const leaders = [...byCmd.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
      $("#starTrophyTable tbody").innerHTML = leaders.map((l, idx) => {
        const pills = Object.entries(l.titles)
          .sort((a, b) => b[1] - a[1])
          .map(([t, c]) => `<span class="pill-tag pill-info" style="margin:2px;">${esc(t)}${c > 1 ? " ×" + c : ""}</span>`)
          .join(" ");
        return `<tr class="clickable" data-open-member="${esc(l.id || "")}" data-open-name="${esc(l.name)}">
          <td class="num muted">${idx + 1}</td>
          <td><span class="cmd-cell">${avatarHtml(l.name)}<strong>${esc(l.name)}</strong></span></td>
          <td class="num"><strong style="color:var(--gold-bright);">🏆 ${l.count}</strong></td>
          <td>${pills}</td>
        </tr>`;
      }).join("");
      return;
    }

    if (sub === "exercise") {
      const mod = await ensureModule("exercise");
      const events = (mod.events || []).slice().sort((a, b) => String(b.event_date).localeCompare(String(a.event_date)));
      const sel = $("#exEventSelect");
      if (!sel.options.length) {
        sel.innerHTML = events.map((e) => `<option value="${esc(e.id)}">${esc(dateOnly(e.event_date))} · MVP: ${esc(e.mvp_member_name || "—")}</option>`).join("");
      }
      const ev = events.find((e) => e.id === sel.value) || events[0];
      if (!ev) return;
      const scores = (mod.scores || [])
        .filter((s) => s.exercise_id === ev.id || dateOnly(s.recorded_date) === dateOnly(ev.event_date))
        .sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0));
      const total = scores.reduce((s, x) => s + (Number(x.score) || 0), 0);
      $("#exStats").innerHTML = `
        <div class="stat-card gold"><div class="stat-label">MVP</div><div class="stat-val">${esc(ev.mvp_member_name || (scores[0] && scores[0].member_name) || "—")}</div><div class="stat-sub">${fmtCompact(Number(ev.mvp_score) || (scores[0] && Number(scores[0].score)) || 0)}</div></div>
        <div class="stat-card"><div class="stat-label">Total Damage</div><div class="stat-val">${fmtCompact(total)}</div><div class="stat-sub">${scores.length} participants</div></div>
      `;
      $("#exTable tbody").innerHTML = scores.map((s, i) => `<tr>
        <td class="num muted">${s.rank || i + 1}</td>
        <td><span class="cmd-cell">${avatarHtml(s.member_name)}<strong>${esc(s.member_name)}</strong></span></td>
        <td class="num">${fmtCompact(Number(s.score) || 0)}</td>
      </tr>`).join("");
    }

    if (sub === "desert_storm") {
      const mod = await ensureModule("desert_storm");
      const events = (mod.events || []).slice().sort((a, b) => String(b.event_date).localeCompare(String(a.event_date)));
      const sel = $("#dsEventSelect");
      if (!sel.options.length) {
        sel.innerHTML = events.map((e) => `<option value="${esc(e.id)}">${esc(dateOnly(e.event_date))} (${esc(e.status || "")})</option>`).join("");
      }
      const ev = events.find((e) => e.id === sel.value) || events[0];
      if (!ev) return;

      const scores = (mod.scores || []).filter((s) => s.event_id === ev.id).sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0));
      const isTeamA = (t) => /\ba\b/i.test(String(t || "")) || String(t || "").trim().toUpperCase() === "A" || String(t || "").toLowerCase().includes("team a");
      const isTeamB = (t) => /\bb\b/i.test(String(t || "")) || String(t || "").trim().toUpperCase() === "B" || String(t || "").toLowerCase().includes("team b");
      const teamA = scores.filter((s) => isTeamA(s.team));
      const teamB = scores.filter((s) => isTeamB(s.team));

      const sumA = teamA.reduce((acc, s) => acc + (Number(s.score) || 0), 0);
      const sumB = teamB.reduce((acc, s) => acc + (Number(s.score) || 0), 0);

      const fmtTeamCard = (label, gold, resRaw, finalScore, teamTotal, oppTag, oppName, sumPts, count) => {
        const resClean = String(resRaw || "").trim();
        const showRes = resClean && resClean.toLowerCase() !== "pending";
        const recorded = Number(finalScore || teamTotal) || 0;
        const displayVal = recorded || sumPts;
        const oppStr = (oppTag || oppName) ? `vs ${esc(oppTag || "")} ${esc(oppName || "")}`.trim() : "";
        const subParts = [];
        if (oppStr) subParts.push(oppStr);
        subParts.push(`${count} player${count === 1 ? "" : "s"}${recorded ? "" : " · Player pts total"}`);
        const resTag = showRes
          ? ` <span class="pill-tag ${resClean.toLowerCase() === "win" ? "pill-pass" : "pill-fail"}">${esc(resClean.toUpperCase())}</span>`
          : "";
        return `<div class="stat-card${gold ? " gold" : ""}">
          <div class="stat-label">${esc(label)}${resTag}</div>
          <div class="stat-val">${fmtCompact(displayVal)}</div>
          <div class="stat-sub">${subParts.join(" · ")}</div>
        </div>`;
      };

      $("#dsStats").innerHTML =
        fmtTeamCard("Team A", true, ev.team_a_result, ev.team_a_final_score, ev.team_a_total, ev.team_a_opponent_tag, ev.team_a_opponent_name, sumA, teamA.length) +
        fmtTeamCard("Team B", false, ev.team_b_result, ev.team_b_final_score, ev.team_b_total, ev.team_b_opponent_tag, ev.team_b_opponent_name, sumB, teamB.length);

      const renderTeamRows = (list) => list.map((s, i) => `<tr>
        <td class="num">${i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : i + 1}</td>
        <td><span class="cmd-cell">${avatarHtml(s.member_name)}<strong>${esc(s.member_name)}</strong></span></td>
        <td class="num">${fmtCompact(Number(s.score) || 0)}</td>
      </tr>`).join("") || `<tr><td colspan="3" class="muted">No scores logged.</td></tr>`;

      $("#dsTeamAHeading").textContent = `🏜️ Team A (${teamA.length} players · ${fmtCompact(sumA)} pts)`;
      $("#dsTeamBHeading").textContent = `🏜️ Team B (${teamB.length} players · ${fmtCompact(sumB)} pts)`;
      $("#dsTeamATable tbody").innerHTML = renderTeamRows(teamA);
      $("#dsTeamBTable tbody").innerHTML = renderTeamRows(teamB);

      $("#dsCombinedHeading").textContent = `🏆 Combined Leaderboard (${scores.length} players · ${fmtCompact(sumA + sumB)} pts)`;
      $("#dsScoreTable tbody").innerHTML = scores.map((s, i) => `<tr>
        <td class="num">${i + 1}</td>
        <td><span class="pill-tag ${isTeamA(s.team) ? "pill-pass" : "pill-info"}">${esc(s.team || "—")}</span></td>
        <td><span class="cmd-cell">${avatarHtml(s.member_name)}<strong>${esc(s.member_name)}</strong></span></td>
        <td class="num">${fmtCompact(Number(s.score) || 0)}</td>
      </tr>`).join("") || `<tr><td colspan="4" class="muted">No scores logged.</td></tr>`;

      const assigns = (mod.assignments || []).filter((a) => a.event_id === ev.id);
      const mapPanel = $("#dsMapPanel");
      if (mapPanel) mapPanel.classList.toggle("hidden", assigns.length === 0);
      $("#dsMapTable tbody").innerHTML = assigns.map((a) => `<tr>
        <td><span class="pill-tag pill-info">${esc(a.team || "—")}</span></td>
        <td>${esc(a.phase || "—")}</td>
        <td>${esc(a.zone_id || "—")}</td>
        <td><span class="cmd-cell">${avatarHtml(a.member_name, "sm")}<strong>${esc(a.member_name)}</strong></span></td>
      </tr>`).join("") || `<tr><td colspan="4" class="muted">No map assignments for this event.</td></tr>`;
    }

    if (sub === "zombie_siege") {
      const mod = await ensureModule("zombie_siege");
      const events = (mod.events || []).slice().sort((a, b) => String(b.event_date).localeCompare(String(a.event_date)));
      const sel = $("#zsEventSelect");
      if (!sel.options.length) {
        sel.innerHTML = events.map((e) => `<option value="${esc(e.id)}">${esc(dateOnly(e.event_date))} · ${esc(e.total_waves || 20)} waves</option>`).join("");
      }
      const ev = events.find((e) => e.id === sel.value) || events[0];
      if (!ev) return;
      const scores = (mod.scores || [])
        .filter((s) => s.event_id === ev.id || dateOnly(s.recorded_date) === dateOnly(ev.event_date))
        .sort((a, b) => (Number(a.ranking) || 999) - (Number(b.ranking) || 999));
      const perfects = scores.filter((s) => String(s.is_perfect).toLowerCase() === "true").length;
      $("#zsStats").innerHTML = `
        <div class="stat-card gold"><div class="stat-label">Total Waves</div><div class="stat-val">${esc(ev.total_waves || 20)}</div><div class="stat-sub">Stronghold Lv ${esc(ev.stronghold_level || "—")}</div></div>
        <div class="stat-card"><div class="stat-label">Perfect Runs</div><div class="stat-val up">${perfects} / ${scores.length}</div></div>
      `;
      $("#zsTable tbody").innerHTML = scores.map((s, i) => `<tr>
        <td class="num muted">${s.ranking || i + 1}</td>
        <td><span class="cmd-cell">${avatarHtml(s.member_name)}<strong>${esc(s.member_name)}</strong></span></td>
        <td class="num">${esc(s.waves_survived || 0)}</td>
        <td>${String(s.is_perfect).toLowerCase() === "true" ? `<span class="pill-tag pill-pass">PERFECT</span>` : `<span class="muted">—</span>`}</td>
        <td class="num">${s.power_level ? fmtCompact(parsePower(s.power_level)) : "—"}</td>
      </tr>`).join("");
    }
  }

  // ---------------- TRAINS ----------------

  function parseUtcOffsetHrs(tz) {
    if (!tz) return null;
    const s = String(tz).trim();
    const m = s.match(/(?:UTC|GMT)\s*([+-])\s*(\d{1,2})(?::(\d{2}))?/i);
    if (m) return (m[1] === "-" ? -1 : 1) * (Number(m[2]) + Number(m[3] || 0) / 60);
    try {
      const parts = new Intl.DateTimeFormat("en-US", { timeZone: s, timeZoneName: "shortOffset" }).formatToParts(new Date());
      const tzPart = (parts.find((p) => p.type === "timeZoneName") || {}).value || "";
      const m2 = tzPart.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/i);
      if (m2) return (m2[1] === "-" ? -1 : 1) * (Number(m2[2]) + Number(m2[3] || 0) / 60);
      if (tzPart === "GMT" || tzPart === "UTC") return 0;
    } catch {}
    return null;
  }

  function formatViewerLocalTime(serverTime, isoDate) {
    const m = String(serverTime || "12:00").match(/^(\d{1,2}):(\d{2})/);
    const sHour = m ? Number(m[1]) : 12;
    const sMin = m ? Number(m[2]) : 0;
    const baseDate = dateOnly(isoDate) || new Date().toISOString().slice(0, 10);
    const utcMs = Date.parse(`${baseDate}T00:00:00Z`) + ((sHour + 2) * 60 + sMin) * 60000;
    const dt = new Date(utcMs);
    if (isNaN(dt.getTime())) return "";
    try {
      const timeStr = new Intl.DateTimeFormat(undefined, {
        hour: "numeric",
        minute: "2-digit",
        timeZoneName: "short",
      }).format(dt);
      const locDate = new Intl.DateTimeFormat("en-CA", {
        year: "numeric", month: "2-digit", day: "2-digit",
      }).format(dt);
      const shift = locDate > baseDate ? " (+1d)" : locDate < baseDate ? " (-1d)" : "";
      return timeStr + shift;
    } catch {
      return dt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    }
  }

  function formatLocalTrainTime(serverTime, offsetHrs) {
    if (offsetHrs === null || offsetHrs === undefined) return "";
    const m = String(serverTime || "12:00").match(/^(\d{1,2}):(\d{2})/);
    const sHour = m ? Number(m[1]) : 12;
    const sMin = m ? Number(m[2]) : 0;
    // Server time is GMT-2
    const utcMin = (sHour + 2) * 60 + sMin;
    let locMin = Math.round(utcMin + offsetHrs * 60);
    let shift = "";
    if (locMin >= 1440) { locMin -= 1440; shift = "+1d"; }
    else if (locMin < 0) { locMin += 1440; shift = "-1d"; }
    return `${String(Math.floor(locMin / 60) % 24).padStart(2, "0")}:${String(locMin % 60).padStart(2, "0")}${shift}`;
  }

  function sundayOf(iso) {
    const dt = dateOnly(iso);
    if (!dt) return "";
    const d = new Date(dt + "T00:00:00Z");
    if (isNaN(d.getTime())) return "";
    d.setUTCDate(d.getUTCDate() - d.getUTCDay());
    return d.toISOString().slice(0, 10);
  }

  function addDays(iso, n) {
    return new Date(Date.parse(dateOnly(iso) + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
  }

  function lookupTrainMember(id, name) {
    if (id && state.memberById.has(String(id))) return state.memberById.get(String(id));
    if (name && state.memberByName.has(normalizeKey(name))) return state.memberByName.get(normalizeKey(name));
    if (name) {
      const stripped = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
      return state.members.find((m) =>
        String(m.current_name || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim() === stripped
      ) || null;
    }
    return null;
  }

  function computeTrainProtection(cm, vm, notes) {
    const n = String(notes || "");
    if (/Select Guardian/i.test(n)) return { short: "Select Guardian", full: "Select Guardian Protector", isGuardian: true };
    if (/Select VIP/i.test(n)) return { short: "Select VIP", full: "Select VIP", isGuardian: false };
    if (!cm || !vm) return { short: "Select VIP", full: "Select VIP", isGuardian: false };
    const useThp = cm.thpNum > 0 && vm.thpNum > 0;
    const cStr = useThp ? cm.thpNum : cm.powerNum;
    const vStr = useThp ? vm.thpNum : vm.powerNum;
    if (vStr > cStr) return { short: "Select Guardian", full: "Select Guardian Protector", isGuardian: true };
    return { short: "Select VIP", full: "Select VIP", isGuardian: false };
  }

  function parseTrainCriteria(notes) {
    const n = String(notes || "");
    const cMatch = n.match(/C:\s*([^|]+)/i);
    const vMatch = n.match(/VIP:\s*([^|]+)/i);
    const tplMatch = n.match(/^(Competition Week|Rest Week)/i);
    const swapMatch = n.match(/(TZ-Swap(?:ped)?\s*\([^)]*\))/i);
    return {
      template: tplMatch ? tplMatch[1] : "",
      cCrit: cMatch ? cMatch[1].trim() : "",
      vCrit: vMatch ? vMatch[1].trim() : "",
      tzSwap: swapMatch ? swapMatch[1].trim() : "",
    };
  }

  async function renderTrainsTab() {
    const mod = await ensureModule("trains");
    const allRosters = (mod.rosters || []).filter((r) => dateOnly(r.train_date));
    const grid = $("#trainGrid");
    const banner = $("#trainWeekBanner");
    const badges = $("#trainHeaderBadges");

    if (!allRosters.length) {
      if (badges) badges.innerHTML = "";
      grid.innerHTML = `<div class="panel"><p class="muted">No train rosters scheduled yet.</p></div>`;
      return;
    }

    // ONLY display the latest scheduled week (Sunday–Saturday containing the most recent train_date)
    const sortedDesc = allRosters.slice().sort((a, b) => dateOnly(b.train_date).localeCompare(dateOnly(a.train_date)));
    const latestDt = dateOnly(sortedDesc[0].train_date);
    const weekSun = sundayOf(latestDt);
    const weekSat = addDays(weekSun, 6);
    const weekTrains = allRosters
      .filter((r) => {
        const dt = dateOnly(r.train_date);
        return dt >= weekSun && dt <= weekSat;
      })
      .sort((a, b) => {
        const dc = dateOnly(a.train_date).localeCompare(dateOnly(b.train_date));
        if (dc !== 0) return dc;
        const aT = String(a.id || "").endsWith("_t2") || String(a.departure_time || "").startsWith("18") ? 2 : 1;
        const bT = String(b.id || "").endsWith("_t2") || String(b.departure_time || "").startsWith("18") ? 2 : 1;
        return aT - bT;
      });

    const detectedTpl = weekTrains.map((t) => parseTrainCriteria(t.notes).template).find(Boolean) || "Weekly Schedule";
    const t1Yours = formatViewerLocalTime("12:00", weekSun);
    const t2Yours = formatViewerLocalTime("18:00", weekSun);
    if (banner) {
      banner.innerHTML = `<strong>${esc(detectedTpl)}</strong> · Sun <strong>${esc(weekSun)}</strong> → Sat <strong>${esc(weekSat)}</strong> · Train 1: <strong>12:00 Server</strong> (${esc(t1Yours || "14:00 UTC")} your time) · Train 2: <strong>18:00 Server</strong> (${esc(t2Yours || "20:00 UTC")} your time)`;
    }
    const shuffledCount = weekTrains.filter((t) => parseTrainCriteria(t.notes).tzSwap).length;
    if (badges) {
      badges.innerHTML = `
        <span class="pill-tag pill-excused">✨ MUST Make Train Gold</span>
        <span class="pill-tag pill-info">🚂 ${weekTrains.length} Trains This Week</span>
        ${shuffledCount ? `<span class="pill-tag pill-excused">🔀 ${shuffledCount} TZ-Shuffled</span>` : ""}
      `;
    }

    // Group by day Sunday -> Saturday
    const byDate = new Map();
    for (const t of weekTrains) {
      const dt = dateOnly(t.train_date);
      if (!byDate.has(dt)) byDate.set(dt, []);
      byDate.get(dt).push(t);
    }

    const fullDayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const orderedDates = [...byDate.keys()].sort((a, b) => a.localeCompare(b));

    const renderSingleTrain = (t, idxInDay) => {
      const dt = dateOnly(t.train_date);
      const dep = t.departure_time || (String(t.id || "").endsWith("_t2") ? "18:00" : idxInDay === 1 ? "18:00" : "12:00");
      const isT2 = String(t.id || "").endsWith("_t2") || String(dep).startsWith("18");
      const tNum = isT2 ? 2 : 1;
      const viewerLocal = formatViewerLocalTime(dep, dt);
      const cm = lookupTrainMember(t.conductor_id, t.conductor_name);
      const vm = lookupTrainMember(t.vip_id, t.vip_name);
      const cOff = parseUtcOffsetHrs(cm && cm.timezone);
      const vOff = parseUtcOffsetHrs(vm && vm.timezone);
      const cLoc = formatLocalTrainTime(dep, cOff);
      const vLoc = formatLocalTrainTime(dep, vOff);
      const prot = computeTrainProtection(cm, vm, t.notes);
      const crit = parseTrainCriteria(t.notes);

      let tzGapPill = "";
      if (t.conductor_name && t.vip_name && cOff !== null && vOff !== null) {
        const d = Math.round(Math.min(Math.abs(cOff - vOff), 24 - Math.abs(cOff - vOff)) * 10) / 10;
        const cls = d <= 2 ? "pill-pass" : d <= 4 ? "pill-excused" : "pill-fail";
        tzGapPill = `<span class="pill-tag ${cls}">${d === 0 ? "🕒 Same TZ" : `🕒 ΔTZ ±${d}h`}</span>`;
      }

      let riders = [];
      try { riders = JSON.parse(t.riders || "[]"); } catch {}
      const riderNames = riders.map((r) => (typeof r === "string" ? r : r.member_name || r.name)).filter(Boolean);

      return `<div class="train-card">
        <div class="train-card-head">
          <span class="pill-tag ${isT2 ? "pill-excused" : "pill-info"}">🚂 Train ${tNum} · ${esc(dep)} Server${viewerLocal ? ` · ${esc(viewerLocal)}` : ""}</span>
          <span style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
            ${tzGapPill}
            <span class="pill-tag ${prot.isGuardian ? "pill-excused" : "pill-pass"}">🛡️ ${esc(prot.full)}</span>
          </span>
        </div>
        <div class="train-slot clickable" data-open-member="${esc(cm ? cm.id : (t.conductor_id || ""))}" data-open-name="${esc(t.conductor_name || "")}">
          <div>
            <div class="muted" style="font-size:11px;text-transform:uppercase;letter-spacing:0.06em;">Conductor${crit.cCrit ? ` · ${esc(crit.cCrit)}` : ""}</div>
            <div class="cmd-cell" style="margin-top:3px;">${t.conductor_name ? avatarHtml(t.conductor_name, "sm") : ""}<strong>${esc(t.conductor_name || "TBD")}</strong></div>
          </div>
          <div style="text-align:right;">
            ${cm && cm.timezone ? `<span class="pill-tag pill-info">${esc(cm.timezone)}</span>` : ""}
            ${cLoc ? `<div class="mono muted" style="font-size:11.5px;margin-top:3px;">${esc(cLoc)} local</div>` : ""}
          </div>
        </div>
        <div class="train-slot clickable" data-open-member="${esc(vm ? vm.id : (t.vip_id || ""))}" data-open-name="${esc(t.vip_name || "")}">
          <div>
            <div class="muted" style="font-size:11px;text-transform:uppercase;letter-spacing:0.06em;">VIP${crit.vCrit ? ` · ${esc(crit.vCrit)}` : ""}</div>
            <div class="cmd-cell" style="margin-top:3px;">${t.vip_name ? avatarHtml(t.vip_name, "sm") : ""}<strong style="color:var(--gold-bright)">${esc(t.vip_name || "TBD")}</strong></div>
          </div>
          <div style="text-align:right;">
            ${vm && vm.timezone ? `<span class="pill-tag pill-info">${esc(vm.timezone)}</span>` : ""}
            ${vLoc ? `<div class="mono muted" style="font-size:11.5px;margin-top:3px;">${esc(vLoc)} local</div>` : ""}
          </div>
        </div>
        ${crit.tzSwap ? `<div style="margin-top:6px;"><span class="pill-tag pill-excused">🔀 ${esc(crit.tzSwap)}</span></div>` : ""}
        ${riderNames.length ? `<div class="train-slot"><span class="muted">Riders (${riderNames.length})</span><span style="text-align:right;max-width:68%;font-size:12px;">${esc(riderNames.join(", "))}</span></div>` : ""}
      </div>`;
    };

    grid.innerHTML = orderedDates.map((dt) => {
      const list = byDate.get(dt) || [];
      const dayIdx = new Date(dt + "T00:00:00Z").getUTCDay();
      const dayName = fullDayNames[dayIdx] || dt;
      return `<div class="train-day-card">
        <div class="train-day-head">
          <span class="train-date">📅 ${esc(dayName)} · ${esc(dt)}</span>
          <span class="muted mono" style="font-size:12px;">${list.length} train${list.length > 1 ? "s" : ""}</span>
        </div>
        <div class="train-pair-grid">
          ${list.map((t, i) => renderSingleTrain(t, i)).join("")}
        </div>
      </div>`;
    }).join("");
  }

  // ---------------- TIMEZONES & GLOBAL WORLD MAP ----------------

  const COUNTRY_COORDS = {
    canada: [51.0, -96.5],
    "united states": [39.5, -98.35],
    usa: [39.5, -98.35],
    mexico: [23.6, -102.5],
    "trinidad and tobago": [10.69, -61.22],
    cuba: [21.52, -77.78],
    bahamas: [25.03, -77.39],
    turkey: [39.0, 35.2],
    indonesia: [-2.5, 118.0],
    "saudi arabia": [23.88, 45.08],
    syria: [34.8, 38.99],
    morocco: [31.79, -7.09],
    qatar: [25.35, 51.18],
    "united arab emirates": [23.42, 53.85],
    uae: [23.42, 53.85],
    "south korea": [35.91, 127.77],
    korea: [35.91, 127.77],
    france: [46.23, 2.21],
    lebanon: [33.85, 35.86],
    yemen: [15.55, 48.52],
    libya: [26.34, 17.23],
    bahrain: [26.07, 50.55],
    egypt: [26.82, 30.8],
    philippines: [12.88, 121.77],
    palestine: [31.95, 35.23],
    "united kingdom": [54.5, -2.5],
    uk: [54.5, -2.5],
    germany: [51.16, 10.45],
    netherlands: [52.13, 5.29],
    spain: [40.46, -3.75],
    italy: [41.87, 12.57],
    poland: [51.92, 19.15],
    brazil: [-14.24, -51.93],
    argentina: [-38.42, -63.62],
    australia: [-25.27, 133.77],
    japan: [36.2, 138.25],
    india: [20.59, 78.96],
    russia: [61.52, 105.32],
    singapore: [1.35, 103.82],
    malaysia: [4.21, 101.98],
    vietnam: [14.06, 108.28],
    thailand: [15.87, 100.99],
    iraq: [33.22, 43.68],
    jordan: [30.59, 36.24],
    kuwait: [29.31, 47.48],
    oman: [21.47, 55.98],
    "south africa": [-30.56, 22.94],
    venezuela: [6.42, -66.59],
    colombia: [4.57, -74.3],
    chile: [-35.68, -71.54],
  };

  function stripCountryFlag(loc) {
    return String(loc || "")
      .replace(/[\u{1F1E6}-\u{1F1FF}]/gu, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function formatLiveClockForOffset(offsetHrs) {
    if (offsetHrs === null || offsetHrs === undefined) return "—";
    const shifted = new Date(Date.now() + offsetHrs * 3600000);
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      hour: "numeric",
      minute: "2-digit",
      weekday: "short",
    }).format(shifted);
  }

  function currentServerDateAndHour() {
    // Last War Server Time = GMT-2
    const srv = new Date(Date.now() - 2 * 3600000);
    const hh = srv.getUTCHours();
    const mm = String(srv.getUTCMinutes()).padStart(2, "0");
    return {
      hour: hh,
      label: `${String(hh).padStart(2, "0")}:${mm} Server (GMT-2)`,
    };
  }

  function computeHourlyServerActivity(activeMembers) {
    const tracked = activeMembers
      .map((m) => ({ m, off: parseUtcOffsetHrs(m.timezone) }))
      .filter((x) => x.off !== null);

    const hours = [];
    for (let srvH = 0; srvH < 24; srvH++) {
      const utcH = (srvH + 2) % 24;
      const awake = [];
      const sleeping = [];
      for (const { m, off } of tracked) {
        const locH = ((utcH + off) % 24 + 24) % 24;
        if (locH >= 8 && locH < 23) awake.push({ m, off, locH });
        else sleeping.push({ m, off, locH });
      }
      const online = awake.length;
      hours.push({
        srvH,
        label: `${String(srvH).padStart(2, "0")}:00`,
        awake,
        sleeping,
        online,
        pctOnline: tracked.length ? Math.round((online / tracked.length) * 100) : 0,
      });
    }
    return { trackedCount: tracked.length, hours };
  }

  let leafletLoadPromise = null;
  let worldMapInstance = null;
  let worldMapMarkers = new Map();

  function loadLeaflet() {
    if (window.L) return Promise.resolve(window.L);
    if (leafletLoadPromise) return leafletLoadPromise;
    leafletLoadPromise = new Promise((resolve, reject) => {
      if (!document.getElementById("leaflet-css")) {
        const link = document.createElement("link");
        link.id = "leaflet-css";
        link.rel = "stylesheet";
        link.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
        document.head.appendChild(link);
      }
      const sc = document.createElement("script");
      sc.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
      sc.onload = () => resolve(window.L);
      sc.onerror = () => reject(new Error("Could not load map library"));
      document.head.appendChild(sc);
    });
    return leafletLoadPromise;
  }

  function renderTzHourDetail(hourObj, totalTracked) {
    const box = $("#tzHourDetail");
    if (!hourObj || !box) return;
    const todayIsoStr = new Date().toISOString().slice(0, 10);
    const viewerLoc = formatViewerLocalTime(hourObj.label, todayIsoStr);
    const fmtChip = ({ m, locH }) => {
      const hh = String(Math.floor(locH)).padStart(2, "0");
      const mm = String(Math.round((locH % 1) * 60)).padStart(2, "0");
      return `<span class="chip" style="cursor:pointer;" data-open-member="${esc(m.id)}">${avatarHtml(m.current_name, "sm")}<strong>${esc(m.current_name)}</strong> <span class="muted mono">${hh}:${mm}</span></span>`;
    };
    box.classList.remove("hidden");
    box.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
        <div>
          <strong style="font-family:var(--font-display);font-size:16px;color:var(--gold-bright);">🕒 ${esc(hourObj.label)} Server</strong>
          ${viewerLoc ? `<span class="pill-tag pill-info" style="margin-left:8px;">Your time: ${esc(viewerLoc)}</span>` : ""}
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <span class="pill-tag pill-pass">☀️ Awake: ${hourObj.awake.length}/${totalTracked} (${hourObj.pctOnline}%)</span>
          <span class="pill-tag pill-info">🌙 Sleeping: ${hourObj.sleeping.length}</span>
        </div>
      </div>
      ${hourObj.awake.length ? `<div style="margin-bottom:10px;"><div class="hint" style="margin:0 0 6px;color:var(--gold-bright);">☀️ Awake (08:00–23:00 local) — ${hourObj.awake.length}</div><div class="chips" style="margin:0;">${hourObj.awake.map(fmtChip).join("")}</div></div>` : ""}
      ${hourObj.sleeping.length ? `<div><div class="hint" style="margin:0 0 6px;color:var(--muted);">🌙 Sleeping (23:00–08:00 local) — ${hourObj.sleeping.length}</div><div class="chips" style="margin:0;">${hourObj.sleeping.map(fmtChip).join("")}</div></div>` : ""}
    `;
  }

  async function renderTimezonesTab() {
    const active = state.members.filter((m) => m.statusNorm === "active");
    const srvNow = currentServerDateAndHour();
    const { trackedCount, hours } = computeHourlyServerActivity(active);
    const todayIsoStr = new Date().toISOString().slice(0, 10);

    const rankedHours = hours.slice().sort((a, b) => b.online - a.online || a.srvH - b.srvH);
    const peakHour = rankedHours[0];
    const peakCount = peakHour.online;
    const nowHour = hours[srvNow.hour];

    let bestWinStart = 12, bestWinTotal = -1;
    for (let h = 0; h < 24; h++) {
      const sc = hours[h].online + hours[(h + 1) % 24].online + hours[(h + 2) % 24].online;
      if (sc > bestWinTotal) { bestWinTotal = sc; bestWinStart = h; }
    }
    const winEnd = (bestWinStart + 3) % 24;
    const winLabel = `${String(bestWinStart).padStart(2, "0")}:00–${String(winEnd).padStart(2, "0")}:00`;
    const peakViewerLoc = formatViewerLocalTime(peakHour.label, todayIsoStr);
    const winStartLoc = formatViewerLocalTime(`${String(bestWinStart).padStart(2, "0")}:00`, todayIsoStr);
    const winEndLoc = formatViewerLocalTime(`${String(winEnd).padStart(2, "0")}:00`, todayIsoStr);
    const nowViewerExact = new Intl.DateTimeFormat(undefined, {
      hour: "numeric", minute: "2-digit", timeZoneName: "short",
    }).format(new Date());

    let americas = 0, euMena = 0, apac = 0;
    for (const m of active) {
      const off = parseUtcOffsetHrs(m.timezone);
      if (off === null) continue;
      if (off <= -3) americas++;
      else if (off <= 4) euMena++;
      else apac++;
    }
    $("#tzLiveClockLine").innerHTML = `Live Server Time: <strong style="color:var(--gold-bright);">${esc(srvNow.label)}</strong> · Your browser: <strong style="color:var(--cyan);">${esc(nowViewerExact)}</strong> · Click any bar to see who is awake`;
    $("#tzRegionChips").innerHTML = `
      <span class="pill-tag pill-info">🌎 Americas: ${americas}</span>
      <span class="pill-tag pill-excused">🌍 EU / MENA: ${euMena}</span>
      <span class="pill-tag pill-pass">🌏 Asia-Pacific: ${apac}</span>
    `;

    const tzMap = new Map();
    const countryMap = new Map();
    for (const m of active) {
      if (m.timezone) {
        const key = m.timezone.trim();
        const rec = tzMap.get(key) || { tz: key, off: parseUtcOffsetHrs(key), members: [] };
        rec.members.push(m);
        tzMap.set(key, rec);
      }
      if (m.location) {
        const key = m.location.trim();
        const rec = countryMap.get(key) || { loc: key, clean: stripCountryFlag(key), members: [] };
        rec.members.push(m);
        countryMap.set(key, rec);
      }
    }

    $("#tzStats").innerHTML = `
      <div class="stat-card gold">
        <div class="stat-label">Peak Server Hour</div>
        <div class="stat-val">${esc(peakHour.label)} Server</div>
        <div class="stat-sub">${peakHour.online}/${trackedCount} awake (${peakHour.pctOnline}%) · <strong style="color:var(--cyan);">${esc(peakViewerLoc || "")}</strong></div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Best 3h Rally Window</div>
        <div class="stat-val">${esc(winLabel)}</div>
        <div class="stat-sub"><strong style="color:var(--cyan);">${esc(winStartLoc)} → ${esc(winEndLoc)}</strong> · Most awake</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Awake Right Now</div>
        <div class="stat-val up">${nowHour.online} <span style="font-size:14px;color:var(--muted);">/ ${trackedCount}</span></div>
        <div class="stat-sub">☀️ ${nowHour.awake.length} Awake · 🌙 ${nowHour.sleeping.length} Sleeping · <strong style="color:var(--cyan);">${esc(nowViewerExact)}</strong></div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Global Footprint</div>
        <div class="stat-val">${countryMap.size} <span style="font-size:14px;color:var(--muted);">countries</span></div>
        <div class="stat-sub">${tzMap.size} timezones · ${trackedCount}/${active.length} tracked</div>
      </div>
    `;

    if (state.selectedServerHour === null) state.selectedServerHour = peakHour.srvH;
    const W = 940, H = 250, pad = { t: 22, r: 16, b: 44, l: 42 };
    const plotW = W - pad.l - pad.r;
    const plotH = H - pad.t - pad.b;
    const maxY = Math.max(10, ...hours.map((h) => h.online));
    const slotW = plotW / 24;
    const barW = Math.max(14, slotW - 8);

    let grid = "";
    for (let g = 0; g <= 4; g++) {
      const val = Math.round((maxY * g) / 4);
      const y = pad.t + plotH - (val / maxY) * plotH;
      grid += `<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${W - pad.r}" y2="${y.toFixed(1)}" stroke="rgba(148,163,184,0.13)"/>`;
      grid += `<text x="${pad.l - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#8ea0bc" font-size="10.5" font-family="JetBrains Mono, monospace">${val}</text>`;
    }

    const barsSvg = hours.map((h) => {
      const x = pad.l + h.srvH * slotW + (slotW - barW) / 2;
      const totalH = (h.online / maxY) * plotH;
      const yTotal = pad.t + plotH - totalH;
      const isNow = h.srvH === srvNow.hour;
      const isSel = h.srvH === state.selectedServerHour;
      const isPeak = h.online === peakCount;
      const barFill = isNow ? "#34d399" : isPeak ? "#f0be49" : "#38bdf8";
      const vLoc = formatViewerLocalTime(h.label, todayIsoStr);
      const tip = `<strong>${h.label} Server</strong>${vLoc ? ` (${vLoc})` : ""}<br>☀️ Awake: <strong>${h.awake.length}/${trackedCount} (${h.pctOnline}%)</strong><br>🌙 Sleeping: <strong>${h.sleeping.length}</strong>`;
      return `<g class="tz-bar-clickable" data-srv-hour="${h.srvH}" data-tip="${esc(tip)}">
        ${isSel ? `<rect x="${(x - 3).toFixed(1)}" y="${pad.t}" width="${(barW + 6).toFixed(1)}" height="${plotH}" rx="5" fill="rgba(56,189,248,0.12)" stroke="rgba(56,189,248,0.55)" stroke-dasharray="3 2"/>` : ""}
        ${totalH > 0 ? `<rect x="${x.toFixed(1)}" y="${yTotal.toFixed(1)}" width="${barW.toFixed(1)}" height="${totalH.toFixed(1)}" rx="3" fill="${barFill}" fill-opacity="0.88"/>` : ""}
        ${isPeak ? `<text x="${(x + barW / 2).toFixed(1)}" y="${Math.max(12, yTotal - 5).toFixed(1)}" text-anchor="middle" fill="#ffe599" font-size="10" font-weight="700" font-family="JetBrains Mono, monospace">★</text>` : ""}
        ${isNow ? `<text x="${(x + barW / 2).toFixed(1)}" y="${(pad.t - 6).toFixed(1)}" text-anchor="middle" fill="#34d399" font-size="9.5" font-weight="700" font-family="JetBrains Mono, monospace">NOW</text>` : ""}
        <text x="${(x + barW / 2).toFixed(1)}" y="${H - 22}" text-anchor="middle" fill="${isNow ? "#34d399" : isSel ? "#fff" : "#8ea0bc"}" font-size="10" font-family="JetBrains Mono, monospace">${String(h.srvH).padStart(2, "0")}</text>
        ${h.srvH === 12 ? `<text x="${(x + barW / 2).toFixed(1)}" y="${H - 7}" text-anchor="middle" fill="#7dd3fc" font-size="9.5" font-weight="700" font-family="JetBrains Mono, monospace">T1</text>` : ""}
        ${h.srvH === 18 ? `<text x="${(x + barW / 2).toFixed(1)}" y="${H - 7}" text-anchor="middle" fill="#fde68a" font-size="9.5" font-weight="700" font-family="JetBrains Mono, monospace">T2</text>` : ""}
      </g>`;
    }).join("");

    const chartEl = $("#tzHeatmapChart");
    chartEl.innerHTML = `<svg viewBox="0 0 ${W} ${H}">${grid}${barsSvg}</svg>`;
    bindTooltip($("svg", chartEl));

    const advisorHours = [
      { h: peakHour.srvH, title: "★ Best Peak Hour", best: true },
      { h: 12, title: "🚂 Train 1 (12:00)" },
      { h: 14, title: "⚔️ Mid-Day (14:00)" },
      { h: 16, title: "🔥 Overlap (16:00)" },
      { h: 18, title: "🚂 Train 2 (18:00)" },
      { h: 20, title: "🌙 Evening (20:00)" },
    ].filter((item, idx, arr) => arr.findIndex((x) => x.h === item.h) === idx);

    $("#tzEventAdvisor").innerHTML = advisorHours.map((item) => {
      const ho = hours[item.h];
      const vLoc = formatViewerLocalTime(ho.label, todayIsoStr);
      const isSel = item.h === state.selectedServerHour;
      return `<div class="tz-adv-card ${item.best ? "best" : ""} ${isSel ? "selected" : ""}" data-adv-hour="${item.h}">
        <div class="tz-adv-head">${esc(item.title)}</div>
        <div class="tz-adv-val">${ho.online}/${trackedCount} <span style="font-size:13px;color:var(--gold-bright);">(${ho.pctOnline}%)</span></div>
        <div class="tz-adv-sub">☀️ ${ho.awake.length} Awake · 🌙 ${ho.sleeping.length} Sleeping</div>
        ${vLoc ? `<div class="tz-adv-sub mono" style="margin-top:2px;color:var(--cyan);">${esc(vLoc)}</div>` : ""}
      </div>`;
    }).join("");

    renderTzHourDetail(hours[state.selectedServerHour], trackedCount);

    chartEl.onclick = (e) => {
      const g = e.target.closest("[data-srv-hour]");
      if (!g) return;
      state.selectedServerHour = Number(g.dataset.srvHour);
      renderTimezonesTab();
    };
    $("#tzEventAdvisor").onclick = (e) => {
      const c = e.target.closest("[data-adv-hour]");
      if (!c) return;
      state.selectedServerHour = Number(c.dataset.advHour);
      renderTimezonesTab();
    };

    const tzRows = [...tzMap.values()].sort((a, b) => b.members.length - a.members.length || (a.off ?? 99) - (b.off ?? 99));
    $("#tzBreakdownTable tbody").innerHTML = tzRows.map((r) => {
      const pct = trackedCount ? ((r.members.length / trackedCount) * 100).toFixed(1) : "0";
      const clock = formatLiveClockForOffset(r.off);
      return `<tr>
        <td><strong>${esc(r.tz)}</strong></td>
        <td class="mono" style="color:var(--cyan);white-space:nowrap;">${esc(clock)}</td>
        <td class="num"><strong>${r.members.length}</strong></td>
        <td style="min-width:110px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <div style="flex:1;height:7px;border-radius:99px;background:rgba(255,255,255,0.08);overflow:hidden;">
              <div style="width:${pct}%;height:100%;background:linear-gradient(90deg,var(--gold),var(--cyan));"></div>
            </div>
            <span class="mono muted" style="font-size:11.5px;">${pct}%</span>
          </div>
        </td>
      </tr>`;
    }).join("") || `<tr><td colspan="4" class="muted">No timezones recorded.</td></tr>`;

    const countryRows = [...countryMap.values()].sort((a, b) => b.members.length - a.members.length || a.clean.localeCompare(b.clean));
    $("#countryBreakdownTable tbody").innerHTML = countryRows.map((r) => {
      const pct = active.length ? ((r.members.length / active.length) * 100).toFixed(1) : "0";
      return `<tr class="clickable" data-zoom-country="${esc(r.clean.toLowerCase())}">
        <td><strong>${esc(r.loc)}</strong></td>
        <td class="num"><strong>${r.members.length}</strong></td>
        <td style="min-width:110px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <div style="flex:1;height:7px;border-radius:99px;background:rgba(255,255,255,0.08);overflow:hidden;">
              <div style="width:${pct}%;height:100%;background:linear-gradient(90deg,var(--cyan),#34d399);"></div>
            </div>
            <span class="mono muted" style="font-size:11.5px;">${pct}%</span>
          </div>
        </td>
      </tr>`;
    }).join("") || `<tr><td colspan="3" class="muted">No locations recorded.</td></tr>`;

    try {
      const L = await loadLeaflet();
      const mapEl = $("#worldMap");
      if (!worldMapInstance) {
        worldMapInstance = L.map(mapEl, {
          center: [26, 10],
          zoom: 2,
          minZoom: 2,
          maxZoom: 8,
          worldCopyJump: true,
        });
        L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}", {
          attribution: "Tiles &copy; Esri",
          maxZoom: 16,
        }).addTo(worldMapInstance);
        L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}", {
          maxZoom: 16,
          opacity: 0.75,
        }).addTo(worldMapInstance);
      } else {
        setTimeout(() => worldMapInstance && worldMapInstance.invalidateSize(), 80);
      }

      for (const mk of worldMapMarkers.values()) mk.remove();
      worldMapMarkers.clear();

      for (const r of countryRows) {
        const key = r.clean.toLowerCase();
        let coords = COUNTRY_COORDS[key];
        if (!coords) {
          const off = parseUtcOffsetHrs(r.members[0] && r.members[0].timezone);
          if (off === null) continue;
          coords = [25, Math.max(-165, Math.min(165, off * 15))];
        }
        const count = r.members.length;
        const size = count >= 15 ? 40 : count >= 5 ? 32 : 24;
        const cls = count >= 10 ? "" : count >= 3 ? "med" : "sm";
        const icon = L.divIcon({
          className: "",
          html: `<div class="map-pin-label ${cls}" style="width:${size}px;height:${size}px;">${count}</div>`,
          iconSize: [size, size],
          iconAnchor: [size / 2, size / 2],
        });
        const sortedMembers = r.members.slice().sort((a, b) => b.powerNum - a.powerNum);
        const popupHtml = `
          <div style="min-width:200px;">
            <div style="font-family:var(--font-display);font-weight:700;font-size:15px;color:#fde68a;margin-bottom:6px;">
              ${esc(r.loc)} <span style="color:#94a3b8;font-size:12px;">(${count} commander${count > 1 ? "s" : ""})</span>
            </div>
            <div style="display:flex;flex-direction:column;gap:5px;">
              ${sortedMembers.map((m) => {
                const off = parseUtcOffsetHrs(m.timezone);
                const clk = formatLiveClockForOffset(off);
                return `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;font-size:12.5px;cursor:pointer;" data-open-member="${esc(m.id)}">
                  <span><strong>${esc(m.current_name)}</strong> <span style="color:#94a3b8;font-size:11px;">${esc(m.rankNorm)}</span></span>
                  <span style="color:#7dd3fc;font-family:var(--font-mono);font-size:11px;white-space:nowrap;">${esc(clk)}</span>
                </div>`;
              }).join("")}
            </div>
          </div>`;
        const marker = L.marker(coords, { icon }).addTo(worldMapInstance).bindPopup(popupHtml);
        worldMapMarkers.set(key, marker);
      }

      $("#countryBreakdownTable tbody").onclick = (e) => {
        const tr = e.target.closest("[data-zoom-country]");
        if (!tr || !worldMapInstance) return;
        const mk = worldMapMarkers.get(tr.dataset.zoomCountry);
        if (mk) {
          worldMapInstance.flyTo(mk.getLatLng(), 5, { duration: 0.7 });
          mk.openPopup();
          $("#worldMap").scrollIntoView({ behavior: "smooth", block: "center" });
        }
      };

      const resetBtn = $("#worldMapResetBtn");
      if (resetBtn) {
        resetBtn.onclick = () => worldMapInstance && worldMapInstance.flyTo([26, 10], 2, { duration: 0.6 });
      }
    } catch (err) {
      $("#worldMap").innerHTML = `<p class="muted" style="padding:24px;text-align:center;">Interactive map unavailable offline (${esc(err.message)}). Full country &amp; timezone tables are shown below.</p>`;
    }
  }

  // ---------------- USERNAME-TIED WEB PUSH ----------------

  function b64urlToBytes(s) {
    const pad = "=".repeat((4 - (s.length % 4)) % 4);
    const b64 = (s + pad).replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function isIosLike() {
    return /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  }
  function isInstalled() {
    return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  }
  function pushSupported() {
    return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  }

  async function initPush() {
    if (!CFG.push || !CFG.push.enabled || !CFG.push.publicKey) return;
    const bell = $("#bellBtn");
    if (!bell) return;

    if (isIosLike() && !isInstalled()) {
      bell.classList.remove("hidden");
      PUSH.state = "ios";
      wirePushUi();
      return;
    }
    if (!pushSupported()) return;

    try {
      PUSH.reg = await navigator.serviceWorker.register("sw.js");
      await navigator.serviceWorker.ready;
      PUSH.sub = await PUSH.reg.pushManager.getSubscription();
    } catch (e) {
      console.warn("SW register skipped:", e);
      return;
    }

    bell.classList.remove("hidden");
    wirePushUi();
    renderPushUi();

    // Check server-side status (detects if an admin unlinked or removed this device!)
    if (PUSH.sub && getApiUrl()) {
      try {
        const st = await apiPost({ action: "push_status", endpoint: PUSH.sub.endpoint });
        if (st && st.ok) {
          if (st.subscribed && st.username) {
            PUSH.username = st.username;
            PUSH.memberId = st.memberId || "";
            PUSH.state = "idle";
            localStorage.setItem(PUSH_USER_KEY, st.username);
          } else if (st.unlinked || !st.found) {
            PUSH.state = "unlinked";
            PUSH.username = "";
            localStorage.removeItem(PUSH_USER_KEY);
          }
          renderPushUi();
        }
      } catch {}
    }
  }

  function wirePushUi() {
    if (PUSH.wired) return;
    PUSH.wired = true;

    $("#bellBtn").addEventListener("click", () => {
      const open = $("#pushPanel").classList.toggle("hidden") === false;
      $("#bellBtn").setAttribute("aria-expanded", String(open));
      if (open) renderPushUi();
    });
    $("#pushDismiss").addEventListener("click", closePushPanel);
    $("#pushEnable")?.addEventListener("click", onPushDisable);
    document.addEventListener("click", (e) => {
      if ($("#pushPanel").classList.contains("hidden")) return;
      if (e.target.closest("#pushPanel") || e.target.closest("#bellBtn")) return;
      closePushPanel();
    });
  }

  function closePushPanel() {
    $("#pushPanel").classList.add("hidden");
    $("#bellBtn").setAttribute("aria-expanded", "false");
  }

  function renderPushUi() {
    const bell = $("#bellBtn");
    const lbl = $("#bellLabel");
    const body = $("#pushPanelBody");
    const portalLink = $("#pushPortalLink");
    const disableBtn = $("#pushEnable");
    const status = $("#pushPanelStatus");

    bell.classList.remove("on", "blocked", "unlinked");
    lbl.classList.add("hidden");
    disableBtn.classList.add("hidden");
    disableBtn.disabled = PUSH.busy;
    portalLink.classList.remove("hidden");
    portalLink.textContent = "👤 Open My Profile";
    status.textContent = "";

    if (PUSH.state === "ios") {
      body.innerHTML = "On iPhone/iPad, install this HQ to your Home Screen first: tap <strong>Share → Add to Home Screen</strong>, open it from your Home Screen, then sign in at <strong>👤 My Profile</strong> to enable push notifications.";
      portalLink.classList.add("hidden");
      return;
    }

    if (typeof Notification !== "undefined" && Notification.permission === "denied") {
      bell.classList.add("blocked");
      body.innerHTML = "Notifications are <strong>blocked</strong> in your browser settings. Allow them for this site, reload, and enable push inside <strong>👤 My Profile</strong>.";
      return;
    }

    if (PUSH.sub && PUSH.state === "unlinked") {
      bell.classList.add("unlinked");
      lbl.textContent = "Unlinked";
      lbl.classList.remove("hidden");
      body.innerHTML = "An admin removed your username association. Sign in to <strong>👤 My Profile</strong> to re-link push notifications to your commander account, or turn them off on this device.";
      portalLink.textContent = "👤 Re-link in My Profile";
      disableBtn.classList.remove("hidden");
      disableBtn.textContent = "Turn off";
      return;
    }

    if (PUSH.sub && PUSH.username) {
      bell.classList.add("on");
      lbl.textContent = PUSH.username;
      lbl.classList.remove("hidden");
      body.innerHTML = `Subscribed as <strong>${esc(PUSH.username)}</strong>. You'll receive alliance alerts, shoutouts, Train pings, and direct R4/R5 mentions. Manage your linked devices in <strong>👤 My Profile</strong>.`;
      portalLink.textContent = "👤 Manage Devices";
      disableBtn.classList.remove("hidden");
      disableBtn.textContent = "Turn off";
      return;
    }

    body.innerHTML = "Push notifications are linked securely through your <strong>Member Profile Portal</strong> (Alliance Join Code + your personal PIN) so only you can receive alerts for your commander account.";
    portalLink.textContent = "👤 Sign In & Enable Push";
  }

  async function onPushDisable() {
    if (PUSH.busy || !PUSH.sub) return;
    const status = $("#pushPanelStatus");
    const disableBtn = $("#pushEnable");
    PUSH.busy = true;
    disableBtn.disabled = true;
    status.className = "status-msg";
    status.textContent = "Turning off…";

    try {
      const ep = PUSH.sub.endpoint;
      await PUSH.sub.unsubscribe();
      PUSH.sub = null;
      PUSH.username = "";
      PUSH.state = "idle";
      localStorage.removeItem(PUSH_USER_KEY);
      await apiPost({ action: "push_unsubscribe", endpoint: ep }).catch(() => {});
      status.className = "status-msg ok";
      status.textContent = "Notifications turned off for this device.";
      renderPushUi();
    } catch (err) {
      status.className = "status-msg err";
      status.textContent = String(err.message || err);
    } finally {
      PUSH.busy = false;
      disableBtn.disabled = false;
    }
  }

  // ---------------- NAVIGATION & WIRING ----------------

  function switchTab(tabName, updateHash = true) {
    if (tabName === "map") tabName = "timezones";
    const valid = ["overview", "members", "vs", "donations", "events", "trains", "timezones"];
    if (!valid.includes(tabName)) tabName = "overview";
    state.tab = tabName;
    if (updateHash && location.hash.replace(/^#/, "").split("/")[0] !== tabName) {
      history.replaceState(null, "", tabName === "overview" ? location.pathname + location.search : "#" + tabName);
    }
    $$("#mainNav .nav-tab").forEach((b) => {
      const on = b.dataset.tab === tabName;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", String(on));
    });
    $$(".tab-view").forEach((v) => v.classList.toggle("hidden", v.id !== "view-" + tabName));

    if (tabName === "members") renderMembersView();
    if (tabName === "vs") renderVsTab().catch((e) => showError(e.message));
    if (tabName === "donations") renderDonationsAndKills().catch((e) => showError(e.message));
    if (tabName === "events") renderEventsTab().catch((e) => showError(e.message));
    if (tabName === "trains") renderTrainsTab().catch((e) => showError(e.message));
    if (tabName === "timezones") renderTimezonesTab().catch((e) => showError(e.message));
  }

  function applyHashRoute() {
    const raw = location.hash.replace(/^#/, "").trim();
    if (!raw) return;
    const [tab, sub] = raw.split("/");
    if (tab === "events" && sub && ["alliance_star", "exercise", "desert_storm", "zombie_siege"].includes(sub)) {
      state.activeEventSub = sub;
    }
    if (tab === "alliance_star") {
      state.activeEventSub = "alliance_star";
      switchTab("events", false);
      return;
    }
    switchTab(tab, false);
  }

  function openMemberDossier(memberId, memberName) {
    let m = memberId ? state.memberById.get(String(memberId)) : null;
    if (!m && memberName) m = state.memberByName.get(normalizeKey(memberName));
    if (!m) return;
    state.dossierId = String(m.id);
    $("#dossierSelect").value = state.dossierId;
    switchTab("members");
    renderDossier();
    $("#dossierSection").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function buildSeg(containerSel, items, activeVal, onChange) {
    const el = $(containerSel);
    el.innerHTML = items.map((it) =>
      `<button type="button" class="seg-btn ${it.val === activeVal ? "active" : ""}" data-val="${esc(it.val)}">${esc(it.label)}</button>`
    ).join("");
    el.onclick = (e) => {
      const b = e.target.closest(".seg-btn");
      if (!b) return;
      $$(".seg-btn", el).forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      onChange(b.dataset.val);
    };
  }

  function wireControls() {
    $("#footerMotto").textContent = CFG.footerMotto || "";

    // Brand crest/logo click -> Overview homepage (instant tab switch, no reload)
    const brandHome = $("#brandHomeLink");
    if (brandHome) {
      brandHome.addEventListener("click", (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        switchTab("overview");
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
    }

    // Nav tabs
    $("#mainNav").addEventListener("click", (e) => {
      const b = e.target.closest(".nav-tab");
      if (b) switchTab(b.dataset.tab);
    });

    // Alliance chart range & projection
    buildSeg("#allianceRange", [
      { val: "14", label: "14D" },
      { val: "30", label: "30D" },
      { val: "90", label: "90D" },
      { val: "0", label: "ALL" },
    ], "30", (v) => { state.allianceRange = Number(v); renderAllianceChart(); });

    buildSeg("#allianceProject", [
      { val: "0", label: "OFF" },
      { val: "7", label: "+7D" },
      { val: "30", label: "+30D" },
      { val: "custom", label: "Custom" },
    ], "0", (v) => {
      const box = $("#projCustom");
      if (v === "custom") {
        box.classList.remove("hidden");
        const n = Math.min(180, Math.max(1, Number($("#projDaysInput").value) || 45));
        $("#projDaysInput").value = n;
        state.projHorizon = n;
      } else {
        box.classList.add("hidden");
        state.projHorizon = Number(v);
      }
      renderAllianceChart();
    });
    $("#projDaysInput").addEventListener("input", (e) => {
      const n = Math.min(180, Math.max(1, Number(e.target.value) || 1));
      state.projHorizon = n;
      renderAllianceChart();
    });

    // Movers range
    buildSeg("#moversRange", [
      { val: "1", label: "1D" },
      { val: "7", label: "7D" },
      { val: "30", label: "30D" },
      { val: "0", label: "ALL" },
    ], "7", (v) => { state.moversWindow = Number(v); renderMovers(); });

    // Roster filters & sort
    buildSeg("#rosterStatusTabs", [
      { val: "active", label: "Active" },
      { val: "former", label: "Former" },
      { val: "all", label: "All" },
    ], "active", (v) => { state.rosterStatus = v; renderRoster(); });

    buildSeg("#rosterRankTabs", [
      { val: "all", label: "All" },
      { val: "R5", label: "R5" },
      { val: "R4", label: "R4" },
      { val: "R3", label: "R3" },
      { val: "R2", label: "R2" },
      { val: "R1", label: "R1" },
    ], "all", (v) => { state.rosterRank = v; renderRoster(); });

    $("#rosterSearch").addEventListener("input", renderRoster);
    $$("#rosterTable th[data-sort]").forEach((th) => {
      th.addEventListener("click", () => {
        const k = th.dataset.sort;
        if (state.rosterSort.key === k) state.rosterSort.dir = state.rosterSort.dir === "asc" ? "desc" : "asc";
        else state.rosterSort = { key: k, dir: k === "name" ? "asc" : "desc" };
        renderRoster();
      });
    });

    // Dossier & Compare
    $("#dossierSelect").addEventListener("change", (e) => { state.dossierId = e.target.value; renderDossier(); });
    buildSeg("#compareMode", [
      { val: "power", label: "Absolute Power" },
      { val: "indexed", label: "Growth %" },
    ], "power", (v) => { state.compareMode = v; renderCompare(); });

    $("#compareAdd").addEventListener("click", () => {
      const m = state.memberByName.get(normalizeKey($("#compareSearch").value));
      if (m) { addCompareById(String(m.id)); $("#compareSearch").value = ""; }
    });
    $("#compareChips").addEventListener("click", (e) => {
      const b = e.target.closest("[data-rm-compare]");
      if (!b) return;
      state.compareIds = state.compareIds.filter((id) => id !== b.dataset.rmCompare);
      renderCompare();
    });

    // Global click-to-dossier delegation
    document.addEventListener("click", (e) => {
      const row = e.target.closest("[data-open-member]");
      if (row) openMemberDossier(row.dataset.openMember, row.dataset.openName);
    });

    // Tab filters
    $("#vsWeekSelect").addEventListener("change", (e) => renderVsTab(e.target.value));
    $("#vsSearch").addEventListener("input", () => renderVsTab($("#vsWeekSelect").value));
    $("#donWeekSelect").addEventListener("change", async (e) => {
      const mod = await ensureModule("donations", { week: "all" });
      renderDonationsTable(mod, e.target.value);
    });
    $("#killDateSelect").addEventListener("change", async (e) => {
      const mod = await ensureModule("kills");
      renderKillsTable(mod, e.target.value);
    });
    $("#eventsSubTabs").addEventListener("click", (e) => {
      const b = e.target.closest(".seg-btn");
      if (!b) return;
      state.activeEventSub = b.dataset.ev;
      renderEventsTab();
    });
    $("#starWeekSelect").addEventListener("change", renderEventsTab);
    $("#exEventSelect").addEventListener("change", renderEventsTab);
    $("#dsEventSelect").addEventListener("change", renderEventsTab);
    $("#zsEventSelect").addEventListener("change", renderEventsTab);

    // Refresh & Setup dialog
    $("#refreshBtn").addEventListener("click", () => loadLive(true));
    const dlg = $("#settingsDialog");
    if (new URLSearchParams(location.search).has("setup")) {
      $("#apiInput").value = getApiUrl();
      dlg.showModal();
    }
    $("#testSaveBtn").addEventListener("click", async () => {
      const u = $("#apiInput").value.trim();
      const st = $("#settingsStatus");
      st.textContent = "Testing…";
      try {
        localStorage.setItem(API_STORAGE_KEY, u);
        const h = await apiGet({ action: "health" });
        if (!h || !h.ok) throw new Error("Unexpected response");
        st.className = "status-msg ok";
        st.textContent = "Connected! Reloading…";
        setTimeout(() => { dlg.close(); loadLive(true); }, 500);
      } catch (err) {
        st.className = "status-msg err";
        st.textContent = String(err.message || err);
      }
    });
    $("#resetApiBtn").addEventListener("click", () => {
      localStorage.removeItem(API_STORAGE_KEY);
      $("#apiInput").value = CFG.apiUrl || "";
      $("#settingsStatus").textContent = "Reset to config default.";
    });
  }

  // ---------------- BOOT & LOAD ----------------

  async function loadLive(clearModules = false) {
    if (clearModules) state.modules = {};
    showError("");
    if (!getApiUrl()) {
      setPill("err", "NO API");
      showError("Apps Script API URL not configured yet. Open ?setup to connect.");
      return;
    }

    try {
      const [boot, ph] = await Promise.all([
        apiGet({ action: "bootstrap" }),
        apiGet({ action: "power_history" }),
      ]);
      ingestData(boot, ph);
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify({ ts: Date.now(), boot, ph }));
      } catch {}
      setPill("live", "LIVE");
      renderOverview();
      if (state.tab !== "overview") switchTab(state.tab);
    } catch (err) {
      setPill("err", "OFFLINE");
      showError("Could not reach live sheet API: " + (err.message || err));
    }
  }

  async function boot() {
    wireControls();

    // Instant paint from localStorage cache (kWcl stale-while-revalidate pattern)
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (raw) {
        const cached = JSON.parse(raw);
        if (cached && cached.boot) {
          ingestData(cached.boot, cached.ph);
          setPill("saved", "◍ SAVED");
          renderOverview();
        }
      }
    } catch {}

    await loadLive(false);
    applyHashRoute();
    window.addEventListener("hashchange", applyHashRoute);
    initPush();
    // Refresh live countdown chips every 30s
    setInterval(renderAlertsAndShoutouts, 30000);
  }

  boot();
})();
