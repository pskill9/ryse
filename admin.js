/* =============================================================
   [RYsE] Rise of Dominion (Server 2254) — Admin Console Logic
   ============================================================= */
(() => {
  const CFG = window.ALLIANCE_CONFIG || {};
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  const API_STORAGE_KEY = "ryse_api_url";
  const SECRET_KEY = "ryse_admin_secret";
  const WHO_KEY = "ryse_admin_who";

  const state = {
    secret: localStorage.getItem(SECRET_KEY) || "",
    who: localStorage.getItem(WHO_KEY) || "",
    atab: "alerts",
    alliance: {},
    members: [],
    shoutouts: [],
    hallOfFame: [],
    excused: [],
    latestSummary: {},
    subs: [], // all rows (including disabled) for Push Subscribers tab
    calloutType: "announcement",
    selectedCommanders: [],
    lastPendingPush: null,
    ocrRows: [],
    ocrFiles: [],
    ocrStarMeta: { event_number: "", event_date: "" },
    dirtyMembers: new Map(), // memberId -> partial update obj
    trains: [],
    trainTemplate: localStorage.getItem("ryse_train_template") || "competition",
    showArchivedTrains: false,
    starModule: null,
    trainSourcesCache: null,
    pendingSchedule: null,
  };

  let pushCrypto = null;
  async function getPushCrypto() {
    if (!pushCrypto) pushCrypto = await import("./push/crypto.js");
    return pushCrypto;
  }

  let trainEngine = null;
  async function getTrainEngine() {
    if (!trainEngine) trainEngine = await import("./trains-engine.js?v=20261221");
    return trainEngine;
  }

  // ---------------- HELPERS ----------------

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  const ALLOWED_AVATAR_STYLES = new Set(["adventurer", "bottts", "pixel-art", "lorelei", "avataaars", "fun-emoji"]);

  function avatarHtml(name, size = "", avatarOverride = "") {
    const clean = String(name || "?").trim();
    const chars = [...clean.replace(/^\[[^\]]+\]\s*/, "")];
    const initials = (chars.slice(0, 2).join("") || "?").toUpperCase();
    let rawSpec = String(avatarOverride || "").trim();
    if (!rawSpec && clean && state.members && state.members.length) {
      const k = clean.toLowerCase().replace(/\s+/g, " ").trim();
      const mem = state.members.find((m) => String(m.current_name || "").toLowerCase().replace(/\s+/g, " ").trim() === k);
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
    const cls = size === "sm" ? " sm" : "";
    return `<span class="cmd-avatar${cls}" style="background:linear-gradient(135deg,${c1},${c2})"><span>${esc(initials)}</span><img src="${url}" alt="" loading="lazy" decoding="async" onerror="this.remove()"></span>`;
  }

  function normalizeKey(s) {
    return String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
  }

  function dateOnly(s) {
    const m = String(s || "").match(/(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : String(s || "").slice(0, 10);
  }

  function todayIso() {
    return new Date().toISOString().slice(0, 10);
  }

  function parseCompact(val) {
    const s = String(val || "").trim().replace(/,/g, "").toUpperCase();
    const m = s.match(/^([0-9]*\.?[0-9]+)\s*([KMB])?$/);
    if (!m) return Number(s) || 0;
    const n = parseFloat(m[1]);
    if (m[2] === "B") return Math.round(n * 1e9);
    if (m[2] === "M") return Math.round(n * 1e6);
    if (m[2] === "K") return Math.round(n * 1e3);
    return Math.round(n);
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

  function setStatus(sel, msg, cls = "") {
    const el = $(sel);
    if (!el) return;
    el.className = "status-msg " + cls;
    el.textContent = msg;
  }

  async function apiGet(params) {
    const base = getApiUrl();
    if (!base) throw new Error("API URL not configured");
    const u = new URL(base, location.href);
    Object.entries(params || {}).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "") u.searchParams.set(k, String(v));
    });
    const res = await fetch(u.toString(), { redirect: "follow" });
    return res.json();
  }

  async function apiPost(body, retries = 2) {
    const base = getApiUrl();
    if (!base) throw new Error("API URL not configured");
    let lastErr;
    for (let i = 0; i < retries; i++) {
      try {
        const res = await fetch(base, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify(body),
          redirect: "follow",
        });
        return await res.json();
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error("Network request failed");
  }

  function levenshtein(a, b) {
    const m = a.length, n = b.length;
    if (!m) return n;
    if (!n) return m;
    const dp = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) {
      let prev = dp[0];
      dp[0] = i;
      for (let j = 1; j <= n; j++) {
        const tmp = dp[j];
        dp[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[j], dp[j - 1]);
        prev = tmp;
      }
    }
    return dp[n];
  }

  function fuzzyMatchMember(rawName) {
    const key = normalizeKey(rawName);
    if (!key) return null;
    const active = state.members.filter((m) => String(m.status).toLowerCase() === "active");
    const pool = active.length ? active : state.members;

    // 1. Exact current_name
    let hit = pool.find((m) => normalizeKey(m.current_name) === key);
    if (hit) return hit;

    // 2. Exact previous_names
    for (const m of pool) {
      let prevs = [];
      try { prevs = JSON.parse(m.previous_names || "[]"); } catch {}
      if (prevs.some((p) => normalizeKey(p) === key)) return m;
    }

    // 3. Contains or closest Levenshtein (threshold <= 35% of length)
    let best = null, bestDist = Infinity;
    for (const m of pool) {
      const mk = normalizeKey(m.current_name);
      const d = levenshtein(key, mk);
      const maxAllow = Math.max(2, Math.floor(Math.max(key.length, mk.length) * 0.35));
      if (d <= maxAllow && d < bestDist) { bestDist = d; best = m; }
    }
    return best;
  }

  // ---------------- AUTH & UNLOCK ----------------

  async function tryUnlock(secret, who) {
    setStatus("#lockStatus", "Verifying password…");
    try {
      const res = await apiPost({ action: "auth_check", secret, who });
      if (!res || !res.ok) {
        setStatus("#lockStatus", "Invalid password (or ADMIN_SECRET not set in Apps Script).", "err");
        return false;
      }
      state.secret = secret;
      state.who = who || state.who || "Admin";
      localStorage.setItem(SECRET_KEY, secret);
      localStorage.setItem(WHO_KEY, state.who);

      $("#lockSection").classList.add("hidden");
      $("#adminWorkspace").classList.remove("hidden");
      $("#adminNav").classList.remove("hidden");
      $("#lockBtn").classList.remove("hidden");
      $("#dataPill").className = "data-pill live";
      $("#dataPill").textContent = "UNLOCKED";
      $("#authorInput").value = state.who;

      await loadAdminBaseData();
      return true;
    } catch (e) {
      setStatus("#lockStatus", "Could not connect to API: " + (e.message || e), "err");
      return false;
    }
  }

  function lockSession() {
    state.secret = "";
    localStorage.removeItem(SECRET_KEY);
    $("#lockSection").classList.remove("hidden");
    $("#adminWorkspace").classList.add("hidden");
    $("#adminNav").classList.add("hidden");
    $("#lockBtn").classList.add("hidden");
    $("#dataPill").className = "data-pill";
    $("#dataPill").textContent = "LOCKED";
    $("#pwInput").value = "";
    setStatus("#lockStatus", "Session locked.");
  }

  async function loadAdminBaseData() {
    const [boot, subsRes] = await Promise.all([
      apiGet({ action: "bootstrap" }),
      apiPost({ action: "push_list", secret: state.secret, includeDisabled: true }),
    ]);
    state.alliance = boot.alliance || {};
    state.members = boot.members || [];
    state.shoutouts = boot.shoutouts || [];
    state.hallOfFame = boot.hallOfFame || [];
    state.excused = boot.excused || [];
    state.latestSummary = boot.latestSummary || {};
    state.subs = (subsRes && subsRes.ok && subsRes.subs) || [];

    const dl = $("#adminMemberList");
    dl.innerHTML = state.members
      .filter((m) => String(m.status).toLowerCase() === "active")
      .sort((a, b) => a.current_name.localeCompare(b.current_name))
      .map((m) => `<option value="${esc(m.current_name)}">`).join("");

    renderQuickAlerts();
    renderComposer();
    renderActiveCallouts();
    renderPushSubscribers();
    updateNotifyCount();
  }

  // ---------------- PUSH DELIVERY ENGINE ----------------

  function liveSubsForTarget(targetType, targetValue, selectedCommanders) {
    const live = state.subs.filter((s) => !s.disabled && s.username);
    if (targetType === "rank") {
      const ranks = String(targetValue || "").split(",").map((r) => r.trim().toUpperCase()).filter(Boolean);
      return live.filter((s) => ranks.includes(String(s.memberRank || "").toUpperCase()));
    }
    if (targetType === "commanders") {
      const want = new Set((selectedCommanders || []).map(normalizeKey));
      return live.filter((s) => want.has(normalizeKey(s.username)));
    }
    return live;
  }

  async function sendPushToSubs(subs, payload, calloutId = null, force = false) {
    if (!subs.length) return { sent: 0, total: 0, skipped: "No matching active subscribers" };

    // Optional single-send claim gate for callouts
    if (calloutId) {
      const token = "t_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
      const cl = await apiPost({ action: "push_claim", secret: state.secret, calloutId, token, force });
      if (!cl || !cl.ok) throw new Error((cl && cl.error) || "push_claim failed");
      if (!cl.claimed) return { sent: 0, total: subs.length, skipped: "Already pushed at " + cl.pushedAt };
    }

    const keyRes = await apiPost({ action: "push_key", secret: state.secret, who: state.who });
    if (!keyRes || !keyRes.ok) throw new Error((keyRes && keyRes.error) || "push_key failed");

    const crypto = await getPushCrypto();
    const signingKey = await crypto.importVapidPrivateKey(keyRes.publicKey, keyRes.privateKey);
    const vapid = { publicKey: keyRes.publicKey, subject: keyRes.subject, signingKey };
    const payloadStr = typeof payload === "string" ? payload : JSON.stringify(payload);

    const built = [];
    let lastEncryptErr = null;
    for (const sub of subs) {
      try {
        const msg = await crypto.buildPush({
          subscription: { endpoint: sub.endpoint, keys: sub.keys },
          payload: payloadStr,
          vapid,
          urgency: "high",
        });
        built.push({ endpoint: msg.endpoint, headers: msg.headers, bodyB64: msg.bodyB64 });
      } catch (e) {
        lastEncryptErr = e;
        console.warn("Skip bad sub", sub.username, e);
      }
    }
    if (!built.length && lastEncryptErr) {
      throw new Error("Push encryption failed: " + (lastEncryptErr.message || lastEncryptErr));
    }

    const allResults = [];
    let sent = 0, gone = 0;
    for (let i = 0; i < built.length; i += 25) {
      const batch = built.slice(i, i + 25);
      const rel = await apiPost({ action: "push_relay", secret: state.secret, items: batch });
      if (!rel || !rel.ok) throw new Error((rel && rel.error) || "push_relay failed");
      sent += rel.sent || 0;
      gone += rel.gone || 0;
      if (rel.results) allResults.push(...rel.results);
    }

    if (allResults.length) {
      await apiPost({ action: "push_apply", secret: state.secret, results: allResults }).catch(() => {});
    }
    return { sent, gone, total: built.length };
  }

  // ---------------- TAB 1: ALERTS & SHOUTOUTS ----------------

  let armedKey = null, armedTimer = null;

  function renderQuickAlerts() {
    const panel = $("#alertPanel");
    panel.innerHTML = (CFG.alerts || []).map((a) => `
      <button type="button" class="btn-alert" data-alert-key="${esc(a.key)}">
        <span>${esc(a.icon)}</span>
        <span class="lbl">${esc(a.buttonLabel)}</span>
      </button>
    `).join("");

    panel.onclick = async (e) => {
      const btn = e.target.closest("[data-alert-key]");
      if (!btn || btn.disabled) return;
      const key = btn.dataset.alertKey;
      const def = CFG.alerts.find((a) => a.key === key);
      if (!def) return;

      if (armedKey !== key) {
        // First tap arms the button
        $$("[data-alert-key]", panel).forEach((b) => {
          b.classList.remove("armed");
          const d = CFG.alerts.find((x) => x.key === b.dataset.alertKey);
          if (d) $(".lbl", b).textContent = d.buttonLabel;
        });
        armedKey = key;
        btn.classList.add("armed");
        $(".lbl", btn).textContent = def.confirmLabel || "Tap again to send";
        clearTimeout(armedTimer);
        armedTimer = setTimeout(() => {
          armedKey = null;
          btn.classList.remove("armed");
          $(".lbl", btn).textContent = def.buttonLabel;
        }, 5000);
        return;
      }

      // Second tap fires!
      clearTimeout(armedTimer);
      armedKey = null;
      btn.classList.remove("armed");
      $(".lbl", btn).textContent = "Sending…";
      btn.disabled = true;
      setStatus("#alertStatus", `Posting ${def.label} alert and notifying alliance…`);

      try {
        const res = await apiPost({
          action: "callout",
          secret: state.secret,
          type: def.key,
          message: def.note,
          minutes: def.minutes,
          author: state.who,
        });
        if (!res.ok) throw new Error(res.error);
        const live = liveSubsForTarget("all");
        const pushRes = await sendPushToSubs(live, {
          title: def.pushTitle,
          body: def.pushBody,
          url: "./#overview",
          tag: "ryse-" + def.key,
        }, res.id);
        setStatus("#alertStatus", `${def.icon} ${def.label} posted! Push delivered to ${pushRes.sent}/${pushRes.total} devices.`, "ok");
        await refreshCalloutsOnly();
      } catch (err) {
        setStatus("#alertStatus", "Alert error: " + (err.message || err), "err");
      } finally {
        setTimeout(() => {
          btn.disabled = false;
          $(".lbl", btn).textContent = def.buttonLabel;
        }, (CFG.alertCooldownSeconds || 10) * 1000);
      }
    };
  }

  async function onQuickAnnounce() {
    const inp = $("#quickSayInput");
    const msg = inp.value.trim();
    if (!msg) return;
    $("#quickSayBtn").disabled = true;
    setStatus("#alertStatus", "Posting announcement & pushing…");
    try {
      const res = await apiPost({
        action: "callout",
        secret: state.secret,
        type: "announcement",
        message: msg,
        hours: (CFG.quickAnnounce && CFG.quickAnnounce.hours) || 6,
        author: state.who,
      });
      if (!res.ok) throw new Error(res.error);
      const live = liveSubsForTarget("all");
      const pRes = await sendPushToSubs(live, {
        title: "📢 [RYsE] Announcement",
        body: msg,
        url: "./#overview",
        tag: "ryse-announce",
      }, res.id);
      inp.value = "";
      setStatus("#alertStatus", `Posted & pushed to ${pRes.sent}/${pRes.total} devices.`, "ok");
      await refreshCalloutsOnly();
    } catch (err) {
      setStatus("#alertStatus", "Failed: " + (err.message || err), "err");
    } finally {
      $("#quickSayBtn").disabled = false;
    }
  }

  function renderComposer() {
    // Type tabs
    const tabs = $("#typeTabs");
    tabs.innerHTML = [
      { k: "announcement", l: "Announcement" },
      { k: "shoutout", l: "Shoutout" },
    ].map((t) => `<button type="button" class="seg-btn ${state.calloutType === t.k ? "active" : ""}" data-ct="${t.k}">${t.l}</button>`).join("");
    tabs.onclick = (e) => {
      const b = e.target.closest("[data-ct]");
      if (!b) return;
      state.calloutType = b.dataset.ct;
      renderComposer();
    };

    // Templates
    const tmpls = ((CFG.callouts && CFG.callouts.templates) || []).filter((t) => t.type === state.calloutType);
    const tSel = $("#templateSelect");
    tSel.innerHTML = `<option value="">— Choose template —</option>` +
      tmpls.map((t, i) => `<option value="${i}">${esc(t.label)}</option>`).join("");
    tSel.onchange = () => {
      const t = tmpls[Number(tSel.value)];
      if (t) $("#messageInput").value = t.text;
    };

    // Badges
    const badges = (CFG.callouts && CFG.callouts.badges) || [];
    $("#badgeSelect").innerHTML = `<option value="">None</option>` +
      badges.map((b) => `<option value="${esc(b.key)}">${esc(b.icon)} ${esc(b.label)}</option>`).join("");

    renderCommanderPicker();
  }

  function renderCommanderPicker() {
    const q = normalizeKey($("#commanderInput").value);
    const active = state.members
      .filter((m) => String(m.status).toLowerCase() === "active")
      .filter((m) => !q || normalizeKey(m.current_name).includes(q))
      .sort((a, b) => a.current_name.localeCompare(b.current_name));

    $("#commanderChips").innerHTML = state.selectedCommanders.map((n) => `
      <span class="chip">${esc(n)} <button type="button" data-rm-cmd="${esc(n)}">×</button></span>
    `).join("");

    $("#rosterGrid").innerHTML = active.slice(0, 120).map((m) => {
      const on = state.selectedCommanders.includes(m.current_name);
      return `<button type="button" class="roster-pill ${on ? "selected" : ""}" data-toggle-cmd="${esc(m.current_name)}">${esc(m.current_name)}</button>`;
    }).join("");
    updateNotifyCount();
  }

  function updateNotifyCount() {
    const tType = $("#pushTargetType").value;
    const tRank = $("#pushTargetRank").value;
    const targets = liveSubsForTarget(tType, tRank, state.selectedCommanders);
    $("#notifyCount").textContent = ` (${targets.length} matching subscribed device${targets.length === 1 ? "" : "s"})`;
    $("#pushTargetBox").classList.toggle("hidden", !$("#notifyCheck").checked);
    $("#pushRankField").classList.toggle("hidden", tType !== "rank");
  }

  async function postComposerCallout() {
    const message = $("#messageInput").value.trim();
    const commander = state.selectedCommanders.join(", ");
    if (!message) { setStatus("#postStatus", "Message is required.", "err"); return; }
    if (state.calloutType === "shoutout" && !commander) {
      setStatus("#postStatus", "Pick at least one commander for a shoutout.", "err");
      return;
    }

    const wantPush = $("#notifyCheck").checked;
    const targetType = wantPush ? $("#pushTargetType").value : "all";
    const targetValue = targetType === "rank" ? $("#pushTargetRank").value : (targetType === "commanders" ? commander : "");

    $("#postBtn").disabled = true;
    setStatus("#postStatus", "Posting callout…");

    try {
      const res = await apiPost({
        action: "callout",
        secret: state.secret,
        type: state.calloutType,
        commander,
        targetType,
        targetValue,
        badge: $("#badgeSelect").value,
        message,
        hours: Number($("#durationSelect").value),
        author: $("#authorInput").value.trim() || state.who,
      });
      if (!res.ok) throw new Error(res.error);

      let note = "Callout posted!";
      if (wantPush) {
        const subs = liveSubsForTarget(targetType, targetValue, state.selectedCommanders);
        const payload = {
          title: state.calloutType === "shoutout" ? `⭐ [RYsE] Shoutout: ${commander}` : "📢 [RYsE] Alliance Notice",
          body: message.slice(0, 220),
          url: "./#overview",
          tag: "ryse-callout-" + res.id,
        };
        state.lastPendingPush = { subs, payload, calloutId: res.id };
        try {
          const pRes = await sendPushToSubs(subs, payload, res.id, false);
          note += ` Push delivered to ${pRes.sent}/${pRes.total} devices.`;
          $("#retryNotifyBtn").classList.add("hidden");
          state.lastPendingPush = null;
        } catch (pErr) {
          note += ` Posted, but push failed: ${pErr.message}. Click Retry Push.`;
          $("#retryNotifyBtn").classList.remove("hidden");
        }
      }

      setStatus("#postStatus", note, "ok");
      $("#messageInput").value = "";
      state.selectedCommanders = [];
      renderCommanderPicker();
      await refreshCalloutsOnly();
    } catch (err) {
      setStatus("#postStatus", "Post failed: " + (err.message || err), "err");
    } finally {
      $("#postBtn").disabled = false;
    }
  }

  async function refreshCalloutsOnly() {
    const boot = await apiGet({ action: "bootstrap" });
    state.shoutouts = boot.shoutouts || [];
    renderActiveCallouts();
  }

  function renderActiveCallouts() {
    const now = Date.now();
    const active = (state.shoutouts || []).filter((c) => !c.Expires || Date.parse(c.Expires) > now);
    const el = $("#activeCalloutsList");
    if (!active.length) { el.innerHTML = `<p class="muted">No active shoutouts or announcements right now.</p>`; return; }
    el.innerHTML = active.map((c) => `
      <div class="callout-card ${c.Type === "announcement" ? "announcement" : ""}">
        <div class="callout-top">
          <div>
            <strong>${esc(c.Type)}</strong> ${c.Commander ? "· " + esc(c.Commander) : ""}
            ${c.Pushed ? `<span class="pill-tag pill-pass">Pushed</span>` : ""}
          </div>
          <button type="button" class="btn-danger btn-sm" data-expire-id="${esc(c.Id)}">Remove now</button>
        </div>
        <p class="callout-msg">${esc(c.Message)}</p>
        <div class="hint">Created ${esc(dateOnly(c.Created))}${c.Expires ? " · Expires " + new Date(c.Expires).toLocaleString() : " · Until removed"}</div>
      </div>`).join("");

    el.onclick = async (e) => {
      const b = e.target.closest("[data-expire-id]");
      if (!b) return;
      b.disabled = true;
      await apiPost({ action: "callout_expire", secret: state.secret, id: b.dataset.expireId });
      await refreshCalloutsOnly();
    };
  }

  // ---------------- TAB 2: PUSH SUBSCRIBERS (USERNAME MANAGEMENT) ----------------

  async function reloadPushSubscribers() {
    const [res, authRes] = await Promise.all([
      apiPost({ action: "push_list", secret: state.secret, includeDisabled: true }),
      apiPost({ action: "admin_member_auth_list", secret: state.secret }).catch(() => null),
    ]);
    if (res && res.ok) state.subs = res.subs || [];
    renderPushSubscribers();
    updateNotifyCount();
    if (authRes && authRes.ok) renderPortalAuthAdmin(authRes);
  }

  function renderPortalAuthAdmin(authRes) {
    $("#joinCodeEditInput").value = authRes.joinCode || "";
    const accounts = authRes.accounts || [];
    const tbody = $("#portalAuthTable tbody");
    tbody.innerHTML = accounts.map((a) => `<tr>
      <td><span class="cmd-cell">${avatarHtml(a.Username, "sm")}<strong>${esc(a.Username)}</strong></span></td>
      <td class="mono muted">${esc(dateOnly(a.ClaimedAt))}</td>
      <td class="mono muted">${esc(dateOnly(a.LastLogin))}</td>
      <td>
        <div class="picker-row">
          <button type="button" class="btn-ghost btn-sm" data-inv-mid="${esc(a.MemberId)}" data-inv-user="${esc(a.Username)}">Copy Reset Link</button>
          <button type="button" class="btn-alert btn-sm" data-rev-mid="${esc(a.MemberId)}">Revoke Sessions</button>
          <button type="button" class="btn-danger btn-sm" data-uncl-mid="${esc(a.MemberId)}">Unclaim</button>
        </div>
      </td>
    </tr>`).join("") || `<tr><td colspan="4" class="muted" style="text-align:center;">No members have claimed their portal profile yet.</td></tr>`;

    tbody.onclick = async (e) => {
      const invB = e.target.closest("[data-inv-mid]");
      if (invB) {
        await createAndCopyInvite(invB.dataset.invMid, invB.dataset.invUser);
        return;
      }
      const revB = e.target.closest("[data-rev-mid]");
      if (revB) {
        revB.disabled = true;
        await apiPost({ action: "admin_member_reset", secret: state.secret, memberId: revB.dataset.revMid, mode: "revoke" });
        setStatus("#inviteStatus", "Active sessions revoked for this member.", "ok");
        await reloadPushSubscribers();
        return;
      }
      const unB = e.target.closest("[data-uncl-mid]");
      if (unB) {
        if (!confirm("Unclaim this commander's portal profile? They will need to re-claim using the join code or an invite link.")) return;
        unB.disabled = true;
        await apiPost({ action: "admin_member_reset", secret: state.secret, memberId: unB.dataset.unclMid, mode: "unclaim" });
        setStatus("#inviteStatus", "Member profile unclaimed.", "ok");
        await reloadPushSubscribers();
      }
    };
  }

  async function createAndCopyInvite(memberId, username) {
    setStatus("#inviteStatus", `Generating reset/invite link for ${username}…`);
    const r = await apiPost({ action: "admin_member_invite", secret: state.secret, memberId, username });
    if (!r || !r.ok) { setStatus("#inviteStatus", (r && r.error) || "Failed", "err"); return; }
    const link = new URL("portal.html", location.href);
    link.searchParams.set("claim", r.inviteToken);
    link.searchParams.set("user", r.username);
    try { await navigator.clipboard.writeText(link.href); } catch {}
    setStatus("#inviteStatus", `Copied 7-day link for ${r.username}: ${link.href}`, "ok");
  }

  function renderPushSubscribers() {
    const q = normalizeKey($("#pushSubSearch").value);
    const liveCount = state.subs.filter((s) => !s.disabled && s.username).length;
    const formerOrUnlinked = state.subs.filter((s) => s.memberStatus === "former" || !s.username || s.disabled).length;

    $("#pushSubStats").innerHTML = `
      <div class="stat-card gold"><div class="stat-label">Active Linked Devices</div><div class="stat-val">${liveCount}</div></div>
      <div class="stat-card"><div class="stat-label">Total Stored Rows</div><div class="stat-val">${state.subs.length}</div></div>
      <div class="stat-card"><div class="stat-label">Former / Unlinked / Disabled</div><div class="stat-val warn">${formerOrUnlinked}</div></div>
    `;

    const filtered = state.subs.filter((s) =>
      !q || normalizeKey(s.username).includes(q) || normalizeKey(s.ua).includes(q) || normalizeKey(s.memberStatus).includes(q)
    );

    const tbody = $("#pushSubTable tbody");
    tbody.innerHTML = filtered.map((s) => {
      const statusBadge = s.disabled
        ? `<span class="pill-tag pill-fail">disabled</span>`
        : s.memberStatus === "active"
          ? `<span class="pill-tag pill-pass">active</span>`
          : `<span class="pill-tag pill-excused">${esc(s.memberStatus || "unlinked")}</span>`;
      const rankHtml = s.memberRank ? `<span class="rank-badge rank-${esc(s.memberRank)}">${esc(s.memberRank)}</span>` : "";
      return `<tr>
        <td><span class="cmd-cell">${s.username ? avatarHtml(s.username, "sm") : ""}<strong>${esc(s.username || "(unlinked)")}</strong></span></td>
        <td>${rankHtml} ${statusBadge}</td>
        <td class="muted" style="max-width:210px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(s.ua)}">${esc(s.ua || "Unknown browser")}</td>
        <td class="mono muted">${esc(dateOnly(s.lastSeen || s.created))}</td>
        <td class="mono">${s.lastResult ? esc(s.lastResult) : "—"} ${s.fails ? `<span class="down">(${s.fails} fails)</span>` : ""}</td>
        <td>
          <div class="picker-row">
            ${!s.disabled && s.username ? `<button type="button" class="btn-alert btn-sm" data-ping-id="${esc(s.id)}">Ping</button>` : ""}
            ${s.username ? `<button type="button" class="btn-ghost btn-sm" data-unlink-id="${esc(s.id)}">Unlink</button>` : ""}
            <button type="button" class="btn-danger btn-sm" data-remove-id="${esc(s.id)}">Delete</button>
          </div>
        </td>
      </tr>`;
    }).join("") || `<tr><td colspan="6" class="muted" style="text-align:center;">No subscribed devices yet.</td></tr>`;

    tbody.onclick = async (e) => {
      const unlinkBtn = e.target.closest("[data-unlink-id]");
      if (unlinkBtn) {
        unlinkBtn.disabled = true;
        setStatus("#pushSubStatus", "Removing username association…");
        const r = await apiPost({ action: "push_unlink", secret: state.secret, id: unlinkBtn.dataset.unlinkId });
        setStatus("#pushSubStatus", r.ok ? `Unlinked ${r.previousUsername || "device"} (notifications paused until re-linked).` : r.error, r.ok ? "ok" : "err");
        await reloadPushSubscribers();
        return;
      }

      const rmBtn = e.target.closest("[data-remove-id]");
      if (rmBtn) {
        if (!confirm("Permanently delete this device subscription?")) return;
        rmBtn.disabled = true;
        const r = await apiPost({ action: "push_remove", secret: state.secret, id: rmBtn.dataset.removeId });
        setStatus("#pushSubStatus", r.ok ? "Subscription deleted." : r.error, r.ok ? "ok" : "err");
        await reloadPushSubscribers();
        return;
      }

      const pingBtn = e.target.closest("[data-ping-id]");
      if (pingBtn) {
        const sub = state.subs.find((x) => x.id === pingBtn.dataset.pingId);
        if (!sub) return;
        const text = prompt(`Direct push message to ${sub.username}:`, `Hey ${sub.username} — please check RYsE Alliance chat!`);
        if (!text) return;
        pingBtn.disabled = true;
        setStatus("#pushSubStatus", `Sending direct push to ${sub.username}…`);
        try {
          const res = await sendPushToSubs([sub], {
            title: `🔔 [RYsE] Direct Message`,
            body: text,
            url: "./#overview",
            tag: "ryse-dm-" + Date.now(),
          });
          setStatus("#pushSubStatus", `Direct push to ${sub.username}: ${res.sent}/${res.total} delivered.`, res.sent ? "ok" : "err");
          await reloadPushSubscribers();
        } catch (err) {
          setStatus("#pushSubStatus", "Ping failed: " + err.message, "err");
        }
      }
    };
  }

  // ---------------- TAB 2B: VACATIONS & EXEMPTIONS ----------------

  function renderVacationsAdminTab() {
    const today = todayIso();
    const list = (state.excused || []).slice().sort((a, b) =>
      dateOnly(b.start_date || b.period_date).localeCompare(dateOnly(a.start_date || a.period_date))
    );

    const activeOrUpcoming = [];
    const past = [];
    let activeNowCnt = 0;

    for (const v of list) {
      const s = dateOnly(v.start_date || v.period_date);
      const e = dateOnly(v.end_date || v.period_date || v.start_date);
      if (e && e >= today) {
        if (s <= today) activeNowCnt++;
        activeOrUpcoming.push({ ...v, s, e, isNow: s <= today });
      } else {
        past.push({ ...v, s, e });
      }
    }

    $("#vacStats").innerHTML = `
      <div class="stat-card gold"><div class="stat-label">Currently Away</div><div class="stat-val">${activeNowCnt}</div></div>
      <div class="stat-card"><div class="stat-label">Upcoming Scheduled</div><div class="stat-val">${activeOrUpcoming.length - activeNowCnt}</div></div>
      <div class="stat-card"><div class="stat-label">Total Logged</div><div class="stat-val">${list.length}</div></div>
    `;

    const scopeLabel = (rt) => {
      const k = String(rt || "all").toLowerCase();
      if (k === "all" || k === "vacation") return "ALL MINIMUMS";
      if (k === "vs") return "VS ONLY";
      if (k === "donations") return "DONATIONS ONLY";
      return k.toUpperCase();
    };

    const nameOf = (mid) => {
      const m = state.members.find((x) => String(x.id) === String(mid));
      return m ? m.current_name : String(mid || "Unknown");
    };

    $("#vacActiveTable tbody").innerHTML = activeOrUpcoming.map((v) => {
      const name = nameOf(v.member_id);
      return `<tr>
        <td><span class="cmd-cell">${avatarHtml(name, "sm")}<strong>${esc(name)}</strong></span></td>
        <td><span class="pill-tag ${v.isNow ? "pill-excused" : "pill-info"}">${v.isNow ? "🏖️ ACTIVE NOW" : "UPCOMING"}</span></td>
        <td><span class="pill-tag pill-pass">${esc(scopeLabel(v.record_type))}</span></td>
        <td class="mono">${esc(v.s)} → ${esc(v.e)}</td>
        <td>${esc(v.reason || "Vacation")}</td>
        <td>
          <div class="picker-row">
            ${v.isNow ? `<button type="button" class="btn-ghost btn-sm" data-end-vac="${esc(v.id)}">End Today</button>` : ""}
            <button type="button" class="btn-danger btn-sm" data-del-vac="${esc(v.id)}">Delete</button>
          </div>
        </td>
      </tr>`;
    }).join("") || `<tr><td colspan="6" class="muted" style="text-align:center;">No active or upcoming vacations scheduled.</td></tr>`;

    $("#vacPastTable tbody").innerHTML = past.map((v) => {
      const name = nameOf(v.member_id);
      return `<tr>
        <td><span class="cmd-cell">${avatarHtml(name, "sm")}<strong>${esc(name)}</strong></span></td>
        <td><span class="pill-tag pill-info">${esc(scopeLabel(v.record_type))}</span></td>
        <td class="mono muted">${esc(v.s)} → ${esc(v.e)}</td>
        <td class="muted">${esc(v.reason || "—")}</td>
        <td><button type="button" class="btn-danger btn-sm" data-del-vac="${esc(v.id)}">Delete</button></td>
      </tr>`;
    }).join("") || `<tr><td colspan="5" class="muted" style="text-align:center;">No past vacation records.</td></tr>`;

    const handleVacClick = async (e) => {
      const endBtn = e.target.closest("[data-end-vac]");
      if (endBtn) {
        endBtn.disabled = true;
        const yest = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
        await apiPost({ action: "entity_upsert", secret: state.secret, sheet: "ExcusedRecords", record: { id: endBtn.dataset.endVac, end_date: yest } });
        setStatus("#vacStatus", "Vacation marked ended.", "ok");
        await loadAdminBaseData();
        renderVacationsAdminTab();
      }
      const delBtn = e.target.closest("[data-del-vac]");
      if (delBtn) {
        if (!confirm("Delete this vacation / exemption record?")) return;
        delBtn.disabled = true;
        await apiPost({ action: "entity_delete", secret: state.secret, sheet: "ExcusedRecords", id: delBtn.dataset.delVac });
        setStatus("#vacStatus", "Vacation record deleted.", "ok");
        await loadAdminBaseData();
        renderVacationsAdminTab();
      }
    };
    $("#vacActiveTable tbody").onclick = handleVacClick;
    $("#vacPastTable tbody").onclick = handleVacClick;
  }

  // ---------------- TAB 3: SCREENSHOT AI OCR & SMART PASTE ----------------

  function resizeImageToBase64(file, maxDim = 1400, quality = 0.78) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(url);
        let w = img.naturalWidth, h = img.naturalHeight;
        if (Math.max(w, h) > maxDim) {
          const scale = maxDim / Math.max(w, h);
          w = Math.round(w * scale);
          h = Math.round(h * scale);
        }
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        canvas.getContext("2d").drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL("image/jpeg", quality);
        resolve({ mimeType: "image/jpeg", data: dataUrl.split(",")[1] });
      };
      img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
      img.src = url;
    });
  }

  function renderOcrFileChips() {
    const list = $("#ocrFileList");
    const extBtn = $("#ocrExtractImagesBtn");
    const clrBtn = $("#ocrClearFilesBtn");
    if (!state.ocrFiles.length) {
      list.innerHTML = "";
      extBtn.classList.add("hidden");
      clrBtn.classList.add("hidden");
      return;
    }
    const batches = Math.ceil(state.ocrFiles.length / 4);
    list.innerHTML = state.ocrFiles.map((f, i) => `
      <span class="chip">🖼️ ${esc(f.name)} <button type="button" data-rm-file="${i}">×</button></span>
    `).join("");
    extBtn.textContent = `✨ Extract from ${state.ocrFiles.length} Screenshot${state.ocrFiles.length > 1 ? "s" : ""} (${batches} batch${batches > 1 ? "es" : ""})`;
    extBtn.classList.remove("hidden");
    clrBtn.classList.remove("hidden");
  }

  async function extractOcrFromScreenshots() {
    if (!state.ocrFiles.length) return;
    const cat = $("#ocrCategory").value;
    const extBtn = $("#ocrExtractImagesBtn");
    extBtn.disabled = true;

    const BATCH = cat === "alliance_star" ? 5 : 4;
    const total = state.ocrFiles.length;
    const totalBatches = Math.ceil(total / BATCH);
    const extracted = [];
    let lastModel = "";
    state.ocrStarMeta = { event_number: "", event_date: "" };

    try {
      for (let b = 0; b < total; b += BATCH) {
        const batchNum = Math.floor(b / BATCH) + 1;
        const slice = state.ocrFiles.slice(b, b + BATCH);
        setStatus("#ocrStatus", `Resizing & extracting batch ${batchNum} / ${totalBatches} (screenshots ${b + 1}–${b + slice.length} of ${total})…`);
        const imgs = await Promise.all(slice.map((f) => resizeImageToBase64(f)));
        const res = await apiPost({
          action: "ocr_extract",
          secret: state.secret,
          category: cat,
          images: imgs,
        }, 2);
        if (!res || !res.ok) throw new Error((res && res.error) || `Batch ${batchNum} failed`);
        lastModel = res.model || lastModel;
        if (cat === "alliance_star") {
          if (res.event_number) state.ocrStarMeta.event_number = res.event_number;
          if (res.event_date) {
            state.ocrStarMeta.event_date = res.event_date;
            $("#ocrDate").value = res.event_date;
          }
          for (const a of (res.awards || [])) extracted.push(a);
        } else {
          for (const e of (res.entries || [])) extracted.push(e);
        }
      }

      if (cat === "alliance_star") {
        const byAward = new Map();
        for (const a of extracted) {
          if (!a.award_key || !a.member_name) continue;
          const m = fuzzyMatchMember(a.member_name);
          byAward.set(a.award_key, {
            raw: `${a.award_title || a.award_key} (P${a.page || "?"})`,
            extractedName: a.member_name,
            memberId: m ? m.id : "",
            memberName: m ? m.current_name : a.member_name,
            matched: !!m,
            rank: String(a.award_key),
            value: String(a.stat_value !== undefined ? a.stat_value : ""),
            award_page: a.page || "",
            award_key: a.award_key,
            award_title: a.award_title || a.award_key,
            stat_text: a.stat_text || "",
            include: true,
          });
        }
        state.ocrRows = [...byAward.values()];
        if (!state.ocrRows.length) {
          setStatus("#ocrStatus", "No Alliance Star awards detected in the uploaded screenshots.", "err");
          $("#ocrPreviewPanel").classList.add("hidden");
          return;
        }
        const evInfo = state.ocrStarMeta.event_number ? `Event #${state.ocrStarMeta.event_number} · ` : "";
        setStatus("#ocrStatus", `Extracted ${state.ocrRows.length} Alliance Star awards (${evInfo}${state.ocrStarMeta.event_date || "check date"}) via ${lastModel || "Gemini"}. Review & Save below!`, "ok");
        renderOcrPreview(cat);
        return;
      }

      // Deduplicate players across overlapping screenshots (keep highest value or latest)
      const normPos = (raw) => {
        const s = String(raw || "").trim().toLowerCase();
        if (s === "leader" || s === "alliance leader" || s === "r5") return "Leader";
        if (s === "warlord") return "Warlord";
        if (s === "recruiter") return "Recruiter";
        if (s === "muse") return "Muse";
        if (s === "butler") return "Butler";
        return "";
      };
      const dedup = new Map();
      for (const p of extracted) {
        const name = String(p.name || "").trim();
        if (!name) continue;
        const m = fuzzyMatchMember(name);
        const key = m ? ("id:" + m.id) : ("raw:" + normalizeKey(name));
        const val = String(p.value || "").trim();
        const prev = dedup.get(key);
        const pos = normPos(p.position) || (prev ? prev.position : "") || (m && m.position ? normPos(m.position) : "");
        if (!prev || parseCompact(val) >= parseCompact(prev.value)) {
          dedup.set(key, {
            raw: `${name} ${p.rank || ""} ${pos ? "[" + pos + "] " : ""}${val}`.trim(),
            extractedName: name,
            memberId: m ? m.id : "",
            memberName: m ? m.current_name : name,
            matched: !!m,
            rank: (p.rank || (m ? m.rank : "R3")).toUpperCase(),
            position: pos,
            value: val,
            include: true,
          });
        } else if (pos && !prev.position) {
          prev.position = pos;
        }
      }

      state.ocrRows = [...dedup.values()];
      if (!state.ocrRows.length) {
        setStatus("#ocrStatus", "No player rows detected in the uploaded screenshots.", "err");
        $("#ocrPreviewPanel").classList.add("hidden");
        return;
      }
      const matchedCount = state.ocrRows.filter((r) => r.matched).length;
      setStatus("#ocrStatus", `Extracted ${state.ocrRows.length} unique players (${matchedCount} fuzzy-matched) via ${lastModel || "Gemini"}. Review & Save below!`, "ok");
      renderOcrPreview(cat);
    } catch (err) {
      setStatus("#ocrStatus", "OCR error: " + (err.message || err), "err");
    } finally {
      extBtn.disabled = false;
    }
  }

  function parseOcrText() {
    const raw = $("#ocrInput").value.trim();
    const cat = $("#ocrCategory").value;
    if (!raw) { setStatus("#ocrStatus", "Paste OCR text, CSV, or JSON first.", "err"); return; }

    let parsed = [];
    // 1. Try JSON array directly
    if (raw.startsWith("[") || raw.startsWith("{")) {
      try {
        const j = JSON.parse(raw);
        const arr = Array.isArray(j) ? j : (j.members || j.players || j.entries || []);
        parsed = arr.map((it) => ({
          raw: JSON.stringify(it),
          name: it.name || it.member_name || it.current_name || "",
          rank: it.rank || it.rank_badge || "",
          value: it.power_level || it.power || it.score || it.kills || it.amount || it.thp || it.waves_survived || "",
        }));
      } catch {}
    }

    // 2. Smart line-by-line Phone OCR / CSV parser
    if (!parsed.length) {
      const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const noiseRe = /^(rank|power|kills|score|donation|total|alliance|server|ryse|\[ryse\]|member|online|offline|\d+\s*(h|m|d)\s*ago)$/i;

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (noiseRe.test(line)) continue;

        // CSV / TSV split first
        const parts = line.includes("\t") ? line.split("\t") : (line.includes(",") && !/^\d+,\d{3}/.test(line) ? line.split(",") : null);
        if (parts && parts.length >= 2) {
          const rankTok = parts.find((p) => /^R[1-5]$/i.test(p.trim())) || "";
          const numTok = parts.slice().reverse().find((p) => /^[0-9][0-9.,]*\s*[KMB]?$/i.test(p.trim())) || "";
          const nameTok = parts.find((p) => p !== rankTok && p !== numTok && !/^\d{1,3}$/.test(p.trim())) || parts[0];
          if (nameTok && numTok) {
            parsed.push({ raw: line, name: nameTok.trim(), rank: rankTok.trim().toUpperCase(), value: numTok.trim() });
            continue;
          }
        }

        // Single-line OCR: "[#] [R3] Name   151.7M" or "Name 15,929,625"
        const m = line.match(/^(?:\d+\s+)?(?:(R[1-5])\s+)?(.+?)\s+(?:(R[1-5])\s+)?([0-9][0-9.,]*\s*[KMB]?)$/i);
        if (m) {
          parsed.push({
            raw: line,
            name: m[2].replace(/^\[RYsE\]\s*/i, "").trim(),
            rank: (m[1] || m[3] || "").toUpperCase(),
            value: m[4].trim(),
          });
          continue;
        }

        // Multi-line Phone OCR pair: Name on line i, Value on line i+1
        if (i + 1 < lines.length && /^[0-9][0-9.,]*\s*[KMB]?$/i.test(lines[i + 1])) {
          const rankM = line.match(/\b(R[1-5])\b/i);
          const cleanName = line.replace(/\bR[1-5]\b/gi, "").replace(/^\[RYsE\]\s*/i, "").trim();
          if (cleanName && !/^\d+$/.test(cleanName)) {
            parsed.push({ raw: line + " / " + lines[i + 1], name: cleanName, rank: rankM ? rankM[1].toUpperCase() : "", value: lines[i + 1] });
            i++;
          }
        }
      }
    }

    state.ocrRows = parsed.map((p) => {
      const m = fuzzyMatchMember(p.name);
      const posM = String(p.raw || "").match(/\b(Leader|Warlord|Recruiter|Muse|Butler)\b/i);
      const pos = posM ? posM[1][0].toUpperCase() + posM[1].slice(1).toLowerCase() : (m && m.position ? m.position : "");
      return {
        raw: p.raw,
        extractedName: p.name,
        memberId: m ? m.id : "",
        memberName: m ? m.current_name : p.name,
        matched: !!m,
        rank: p.rank || (m ? m.rank : "R3"),
        position: pos,
        value: p.value,
        include: true,
      };
    });

    if (!state.ocrRows.length) {
      setStatus("#ocrStatus", "No commander + score pairs detected. Try formatting as 'Commander Name  151.7M' per line.", "err");
      $("#ocrPreviewPanel").classList.add("hidden");
      return;
    }

    const matchedCount = state.ocrRows.filter((r) => r.matched).length;
    setStatus("#ocrStatus", `Parsed ${state.ocrRows.length} rows (${matchedCount} fuzzy-matched to RYsE roster). Review & save below.`, "ok");
    renderOcrPreview(cat);
  }

  const POSITION_OPTIONS = [
    { val: "", label: "—" },
    { val: "Leader", label: "👑 Leader" },
    { val: "Warlord", label: "⚔️ Warlord" },
    { val: "Recruiter", label: "📣 Recruiter" },
    { val: "Muse", label: "🎵 Muse" },
    { val: "Butler", label: "🎩 Butler" },
  ];

  function renderOcrPreview(cat) {
    $("#ocrPreviewPanel").classList.remove("hidden");
    $("#ocrPreviewTitle").textContent = `Preview ${state.ocrRows.length} ${cat.toUpperCase()} Rows`;
    const memberOpts = `<option value="">+ Keep as new / raw name</option>` +
      state.members.slice().sort((a, b) => a.current_name.localeCompare(b.current_name))
        .map((m) => `<option value="${esc(m.id)}">${esc(m.current_name)} (${esc(m.rank)})</option>`).join("");
    const posOpts = (cur) => POSITION_OPTIONS.map((o) =>
      `<option value="${esc(o.val)}" ${String(cur || "") === o.val ? "selected" : ""}>${esc(o.label)}</option>`
    ).join("");

    $("#ocrPreviewTable tbody").innerHTML = state.ocrRows.map((r, i) => `
      <tr data-ocr-idx="${i}">
        <td class="muted mono" style="max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(r.raw)}">${esc(r.extractedName)}</td>
        <td>
          <select class="ocr-mem-sel" style="width:190px;">${memberOpts}</select>
          ${r.matched ? `<span class="pill-tag pill-pass">Matched</span>` : `<span class="pill-tag pill-excused">New</span>`}
        </td>
        <td><input type="text" class="ocr-rank-in" value="${esc(r.rank)}" style="width:54px;"></td>
        <td>${cat === "members" ? `<select class="ocr-pos-sel" style="width:128px;">${posOpts(r.position)}</select>` : `<span class="muted">—</span>`}</td>
        <td class="num"><input type="text" class="ocr-val-in" value="${esc(r.value)}" style="width:120px;text-align:right;"></td>
        <td><input type="checkbox" class="ocr-inc-in" ${r.include ? "checked" : ""}></td>
      </tr>`).join("");

    $$("#ocrPreviewTable tbody tr").forEach((tr) => {
      const idx = Number(tr.dataset.ocrIdx);
      const sel = $(".ocr-mem-sel", tr);
      if (state.ocrRows[idx].memberId) sel.value = state.ocrRows[idx].memberId;
      sel.onchange = () => {
        const m = state.members.find((x) => x.id === sel.value);
        state.ocrRows[idx].memberId = m ? m.id : "";
        state.ocrRows[idx].memberName = m ? m.current_name : state.ocrRows[idx].extractedName;
      };
      $(".ocr-rank-in", tr).oninput = (e) => { state.ocrRows[idx].rank = e.target.value.trim().toUpperCase(); };
      const posSel = $(".ocr-pos-sel", tr);
      if (posSel) posSel.onchange = (e) => { state.ocrRows[idx].position = e.target.value; };
      $(".ocr-val-in", tr).oninput = (e) => { state.ocrRows[idx].value = e.target.value.trim(); };
      $(".ocr-inc-in", tr).onchange = (e) => { state.ocrRows[idx].include = e.target.checked; };
    });
  }

  function syncOcrReplaceBtnState() {
    const chk = $("#ocrReplaceDateChk");
    const btn = $("#ocrSaveBtn");
    if (!chk || !btn) return;
    if (chk.checked) {
      btn.textContent = "🗑️ Replace Day & Save";
      btn.classList.remove("btn-primary");
      btn.classList.add("btn-danger");
    } else {
      btn.textContent = "Save to Google Sheets";
      btn.classList.remove("btn-danger");
      btn.classList.add("btn-primary");
    }
  }

  async function clearOcrDateData() {
    const cat = $("#ocrCategory").value;
    const date = $("#ocrDate").value || todayIso();
    const catLabel = ($("#ocrCategory").selectedOptions[0] && $("#ocrCategory").selectedOptions[0].textContent) || cat;
    const msg = cat === "members"
      ? `Delete all saved Member Power History snapshots for ${date}?\n\n(Member profiles, timezones, positions, and avatars will NOT be deleted.)`
      : `Permanently delete ALL saved ${catLabel} records for ${date} from Google Sheets?`;
    if (!confirm(msg)) return;

    const btn = $("#ocrClearDateBtn");
    btn.disabled = true;
    setStatus("#ocrStatus", `Clearing ${cat} records for ${date}…`);
    try {
      const res = await apiPost({ action: "clear_date_data", secret: state.secret, category: cat, date });
      if (!res || !res.ok) throw new Error((res && res.error) || "Clear failed");
      setStatus("#ocrStatus", `Cleared ${res.deleted} ${cat} row(s) for ${date}.${res.note ? " " + res.note : ""}`, "ok");
      await loadAdminBaseData();
    } catch (err) {
      setStatus("#ocrStatus", "Clear error: " + (err.message || err), "err");
    } finally {
      btn.disabled = false;
    }
  }

  async function saveOcrRows() {
    const rows = state.ocrRows.filter((r) => r.include);
    if (!rows.length) return;
    const cat = $("#ocrCategory").value;
    const date = $("#ocrDate").value || todayIso();
    const replaceDate = !!($("#ocrReplaceDateChk") && $("#ocrReplaceDateChk").checked);

    if (replaceDate) {
      const catLabel = ($("#ocrCategory").selectedOptions[0] && $("#ocrCategory").selectedOptions[0].textContent) || cat;
      const warn = cat === "members"
        ? `REPLACE MODE: Delete all existing Member Power History snapshots for ${date} and replace with these ${rows.length} rows?\n\n(Member profiles, timezones, positions, and avatars are preserved.)`
        : `REPLACE MODE: Permanently delete ALL existing ${catLabel} rows for ${date} and replace them with these ${rows.length} rows?`;
      if (!confirm(warn)) return;
    }

    $("#ocrSaveBtn").disabled = true;
    setStatus("#ocrStatus", replaceDate
      ? `Replacing ${cat} data for ${date} (${rows.length} rows)…`
      : `Saving ${rows.length} rows to Google Sheets…`);

    try {
      let res;
      if (cat === "members") {
        res = await apiPost({
          action: "sync_members", secret: state.secret, date, replaceDate,
          members: rows.map((r) => ({
            id: r.memberId,
            name: r.memberName,
            rank: r.rank || "R3",
            position: r.position || "",
            power_level: r.value,
            status: "active",
          })),
        });
      } else if (cat === "kills") {
        res = await apiPost({
          action: "sync_kills", secret: state.secret, date, replaceDate, author: state.who,
          entries: rows.map((r) => ({ member_id: r.memberId, member_name: r.memberName, score: parseCompact(r.value) })),
        });
      } else if (cat === "thp") {
        res = await apiPost({
          action: "sync_thp", secret: state.secret, date, replaceDate,
          entries: rows.map((r) => ({ member_id: r.memberId, member_name: r.memberName, total_hero_power: parseCompact(r.value) })),
        });
      } else if (cat === "vs") {
        res = await apiPost({
          action: "sync_vs", secret: state.secret, date, replaceDate, author: state.who,
          entries: rows.map((r) => ({ member_id: r.memberId, member_name: r.memberName, score: parseCompact(r.value) })),
        });
      } else if (cat === "donations") {
        res = await apiPost({
          action: "sync_donations", secret: state.secret, date, replaceDate, author: state.who,
          entries: rows.map((r) => ({ member_id: r.memberId, member_name: r.memberName, amount: parseCompact(r.value) })),
        });
      } else if (cat === "exercise") {
        res = await apiPost({
          action: "sync_exercise", secret: state.secret, date, replaceDate, author: state.who,
          entries: rows.map((r, i) => ({ member_id: r.memberId, member_name: r.memberName, rank: i + 1, score: parseCompact(r.value) })),
        });
      } else if (cat === "zombie_siege") {
        res = await apiPost({
          action: "sync_zombie_siege", secret: state.secret, date, replaceDate, author: state.who,
          entries: rows.map((r, i) => ({ member_id: r.memberId, member_name: r.memberName, ranking: i + 1, waves_survived: Number(r.value) || 0, is_perfect: Number(r.value) >= 20 })),
        });
      } else if (cat === "alliance_star") {
        res = await apiPost({
          action: "sync_alliance_star",
          secret: state.secret,
          replaceDate,
          event_number: state.ocrStarMeta.event_number || "",
          event_date: date,
          awards: rows.map((r) => ({
            page: r.award_page || "",
            award_key: r.award_key || r.rank,
            award_title: r.award_title || r.award_key || r.rank,
            member_id: r.memberId,
            member_name: r.memberName,
            stat_value: r.value !== "" && !isNaN(Number(r.value)) ? Number(r.value) : r.value,
            stat_text: r.stat_text || "",
          })),
        });
      }
      if (!res || !res.ok) throw new Error((res && res.error) || "Sync failed");
      setStatus("#ocrStatus", replaceDate
        ? `Replaced ${cat} for ${date} (deleted ${res.replacedDeleted || 0} old row(s), saved ${rows.length} new row(s))!`
        : `Saved ${rows.length} ${cat} records for ${date} to Google Sheets!`, "ok");
      if ($("#ocrReplaceDateChk")) {
        $("#ocrReplaceDateChk").checked = false;
        syncOcrReplaceBtnState();
      }
      $("#ocrPreviewPanel").classList.add("hidden");
      $("#ocrInput").value = "";
      await loadAdminBaseData();
    } catch (err) {
      setStatus("#ocrStatus", "Save error: " + (err.message || err), "err");
    } finally {
      $("#ocrSaveBtn").disabled = false;
    }
  }

  // ---------------- TAB 4: ROSTER MASS EDIT, UNMATCHED & WAITING LIST ----------------

  async function renderRosterAdminTab() {
    renderMassEditTable();
    const [unmRes, wlRes] = await Promise.all([
      apiPost({ action: "admin_data", secret: state.secret, sheet: "UnmatchedNames" }),
      apiPost({ action: "admin_data", secret: state.secret, sheet: "WaitingListMembers" }),
    ]);

    const pendingUnm = ((unmRes && unmRes.data) || []).filter((u) => String(u.status || "").toLowerCase() !== "resolved");
    const memberOpts = `<option value="">— Pick existing commander —</option>` +
      state.members.slice()
        .sort((a, b) => {
          const sa = String(a.status).toLowerCase() === "active" ? 0 : 1;
          const sb = String(b.status).toLowerCase() === "active" ? 0 : 1;
          return sa - sb || a.current_name.localeCompare(b.current_name);
        })
        .map((m) => `<option value="${esc(m.id)}">${esc(m.current_name)} (${esc(m.rank)}${String(m.status).toLowerCase() !== "active" ? " · " + esc(m.status) : ""})</option>`)
        .join("");

    $("#unmatchedList").innerHTML = pendingUnm.map((u) => {
      const guess = fuzzyMatchMember(u.name);
      return `
      <div class="callout-card" style="margin-bottom:10px;" data-unm-card="${esc(u.id)}" data-unm-name="${esc(u.name)}">
        <div class="callout-top">
          <strong>${esc(u.name)}</strong>
          <span class="pill-tag pill-excused">${esc(u.source || "ocr")}</span>
        </div>
        <div class="picker-row" style="margin-top:8px;">
          <select class="unm-match-sel" style="flex:1;min-width:170px;" data-guess-id="${esc(guess ? guess.id : "")}">${memberOpts}</select>
          <button type="button" class="btn-primary btn-sm" data-link-unm="${esc(u.id)}">Match &amp; Save Alias</button>
        </div>
        <div class="picker-row" style="margin-top:6px;">
          <button type="button" class="btn-ghost btn-sm" data-create-unm="${esc(u.id)}">+ Create Member</button>
          <button type="button" class="btn-ghost btn-sm" data-resolve-unm="${esc(u.id)}">Mark Resolved</button>
          <button type="button" class="btn-danger btn-sm" data-del-unm="${esc(u.id)}">Delete</button>
        </div>
      </div>`;
    }).join("") || `<p class="muted">No unresolved unmatched names.</p>`;

    $$("#unmatchedList .unm-match-sel").forEach((sel) => {
      if (sel.dataset.guessId) sel.value = sel.dataset.guessId;
    });

    $("#unmatchedList").onclick = async (e) => {
      const linkBtn = e.target.closest("[data-link-unm]");
      if (linkBtn) {
        const card = linkBtn.closest("[data-unm-card]");
        const sel = $(".unm-match-sel", card);
        const targetId = sel && sel.value;
        const rawName = card.dataset.unmName || "";
        if (!targetId) {
          setStatus("#rosterStatus", "Select an existing commander to match first.", "err");
          return;
        }
        const m = state.members.find((x) => String(x.id) === String(targetId));
        if (!m) return;
        linkBtn.disabled = true;
        setStatus("#rosterStatus", `Linking "${rawName}" as alias of ${m.current_name}…`);
        let prev = [];
        try {
          const parsed = JSON.parse(m.previous_names || "[]");
          if (Array.isArray(parsed)) prev = parsed;
        } catch {
          prev = String(m.previous_names || "").split(/[,;|]/).map((s) => s.trim()).filter(Boolean);
        }
        if (rawName && normalizeKey(rawName) !== normalizeKey(m.current_name) && !prev.some((p) => normalizeKey(p) === normalizeKey(rawName))) {
          prev.push(rawName);
        }
        const [mRes, uRes] = await Promise.all([
          apiPost({ action: "entity_upsert", secret: state.secret, sheet: "Members", record: { id: m.id, previous_names: JSON.stringify(prev) } }),
          apiPost({ action: "entity_upsert", secret: state.secret, sheet: "UnmatchedNames", record: { id: linkBtn.dataset.linkUnm, status: "resolved", matched_member_id: m.id, matched_member_name: m.current_name } }),
        ]);
        if (mRes.ok && uRes.ok) {
          setStatus("#rosterStatus", `Linked "${rawName}" → ${m.current_name} (saved to previous_names & resolved).`, "ok");
          await loadAdminBaseData();
          renderRosterAdminTab();
        } else {
          setStatus("#rosterStatus", (mRes && mRes.error) || (uRes && uRes.error) || "Failed to match", "err");
          linkBtn.disabled = false;
        }
        return;
      }
      const createBtn = e.target.closest("[data-create-unm]");
      if (createBtn) {
        const card = createBtn.closest("[data-unm-card]");
        const rawName = card.dataset.unmName || "";
        if (!rawName || !confirm(`Create a new active R1 member named "${rawName}" and mark resolved?`)) return;
        createBtn.disabled = true;
        const mRes = await apiPost({
          action: "entity_upsert", secret: state.secret, sheet: "Members",
          record: { current_name: rawName, rank: "R1", status: "active", join_date: todayIso() },
        });
        await apiPost({
          action: "entity_upsert", secret: state.secret, sheet: "UnmatchedNames",
          record: { id: createBtn.dataset.createUnm, status: "resolved", matched_member_id: mRes.id || "", matched_member_name: rawName },
        });
        setStatus("#rosterStatus", `Created member "${rawName}" and resolved queue item.`, "ok");
        await loadAdminBaseData();
        renderRosterAdminTab();
        return;
      }
      const rBtn = e.target.closest("[data-resolve-unm]");
      if (rBtn) {
        await apiPost({ action: "entity_upsert", secret: state.secret, sheet: "UnmatchedNames", record: { id: rBtn.dataset.resolveUnm, status: "resolved" } });
        renderRosterAdminTab();
      }
      const dBtn = e.target.closest("[data-del-unm]");
      if (dBtn) {
        await apiPost({ action: "entity_delete", secret: state.secret, sheet: "UnmatchedNames", id: dBtn.dataset.delUnm });
        renderRosterAdminTab();
      }
    };

    const wl = (wlRes && wlRes.data) || [];
    $("#waitingListBox").innerHTML = wl.map((w) => `
      <div class="callout-card announcement" style="margin-bottom:8px;">
        <div class="callout-top">
          <strong>${esc(w.name)}</strong>
          <button type="button" class="btn-danger btn-sm" data-del-wl="${esc(w.id)}">Remove</button>
        </div>
        <div class="hint">Power: ${esc(w.total_power || "—")} · Server: ${esc(w.server || "2254")} · ${esc(w.notes || "")}</div>
      </div>`).join("") || `<p class="muted">Waiting list is empty.</p>`;

    $("#waitingListBox").onclick = async (e) => {
      const b = e.target.closest("[data-del-wl]");
      if (!b) return;
      await apiPost({ action: "entity_delete", secret: state.secret, sheet: "WaitingListMembers", id: b.dataset.delWl });
      renderRosterAdminTab();
    };
  }

  const LOCATION_OPTIONS = [
    "🇺🇸 United States",
    "🇨🇦 Canada",
    "🇬🇧 United Kingdom",
    "🇦🇺 Australia",
    "🇳🇿 New Zealand",
    "🇲🇽 Mexico",
    "🇧🇸 Bahamas",
    "🇨🇺 Cuba",
    "🇯🇲 Jamaica",
    "🇹🇹 Trinidad and Tobago",
    "🇧🇷 Brazil",
    "🇦🇷 Argentina",
    "🇨🇴 Colombia",
    "🇻🇪 Venezuela",
    "🇫🇷 France",
    "🇩🇪 Germany",
    "🇪🇸 Spain",
    "🇮🇹 Italy",
    "🇳🇱 Netherlands",
    "🇵🇱 Poland",
    "🇵🇹 Portugal",
    "🇮🇪 Ireland",
    "🇸🇪 Sweden",
    "🇳🇴 Norway",
    "🇺🇦 Ukraine",
    "🇷🇺 Russia",
    "🇹🇷 Turkey",
    "🇪🇬 Egypt",
    "🇸🇦 Saudi Arabia",
    "🇦🇪 United Arab Emirates",
    "🇶🇦 Qatar",
    "🇰🇼 Kuwait",
    "🇧🇭 Bahrain",
    "🇴🇲 Oman",
    "🇯🇴 Jordan",
    "🇱🇧 Lebanon",
    "🇵🇸 Palestine",
    "🇸🇾 Syria",
    "🇮🇶 Iraq",
    "🇾🇪 Yemen",
    "🇱🇾 Libya",
    "🇲🇦 Morocco",
    "🇩🇿 Algeria",
    "🇹🇳 Tunisia",
    "🇿🇦 South Africa",
    "🇮🇳 India",
    "🇵🇰 Pakistan",
    "🇮🇩 Indonesia",
    "🇵🇭 Philippines",
    "🇲🇾 Malaysia",
    "🇸🇬 Singapore",
    "🇹🇭 Thailand",
    "🇻🇳 Vietnam",
    "🇨🇳 China",
    "🇹🇼 Taiwan",
    "🇰🇷 South Korea",
    "🇯🇵 Japan",
  ];

  const TIMEZONE_OPTIONS = [
    "UTC-11 Pago Pago",
    "UTC-10 Honolulu",
    "UTC-9 Anchorage",
    "UTC-8 Los Angeles",
    "UTC-7 Denver",
    "UTC-6 Chicago",
    "UTC-5 New York",
    "UTC-4 Caracas",
    "UTC-3:30 St. John's",
    "UTC-3 São Paulo",
    "UTC-2 Server Time",
    "UTC-1 Azores",
    "UTC+0 London",
    "UTC+1 Paris",
    "UTC+2 Cairo",
    "UTC+3 Istanbul",
    "UTC+3 Moscow",
    "UTC+3:30 Tehran",
    "UTC+4 Dubai",
    "UTC+5 Karachi",
    "UTC+5:30 Mumbai",
    "UTC+6 Dhaka",
    "UTC+7 Bangkok",
    "UTC+8 Shanghai",
    "UTC+9 Tokyo",
    "UTC+9:30 Adelaide",
    "UTC+10 Sydney",
    "UTC+11 Noumea",
    "UTC+12 Auckland",
  ];

  function buildSelectOptions(options, currentVal, emptyLabel = "— Select —") {
    const cur = String(currentVal || "").trim();
    const hasCur = !cur || options.includes(cur);
    let html = `<option value="">${esc(emptyLabel)}</option>`;
    if (cur && !hasCur) {
      html += `<option value="${esc(cur)}" selected>${esc(cur)} (current)</option>`;
    }
    html += options.map((opt) =>
      `<option value="${esc(opt)}" ${cur === opt ? "selected" : ""}>${esc(opt)}</option>`
    ).join("");
    return html;
  }

  function populateNewMemberSelects() {
    const locEl = $("#newMemLocation");
    const tzEl = $("#newMemTimezone");
    if (locEl) locEl.innerHTML = buildSelectOptions(LOCATION_OPTIONS, locEl.value, "— Select location —");
    if (tzEl) tzEl.innerHTML = buildSelectOptions(TIMEZONE_OPTIONS, tzEl.value, "— Select timezone —");
  }

  function renderMassEditTable() {
    populateNewMemberSelects();
    const q = normalizeKey($("#adminRosterSearch").value);
    const list = state.members
      .filter((m) => !q || normalizeKey([m.current_name, m.position, m.location, m.timezone, m.notes].filter(Boolean).join(" ")).includes(q))
      .sort((a, b) => {
        const sa = String(a.status).toLowerCase() === "active" ? 0 : 1;
        const sb = String(b.status).toLowerCase() === "active" ? 0 : 1;
        return sa - sb || a.current_name.localeCompare(b.current_name);
      });

    const tbody = $("#massEditTable tbody");
    tbody.innerHTML = list.map((m) => {
      const dirty = state.dirtyMembers.get(m.id) || {};
      const curRank = dirty.rank !== undefined ? dirty.rank : m.rank;
      const curPos = dirty.position !== undefined ? dirty.position : m.position;
      const curStatus = dirty.status !== undefined ? dirty.status : m.status;
      const curLoc = dirty.location !== undefined ? dirty.location : m.location;
      const curTz = dirty.timezone !== undefined ? dirty.timezone : m.timezone;
      const curNotes = dirty.notes !== undefined ? dirty.notes : m.notes;
      const curPower = dirty.power_level !== undefined ? dirty.power_level : m.power_level;
      const curThp = dirty.current_total_hero_power !== undefined ? dirty.current_total_hero_power : m.current_total_hero_power;
      const curKills = dirty.current_kills !== undefined ? dirty.current_kills : m.current_kills;
      return `
      <tr data-mid="${esc(m.id)}">
        <td><span class="cmd-cell">${avatarHtml(m.current_name, "sm")}<strong>${esc(m.current_name)}</strong></span></td>
        <td>
          <select data-field="rank">
            ${["R5", "R4", "R3", "R2", "R1"].map((r) => `<option ${curRank === r ? "selected" : ""}>${r}</option>`).join("")}
          </select>
        </td>
        <td>
          <select data-field="position" style="width:128px;">
            ${POSITION_OPTIONS.map((o) => `<option value="${esc(o.val)}" ${String(curPos || "") === o.val ? "selected" : ""}>${esc(o.label)}</option>`).join("")}
          </select>
        </td>
        <td>
          <select data-field="status">
            ${["active", "inactive", "visitor", "former"].map((s) => `<option ${String(curStatus || "").toLowerCase() === s ? "selected" : ""}>${s}</option>`).join("")}
          </select>
        </td>
        <td>
          <select data-field="location" style="width:165px;">
            ${buildSelectOptions(LOCATION_OPTIONS, curLoc, "— Location —")}
          </select>
        </td>
        <td>
          <select data-field="timezone" style="width:165px;">
            ${buildSelectOptions(TIMEZONE_OPTIONS, curTz, "— Timezone —")}
          </select>
        </td>
        <td><input type="text" data-field="notes" value="${esc(curNotes || "")}" placeholder="Notes…" style="width:165px;"></td>
        <td><input type="text" data-field="power_level" value="${esc(curPower || "")}" style="width:88px;"></td>
        <td><input type="text" data-field="current_total_hero_power" value="${esc(curThp || "")}" style="width:88px;"></td>
        <td><input type="text" data-field="current_kills" value="${esc(curKills || "")}" style="width:88px;"></td>
        <td><button type="button" class="btn-danger btn-sm" data-del-member="${esc(m.id)}" data-del-name="${esc(m.current_name)}">Delete</button></td>
      </tr>`;
    }).join("");

    tbody.onchange = (e) => {
      const tr = e.target.closest("tr[data-mid]");
      const field = e.target.dataset.field;
      if (!tr || !field) return;
      const id = tr.dataset.mid;
      const cur = state.dirtyMembers.get(id) || { id };
      cur[field] = e.target.value;
      state.dirtyMembers.set(id, cur);
      setStatus("#rosterStatus", `${state.dirtyMembers.size} member(s) modified — click Save Modified Rows.`, "");
    };

    tbody.onclick = async (e) => {
      const delBtn = e.target.closest("[data-del-member]");
      if (!delBtn) return;
      const mid = delBtn.dataset.delMember;
      const mname = delBtn.dataset.delName || mid;
      if (!confirm(`Permanently delete "${mname}" from the Members sheet?\n\nTip: If they left the alliance and you want to keep their historical VS/trophy records, click Cancel and set Status to "former" instead.`)) return;
      delBtn.disabled = true;
      setStatus("#rosterStatus", `Deleting ${mname}…`);
      const res = await apiPost({ action: "entity_delete", secret: state.secret, sheet: "Members", id: mid });
      if (res && res.ok) {
        state.dirtyMembers.delete(mid);
        setStatus("#rosterStatus", `Deleted member "${mname}".`, "ok");
        await loadAdminBaseData();
        renderMassEditTable();
      } else {
        setStatus("#rosterStatus", (res && res.error) || "Delete failed", "err");
        delBtn.disabled = false;
      }
    };
  }

  // ---------------- TAB 5: TRAINS ----------------

  const REST_OFFICERS_KEY = "ryse_rest_officers_v1";

  function loadRestOfficers() {
    try { return JSON.parse(localStorage.getItem(REST_OFFICERS_KEY) || "{}"); } catch { return {}; }
  }
  function saveRestOfficers(obj) {
    try { localStorage.setItem(REST_OFFICERS_KEY, JSON.stringify(obj || {})); } catch {}
  }

  function populateRestOfficerSelects() {
    const activeR4s = state.members
      .filter((m) => String(m.status || "active").toLowerCase() === "active" && ["R4", "R5"].includes(String(m.rank || "").toUpperCase()))
      .sort((a, b) => a.current_name.localeCompare(b.current_name));
    const saved = loadRestOfficers();
    const ids = [
      { sel: "#offWarlord", key: "warlord", pos: "Warlord", idx: 0 },
      { sel: "#offRecruiter", key: "recruiter", pos: "Recruiter", idx: 1 },
      { sel: "#offMuse", key: "muse", pos: "Muse", idx: 2 },
      { sel: "#offButler", key: "butler", pos: "Butler", idx: 3 },
    ];
    const opts = activeR4s.map((m) =>
      `<option value="${esc(m.id)}">${esc(m.current_name)} (${esc(m.rank)}${m.position ? " · " + esc(m.position) : ""}${m.timezone ? " · " + esc(m.timezone) : ""})</option>`
    ).join("");
    for (const item of ids) {
      const el = $(item.sel);
      if (!el) continue;
      el.innerHTML = `<option value="">— Auto R4 —</option>` + opts;
      // Priority 1: Member with matching `position` synced from Members screenshot!
      const byPos = activeR4s.find((m) => String(m.position || "").toLowerCase() === item.pos.toLowerCase());
      if (byPos) {
        el.value = byPos.id;
      } else if (saved[item.key] && activeR4s.some((m) => String(m.id) === String(saved[item.key]))) {
        el.value = saved[item.key];
      } else if (activeR4s[item.idx]) {
        el.value = activeR4s[item.idx].id;
      }
    }
  }

  function currentRestOfficers() {
    return {
      warlord: ($("#offWarlord") && $("#offWarlord").value) || "",
      recruiter: ($("#offRecruiter") && $("#offRecruiter").value) || "",
      muse: ($("#offMuse") && $("#offMuse").value) || "",
      butler: ($("#offButler") && $("#offButler").value) || "",
    };
  }

  function formatViewerLocalTime(serverTime, isoDate) {
    const m = String(serverTime || "12:00").match(/^(\d{1,2}):(\d{2})/);
    const sHour = m ? Number(m[1]) : 12;
    const sMin = m ? Number(m[2]) : 0;
    const baseDate = dateOnly(isoDate) || todayIso();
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

  function fmtTzGapBadgeFromDiff(diff) {
    if (diff === null || diff === undefined) return `<span class="pill-tag pill-info">TZ N/A</span>`;
    if (diff === 0) return `<span class="pill-tag pill-pass">🕒 Same TZ</span>`;
    const cls = diff <= 2 ? "pill-pass" : diff <= 4 ? "pill-excused" : "pill-fail";
    return `<span class="pill-tag ${cls}">🕒 ±${diff}h</span>`;
  }

  function lookupMemberForTrain(id, name) {
    if (id) {
      const byId = state.members.find((m) => String(m.id) === String(id));
      if (byId) return byId;
    }
    if (name) {
      const k = normalizeKey(name);
      const byName = state.members.find((m) => normalizeKey(m.current_name) === k);
      if (byName) return byName;
      const stripped = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
      return state.members.find((m) =>
        String(m.current_name || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim() === stripped
      ) || null;
    }
    return null;
  }

  function syncTemplateUi() {
    $$("#trainTemplateTabs .seg-btn").forEach((b) => b.classList.toggle("active", b.dataset.tpl === state.trainTemplate));
    $("#restOfficersPanel").classList.toggle("hidden", state.trainTemplate !== "rest");
  }

  async function renderAdminTrainCards() {
    const eng = await getTrainEngine();
    const all = state.trains.slice().sort((a, b) => {
      const dc = String(b.train_date).localeCompare(String(a.train_date));
      if (dc !== 0) return dc;
      return String(a.departure_time || "").localeCompare(String(b.departure_time || ""));
    });

    if (!all.length) {
      $("#adminTrainWeekHeading").textContent = "Scheduled Trains (None yet)";
      $("#adminTrainGrid").innerHTML = `<p class="muted">No trains scheduled yet. Click ⚡ Generate Schedule above.</p>`;
      if ($("#deleteLatestWeekTrainsBtn")) $("#deleteLatestWeekTrainsBtn").classList.add("hidden");
      if ($("#deleteAllTrainsBtn")) $("#deleteAllTrainsBtn").classList.add("hidden");
      if ($("#toggleOldTrainsBtn")) $("#toggleOldTrainsBtn").classList.add("hidden");
      return;
    }

    const latestDate = dateOnly(all[0].train_date);
    const latestSun = eng.sundayOfIso(latestDate);
    const latestSat = eng.addDaysIso(latestSun, 6);
    const latestWeekTrains = all
      .filter((t) => {
        const dt = dateOnly(t.train_date);
        return dt >= latestSun && dt <= latestSat;
      })
      .sort((a, b) => {
        const dc = dateOnly(a.train_date).localeCompare(dateOnly(b.train_date));
        if (dc !== 0) return dc;
        return String(a.departure_time || "").localeCompare(String(b.departure_time || ""));
      });

    const showing = state.showArchivedTrains ? all : latestWeekTrains;
    const archivedCount = all.length - latestWeekTrains.length;
    $("#adminTrainWeekHeading").textContent = state.showArchivedTrains
      ? `All Trains (${all.length} total)`
      : `Latest Week (${latestSun} → ${latestSat} · ${latestWeekTrains.length} trains)`;
    $("#toggleOldTrainsBtn").textContent = state.showArchivedTrains
      ? "Show Latest Week Only"
      : `Show Archived Trains (${archivedCount})`;
    $("#toggleOldTrainsBtn").classList.toggle("hidden", archivedCount === 0);
    const delWkBtn = $("#deleteLatestWeekTrainsBtn");
    if (delWkBtn) {
      delWkBtn.classList.toggle("hidden", latestWeekTrains.length === 0);
      delWkBtn.dataset.sun = latestSun;
      delWkBtn.dataset.sat = latestSat;
      delWkBtn.textContent = `🗑️ Delete All This Week (${latestWeekTrains.length})`;
    }
    const delAllBtn = $("#deleteAllTrainsBtn");
    if (delAllBtn) {
      delAllBtn.classList.toggle("hidden", !state.showArchivedTrains || all.length === 0);
      delAllBtn.textContent = `🗑️ Delete All History (${all.length})`;
    }

    const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    $("#adminTrainGrid").innerHTML = showing.map((t) => {
      const dt = dateOnly(t.train_date);
      const dayLbl = dt ? dayNames[new Date(dt + "T00:00:00Z").getUTCDay()] : "";
      const cm = lookupMemberForTrain(t.conductor_id, t.conductor_name);
      const vm = lookupMemberForTrain(t.vip_id, t.vip_name);
      const cOff = eng.parseUtcOffsetHours(cm && cm.timezone);
      const vOff = eng.parseUtcOffsetHours(vm && vm.timezone);
      const diff = (t.conductor_name && t.vip_name) ? eng.tzCircularDiff(cOff, vOff) : null;
      const dep = t.departure_time || "12:00";
      const viewerLoc = formatViewerLocalTime(dep, dt);
      const cLoc = eng.formatLocalDepartureTime(dep, cOff);
      const vLoc = eng.formatLocalDepartureTime(dep, vOff);
      const prot = eng.computeProtectionHint(cm, vm);
      const isT1 = String(dep).startsWith("12") || String(t.id || "").endsWith("_t1");
      const swapMatch = String(t.notes || "").match(/(TZ-Swap(?:ped)?\s*\([^)]*\))/i);
      const swapTag = swapMatch ? swapMatch[1] : "";
      return `
      <div class="train-card">
        <div class="train-card-head">
          <span class="train-date">🚂 ${esc(dayLbl)} ${esc(dt)} · ${isT1 ? "T1" : "T2"} (${esc(dep)} Server${viewerLoc ? ` · ${esc(viewerLoc)}` : ""})</span>
          <div class="picker-row" style="gap:6px;">
            ${(t.conductor_name && t.vip_name) ? fmtTzGapBadgeFromDiff(diff) : ""}
            <button type="button" class="btn-danger btn-sm" data-del-train="${esc(t.id)}">Delete</button>
          </div>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;">
          <strong>${esc(t.train_name || "Alliance Train")}</strong>
          <span class="pill-tag ${prot.short.includes("Guardian") ? "pill-excused" : "pill-pass"}">🛡️ ${esc(prot.full)}</span>
        </div>
        <div class="train-slot">
          <span class="muted">Conductor</span>
          <span class="cmd-cell">${t.conductor_name ? avatarHtml(t.conductor_name, "sm") : ""}<strong>${esc(t.conductor_name || "—")}</strong>${cm && cm.timezone ? ` <span class="pill-tag pill-info">${esc(cm.timezone)}${cLoc ? " · " + esc(cLoc) : ""}</span>` : ""}</span>
        </div>
        <div class="train-slot">
          <span class="muted">VIP</span>
          <span class="cmd-cell">${t.vip_name ? avatarHtml(t.vip_name, "sm") : ""}<strong style="color:var(--gold-bright)">${esc(t.vip_name || "—")}</strong>${vm && vm.timezone ? ` <span class="pill-tag pill-info">${esc(vm.timezone)}${vLoc ? " · " + esc(vLoc) : ""}</span>` : ""}</span>
        </div>
        ${swapTag ? `<div style="margin-top:6px;"><span class="pill-tag pill-excused">🔀 ${esc(swapTag)}</span></div>` : ""}
        ${t.notes ? `<p class="hint" style="margin-top:6px;margin-bottom:0;">${esc(t.notes)}</p>` : ""}
      </div>`;
    }).join("") || `<p class="muted">No trains in this view.</p>`;

    $("#adminTrainGrid").onclick = async (e) => {
      const b = e.target.closest("[data-del-train]");
      if (!b) return;
      await apiPost({ action: "entity_delete", secret: state.secret, sheet: "TrainRosters", id: b.dataset.delTrain });
      renderTrainsAdmin();
    };
  }

  async function renderTrainsAdmin() {
    const eng = await getTrainEngine();
    syncTemplateUi();
    populateRestOfficerSelects();

    const [trMod, starMod] = await Promise.all([
      apiGet({ action: "module", name: "trains" }),
      apiGet({ action: "module", name: "alliance_star" }).catch(() => null),
    ]);
    state.trains = trMod.rosters || [];
    if (starMod && starMod.ok) state.starModule = starMod;

    // Populate Alliance Star week selector & default Sunday start date
    const sSel = $("#trainStarEventSelect");
    const dates = (state.starModule && state.starModule.dates) || [];
    const allAwards = (state.starModule && state.starModule.awards) || [];
    const prevVal = sSel.value;
    sSel.innerHTML = dates.length
      ? dates.map((dt) => {
          const sample = allAwards.find((a) => a.event_date === dt) || {};
          const evLbl = sample.event_number ? `⭐ Event #${sample.event_number} · ` : "⭐ ";
          const wkLbl = sample.week_of ? ` (Wk ${sample.week_of})` : "";
          return `<option value="${esc(dt)}">${esc(evLbl + dt + wkLbl)}</option>`;
        }).join("")
      : `<option value="">Latest Available Data</option>`;
    if (prevVal && dates.includes(prevVal)) sSel.value = prevVal;
    if (!$("#trainDateFrom").value || !$("#trainDateTo").value) {
      const anchorSun = eng.sundayOfIso(sSel.value || todayIso()) || eng.nextSundayIso();
      $("#trainDateFrom").value = anchorSun;
      $("#trainDateTo").value = eng.addDaysIso(anchorSun, 6);
    }

    await renderAdminTrainCards();
  }

  async function fetchTrainSources(forceRefresh = false) {
    if (state.trainSourcesCache && !forceRefresh) return state.trainSourcesCache;
    const [vs, don, ds, star] = await Promise.all([
      apiGet({ action: "module", name: "vs", week: "all" }),
      apiGet({ action: "module", name: "donations", week: "all" }),
      apiGet({ action: "module", name: "desert_storm" }),
      apiGet({ action: "module", name: "alliance_star" }),
    ]);
    state.starModule = star;
    state.trainSourcesCache = { vs, don, ds, star };
    return state.trainSourcesCache;
  }

  async function renderTrainPreviewTable() {
    const sched = state.pendingSchedule;
    if (!sched || !sched.trains.length) return;
    const eng = await getTrainEngine();
    const eligibleMembers = state.members
      .filter((m) => String(m.status || "active").toLowerCase() === "active" && ["R5", "R4", "R3"].includes(String(m.rank || "").toUpperCase()))
      .sort((a, b) => a.current_name.localeCompare(b.current_name));
    const memOptions = `<option value="">— Unassigned —</option>` + eligibleMembers.map((m) =>
      `<option value="${esc(m.id)}">${esc(m.current_name)} (${esc(m.rank)}${m.timezone ? " · " + esc(m.timezone) : ""})</option>`
    ).join("");

    const knownDiffs = sched.trains.map((t) => t.diff).filter((d) => d !== null);
    const avgDiff = knownDiffs.length ? (knownDiffs.reduce((a, b) => a + b, 0) / knownDiffs.length).toFixed(1) : "—";
    const rFrom = sched.rangeStart || sched.weekStart;
    const rTo = sched.rangeEnd || sched.weekEnd;
    const nTr = sched.trains.length;
    $("#trainPreviewTitle").textContent = `${sched.templateLabel} · ${nTr} Train${nTr === 1 ? "" : "s"} (${rFrom} → ${rTo})`;
    $("#trainPreviewSaveBtn").textContent = `✅ Confirm & Save ${nTr} Train${nTr === 1 ? "" : "s"}`;
    $("#trainPreviewSub").textContent =
      `Sources: Alliance Star ${sched.sources.starEventDate || "latest"} · VS & Donations Wk ${sched.sources.vsWeek || "latest"} · DS ${sched.sources.dsEventDate || "latest"} · Avg ΔTZ: ±${avgDiff}h` +
      (sched.vacationSkippedCount ? ` · ${sched.vacationSkippedCount} on vacation excluded` : "");

    $("#trainPreviewTable tbody").innerHTML = sched.trains.map((t, idx) => {
      const viewerLoc = formatViewerLocalTime(t.depTime, t.dt);
      return `
      <tr data-tr-idx="${idx}">
        <td class="mono" style="white-space:nowrap;">
          <div><strong>${esc(t.dayLbl)}</strong> ${esc(t.dt)}</div>
          <span class="pill-tag ${t.trainNum === 1 ? "pill-info" : "pill-excused"}">Train ${t.trainNum} · ${esc(t.depTime)} Server</span>
          ${viewerLoc ? `<div class="hint" style="margin:3px 0 0;">Your time: <strong>${esc(viewerLoc)}</strong></div>` : ""}
        </td>
        <td>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:4px;">
            <span class="pill-tag ${t.isRandomC ? "pill-excused" : "pill-pass"}">${t.isRandomC ? "🎲 " : ""}${esc(t.cCriteria)}</span>
            ${t.conductor && t.conductor.timezone ? `<span class="pill-tag pill-info">${esc(t.conductor.timezone)}${t.cLocalTime ? " · " + esc(t.cLocalTime) + " local" : ""}</span>` : ""}
          </div>
          <select class="tr-cond-sel" style="min-width:210px;">${memOptions}</select>
        </td>
        <td>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:4px;">
            <span class="pill-tag ${t.isRandomV ? "pill-excused" : "pill-info"}">${t.isRandomV ? "🎲 " : ""}${esc(t.vCriteria)}</span>
            ${t.vip && t.vip.timezone ? `<span class="pill-tag pill-info">${esc(t.vip.timezone)}${t.vLocalTime ? " · " + esc(t.vLocalTime) + " local" : ""}</span>` : ""}
          </div>
          <select class="tr-vip-sel" style="min-width:210px;">${memOptions}</select>
        </td>
        <td style="white-space:nowrap;">
          <div style="margin-bottom:4px;">${fmtTzGapBadgeFromDiff(t.diff)}</div>
          <span class="pill-tag ${t.protection.short.includes("Guardian") ? "pill-excused" : "pill-pass"}">🛡️ ${esc(t.protection.full)}</span>
          ${t.tzShuffleNote ? `<div style="margin-top:4px;white-space:normal;max-width:240px;"><span class="pill-tag pill-excused">🔀 ${esc(t.tzShuffleNote)}</span></div>` : ""}
        </td>
      </tr>`;
    }).join("");

    $$("#trainPreviewTable tbody tr").forEach((tr) => {
      const idx = Number(tr.dataset.trIdx);
      const t = sched.trains[idx];
      const cSel = $(".tr-cond-sel", tr);
      const vSel = $(".tr-vip-sel", tr);
      if (t.conductor && t.conductor.id) cSel.value = t.conductor.id;
      if (t.vip && t.vip.id) vSel.value = t.vip.id;

      const onOverride = () => {
        const memIdx = eng.buildMemberIndex(state.members, state.excused, sched.weekStart, sched.weekEnd);
        const newC = cSel.value ? memIdx.resolve(cSel.value, "") : null;
        const newV = vSel.value ? memIdx.resolve(vSel.value, "") : null;
        sched.trains[idx] = eng.buildTrainItem({
          dt: t.dt,
          dayLbl: t.dayLbl,
          trainNum: t.trainNum,
          depTime: t.depTime,
          templateLabel: t.templateLabel,
          conductor: newC,
          cCriteria: t.cCriteria,
          vip: newV,
          vCriteria: t.vCriteria,
          isRandomC: t.isRandomC,
          isRandomV: t.isRandomV,
          tzShuffleNote: t.tzShuffleNote || "",
        });
        renderTrainPreviewTable();
      };
      cSel.onchange = onOverride;
      vSel.onchange = onOverride;
    });

    $("#trainPreviewPanel").classList.remove("hidden");
    $("#rerollTrainsBtn").classList.remove("hidden");
  }

  async function autoGenerateNextWeekTrains(forceRefreshSources = false) {
    setStatus("#trainStatus", "Fetching Alliance Star, Desert Storm, VS & Donations from Google Sheets…");
    try {
      const [eng, src] = await Promise.all([getTrainEngine(), fetchTrainSources(forceRefreshSources)]);
      const chosenStarDate = $("#trainStarEventSelect").value || (src.star.dates && src.star.dates[0]) || "";
      const starRow = (src.star.awards || []).find((a) => eng.dateOnly(a.event_date) === eng.dateOnly(chosenStarDate));
      const matchedWeek = (starRow && eng.dateOnly(starRow.week_of)) || "";
      const vsWeek = (matchedWeek && (src.vs.weeks || []).includes(matchedWeek))
        ? matchedWeek
        : ((src.vs.weeks || [])[1] || (src.vs.weeks || [])[0] || "");
      const donWeek = (matchedWeek && (src.don.weeks || []).includes(matchedWeek))
        ? matchedWeek
        : ((src.don.weeks || [])[0] || "");

      const rawFrom = $("#trainDateFrom").value || eng.sundayOfIso(chosenStarDate || todayIso());
      const rawTo = $("#trainDateTo").value || eng.addDaysIso(eng.sundayOfIso(rawFrom), 6);
      if (rawFrom > rawTo) {
        setStatus("#trainStatus", `Invalid date range: "Schedule From" (${rawFrom}) must be on or before "Schedule To" (${rawTo}).`, "err");
        return;
      }
      const startSun = eng.sundayOfIso(rawFrom);
      const maxWeekSat = eng.addDaysIso(startSun, 6);
      if (rawTo > maxWeekSat) {
        setStatus("#trainStatus", `Date range must stay within one Sun–Sat week (${startSun} → ${maxWeekSat}).`, "err");
        return;
      }

      const officers = currentRestOfficers();
      if (state.trainTemplate === "rest") saveRestOfficers(officers);

      const fullSched = eng.generateWeeklyTrainSchedule({
        template: state.trainTemplate,
        weekStartSunday: startSun,
        members: state.members,
        excused: state.excused,
        vsScores: src.vs.scores || [],
        vsWeek,
        donationScores: src.don.scores || [],
        donationWeek: donWeek,
        dsEvents: src.ds.events || [],
        dsScores: src.ds.scores || [],
        starAwards: src.star.awards || [],
        starEventDate: chosenStarDate,
        officers,
      });

      const filteredTrains = fullSched.trains.filter((t) => t.dt >= rawFrom && t.dt <= rawTo);
      const filteredDiffs = filteredTrains.map((t) => t.diff).filter((d) => d !== null);
      const filteredAvg = filteredDiffs.length
        ? Number((filteredDiffs.reduce((a, b) => a + b, 0) / filteredDiffs.length).toFixed(1))
        : null;

      state.pendingSchedule = {
        ...fullSched,
        rangeStart: rawFrom,
        rangeEnd: rawTo,
        trains: filteredTrains,
        avgDiff: filteredAvg,
      };

      await renderTrainPreviewTable();
      setStatus(
        "#trainStatus",
        `Generated ${filteredTrains.length} ${state.pendingSchedule.templateLabel} train${filteredTrains.length === 1 ? "" : "s"} (${rawFrom} → ${rawTo}, avg ΔTZ ±${filteredAvg ?? "—"}h). Review/edit below & click Confirm & Save.`,
        "ok"
      );
    } catch (err) {
      setStatus("#trainStatus", "Generation error: " + (err.message || err), "err");
    }
  }

  async function deleteTrainsInRange(fromDate, toDate) {
    if (!fromDate || !toDate) {
      setStatus("#trainStatus", "Select both Schedule From and Schedule To dates first.", "err");
      return;
    }
    if (fromDate > toDate) {
      setStatus("#trainStatus", `Invalid date range: ${fromDate} is after ${toDate}.`, "err");
      return;
    }
    const matching = state.trains.filter((t) => {
      const dt = dateOnly(t.train_date);
      return dt >= fromDate && dt <= toDate;
    });
    if (!matching.length) {
      setStatus("#trainStatus", `No saved trains found between ${fromDate} and ${toDate}.`);
      return;
    }
    const uniqueDates = [...new Set(matching.map((t) => dateOnly(t.train_date)))].sort();
    const ok = confirm(
      `Permanently delete ${matching.length} scheduled train(s) from ${fromDate} to ${toDate} (${uniqueDates.length} day${uniqueDates.length === 1 ? "" : "s"})?`
    );
    if (!ok) return;

    const btn = $("#deleteTrainRangeBtn");
    const wkBtn = $("#deleteLatestWeekTrainsBtn");
    if (btn) btn.disabled = true;
    if (wkBtn) wkBtn.disabled = true;
    setStatus("#trainStatus", `Deleting ${matching.length} train(s) across ${uniqueDates.length} day(s)…`);

    try {
      let totalDeleted = 0;
      for (const dt of uniqueDates) {
        const res = await apiPost({ action: "clear_date_data", secret: state.secret, category: "trains", date: dt });
        if (!res || !res.ok) throw new Error((res && res.error) || `Failed deleting ${dt}`);
        totalDeleted += Number(res.deleted) || 0;
      }
      setStatus("#trainStatus", `Deleted ${totalDeleted} train(s) from ${fromDate} → ${toDate}.`, "ok");
      await renderTrainsAdmin();
    } catch (err) {
      setStatus("#trainStatus", "Delete error: " + (err.message || err), "err");
    } finally {
      if (btn) btn.disabled = false;
      if (wkBtn) wkBtn.disabled = false;
    }
  }

  async function deleteAllTrains() {
    const count = state.trains.length;
    if (!count) {
      setStatus("#trainStatus", "No scheduled trains to delete.");
      return;
    }
    const ok = confirm(
      `DELETE ALL TRAINS: Permanently delete ALL ${count} scheduled train(s) across ALL weeks (including archived history) from Google Sheets?`
    );
    if (!ok) return;

    const btn = $("#deleteAllTrainsBtn");
    if (btn) btn.disabled = true;
    setStatus("#trainStatus", `Deleting all ${count} scheduled train(s)…`);
    try {
      const headers = state.trains[0]
        ? Object.keys(state.trains[0])
        : ["train_date", "departure_time", "train_name", "conductor_name", "vip_name", "notes", "created_date", "updated_date", "id", "alliance_id", "riders", "vip_id", "roster_type", "conductor_id", "is_purchased", "created_by"];
      const res = await apiPost({
        action: "import_sheet",
        secret: state.secret,
        sheet: "TrainRosters",
        headers,
        rows: [],
        mode: "replace",
      });
      if (!res || !res.ok) throw new Error((res && res.error) || "Delete all failed");
      setStatus("#trainStatus", `Deleted all ${count} scheduled train(s) from TrainRosters.`, "ok");
      await renderTrainsAdmin();
    } catch (err) {
      setStatus("#trainStatus", "Delete all error: " + (err.message || err), "err");
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function savePendingTrains(alsoPush = false) {
    const sched = state.pendingSchedule;
    if (!sched || !sched.trains.length) return;
    const rosters = sched.trains.map((x) => x.record);
    $("#trainPreviewSaveBtn").disabled = true;
    $("#trainPreviewSavePushBtn").disabled = true;
    setStatus("#trainStatus", `Saving all ${rosters.length} trains (${sched.templateLabel}) to Google Sheets…`);
    try {
      const res = await apiPost({ action: "sync_trains", secret: state.secret, rosters });
      if (!res || !res.ok) throw new Error((res && res.error) || "Sync failed");
      let msg = `Saved ${rosters.length} ${sched.templateLabel} train${rosters.length === 1 ? "" : "s"} (${res.inserted || 0} new, ${res.updated || 0} updated) for ${sched.rangeStart || sched.weekStart} → ${sched.rangeEnd || sched.weekEnd}!`;
      if (alsoPush) {
        let sentTotal = 0, subTotal = 0;
        for (const t of sched.trains) {
          const r = t.record;
          const subs = liveSubsForTarget("commanders", "", [r.conductor_name, r.vip_name].filter(Boolean));
          if (!subs.length) continue;
          const pr = await sendPushToSubs(subs, {
            title: `🚂 [RYsE] Train ${t.trainNum} (${t.dayLbl} ${r.train_date} · ${r.departure_time} Server)`,
            body: `Conductor: ${r.conductor_name} · VIP: ${r.vip_name} · ${t.protection.full} · MUST make Gold!`,
            url: "./#trains",
            tag: r.id,
          });
          sentTotal += pr.sent || 0;
          subTotal += pr.total || 0;
        }
        msg += ` Push sent to ${sentTotal}/${subTotal} subscribed devices.`;
      }
      state.pendingSchedule = null;
      $("#trainPreviewPanel").classList.add("hidden");
      $("#rerollTrainsBtn").classList.add("hidden");
      setStatus("#trainStatus", msg, "ok");
      renderTrainsAdmin();
    } catch (err) {
      setStatus("#trainStatus", "Save error: " + (err.message || err), "err");
    } finally {
      $("#trainPreviewSaveBtn").disabled = false;
      $("#trainPreviewSavePushBtn").disabled = false;
    }
  }

  // ---------------- TAB 6: GOVERNANCE (VIOLATIONS, EXCUSED, HOF, LOGS) ----------------

  async function renderGovTab() {
    let vioDefs = [];
    try { vioDefs = JSON.parse(state.alliance.violation_definitions || "[]"); } catch {}
    $("#vioType").innerHTML = (vioDefs.length ? vioDefs : [{ id: "v1", name: "Plunder Offense" }, { id: "v2", name: "Missed VS" }, { id: "v3", name: "Non-responsive" }])
      .map((v) => `<option value="${esc(v.name)}">${esc(v.name)}</option>`).join("");

    const [vioRes, logRes] = await Promise.all([
      apiPost({ action: "admin_data", secret: state.secret, sheet: "Violations" }),
      apiPost({ action: "admin_data", secret: state.secret, sheet: "Admin Log", limit: 40 }),
    ]);

    const vios = ((vioRes && vioRes.data) || []).slice().reverse();
    $("#vioList").innerHTML = vios.map((v) => `
      <div class="callout-card" style="margin-bottom:8px;border-left-color:var(--red);">
        <div class="callout-top">
          <strong>${esc(v.member_name)} — ${esc(v.violation_type_name)}</strong>
          <button type="button" class="btn-danger btn-sm" data-del-vio="${esc(v.id)}">Delete</button>
        </div>
        <div class="hint">${esc(dateOnly(v.recorded_date))} · ${esc(v.notes || "")}</div>
      </div>`).join("") || `<p class="muted">No violations logged.</p>`;

    $("#vioList").onclick = async (e) => {
      const b = e.target.closest("[data-del-vio]");
      if (!b) return;
      await apiPost({ action: "entity_delete", secret: state.secret, sheet: "Violations", id: b.dataset.delVio });
      renderGovTab();
    };

    $("#excList").innerHTML = (state.excused || []).slice().reverse().map((ex) => {
      const m = state.members.find((x) => x.id === ex.member_id);
      return `<div class="callout-card announcement" style="margin-bottom:8px;">
        <div class="callout-top">
          <strong>${esc(m ? m.current_name : ex.member_id)} (${esc(ex.record_type || "vs")})</strong>
          <button type="button" class="btn-danger btn-sm" data-del-exc="${esc(ex.id)}">Delete</button>
        </div>
        <div class="hint">${esc(dateOnly(ex.start_date))} → ${esc(dateOnly(ex.end_date))} · ${esc(ex.reason || "")}</div>
      </div>`;
    }).join("") || `<p class="muted">No excused records.</p>`;

    $("#excList").onclick = async (e) => {
      const b = e.target.closest("[data-del-exc]");
      if (!b) return;
      await apiPost({ action: "entity_delete", secret: state.secret, sheet: "ExcusedRecords", id: b.dataset.delExc });
      await loadAdminBaseData();
      renderGovTab();
    };

    $("#adminHofList").innerHTML = (state.hallOfFame || []).slice().reverse().map((h) => `
      <div class="callout-card" style="margin-bottom:8px;">
        <div class="callout-top">
          <strong>🏆 ${esc(h.Commander)} — ${esc(h.Event)} (${esc(h.Week)})</strong>
          <button type="button" class="btn-danger btn-sm" data-del-hof="${esc(h.Id)}">Delete</button>
        </div>
      </div>`).join("") || `<p class="muted">No Hall of Fame entries yet.</p>`;

    $("#adminHofList").onclick = async (e) => {
      const b = e.target.closest("[data-del-hof]");
      if (!b) return;
      await apiPost({ action: "entity_delete", secret: state.secret, sheet: "Hall of Fame", id: b.dataset.delHof });
      await loadAdminBaseData();
      renderGovTab();
    };

    const logs = ((logRes && logRes.data) || []).slice().reverse();
    $("#adminLogTable tbody").innerHTML = logs.map((l) => `<tr>
      <td class="mono muted">${esc(String(l.Time || "").slice(5, 19).replace("T", " "))}</td>
      <td>${esc(l.Event)}</td>
      <td><span class="pill-tag ${l.Result === "ok" ? "pill-pass" : l.Result === "denied" ? "pill-fail" : "pill-info"}">${esc(l.Result)}</span></td>
      <td class="muted">${esc(l.Detail)}</td>
    </tr>`).join("");
  }

  // ---------------- NAVIGATION & WIRING ----------------

  function switchAdminTab(tab) {
    state.atab = tab;
    $$("#adminNav .nav-tab").forEach((b) => b.classList.toggle("active", b.dataset.atab === tab));
    $$(".atab-view").forEach((v) => v.classList.toggle("hidden", v.id !== "aview-" + tab));

    if (tab === "push") reloadPushSubscribers();
    if (tab === "vacations") renderVacationsAdminTab();
    if (tab === "roster") renderRosterAdminTab();
    if (tab === "trains") renderTrainsAdmin();
    if (tab === "gov") renderGovTab();
  }

  function wireEvents() {
    $("#ocrDate").value = todayIso();
    $("#trDate").value = todayIso();
    $("#excStart").value = todayIso();
    $("#excEnd").value = todayIso();
    $("#vacStart").value = todayIso();
    $("#vacEnd").value = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);

    $("#unlockBtn").onclick = () => tryUnlock($("#pwInput").value.trim(), $("#adminWhoInput").value.trim());
    $("#pwInput").addEventListener("keydown", (e) => { if (e.key === "Enter") $("#unlockBtn").click(); });
    $("#lockBtn").onclick = lockSession;

    $("#adminNav").onclick = (e) => {
      const b = e.target.closest(".nav-tab");
      if (b) switchAdminTab(b.dataset.atab);
    };

    // Quick announce & composer
    $("#quickSayBtn").onclick = onQuickAnnounce;
    $("#commanderInput").addEventListener("input", renderCommanderPicker);
    $("#commanderAdd").onclick = () => {
      const v = $("#commanderInput").value.trim();
      if (v && !state.selectedCommanders.includes(v)) {
        state.selectedCommanders.push(v);
        $("#commanderInput").value = "";
        renderCommanderPicker();
      }
    };
    $("#commanderChips").onclick = (e) => {
      const b = e.target.closest("[data-rm-cmd]");
      if (!b) return;
      state.selectedCommanders = state.selectedCommanders.filter((x) => x !== b.dataset.rmCmd);
      renderCommanderPicker();
    };
    $("#rosterGrid").onclick = (e) => {
      const b = e.target.closest("[data-toggle-cmd]");
      if (!b) return;
      const n = b.dataset.toggleCmd;
      if (state.selectedCommanders.includes(n)) state.selectedCommanders = state.selectedCommanders.filter((x) => x !== n);
      else state.selectedCommanders.push(n);
      renderCommanderPicker();
    };
    $("#notifyCheck").onchange = updateNotifyCount;
    $("#pushTargetType").onchange = updateNotifyCount;
    $("#pushTargetRank").onchange = updateNotifyCount;
    $("#postBtn").onclick = postComposerCallout;
    $("#clearBtn").onclick = () => { $("#messageInput").value = ""; state.selectedCommanders = []; renderCommanderPicker(); };
    $("#retryNotifyBtn").onclick = async () => {
      if (!state.lastPendingPush) return;
      const { subs, payload, calloutId } = state.lastPendingPush;
      const r = await sendPushToSubs(subs, payload, calloutId, true);
      setStatus("#postStatus", `Retry push delivered to ${r.sent}/${r.total} devices.`, "ok");
      $("#retryNotifyBtn").classList.add("hidden");
    };
    $("#reloadCalloutsBtn").onclick = refreshCalloutsOnly;

    // Push subscribers & Portal auth management
    $("#pushSubSearch").addEventListener("input", renderPushSubscribers);
    $("#reloadSubsBtn").onclick = reloadPushSubscribers;
    $("#reloadPortalAuthBtn").onclick = reloadPushSubscribers;
    $("#saveJoinCodeBtn").onclick = async () => {
      const jc = $("#joinCodeEditInput").value.trim();
      if (jc.length < 4) { setStatus("#joinCodeStatus", "Join code must be at least 4 characters.", "err"); return; }
      const r = await apiPost({ action: "admin_set_join_code", secret: state.secret, joinCode: jc });
      setStatus("#joinCodeStatus", r.ok ? `Alliance Join Code updated to: ${r.joinCode}` : r.error, r.ok ? "ok" : "err");
    };
    $("#genInviteBtn").onclick = async () => {
      const name = $("#inviteMemberInput").value.trim();
      if (!name) return;
      const m = state.members.find((x) => normalizeKey(x.current_name) === normalizeKey(name));
      await createAndCopyInvite(m ? m.id : "", m ? m.current_name : name);
    };
    $("#pruneFormerBtn").onclick = async () => {
      if (!confirm("Remove all push subscriptions belonging to former/inactive or unlinked members?")) return;
      const res = await apiPost({ action: "push_prune_former", secret: state.secret, mode: "delete" });
      setStatus("#pushSubStatus", res.ok ? `Pruned ${res.pruned} subscriptions (${(res.usernames || []).join(", ") || "none"}).` : res.error, res.ok ? "ok" : "err");
      await reloadPushSubscribers();
    };

    // Vacations tab handlers
    $$("[data-vac-days]").forEach((btn) => {
      btn.onclick = () => {
        const start = $("#vacStart").value || todayIso();
        const d = new Date(start + "T12:00:00Z");
        d.setUTCDate(d.getUTCDate() + Number(btn.dataset.vacDays));
        $("#vacEnd").value = d.toISOString().slice(0, 10);
      };
    });
    $("#vacAddBtn").onclick = async () => {
      const name = $("#vacMember").value.trim();
      if (!name) { setStatus("#vacStatus", "Select a commander first.", "err"); return; }
      const m = state.members.find((x) => normalizeKey(x.current_name) === normalizeKey(name));
      const start = $("#vacStart").value || todayIso();
      const end = $("#vacEnd").value || start;
      $("#vacAddBtn").disabled = true;
      setStatus("#vacStatus", "Saving vacation exemption…");
      try {
        const r = await apiPost({
          action: "entity_upsert",
          secret: state.secret,
          sheet: "ExcusedRecords",
          record: {
            member_id: m ? m.id : name,
            record_type: $("#vacType").value || "all",
            start_date: start,
            end_date: end,
            reason: $("#vacReason").value.trim() || "Vacation",
            created_by: state.who || "admin",
          },
        });
        if (!r || !r.ok) throw new Error((r && r.error) || "Failed to save");
        $("#vacMember").value = "";
        $("#vacReason").value = "";
        setStatus("#vacStatus", `Saved vacation exemption for ${m ? m.current_name : name} (${start} → ${end})!`, "ok");
        await loadAdminBaseData();
        renderVacationsAdminTab();
      } catch (err) {
        setStatus("#vacStatus", "Error: " + (err.message || err), "err");
      } finally {
        $("#vacAddBtn").disabled = false;
      }
    };
    $("#reloadVacBtn").onclick = async () => { await loadAdminBaseData(); renderVacationsAdminTab(); };

    // Screenshot AI OCR & Smart Paste
    const dz = $("#ocrDropzone");
    const fi = $("#ocrFileInput");
    dz.onclick = (e) => {
      if (e.target.closest("[data-rm-file]")) return;
      fi.click();
    };
    dz.ondragover = (e) => { e.preventDefault(); dz.style.borderColor = "var(--gold-bright)"; };
    dz.ondragleave = () => { dz.style.borderColor = "var(--border-gold)"; };
    dz.ondrop = (e) => {
      e.preventDefault();
      dz.style.borderColor = "var(--border-gold)";
      const files = [...(e.dataTransfer.files || [])].filter((f) => f.type.startsWith("image/"));
      if (files.length) { state.ocrFiles.push(...files); renderOcrFileChips(); }
    };
    fi.onchange = () => {
      const files = [...(fi.files || [])].filter((f) => f.type.startsWith("image/"));
      if (files.length) { state.ocrFiles.push(...files); renderOcrFileChips(); }
      fi.value = "";
    };
    $("#ocrFileList").onclick = (e) => {
      const b = e.target.closest("[data-rm-file]");
      if (!b) return;
      e.stopPropagation();
      state.ocrFiles.splice(Number(b.dataset.rmFile), 1);
      renderOcrFileChips();
    };
    $("#ocrExtractImagesBtn").onclick = extractOcrFromScreenshots;
    $("#ocrClearFilesBtn").onclick = () => { state.ocrFiles = []; renderOcrFileChips(); };
    $("#ocrParseBtn").onclick = parseOcrText;
    $("#ocrClearBtn").onclick = () => { $("#ocrInput").value = ""; $("#ocrPreviewPanel").classList.add("hidden"); setStatus("#ocrStatus", ""); };
    $("#ocrSaveBtn").onclick = saveOcrRows;
    if ($("#ocrReplaceDateChk")) $("#ocrReplaceDateChk").onchange = syncOcrReplaceBtnState;
    if ($("#ocrClearDateBtn")) $("#ocrClearDateBtn").onclick = clearOcrDateData;

    // Roster & Mass Edit
    $("#adminRosterSearch").addEventListener("input", renderMassEditTable);
    $("#addMemberBtn").onclick = async () => {
      const name = $("#newMemName").value.trim();
      if (!name) return;
      const r = await apiPost({
        action: "entity_upsert", secret: state.secret, sheet: "Members",
        record: {
          current_name: name,
          rank: $("#newMemRank").value,
          power_level: $("#newMemPower").value.trim(),
          status: $("#newMemStatus").value,
          location: $("#newMemLocation").value.trim(),
          timezone: $("#newMemTimezone").value.trim(),
          notes: $("#newMemNotes").value.trim(),
          join_date: todayIso(),
        },
      });
      setStatus("#rosterStatus", r.ok ? `Added ${name}!` : r.error, r.ok ? "ok" : "err");
      $("#newMemName").value = "";
      $("#newMemLocation").value = "";
      $("#newMemTimezone").value = "";
      $("#newMemNotes").value = "";
      await loadAdminBaseData();
      renderMassEditTable();
    };
    $("#saveMassEditBtn").onclick = async () => {
      if (!state.dirtyMembers.size) { setStatus("#rosterStatus", "No unsaved edits."); return; }
      const recs = [...state.dirtyMembers.values()];
      setStatus("#rosterStatus", `Saving ${recs.length} members…`);
      const r = await apiPost({ action: "entity_bulk_upsert", secret: state.secret, sheet: "Members", records: recs });
      if (r.ok) {
        state.dirtyMembers.clear();
        setStatus("#rosterStatus", `Updated ${r.updated} members!`, "ok");
        await loadAdminBaseData();
        renderMassEditTable();
      } else {
        setStatus("#rosterStatus", r.error, "err");
      }
    };
    $("#exportCsvBtn").onclick = () => {
      const cols = ["current_name", "rank", "position", "status", "location", "timezone", "notes", "power_level", "current_total_hero_power", "current_kills", "join_date"];
      const csv = [cols.join(","), ...state.members.map((m) => cols.map((c) => `"${String(m[c] || "").replace(/"/g, '""')}"`).join(","))].join("\n");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
      a.download = `RYsE_Members_${todayIso()}.csv`;
      a.click();
    };
    $("#wlAddBtn").onclick = async () => {
      const name = $("#wlName").value.trim();
      if (!name) return;
      await apiPost({ action: "entity_upsert", secret: state.secret, sheet: "WaitingListMembers", record: { name, total_power: $("#wlPower").value.trim(), notes: $("#wlNotes").value.trim(), server: "2254", status: "waiting" } });
      $("#wlName").value = ""; $("#wlPower").value = ""; $("#wlNotes").value = "";
      renderRosterAdminTab();
    };

    // Trains
    $("#trainTemplateTabs").addEventListener("click", (e) => {
      const b = e.target.closest(".seg-btn");
      if (!b) return;
      state.trainTemplate = b.dataset.tpl;
      try { localStorage.setItem("ryse_train_template", state.trainTemplate); } catch {}
      syncTemplateUi();
    });
    ["#offWarlord", "#offRecruiter", "#offMuse", "#offButler"].forEach((sel) => {
      const el = $(sel);
      if (el) el.onchange = () => saveRestOfficers(currentRestOfficers());
    });
    $("#toggleOldTrainsBtn").onclick = () => {
      state.showArchivedTrains = !state.showArchivedTrains;
      renderAdminTrainCards();
    };
    $("#trainStarEventSelect").onchange = async () => {
      const eng = await getTrainEngine();
      const evDt = $("#trainStarEventSelect").value;
      if (!evDt) return;
      const sun = eng.sundayOfIso(evDt);
      if (sun) {
        $("#trainDateFrom").value = sun;
        $("#trainDateTo").value = eng.addDaysIso(sun, 6);
      }
    };
    $$("[data-tr-preset]").forEach((btn) => {
      btn.onclick = async () => {
        const eng = await getTrainEngine();
        const base = $("#trainDateFrom").value || $("#trainStarEventSelect").value || todayIso();
        const sun = eng.sundayOfIso(base) || eng.sundayOfIso(todayIso());
        const kind = btn.dataset.trPreset;
        if (kind === "sun") {
          $("#trainDateFrom").value = sun;
          $("#trainDateTo").value = sun;
        } else if (kind === "monsat") {
          $("#trainDateFrom").value = eng.addDaysIso(sun, 1);
          $("#trainDateTo").value = eng.addDaysIso(sun, 6);
        } else {
          $("#trainDateFrom").value = sun;
          $("#trainDateTo").value = eng.addDaysIso(sun, 6);
        }
      };
    });
    $("#deleteTrainRangeBtn").onclick = () => deleteTrainsInRange($("#trainDateFrom").value, $("#trainDateTo").value);
    if ($("#deleteLatestWeekTrainsBtn")) {
      $("#deleteLatestWeekTrainsBtn").onclick = (e) => deleteTrainsInRange(e.currentTarget.dataset.sun, e.currentTarget.dataset.sat);
    }
    if ($("#deleteAllTrainsBtn")) {
      $("#deleteAllTrainsBtn").onclick = deleteAllTrains;
    }

    async function saveSingleTrain(alsoPush) {
      const eng = await getTrainEngine();
      const dt = $("#trDate").value || todayIso();
      const dep = $("#trTime").value || "12:00";
      const tNum = dep.startsWith("18") ? 2 : 1;
      const condName = $("#trConductor").value.trim();
      const vipName = $("#trVip").value.trim();
      const cm = lookupMemberForTrain("", condName);
      const vm = lookupMemberForTrain("", vipName);
      const prot = eng.computeProtectionHint(cm, vm);
      const diff = eng.tzCircularDiff(eng.parseUtcOffsetHours(cm && cm.timezone), eng.parseUtcOffsetHours(vm && vm.timezone));
      const tzNote = diff === null ? "TZ N/A" : diff === 0 ? "Same TZ" : `ΔTZ ±${diff}h`;
      const rec = {
        id: `tr_${dt}_t${tNum}`,
        train_date: dt,
        departure_time: dep,
        train_name: $("#trName").value.trim() || `${eng.fmtMmDdYy(dt)} T${tNum} ${condName || "TBD"}`,
        conductor_id: cm ? cm.id : "",
        conductor_name: cm ? cm.current_name : condName,
        vip_id: vm ? vm.id : "",
        vip_name: vm ? vm.current_name : vipName,
        roster_type: "scheduled",
        notes: `Manual | ${prot.short} | ${tzNote}`,
      };
      const res = await apiPost({ action: "entity_upsert", secret: state.secret, sheet: "TrainRosters", record: rec });
      let msg = res.ok ? "Train saved!" : res.error;
      if (res.ok && alsoPush) {
        const names = [rec.conductor_name, rec.vip_name].filter(Boolean);
        const subs = liveSubsForTarget("commanders", "", names);
        const pr = await sendPushToSubs(subs, {
          title: `🚂 [RYsE] Train ${tNum} (${rec.train_date} · ${rec.departure_time} Server)`,
          body: `Conductor: ${rec.conductor_name || "TBD"} · VIP: ${rec.vip_name || "TBD"} · ${prot.full} · MUST make Gold!`,
          url: "./#trains",
          tag: rec.id,
        });
        msg += ` Push sent to ${pr.sent}/${pr.total} devices.`;
      }
      setStatus("#trainStatus", msg, res.ok ? "ok" : "err");
      renderTrainsAdmin();
    }
    $("#saveTrainBtn").onclick = () => saveSingleTrain(false);
    $("#notifyTrainBtn").onclick = () => saveSingleTrain(true);
    $("#autoGenTrainsBtn").onclick = () => autoGenerateNextWeekTrains(true);
    $("#rerollTrainsBtn").onclick = () => autoGenerateNextWeekTrains(false);
    $("#trainPreviewSaveBtn").onclick = () => savePendingTrains(false);
    $("#trainPreviewSavePushBtn").onclick = () => savePendingTrains(true);
    $("#trainPreviewDiscardBtn").onclick = () => {
      state.pendingSchedule = null;
      $("#trainPreviewPanel").classList.add("hidden");
      $("#rerollTrainsBtn").classList.add("hidden");
      setStatus("#trainStatus", "Preview discarded.");
    };
    $("#copyTrainTextBtn").onclick = async () => {
      const eng = await getTrainEngine();
      let source = [];
      let header = "🚂 [RYsE] Weekly Train Schedule (MUST Make Gold · T1 12:00 / T2 18:00 Server)";
      if (state.pendingSchedule && state.pendingSchedule.trains.length) {
        header = `🚂 [RYsE] ${state.pendingSchedule.templateLabel} (${state.pendingSchedule.rangeStart || state.pendingSchedule.weekStart} → ${state.pendingSchedule.rangeEnd || state.pendingSchedule.weekEnd}) · MUST Make Gold`;
        source = state.pendingSchedule.trains.map((x) => x.record);
      } else if (state.trains.length) {
        const sorted = state.trains.slice().sort((a, b) => dateOnly(b.train_date).localeCompare(dateOnly(a.train_date)));
        const sun = eng.sundayOfIso(dateOnly(sorted[0].train_date));
        const sat = eng.addDaysIso(sun, 6);
        header = `🚂 [RYsE] Weekly Train Schedule (${sun} → ${sat}) · MUST Make Gold`;
        source = sorted
          .filter((t) => { const dt = dateOnly(t.train_date); return dt >= sun && dt <= sat; })
          .sort((a, b) => dateOnly(a.train_date).localeCompare(dateOnly(b.train_date)) || String(a.departure_time || "").localeCompare(String(b.departure_time || "")));
      }
      const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      const lines = [header];
      for (const t of source) {
        const dt = dateOnly(t.train_date);
        const dayLbl = dt ? dayNames[new Date(dt + "T00:00:00Z").getUTCDay()] : "";
        const cm = lookupMemberForTrain(t.conductor_id, t.conductor_name);
        const vm = lookupMemberForTrain(t.vip_id, t.vip_name);
        const dep = t.departure_time || "12:00";
        const cLoc = eng.formatLocalDepartureTime(dep, eng.parseUtcOffsetHours(cm && cm.timezone));
        const vLoc = eng.formatLocalDepartureTime(dep, eng.parseUtcOffsetHours(vm && vm.timezone));
        const cInfo = cm && cm.timezone ? ` [${cm.timezone}${cLoc ? " · " + cLoc : ""}]` : "";
        const vInfo = vm && vm.timezone ? ` [${vm.timezone}${vLoc ? " · " + vLoc : ""}]` : "";
        lines.push(`• ${dayLbl} ${dt} (${dep} Server) — C: ${t.conductor_name || "TBD"}${cInfo} | VIP: ${t.vip_name || "TBD"}${vInfo}${t.notes ? ` · ${t.notes}` : ""}`);
      }
      lines.push("Agree on a time you can both be online. By 12:00 server time, message an R4/R5 with your chosen SERVER TIME. MUST make the train Gold!");
      navigator.clipboard?.writeText(lines.join("\n"));
      setStatus("#trainStatus", `Copied ${source.length} trains (with TZs, local times & rules) to clipboard!`, "ok");
    };

    // Governance
    $("#vioAddBtn").onclick = async () => {
      const name = $("#vioMember").value.trim();
      if (!name) return;
      const m = state.members.find((x) => normalizeKey(x.current_name) === normalizeKey(name));
      await apiPost({
        action: "entity_upsert", secret: state.secret, sheet: "Violations",
        record: { member_name: m ? m.current_name : name, member_id: m ? m.id : "", violation_type_name: $("#vioType").value, notes: $("#vioNotes").value.trim(), recorded_date: new Date().toISOString() },
      });
      $("#vioMember").value = ""; $("#vioNotes").value = "";
      renderGovTab();
    };
    $("#excAddBtn").onclick = async () => {
      const name = $("#excMember").value.trim();
      if (!name) return;
      const m = state.members.find((x) => normalizeKey(x.current_name) === normalizeKey(name));
      await apiPost({
        action: "entity_upsert", secret: state.secret, sheet: "ExcusedRecords",
        record: { member_id: m ? m.id : name, record_type: $("#excType").value, start_date: $("#excStart").value, end_date: $("#excEnd").value, reason: $("#excReason").value.trim() },
      });
      $("#excMember").value = ""; $("#excReason").value = "";
      await loadAdminBaseData();
      renderGovTab();
    };
    $("#hofAddBtn").onclick = async () => {
      const cmd = $("#hofCommander").value.trim();
      if (!cmd) return;
      await apiPost({
        action: "entity_upsert", secret: state.secret, sheet: "Hall of Fame",
        record: { Commander: cmd, Event: $("#hofEvent").value.trim() || "MVP", Week: $("#hofWeek").value.trim() || todayIso() },
      });
      $("#hofCommander").value = "";
      await loadAdminBaseData();
      renderGovTab();
    };
    $("#reloadLogBtn").onclick = renderGovTab;
  }

  async function boot() {
    wireEvents();
    if (state.who) $("#adminWhoInput").value = state.who;
    if (state.secret && getApiUrl()) {
      await tryUnlock(state.secret, state.who);
    }
  }

  boot();
})();
