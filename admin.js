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
    starModule: null,
    pendingTrains: [],
    hiveMaps: [],
    activeHiveMap: null,
    activeHiveTiles: [],
  };

  let pushCrypto = null;
  async function getPushCrypto() {
    if (!pushCrypto) pushCrypto = await import("./push/crypto.js");
    return pushCrypto;
  }

  // ---------------- HELPERS ----------------

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function avatarHtml(name, size = "") {
    const clean = String(name || "?").trim();
    const chars = [...clean.replace(/^\[[^\]]+\]\s*/, "")];
    const initials = (chars.slice(0, 2).join("") || "?").toUpperCase();
    let hash = 0;
    for (let i = 0; i < clean.length; i++) hash = ((hash << 5) - hash + clean.charCodeAt(i)) | 0;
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
    const style = encodeURIComponent(CFG.avatarStyle || "adventurer");
    const seed = encodeURIComponent(clean.toLowerCase());
    const url = `https://api.dicebear.com/9.x/${style}/svg?seed=${seed}&backgroundColor=${bgHex}&scale=95`;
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
    const built = [];
    for (const sub of subs) {
      try {
        const msg = await crypto.buildPushRequest(
          { endpoint: sub.endpoint, keys: sub.keys },
          payload,
          { publicKey: keyRes.publicKey, privateKey: keyRes.privateKey, subject: keyRes.subject }
        );
        built.push({ endpoint: msg.endpoint, headers: msg.headers, bodyB64: msg.bodyB64 });
      } catch (e) {
        console.warn("Skip bad sub", sub.username, e);
      }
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
      const dedup = new Map();
      for (const p of extracted) {
        const name = String(p.name || "").trim();
        if (!name) continue;
        const m = fuzzyMatchMember(name);
        const key = m ? ("id:" + m.id) : ("raw:" + normalizeKey(name));
        const val = String(p.value || "").trim();
        const prev = dedup.get(key);
        if (!prev || parseCompact(val) >= parseCompact(prev.value)) {
          dedup.set(key, {
            raw: `${name} ${p.rank || ""} ${val}`.trim(),
            extractedName: name,
            memberId: m ? m.id : "",
            memberName: m ? m.current_name : name,
            matched: !!m,
            rank: (p.rank || (m ? m.rank : "R3")).toUpperCase(),
            value: val,
            include: true,
          });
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
      return {
        raw: p.raw,
        extractedName: p.name,
        memberId: m ? m.id : "",
        memberName: m ? m.current_name : p.name,
        matched: !!m,
        rank: p.rank || (m ? m.rank : "R3"),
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

  function renderOcrPreview(cat) {
    $("#ocrPreviewPanel").classList.remove("hidden");
    $("#ocrPreviewTitle").textContent = `Preview ${state.ocrRows.length} ${cat.toUpperCase()} Rows`;
    const memberOpts = `<option value="">+ Keep as new / raw name</option>` +
      state.members.slice().sort((a, b) => a.current_name.localeCompare(b.current_name))
        .map((m) => `<option value="${esc(m.id)}">${esc(m.current_name)} (${esc(m.rank)})</option>`).join("");

    $("#ocrPreviewTable tbody").innerHTML = state.ocrRows.map((r, i) => `
      <tr data-ocr-idx="${i}">
        <td class="muted mono" style="max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(r.raw)}">${esc(r.extractedName)}</td>
        <td>
          <select class="ocr-mem-sel" style="width:190px;">${memberOpts}</select>
          ${r.matched ? `<span class="pill-tag pill-pass">Matched</span>` : `<span class="pill-tag pill-excused">New</span>`}
        </td>
        <td><input type="text" class="ocr-rank-in" value="${esc(r.rank)}" style="width:54px;"></td>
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
      $(".ocr-val-in", tr).oninput = (e) => { state.ocrRows[idx].value = e.target.value.trim(); };
      $(".ocr-inc-in", tr).onchange = (e) => { state.ocrRows[idx].include = e.target.checked; };
    });
  }

  async function saveOcrRows() {
    const rows = state.ocrRows.filter((r) => r.include);
    if (!rows.length) return;
    const cat = $("#ocrCategory").value;
    const date = $("#ocrDate").value || todayIso();

    $("#ocrSaveBtn").disabled = true;
    setStatus("#ocrStatus", `Saving ${rows.length} rows to Google Sheets…`);

    try {
      let res;
      if (cat === "members") {
        res = await apiPost({
          action: "sync_members", secret: state.secret, date,
          members: rows.map((r) => ({ id: r.memberId, name: r.memberName, rank: r.rank || "R3", power_level: r.value, status: "active" })),
        });
      } else if (cat === "kills") {
        res = await apiPost({
          action: "sync_kills", secret: state.secret, date, author: state.who,
          entries: rows.map((r) => ({ member_id: r.memberId, member_name: r.memberName, score: parseCompact(r.value) })),
        });
      } else if (cat === "thp") {
        res = await apiPost({
          action: "sync_thp", secret: state.secret, date,
          entries: rows.map((r) => ({ member_id: r.memberId, member_name: r.memberName, total_hero_power: parseCompact(r.value) })),
        });
      } else if (cat === "vs") {
        res = await apiPost({
          action: "sync_vs", secret: state.secret, date, author: state.who,
          entries: rows.map((r) => ({ member_id: r.memberId, member_name: r.memberName, score: parseCompact(r.value) })),
        });
      } else if (cat === "donations") {
        res = await apiPost({
          action: "sync_donations", secret: state.secret, date, author: state.who,
          entries: rows.map((r) => ({ member_id: r.memberId, member_name: r.memberName, amount: parseCompact(r.value) })),
        });
      } else if (cat === "exercise") {
        res = await apiPost({
          action: "sync_exercise", secret: state.secret, date, author: state.who,
          entries: rows.map((r, i) => ({ member_id: r.memberId, member_name: r.memberName, rank: i + 1, score: parseCompact(r.value) })),
        });
      } else if (cat === "zombie_siege") {
        res = await apiPost({
          action: "sync_zombie_siege", secret: state.secret, date, author: state.who,
          entries: rows.map((r, i) => ({ member_id: r.memberId, member_name: r.memberName, ranking: i + 1, waves_survived: Number(r.value) || 0, is_perfect: Number(r.value) >= 20 })),
        });
      } else if (cat === "alliance_star") {
        res = await apiPost({
          action: "sync_alliance_star",
          secret: state.secret,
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
      setStatus("#ocrStatus", `Saved ${rows.length} ${cat} records for ${date} to Google Sheets!`, "ok");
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
    $("#unmatchedList").innerHTML = pendingUnm.map((u) => `
      <div class="callout-card" style="margin-bottom:8px;">
        <div class="callout-top">
          <strong>${esc(u.name)}</strong>
          <span class="pill-tag pill-excused">${esc(u.source || "ocr")}</span>
        </div>
        <div class="picker-row">
          <button type="button" class="btn-primary btn-sm" data-resolve-unm="${esc(u.id)}">Mark Resolved</button>
          <button type="button" class="btn-danger btn-sm" data-del-unm="${esc(u.id)}">Delete</button>
        </div>
      </div>`).join("") || `<p class="muted">No unresolved unmatched names.</p>`;

    $("#unmatchedList").onclick = async (e) => {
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

  function renderMassEditTable() {
    const q = normalizeKey($("#adminRosterSearch").value);
    const list = state.members
      .filter((m) => !q || normalizeKey([m.current_name, m.location, m.timezone, m.notes].filter(Boolean).join(" ")).includes(q))
      .sort((a, b) => {
        const sa = String(a.status).toLowerCase() === "active" ? 0 : 1;
        const sb = String(b.status).toLowerCase() === "active" ? 0 : 1;
        return sa - sb || a.current_name.localeCompare(b.current_name);
      });

    const tbody = $("#massEditTable tbody");
    tbody.innerHTML = list.map((m) => `
      <tr data-mid="${esc(m.id)}">
        <td><span class="cmd-cell">${avatarHtml(m.current_name, "sm")}<strong>${esc(m.current_name)}</strong></span></td>
        <td>
          <select data-field="rank">
            ${["R5", "R4", "R3", "R2", "R1"].map((r) => `<option ${m.rank === r ? "selected" : ""}>${r}</option>`).join("")}
          </select>
        </td>
        <td>
          <select data-field="status">
            ${["active", "inactive", "visitor", "former"].map((s) => `<option ${String(m.status).toLowerCase() === s ? "selected" : ""}>${s}</option>`).join("")}
          </select>
        </td>
        <td><input type="text" data-field="location" value="${esc(m.location || "")}" placeholder="Location" style="width:115px;"></td>
        <td><input type="text" data-field="timezone" list="tzSuggestions" value="${esc(m.timezone || "")}" placeholder="Timezone" style="width:130px;"></td>
        <td><input type="text" data-field="notes" value="${esc(m.notes || "")}" placeholder="Notes…" style="width:165px;"></td>
        <td><input type="text" data-field="power_level" value="${esc(m.power_level || "")}" style="width:88px;"></td>
        <td><input type="text" data-field="current_total_hero_power" value="${esc(m.current_total_hero_power || "")}" style="width:88px;"></td>
        <td><input type="text" data-field="current_kills" value="${esc(m.current_kills || "")}" style="width:88px;"></td>
      </tr>`).join("");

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
  }

  // ---------------- TAB 5: TRAINS & HIVE MAP ----------------

  const STAR_PRIORITY = [
    "mvp", "alliance_champion", "star_of_desert_storm", "alliance_exercise_mvp",
    "shining_star", "good_helper", "soldier_crusher", "guardian_defender",
    "divine_healer", "grind_king", "doom_elite_slayer", "best_manager",
    "alliance_sponsor", "excavator_radar",
  ];

  function parseUtcOffsetHours(tz) {
    if (!tz) return null;
    const s = String(tz).trim();
    const m = s.match(/(?:UTC|GMT)\s*([+-])\s*(\d{1,2})(?::(\d{2}))?/i);
    if (m) {
      return (m[1] === "-" ? -1 : 1) * (Number(m[2]) + Number(m[3] || 0) / 60);
    }
    try {
      const parts = new Intl.DateTimeFormat("en-US", { timeZone: s, timeZoneName: "shortOffset" }).formatToParts(new Date());
      const tzPart = (parts.find((p) => p.type === "timeZoneName") || {}).value || "";
      const m2 = tzPart.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/i);
      if (m2) return (m2[1] === "-" ? -1 : 1) * (Number(m2[2]) + Number(m2[3] || 0) / 60);
      if (tzPart === "GMT" || tzPart === "UTC") return 0;
    } catch {}
    return null;
  }

  function tzCircularDiff(offA, offB) {
    if (offA === null || offB === null) return null;
    const d = Math.abs(offA - offB);
    return Math.round(Math.min(d, 24 - d) * 10) / 10;
  }

  function tzCost(offA, offB) {
    const d = tzCircularDiff(offA, offB);
    return d === null ? 6 : d;
  }

  function fmtTzGapBadge(offA, offB) {
    const d = tzCircularDiff(offA, offB);
    if (d === null) return `<span class="pill-tag pill-info">TZ N/A</span>`;
    if (d === 0) return `<span class="pill-tag pill-pass">🕒 Same TZ</span>`;
    const cls = d <= 2 ? "pill-pass" : d <= 4 ? "pill-excused" : "pill-fail";
    return `<span class="pill-tag ${cls}">🕒 ±${d}h</span>`;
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

  function isOnVacationDuring(memberId, startIso, endIso) {
    if (!memberId) return false;
    return (state.excused || []).some((v) => {
      if (String(v.member_id) !== String(memberId)) return false;
      const s = dateOnly(v.start_date || v.period_date);
      const e = dateOnly(v.end_date || v.period_date || v.start_date);
      return s && e && s <= endIso && e >= startIso;
    });
  }

  // Exact minimum-total-timezone-gap perfect matching on an even list (2*N <= 14)
  function optimalNearestTzPairs(people) {
    const n = people.length;
    if (n < 2) return [];
    const dist = Array.from({ length: n }, (_, i) =>
      Array.from({ length: n }, (_, j) => tzCost(people[i].offset, people[j].offset))
    );
    const order = Array.from({ length: n }, (_, i) =>
      Array.from({ length: n }, (_, j) => j).filter((j) => j !== i).sort((a, b) => dist[i][a] - dist[i][b])
    );
    let bestCost = Infinity;
    let best = null;
    const used = new Array(n).fill(false);
    const cur = [];
    function dfs(cost) {
      if (cost >= bestCost) return;
      let first = -1;
      for (let i = 0; i < n; i++) { if (!used[i]) { first = i; break; } }
      if (first === -1) { bestCost = cost; best = cur.slice(); return; }
      used[first] = true;
      for (const j of order[first]) {
        if (used[j]) continue;
        // Prefer pairing Alliance Star winners with each other or a Star+Bench rather than Bench+Bench
        const c2 = cost + dist[first][j] + (!people[first].isStar && !people[j].isStar ? 4 : 0);
        if (c2 >= bestCost) continue;
        used[j] = true;
        cur.push([first, j]);
        dfs(c2);
        cur.pop();
        used[j] = false;
      }
      used[first] = false;
    }
    dfs(0);
    return (best || []).map(([i, j]) => {
      const a = people[i], b = people[j];
      const [c, v] = a.priority <= b.priority ? [a, b] : [b, a];
      return { c, v, diff: tzCircularDiff(c.offset, v.offset) };
    }).sort((x, y) => x.c.priority - y.c.priority);
  }

  function nextSundayIso() {
    const now = new Date();
    const daysUntilSun = (7 - now.getUTCDay()) % 7 || 7;
    return new Date(now.getTime() + daysUntilSun * 86400000).toISOString().slice(0, 10);
  }

  async function renderTrainsAndHiveAdmin() {
    const [trMod, hvMod, starMod] = await Promise.all([
      apiGet({ action: "module", name: "trains" }),
      apiGet({ action: "module", name: "hive" }),
      apiGet({ action: "module", name: "alliance_star" }).catch(() => null),
    ]);
    state.trains = (trMod.rosters || []).slice().sort((a, b) => String(b.train_date).localeCompare(String(a.train_date)));
    state.hiveMaps = hvMod.maps || [];
    if (starMod && starMod.ok) state.starModule = starMod;

    // Populate Alliance Star week selector & default start date
    const sSel = $("#trainStarEventSelect");
    const dates = (state.starModule && state.starModule.dates) || [];
    const allAwards = (state.starModule && state.starModule.awards) || [];
    const prevVal = sSel.value;
    sSel.innerHTML = dates.length
      ? dates.map((dt) => {
          const sample = allAwards.find((a) => a.event_date === dt) || {};
          const evLbl = sample.event_number ? `⭐ Event #${sample.event_number} · ` : "⭐ ";
          return `<option value="${esc(dt)}">${esc(evLbl + dt)}</option>`;
        }).join("")
      : `<option value="">No Alliance Star weeks synced</option>`;
    if (prevVal && dates.includes(prevVal)) sSel.value = prevVal;
    if (!$("#trainWeekStart").value) $("#trainWeekStart").value = nextSundayIso();

    $("#adminTrainGrid").innerHTML = state.trains.map((t) => {
      const cm = lookupMemberForTrain(t.conductor_id, t.conductor_name);
      const vm = lookupMemberForTrain(t.vip_id, t.vip_name);
      const cOff = parseUtcOffsetHours(cm && cm.timezone);
      const vOff = parseUtcOffsetHours(vm && vm.timezone);
      const gapHtml = (t.conductor_name && t.vip_name) ? fmtTzGapBadge(cOff, vOff) : "";
      return `
      <div class="train-card">
        <div class="train-card-head">
          <span class="train-date">🚂 ${esc(dateOnly(t.train_date))}</span>
          <div class="picker-row" style="gap:6px;">
            ${gapHtml}
            <button type="button" class="btn-danger btn-sm" data-del-train="${esc(t.id)}">Delete</button>
          </div>
        </div>
        <div style="margin-bottom:6px;"><strong>${esc(t.train_name || "Alliance Train")}</strong> · ${esc(t.departure_time || "20:00")}</div>
        <div class="train-slot">
          <span class="muted">Conductor</span>
          <span class="cmd-cell">${t.conductor_name ? avatarHtml(t.conductor_name, "sm") : ""}<strong>${esc(t.conductor_name || "—")}</strong>${cm && cm.timezone ? ` <span class="pill-tag pill-info">${esc(cm.timezone)}</span>` : ""}</span>
        </div>
        <div class="train-slot">
          <span class="muted">VIP</span>
          <span class="cmd-cell">${t.vip_name ? avatarHtml(t.vip_name, "sm") : ""}<strong style="color:var(--gold-bright)">${esc(t.vip_name || "—")}</strong>${vm && vm.timezone ? ` <span class="pill-tag pill-info">${esc(vm.timezone)}</span>` : ""}</span>
        </div>
        ${t.notes ? `<p class="hint" style="margin-top:6px;margin-bottom:0;">${esc(t.notes)}</p>` : ""}
      </div>`;
    }).join("") || `<p class="muted">No trains yet.</p>`;

    $("#adminTrainGrid").onclick = async (e) => {
      const b = e.target.closest("[data-del-train]");
      if (!b) return;
      await apiPost({ action: "entity_delete", secret: state.secret, sheet: "TrainRosters", id: b.dataset.delTrain });
      renderTrainsAndHiveAdmin();
    };

    const hSel = $("#adminHiveSelect");
    hSel.innerHTML = state.hiveMaps.map((m) => `<option value="${esc(m.id)}">${esc(m.name || "Hive Map")}</option>`).join("");
    if (state.hiveMaps.length) loadAdminHiveEditor(state.hiveMaps[0]);
  }

  function loadAdminHiveEditor(mapObj) {
    state.activeHiveMap = mapObj;
    try { state.activeHiveTiles = JSON.parse(mapObj.tiles || "[]"); } catch { state.activeHiveTiles = []; }
    const cols = Number(mapObj.width) || (state.activeHiveTiles[0] && state.activeHiveTiles[0].length) || 30;
    const wrap = $("#adminHiveWrap");
    const cells = [];
    for (let r = 0; r < state.activeHiveTiles.length; r++) {
      for (let c = 0; c < cols; c++) {
        const t = (state.activeHiveTiles[r] && state.activeHiveTiles[r][c]) || { label: "", type: "empty", color: "" };
        const bg = t.color || (t.type === "member" ? "#2563eb" : "");
        cells.push(`<div class="hive-cell editable" data-r="${r}" data-c="${c}" style="${bg ? "background:" + esc(bg) : ""}" title="${esc(t.label)}">${esc((t.label || "").slice(0, 3))}</div>`);
      }
    }
    wrap.innerHTML = `<div class="hive-grid" style="grid-template-columns:repeat(${cols}, 24px);">${cells.join("")}</div>`;
    wrap.onclick = (e) => {
      const cell = e.target.closest(".hive-cell");
      if (!cell) return;
      const r = Number(cell.dataset.r), c = Number(cell.dataset.c);
      if (e.shiftKey) {
        state.activeHiveTiles[r][c] = { label: "", type: "empty", color: "", groupId: null };
        cell.style.background = "";
        cell.textContent = "";
      } else {
        const lbl = $("#hiveBrushLabel").value.trim();
        const col = $("#hiveBrushColor").value;
        state.activeHiveTiles[r][c] = { label: lbl, type: lbl ? "member" : "zone", color: col, groupId: null };
        cell.style.background = col;
        cell.textContent = lbl.slice(0, 3);
        cell.title = lbl;
      }
    };
  }

  async function autoGenerateNextWeekTrains() {
    setStatus("#trainStatus", "Reading Alliance Star winners & member timezones from Google Sheets…");
    let starMod = state.starModule;
    try {
      starMod = await apiGet({ action: "module", name: "alliance_star" });
      if (starMod && starMod.ok) state.starModule = starMod;
    } catch {}

    const chosenEventDate = $("#trainStarEventSelect").value || (starMod && starMod.dates && starMod.dates[0]) || "";
    const startIso = $("#trainWeekStart").value || nextSundayIso();
    const startMs = Date.parse(startIso + "T00:00:00Z");
    const endIso = new Date(startMs + 6 * 86400000).toISOString().slice(0, 10);

    // 1. Collect all unique active, non-vacation Alliance Star winners from the selected event
    const allAwards = (starMod && starMod.awards) || [];
    const wkAwards = chosenEventDate
      ? allAwards
          .filter((a) => a.event_date === chosenEventDate)
          .sort((a, b) => {
            const pa = STAR_PRIORITY.indexOf(a.award_key);
            const pb = STAR_PRIORITY.indexOf(b.award_key);
            return (pa === -1 ? 99 : pa) - (pb === -1 ? 99 : pb);
          })
      : [];
    const evNum = (wkAwards[0] && wkAwards[0].event_number) || "";

    const seen = new Map();
    const skippedVac = [];
    let prio = 0;
    for (const a of wkAwards) {
      const mem = lookupMemberForTrain(a.member_id, a.member_name);
      if (mem && String(mem.status || "active").toLowerCase() === "former") continue;
      if (mem && isOnVacationDuring(mem.id, startIso, endIso)) {
        if (!skippedVac.includes(mem.current_name)) skippedVac.push(mem.current_name);
        continue;
      }
      const key = mem ? String(mem.id) : ("n:" + normalizeKey(a.member_name));
      if (!seen.has(key)) {
        seen.set(key, {
          key,
          id: mem ? String(mem.id) : String(a.member_id || ""),
          name: mem ? mem.current_name : a.member_name,
          tz: (mem && mem.timezone) || "",
          offset: parseUtcOffsetHours(mem && mem.timezone),
          reasons: [],
          isStar: true,
          priority: prio++,
        });
      }
      const title = a.award_title || a.award_key;
      if (!seen.get(key).reasons.includes(title)) seen.get(key).reasons.push(title);
    }

    const pool = [...seen.values()].slice(0, 14);

    // 2. Build ranked bench of active, non-vacation top VS & Donation performers to fill remaining slots up to 14
    const bench = [];
    const benchSeen = new Set(pool.map((p) => p.key));
    const vsTop = (state.latestSummary.vsByMember || []).slice().sort((a, b) => (b.total || 0) - (a.total || 0));
    const donTop = (state.latestSummary.donByMember || []).slice().sort((a, b) => (b.amount || 0) - (a.amount || 0));

    vsTop.slice(0, 35).forEach((x, idx) => {
      const mem = lookupMemberForTrain(x.member_id, x.member_name);
      if (!mem || String(mem.status || "active").toLowerCase() === "former") return;
      if (isOnVacationDuring(mem.id, startIso, endIso)) return;
      const k = String(mem.id);
      if (benchSeen.has(k)) return;
      benchSeen.add(k);
      bench.push({
        key: k, id: k, name: mem.current_name, tz: mem.timezone || "",
        offset: parseUtcOffsetHours(mem.timezone), reasons: [`VS #${idx + 1}`],
        isStar: false, rankPenalty: idx * 0.12,
      });
    });
    donTop.slice(0, 25).forEach((x, idx) => {
      const mem = lookupMemberForTrain(x.member_id, x.member_name);
      if (!mem || String(mem.status || "active").toLowerCase() === "former") return;
      if (isOnVacationDuring(mem.id, startIso, endIso)) return;
      const k = String(mem.id);
      if (benchSeen.has(k)) return;
      benchSeen.add(k);
      bench.push({
        key: k, id: k, name: mem.current_name, tz: mem.timezone || "",
        offset: parseUtcOffsetHours(mem.timezone), reasons: [`Donations #${idx + 1}`],
        isStar: false, rankPenalty: (idx + 12) * 0.12,
      });
    });

    // If >7 unique Star winners, pre-pair the closest (K-7) Star-Star pairs so remaining bench VIPs match unpaired Stars by TZ
    let unpairedStars = pool.slice();
    if (unpairedStars.length > 7) {
      let starPairsNeeded = unpairedStars.length - 7;
      while (starPairsNeeded > 0 && unpairedStars.length >= 2) {
        let bestD = Infinity, bi = 0, bj = 1;
        for (let i = 0; i < unpairedStars.length; i++) {
          for (let j = i + 1; j < unpairedStars.length; j++) {
            const d = tzCost(unpairedStars[i].offset, unpairedStars[j].offset);
            if (d < bestD) { bestD = d; bi = i; bj = j; }
          }
        }
        unpairedStars.splice(bj, 1);
        unpairedStars.splice(bi, 1);
        starPairsNeeded--;
      }
    }

    for (const st of unpairedStars) {
      if (pool.length >= 14 || !bench.length) break;
      let bestScore = Infinity, bestBi = 0;
      for (let bi = 0; bi < bench.length; bi++) {
        const sc = tzCost(st.offset, bench[bi].offset) + bench[bi].rankPenalty;
        if (sc < bestScore) { bestScore = sc; bestBi = bi; }
      }
      const chosen = bench.splice(bestBi, 1)[0];
      chosen.priority = prio++;
      pool.push(chosen);
    }
    while (pool.length < 14 && bench.length) {
      const chosen = bench.shift();
      chosen.priority = prio++;
      pool.push(chosen);
    }

    // Ensure even count for perfect matching
    if (pool.length % 2 === 1) pool.pop();
    if (pool.length < 2) {
      setStatus("#trainStatus", "Not enough eligible Alliance Star / VS / Donation commanders to schedule.", "err");
      return;
    }

    // 3. Solve global minimum-timezone-gap pairing across all 7 days
    const pairs = optimalNearestTzPairs(pool).slice(0, 7);
    const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const starTag = chosenEventDate
      ? `⭐ ${evNum ? "Event #" + evNum + " " : ""}(${chosenEventDate})`
      : "Weekly Leaders";

    state.pendingTrains = pairs.map((p, d) => {
      const dtObj = new Date(startMs + d * 86400000);
      const dt = dtObj.toISOString().slice(0, 10);
      const dayLbl = dayNames[dtObj.getUTCDay()];
      const tzNote = p.diff === null ? "TZ N/A" : p.diff === 0 ? "Same TZ" : `ΔTZ ±${p.diff}h`;
      const condReason = p.c.reasons.join(" + ");
      const vipReason = p.v.reasons.join(" + ");
      return {
        preview: { dayLbl, cond: p.c, vip: p.v, diff: p.diff },
        record: {
          id: "train_" + dt,
          train_date: dt,
          departure_time: "20:00",
          train_name: `${dayLbl} ${dt} RYsE Train`,
          conductor_id: p.c.id,
          conductor_name: p.c.name,
          vip_id: p.v.id,
          vip_name: p.v.name,
          roster_type: "scheduled",
          notes: `${starTag} · Conductor: ${condReason} · VIP: ${vipReason} · ${tzNote}`,
        },
      };
    });

    const knownDiffs = pairs.map((p) => p.diff).filter((d) => d !== null);
    const totalGap = knownDiffs.reduce((s, x) => s + x, 0);
    const avgGap = knownDiffs.length ? (totalGap / knownDiffs.length).toFixed(1) : "—";
    const starCount = pool.filter((p) => p.isStar).length;

    $("#trainPreviewTitle").textContent = `Proposed ${state.pendingTrains.length}-Day Schedule (${startIso} → ${endIso})`;
    $("#trainPreviewSub").textContent =
      `Source: ${starTag} (${starCount} unique Alliance Star winners + ${pool.length - starCount} nearest-TZ top VS/Donations) · Avg TZ gap: ±${avgGap}h` +
      (skippedVac.length ? ` · Skipped on vacation: ${skippedVac.join(", ")}` : "");

    $("#trainPreviewTable tbody").innerHTML = state.pendingTrains.map((item) => {
      const { dayLbl, cond, vip } = item.preview;
      const dt = item.record.train_date;
      return `<tr>
        <td class="mono"><strong>${esc(dayLbl)}</strong> ${esc(dt)}</td>
        <td>
          <div class="cmd-cell">${avatarHtml(cond.name, "sm")}<strong>${esc(cond.name)}</strong> ${cond.tz ? `<span class="pill-tag pill-info">${esc(cond.tz)}</span>` : ""}</div>
          <div class="hint" style="margin:3px 0 0;">${cond.reasons.map((r) => `<span class="pill-tag pill-pass" style="margin-right:4px;">⭐ ${esc(r)}</span>`).join("")}</div>
        </td>
        <td>
          <div class="cmd-cell">${avatarHtml(vip.name, "sm")}<strong style="color:var(--gold-bright)">${esc(vip.name)}</strong> ${vip.tz ? `<span class="pill-tag pill-info">${esc(vip.tz)}</span>` : ""}</div>
          <div class="hint" style="margin:3px 0 0;">${vip.reasons.map((r) => `<span class="pill-tag ${vip.isStar ? "pill-pass" : "pill-info"}" style="margin-right:4px;">${vip.isStar ? "⭐ " : ""}${esc(r)}</span>`).join("")}</div>
        </td>
        <td>${fmtTzGapBadge(cond.offset, vip.offset)}</td>
      </tr>`;
    }).join("");

    $("#trainPreviewPanel").classList.remove("hidden");
    setStatus("#trainStatus", `Preview ready (${state.pendingTrains.length} days, avg TZ gap ±${avgGap}h). Click Confirm & Save to publish to Google Sheets.`, "ok");
  }

  async function savePendingTrains(alsoPush = false) {
    if (!state.pendingTrains.length) return;
    const rosters = state.pendingTrains.map((x) => x.record);
    $("#trainPreviewSaveBtn").disabled = true;
    $("#trainPreviewSavePushBtn").disabled = true;
    setStatus("#trainStatus", `Saving ${rosters.length} timezone-paired trains to Google Sheets…`);
    try {
      const res = await apiPost({ action: "sync_trains", secret: state.secret, rosters });
      if (!res || !res.ok) throw new Error((res && res.error) || "Sync failed");
      let msg = `Saved ${rosters.length} weekly trains (${res.inserted || 0} new, ${res.updated || 0} updated) starting ${rosters[0].train_date}!`;
      if (alsoPush) {
        let sentTotal = 0, subTotal = 0;
        for (const r of rosters) {
          const subs = liveSubsForTarget("commanders", "", [r.conductor_name, r.vip_name].filter(Boolean));
          if (!subs.length) continue;
          const pr = await sendPushToSubs(subs, {
            title: `🚂 [RYsE] Train Assignment (${r.train_date})`,
            body: `Conductor: ${r.conductor_name} · VIP: ${r.vip_name} (${r.notes})`,
            url: "./#trains",
            tag: "ryse-train-" + r.train_date,
          });
          sentTotal += pr.sent || 0;
          subTotal += pr.total || 0;
        }
        msg += ` Push sent to ${sentTotal}/${subTotal} subscribed devices.`;
      }
      state.pendingTrains = [];
      $("#trainPreviewPanel").classList.add("hidden");
      setStatus("#trainStatus", msg, "ok");
      renderTrainsAndHiveAdmin();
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
    if (tab === "trains") renderTrainsAndHiveAdmin();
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
      const cols = ["current_name", "rank", "status", "location", "timezone", "notes", "power_level", "current_total_hero_power", "current_kills", "join_date"];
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

    // Trains & Hive
    async function saveSingleTrain(alsoPush) {
      const rec = {
        train_date: $("#trDate").value || todayIso(),
        departure_time: $("#trTime").value.trim() || "20:00",
        train_name: $("#trName").value.trim() || "RYsE Train",
        conductor_name: $("#trConductor").value.trim(),
        vip_name: $("#trVip").value.trim(),
        roster_type: "scheduled",
      };
      const res = await apiPost({ action: "entity_upsert", secret: state.secret, sheet: "TrainRosters", record: rec });
      let msg = res.ok ? "Train saved!" : res.error;
      if (res.ok && alsoPush) {
        const names = [rec.conductor_name, rec.vip_name].filter(Boolean);
        const subs = liveSubsForTarget("commanders", "", names);
        const pr = await sendPushToSubs(subs, {
          title: `🚂 [RYsE] Train Assignment (${rec.train_date})`,
          body: `Conductor: ${rec.conductor_name || "TBD"} · VIP: ${rec.vip_name || "TBD"} at ${rec.departure_time}`,
          url: "./#trains",
          tag: "ryse-train-" + rec.train_date,
        });
        msg += ` Push sent to ${pr.sent}/${pr.total} devices.`;
      }
      setStatus("#trainStatus", msg, res.ok ? "ok" : "err");
      renderTrainsAndHiveAdmin();
    }
    $("#saveTrainBtn").onclick = () => saveSingleTrain(false);
    $("#notifyTrainBtn").onclick = () => saveSingleTrain(true);
    $("#autoGenTrainsBtn").onclick = autoGenerateNextWeekTrains;
    $("#trainPreviewSaveBtn").onclick = () => savePendingTrains(false);
    $("#trainPreviewSavePushBtn").onclick = () => savePendingTrains(true);
    $("#trainPreviewDiscardBtn").onclick = () => {
      state.pendingTrains = [];
      $("#trainPreviewPanel").classList.add("hidden");
      setStatus("#trainStatus", "Preview discarded.");
    };
    $("#copyTrainTextBtn").onclick = () => {
      const source = state.pendingTrains.length
        ? state.pendingTrains.map((x) => x.record)
        : state.trains.slice(0, 7).slice().reverse();
      const txt = source.map((t) => {
        const cm = lookupMemberForTrain(t.conductor_id, t.conductor_name);
        const vm = lookupMemberForTrain(t.vip_id, t.vip_name);
        const cTz = cm && cm.timezone ? ` [${cm.timezone}]` : "";
        const vTz = vm && vm.timezone ? ` [${vm.timezone}]` : "";
        return `🚂 ${dateOnly(t.train_date)} (${t.departure_time || "20:00"}) — Conductor: ${t.conductor_name || "TBD"}${cTz} | VIP: ${t.vip_name || "TBD"}${vTz}` +
          (t.notes ? `\n   ${t.notes}` : "");
      }).join("\n");
      navigator.clipboard?.writeText(txt);
      setStatus("#trainStatus", `Copied ${source.length} trains (with timezones & awards) to clipboard!`, "ok");
    };
    $("#adminHiveSelect").onchange = () => {
      const m = state.hiveMaps.find((x) => x.id === $("#adminHiveSelect").value);
      if (m) loadAdminHiveEditor(m);
    };
    $("#saveHiveBtn").onclick = async () => {
      if (!state.activeHiveMap) return;
      setStatus("#hiveStatus", "Saving hive map…");
      const r = await apiPost({
        action: "entity_upsert", secret: state.secret, sheet: "HiveMaps",
        record: { id: state.activeHiveMap.id, tiles: JSON.stringify(state.activeHiveTiles) },
      });
      setStatus("#hiveStatus", r.ok ? "Hive map saved!" : r.error, r.ok ? "ok" : "err");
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
