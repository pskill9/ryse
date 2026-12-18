/* =============================================================
   [RYsE] Rise of Dominion (Server 2254) — Member Self-Service Portal
   ============================================================= */
(() => {
  const CFG = window.ALLIANCE_CONFIG || {};
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  const API_STORAGE_KEY = "ryse_api_url";
  const TOKEN_KEY = "ryse_member_token";
  const PUSH_USER_KEY = "ryse_push_username";

  const state = {
    token: localStorage.getItem(TOKEN_KEY) || "",
    inviteToken: new URLSearchParams(location.search).get("claim") || "",
    inviteUser: new URLSearchParams(location.search).get("user") || "",
    members: [],
    member: null,
    vacations: [],
    devices: [],
    selectedAvatar: "",
    pushReg: null,
    pushSub: null,
  };

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function dateOnly(s) {
    const m = String(s || "").match(/(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : String(s || "").slice(0, 10);
  }

  function todayIso() { return new Date().toISOString().slice(0, 10); }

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
    const u = new URL(getApiUrl(), location.href);
    Object.entries(params || {}).forEach(([k, v]) => { if (v != null && v !== "") u.searchParams.set(k, String(v)); });
    return (await fetch(u.toString(), { redirect: "follow" })).json();
  }

  async function apiPost(body) {
    const res = await fetch(getApiUrl(), {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(body),
      redirect: "follow",
    });
    return res.json();
  }

  const ALLOWED_AVATAR_STYLES = new Set(["adventurer", "bottts", "pixel-art", "lorelei", "avataaars", "fun-emoji"]);

  function avatarHtml(name, lg = false, avatarSpec = "") {
    const clean = String(name || "?").trim();
    const initials = ([...clean].slice(0, 2).join("") || "?").toUpperCase();
    const rawSpec = String(avatarSpec || "").trim();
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
      ["#1e3a8a", "#3b82f6", "1e3a8a"], ["#92400e", "#f59e0b", "92400e"],
      ["#0f766e", "#10b981", "0f766e"], ["#5b21b6", "#8b5cf6", "5b21b6"],
      ["#075985", "#38bdf8", "075985"], ["#9f1239", "#fb7185", "9f1239"],
    ];
    const [c1, c2, bgHex] = palettes[Math.abs(hash) % palettes.length];
    const url = `https://api.dicebear.com/9.x/${encodeURIComponent(style)}/svg?seed=${encodeURIComponent(seed)}&backgroundColor=${bgHex}&scale=95`;
    return `<span class="cmd-avatar${lg ? " lg" : ""}" style="background:linear-gradient(135deg,${c1},${c2})"><span>${esc(initials)}</span><img src="${url}" alt="" loading="lazy" onerror="this.remove()"></span>`;
  }

  function computeLocalClock(tzStr) {
    if (!tzStr) return "";
    try {
      return new Intl.DateTimeFormat("en-US", { timeZone: tzStr, hour: "2-digit", minute: "2-digit", weekday: "short" }).format(new Date());
    } catch {
      const om = String(tzStr).match(/UTC\s*([+-])\s*(\d{1,2})(?::(\d{2}))?/i);
      if (om) {
        const sign = om[1] === "-" ? -1 : 1;
        const mins = sign * (parseInt(om[2], 10) * 60 + parseInt(om[3] || "0", 10));
        return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", hour: "2-digit", minute: "2-digit", weekday: "short" }).format(new Date(Date.now() + mins * 60000));
      }
      return "";
    }
  }

  // ---------------- AUTH FLOW ----------------

  async function doLookup() {
    const username = $("#portalUserInput").value.trim();
    if (!username) { setStatus("#authStatus", "Enter your commander name first.", "err"); return; }
    setStatus("#authStatus", "Checking roster…");
    $("#loginBox").classList.add("hidden");
    $("#claimBox").classList.add("hidden");

    const r = await apiPost({ action: "member_lookup", username });
    if (!r || !r.ok) { setStatus("#authStatus", (r && r.error) || "Lookup failed", "err"); return; }
    if (!r.exists) { setStatus("#authStatus", `Commander "${username}" was not found on the RYsE roster.`, "err"); return; }
    if (!r.active) { setStatus("#authStatus", `${r.username} is not currently marked active.`, "err"); return; }

    $("#portalUserInput").value = r.username;
    setStatus("#authStatus", "");

    if (state.inviteToken) {
      $("#claimHint").textContent = `Invite / Reset link active for ${r.username}. Create your new PIN below:`;
      $("#joinCodeField").classList.add("hidden");
      $("#claimBox").classList.remove("hidden");
      $("#claimPin").focus();
      return;
    }

    if (r.claimed) {
      $("#loginHint").textContent = `Welcome back, ${r.username} (${r.rank})! Enter your PIN to sign in:`;
      $("#loginBox").classList.remove("hidden");
      $("#loginPin").focus();
    } else {
      $("#claimHint").textContent = `First time here, ${r.username} (${r.rank})? Enter the RYsE Alliance Join Code and choose your personal PIN:`;
      $("#joinCodeField").classList.remove("hidden");
      $("#claimBox").classList.remove("hidden");
      $("#joinCodeInput").focus();
    }
  }

  async function doClaim() {
    const username = $("#portalUserInput").value.trim();
    const joinCode = $("#joinCodeInput").value.trim();
    const pin = $("#claimPin").value.trim();
    const pin2 = $("#claimPin2").value.trim();
    if (pin.length < 4) { setStatus("#authStatus", "PIN must be at least 4 characters.", "err"); return; }
    if (pin !== pin2) { setStatus("#authStatus", "PINs do not match.", "err"); return; }
    if (!state.inviteToken && !joinCode) { setStatus("#authStatus", "Enter the Alliance Join Code.", "err"); return; }

    $("#claimSubmitBtn").disabled = true;
    setStatus("#authStatus", "Claiming profile…");
    try {
      const r = await apiPost({ action: "member_claim", username, joinCode, inviteToken: state.inviteToken, pin });
      if (!r || !r.ok) throw new Error((r && r.error) || "Claim failed");
      onSignedIn(r.token, r.member, r.vacations, r.devices);
      // Clean ?claim from URL after use
      if (state.inviteToken) history.replaceState({}, "", location.pathname);
      state.inviteToken = "";
    } catch (err) {
      setStatus("#authStatus", String(err.message || err), "err");
    } finally {
      $("#claimSubmitBtn").disabled = false;
    }
  }

  async function doLogin() {
    const username = $("#portalUserInput").value.trim();
    const pin = $("#loginPin").value.trim();
    if (!pin) { setStatus("#authStatus", "Enter your PIN.", "err"); return; }
    $("#loginSubmitBtn").disabled = true;
    setStatus("#authStatus", "Signing in…");
    try {
      const r = await apiPost({ action: "member_login", username, pin });
      if (!r || !r.ok) throw new Error((r && r.error) || "Sign-in failed");
      onSignedIn(r.token, r.member, r.vacations, r.devices);
    } catch (err) {
      setStatus("#authStatus", String(err.message || err), "err");
    } finally {
      $("#loginSubmitBtn").disabled = false;
    }
  }

  function onSignedIn(token, member, vacations, devices) {
    state.token = token;
    state.member = member;
    state.vacations = vacations || [];
    state.devices = devices || [];
    localStorage.setItem(TOKEN_KEY, token);

    $("#authSection").classList.add("hidden");
    $("#portalWorkspace").classList.remove("hidden");
    $("#signOutBtn").classList.remove("hidden");
    $("#portalPill").className = "data-pill live";
    $("#portalPill").textContent = member.current_name;

    renderPortalWorkspace();
    initPortalPush();
  }

  function signOut() {
    state.token = "";
    state.member = null;
    localStorage.removeItem(TOKEN_KEY);
    $("#portalWorkspace").classList.add("hidden");
    $("#authSection").classList.remove("hidden");
    $("#signOutBtn").classList.add("hidden");
    $("#portalPill").className = "data-pill";
    $("#portalPill").textContent = "SIGNED OUT";
    $("#loginPin").value = "";
    setStatus("#authStatus", "Signed out.");
  }

  // ---------------- RENDER WORKSPACE ----------------

  function renderMemberHero() {
    const m = state.member;
    if (!m) return;
    const clock = computeLocalClock(m.timezone);
    $("#memberHero").innerHTML = `
      ${avatarHtml(m.current_name, true, state.selectedAvatar)}
      <div>
        <p class="eyebrow">Authenticated Commander · ${esc(m.rank || "R1")}</p>
        <h1 class="hero-title" style="font-size:26px;">${esc(m.current_name)}</h1>
        <p class="hero-note">
          Power: <strong>${esc(m.power_level || "—")}</strong>
          ${m.location ? ` · 📍 ${esc(m.location)}` : ""}
          ${m.timezone ? ` · 🕒 ${esc(m.timezone)}${clock ? " (" + esc(clock) + ")" : ""}` : ""}
        </p>
      </div>
    `;
  }

  function renderAvatarPicker() {
    const m = state.member;
    const grid = $("#avatarPickerGrid");
    if (!m || !grid) return;
    const presets = CFG.avatarPresets || [{ id: "", label: "Auto" }];
    const cur = state.selectedAvatar || "";
    const isCustom = cur && !presets.some((p) => p.id === cur);
    const items = isCustom ? [...presets, { id: cur, label: "Custom" }] : presets;

    const lbl = items.find((p) => p.id === cur);
    const lblEl = $("#avatarChoiceLabel");
    if (lblEl) lblEl.textContent = lbl ? `(${lbl.label})` : "(Custom)";

    grid.innerHTML = items.map((p) => `
      <button type="button" class="avatar-opt ${p.id === cur ? "selected" : ""}" data-avatar-id="${esc(p.id)}" title="${esc(p.label)}">
        ${avatarHtml(m.current_name, false, p.id)}
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:60px;">${esc(p.label)}</span>
      </button>
    `).join("");

    grid.onclick = (e) => {
      const btn = e.target.closest("[data-avatar-id]");
      if (!btn) return;
      state.selectedAvatar = btn.dataset.avatarId || "";
      renderAvatarPicker();
      renderMemberHero();
    };
  }

  function renderPortalWorkspace() {
    const m = state.member;
    if (!m) return;
    state.selectedAvatar = String(m.avatar || "").trim();
    renderMemberHero();
    renderAvatarPicker();

    $("#profLocation").value = m.location || "";
    $("#profTimezone").value = m.timezone || "";
    $("#profProfession").value = m.profession || "";
    $("#profNotes").value = m.notes || "";
    updateClockPreview();
    renderMyVacations();
    renderMyDevices();
  }

  function updateClockPreview() {
    const c = computeLocalClock($("#profTimezone").value.trim());
    $("#liveClockPreview").textContent = c ? `(local now: ${c})` : "";
  }

  async function saveProfile() {
    $("#saveProfileBtn").disabled = true;
    setStatus("#profileStatus", "Saving to Google Sheets…");
    try {
      const r = await apiPost({
        action: "member_update_profile",
        token: state.token,
        avatar: state.selectedAvatar || "",
        location: $("#profLocation").value.trim(),
        timezone: $("#profTimezone").value.trim(),
        profession: $("#profProfession").value,
        notes: $("#profNotes").value.trim(),
      });
      if (!r || !r.ok) throw new Error((r && r.error) || "Save failed");
      state.member = r.member;
      state.vacations = r.vacations || state.vacations;
      state.devices = r.devices || state.devices;
      renderPortalWorkspace();
      setStatus("#profileStatus", "Profile saved live! Refresh Public HQ to see your updates.", "ok");
    } catch (err) {
      setStatus("#profileStatus", String(err.message || err), "err");
    } finally {
      $("#saveProfileBtn").disabled = false;
    }
  }

  function renderMyVacations() {
    const today = todayIso();
    const list = (state.vacations || []).slice().sort((a, b) =>
      dateOnly(b.start_date || b.period_date).localeCompare(dateOnly(a.start_date || a.period_date))
    );
    const el = $("#myVacList");
    if (!list.length) { el.innerHTML = `<p class="muted" style="margin:0;">No approved vacations on record.</p>`; return; }
    el.innerHTML = list.map((v) => {
      const s = dateOnly(v.start_date || v.period_date);
      const e = dateOnly(v.end_date || v.period_date || v.start_date);
      const isActive = s <= today && e >= today;
      return `<div class="callout-card announcement" style="margin-bottom:8px;">
        <div class="callout-top">
          <div>
            <span class="pill-tag ${isActive ? "pill-excused" : "pill-info"}">${isActive ? "🏖️ ACTIVE" : esc(String(v.record_type || "all").toUpperCase())}</span>
            <strong class="mono" style="margin-left:6px;">${esc(s)} → ${esc(e)}</strong>
          </div>
          <span class="pill-tag pill-pass">Approved</span>
        </div>
        <div class="hint">${esc(v.reason || "Vacation")} · Scope: ${esc(String(v.record_type || "all").toUpperCase())}</div>
      </div>`;
    }).join("");
  }

  // ---------------- INTEGRATED PUSH NOTIFICATIONS ----------------

  function b64urlToBytes(s) {
    const pad = "=".repeat((4 - (s.length % 4)) % 4);
    const b64 = (s + pad).replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function isIosLike() { return /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1); }
  function isInstalled() { return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true; }

  async function initPortalPush() {
    const badge = $("#pushBadge");
    const btn = $("#portalPushToggleBtn");
    const body = $("#portalPushBody");

    if (isIosLike() && !isInstalled()) {
      badge.textContent = "iOS Install Required";
      body.innerHTML = "On iPhone/iPad (iOS 16.4+ Safari), tap <strong>Share → Add to Home Screen → Add</strong>, open the <strong>RYsE HQ</strong> icon from your Home Screen, then sign in at <strong>My Profile</strong> to enable push notifications.";
      btn.classList.add("hidden");
      return;
    }
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
      badge.textContent = "Unsupported Browser";
      btn.classList.add("hidden");
      return;
    }

    try {
      state.pushReg = await navigator.serviceWorker.register("sw.js");
      await navigator.serviceWorker.ready;
      state.pushSub = await state.pushReg.pushManager.getSubscription();
    } catch {
      badge.textContent = "Unavailable";
      btn.classList.add("hidden");
      return;
    }

    renderPortalPushBtn();
  }

  function renderPortalPushBtn() {
    const badge = $("#pushBadge");
    const btn = $("#portalPushToggleBtn");
    if (Notification.permission === "denied") {
      badge.className = "pill-tag pill-fail";
      badge.textContent = "Blocked";
      btn.disabled = true;
      btn.textContent = "Blocked in Browser Settings";
      return;
    }
    btn.disabled = false;
    if (state.pushSub) {
      badge.className = "pill-tag pill-pass";
      badge.textContent = "Enabled on This Device";
      btn.className = "btn-danger";
      btn.textContent = "Turn Off Push on This Device";
    } else {
      badge.className = "pill-tag pill-info";
      badge.textContent = "Not Enabled";
      btn.className = "btn-primary";
      btn.textContent = "Enable Push on This Device";
    }
  }

  async function togglePortalPush() {
    const btn = $("#portalPushToggleBtn");
    btn.disabled = true;
    setStatus("#portalPushStatus", "Updating subscription…");
    try {
      if (state.pushSub) {
        const ep = state.pushSub.endpoint;
        await state.pushSub.unsubscribe();
        state.pushSub = null;
        localStorage.removeItem(PUSH_USER_KEY);
        await apiPost({ action: "push_unsubscribe", endpoint: ep }).catch(() => {});
        setStatus("#portalPushStatus", "Push notifications disabled for this device.", "ok");
      } else {
        const perm = await Notification.requestPermission();
        if (perm !== "granted") throw new Error("Browser notification permission not granted.");
        state.pushSub = await state.pushReg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: b64urlToBytes(CFG.push.publicKey),
        });
        const r = await apiPost({
          action: "push_subscribe",
          token: state.token,
          username: state.member.current_name,
          memberId: state.member.id,
          subscription: state.pushSub.toJSON(),
          ua: navigator.userAgent.slice(0, 180),
        });
        if (!r || !r.ok) throw new Error((r && r.error) || "Could not register push");
        localStorage.setItem(PUSH_USER_KEY, state.member.current_name);
        navigator.serviceWorker.controller?.postMessage({
          type: "config",
          apiUrl: getApiUrl(),
          publicKey: CFG.push.publicKey,
          token: state.token,
          username: state.member.current_name,
          memberId: state.member.id,
        });
        setStatus("#portalPushStatus", `Push notifications active for ${state.member.current_name}!`, "ok");
      }
      // Reload device list
      const me = await apiPost({ action: "member_me", token: state.token });
      if (me && me.ok) { state.devices = me.devices || []; renderMyDevices(); }
      renderPortalPushBtn();
    } catch (err) {
      setStatus("#portalPushStatus", String(err.message || err), "err");
    } finally {
      btn.disabled = false;
    }
  }

  function renderMyDevices() {
    const el = $("#portalDeviceList");
    const list = state.devices || [];
    if (!list.length) { el.innerHTML = `<p class="muted">No push devices linked to your profile yet.</p>`; return; }
    el.innerHTML = list.map((d) => `
      <div class="callout-card" style="margin-bottom:8px;">
        <div class="callout-top">
          <span class="pill-tag ${d.disabled ? "pill-fail" : "pill-pass"}">${d.disabled ? "Disabled" : "Active"}</span>
          <button type="button" class="btn-danger btn-sm" data-rm-mydev="${esc(d.id)}">Remove</button>
        </div>
        <div class="hint" style="margin:4px 0 0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(d.ua)}">${esc(d.ua || "Browser device")}</div>
        <div class="mono muted" style="font-size:11px;">Last seen: ${esc(dateOnly(d.lastSeen || d.created))}</div>
      </div>`).join("");

    el.onclick = async (e) => {
      const b = e.target.closest("[data-rm-mydev]");
      if (!b) return;
      b.disabled = true;
      const r = await apiPost({ action: "member_push_remove", token: state.token, id: b.dataset.rmMydev });
      if (r && r.ok) { state.devices = r.devices || []; renderMyDevices(); }
    };
  }

  // ---------------- BOOT ----------------

  async function boot() {
    $("#lookupBtn").onclick = doLookup;
    $("#portalUserInput").addEventListener("keydown", (e) => { if (e.key === "Enter") doLookup(); });
    $("#loginSubmitBtn").onclick = doLogin;
    $("#loginPin").addEventListener("keydown", (e) => { if (e.key === "Enter") doLogin(); });
    $("#claimSubmitBtn").onclick = doClaim;
    $("#signOutBtn").onclick = signOut;
    $("#saveProfileBtn").onclick = saveProfile;
    $("#shuffleAvatarBtn").onclick = () => {
      const styles = ["adventurer", "bottts", "pixel-art", "lorelei", "avataaars", "fun-emoji"];
      const st = styles[Math.floor(Math.random() * styles.length)];
      const randSeed = "ryse-" + Math.random().toString(36).slice(2, 8);
      state.selectedAvatar = `${st}:${randSeed}`;
      renderAvatarPicker();
      renderMemberHero();
    };
    $("#profTimezone").addEventListener("input", updateClockPreview);
    $("#portalPushToggleBtn").onclick = togglePortalPush;

    // Populate active commander datalist
    apiGet({ action: "bootstrap" }).then((bootData) => {
      state.members = (bootData && bootData.members) || [];
      $("#portalMemberList").innerHTML = state.members
        .filter((m) => String(m.status).toLowerCase() === "active")
        .sort((a, b) => a.current_name.localeCompare(b.current_name))
        .map((m) => `<option value="${esc(m.current_name)}">`).join("");
    }).catch(() => {});

    // Handle 1-click Admin Invite / PIN Reset URL (?claim=...&user=...)
    if (state.inviteToken) {
      $("#inviteBanner").classList.remove("hidden");
      $("#inviteBanner").innerHTML = `<strong>🔑 Invite / PIN Reset Link Detected.</strong> Confirm your commander name and set your new PIN below.`;
      if (state.inviteUser) {
        $("#portalUserInput").value = state.inviteUser;
        await doLookup();
      }
      return;
    }

    // Resume existing signed-in session
    if (state.token) {
      const me = await apiPost({ action: "member_me", token: state.token }).catch(() => null);
      if (me && me.ok && me.member) {
        onSignedIn(state.token, me.member, me.vacations, me.devices);
      } else {
        localStorage.removeItem(TOKEN_KEY);
        state.token = "";
      }
    }
  }

  boot();
})();
