/**
 * Runs the REAL apps-script/Code.gs inside an in-memory Google Apps Script harness.
 * Usage: node tools/test-backend.mjs
 */
import fs from "fs";
import vm from "vm";
import assert from "assert";
import crypto from "crypto";

const code = fs.readFileSync(new URL("../apps-script/Code.gs", import.meta.url), "utf8");

function makeHarness(propsInit = {}) {
  const sheets = new Map();
  const props = new Map(Object.entries(propsInit));
  const fetchCalls = [];
  let fetchResponder = () => ({ getResponseCode: () => 201, getContentText: () => "" });

  function makeSheet(name) {
    const grid = [];
    const sh = {
      _name: name,
      _grid: grid,
      getName: () => name,
      getIndex: () => [...sheets.keys()].indexOf(name) + 1,
      getLastRow: () => grid.length,
      getLastColumn: () => grid.reduce((m, r) => Math.max(m, r.length), 0),
      clear: () => { grid.length = 0; },
      setFrozenRows: () => {},
      appendRow: (arr) => { grid.push(arr.map((x) => (x === undefined ? "" : x))); },
      deleteRow: (rowNum) => { grid.splice(rowNum - 1, 1); },
      getDataRange: () => sh.getRange(1, 1, Math.max(1, sh.getLastRow()), Math.max(1, sh.getLastColumn())),
      getRange: (r, c, nr = 1, nc = 1) => ({
        setNumberFormat: () => {},
        getValues: () => {
          const out = [];
          for (let i = 0; i < nr; i++) {
            const row = grid[r - 1 + i] || [];
            const slice = [];
            for (let j = 0; j < nc; j++) slice.push(row[c - 1 + j] === undefined ? "" : row[c - 1 + j]);
            out.push(slice);
          }
          return out;
        },
        getValue: () => {
          const row = grid[r - 1] || [];
          return row[c - 1] === undefined ? "" : row[c - 1];
        },
        setValues: (vals) => {
          for (let i = 0; i < vals.length; i++) {
            while (grid.length < r + i) grid.push([]);
            const row = grid[r - 1 + i];
            for (let j = 0; j < vals[i].length; j++) {
              while (row.length < c + j) row.push("");
              row[c - 1 + j] = vals[i][j];
            }
          }
        },
        setValue: (val) => {
          while (grid.length < r) grid.push([]);
          const row = grid[r - 1];
          while (row.length < c) row.push("");
          row[c - 1] = val;
        },
        clearContent: () => {
          for (let i = 0; i < nr; i++) {
            const row = grid[r - 1 + i];
            if (!row) continue;
            for (let j = 0; j < nc; j++) {
              if (c - 1 + j < row.length) row[c - 1 + j] = "";
            }
          }
          // Trim trailing completely empty rows so getLastRow() matches Google Sheets
          while (grid.length > 0 && grid[grid.length - 1].every((cell) => cell === "" || cell === null || cell === undefined)) {
            grid.pop();
          }
        },
      }),
    };
    return sh;
  }

  const ss = {
    getSpreadsheetTimeZone: () => "Etc/UTC",
    getSheets: () => [...sheets.values()],
    getSheetByName: (name) => sheets.get(name) || null,
    insertSheet: (name) => {
      const sh = makeSheet(name);
      sheets.set(name, sh);
      return sh;
    },
  };

  const sandbox = {
    console,
    Date,
    Math,
    JSON,
    Number,
    String,
    Boolean,
    Array,
    Object,
    RegExp,
    Error,
    parseFloat,
    parseInt,
    isNaN,
    Logger: { log: () => {} },
    SpreadsheetApp: { openById: () => ss },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (props.has(k) ? props.get(k) : null),
        setProperty: (k, v) => props.set(k, v),
      }),
    },
    LockService: {
      getScriptLock: () => ({ waitLock: () => {}, releaseLock: () => {} }),
    },
    ContentService: {
      MimeType: { JSON: "application/json" },
      createTextOutput: (txt) => ({
        _txt: txt,
        setMimeType() { return this; },
        getContent() { return this._txt; },
      }),
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: "sha256" },
      Charset: { UTF_8: "utf8" },
      formatDate: (d, _tz, fmt) => {
        const iso = d.toISOString();
        return fmt === "yyyy-MM-dd" ? iso.slice(0, 10) : iso;
      },
      computeDigest: (_alg, str) => [...crypto.createHash("sha256").update(String(str), "utf8").digest()],
      computeHmacSha256Signature: (data, secret) => [...crypto.createHmac("sha256", String(secret)).update(String(data), "utf8").digest()],
      base64EncodeWebSafe: (bytes) => Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_"),
      base64DecodeWebSafe: (s) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64"),
      newBlob: (data) => ({
        getBytes: () => [...Buffer.from(data)],
        getDataAsString: () => Buffer.from(data).toString("utf8"),
      }),
    },
    UrlFetchApp: {
      fetch: (url, opts) => {
        const req = { url, ...(opts || {}) };
        fetchCalls.push(req);
        return fetchResponder(req);
      },
      fetchAll: (reqs) => reqs.map((req) => {
        fetchCalls.push(req);
        return fetchResponder(req);
      }),
    },
  };

  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);

  const GET = (parameter) => JSON.parse(sandbox.doGet({ parameter }).getContent());
  const POST = (body) => JSON.parse(sandbox.doPost({ postData: { contents: JSON.stringify(body) } }).getContent());

  return {
    GET, POST, ss, props, fetchCalls,
    setFetchResponder: (fn) => { fetchResponder = fn; },
  };
}

let passed = 0;
function test(name, fn) {
  try {
    fn();
    console.log("  ok  ", name);
    passed++;
  } catch (e) {
    console.error("  FAIL", name, "\n   ", e.message);
    process.exitCode = 1;
  }
}

console.log("\napps-script/Code.gs backend tests\n");

test("fail closed when ADMIN_SECRET is unset", () => {
  const h = makeHarness({});
  const r = h.POST({ action: "auth_check", secret: "anything" });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error, "unauthorized");
});

test("import_sheet + public privacy stripping + private tab blocking", () => {
  const h = makeHarness({ ADMIN_SECRET: "topsecret" });
  const r1 = h.POST({
    action: "import_sheet",
    secret: "topsecret",
    sheet: "Alliance",
    headers: ["id", "tag", "name", "server_number", "collaborators", "viewers", "vs_weekly_minimum"],
    rows: [["6a3b5906", "RYsE", "Rise of Dominion", "2254", '["secret@email.com"]', '["v@email.com"]', "43000000"]],
    mode: "replace",
  });
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(r1.written, 1);

  h.POST({
    action: "import_sheet",
    secret: "topsecret",
    sheet: "Violations",
    headers: ["id", "member_name", "violation_type_name"],
    rows: [["v1", "Black Cobra", "Non-responsive"]],
    mode: "replace",
  });

  // Public bootstrap strips emails
  const boot = h.GET({ action: "bootstrap" });
  assert.strictEqual(boot.ok, true);
  assert.strictEqual(boot.alliance.tag, "RYsE");
  assert.strictEqual(boot.alliance.collaborators, undefined);
  assert.strictEqual(boot.alliance.viewers, undefined);

  // Public GET blocks private tabs
  const priv = h.GET({ action: "data", sheet: "Violations" });
  assert.strictEqual(priv.ok, false);
  const sheets = h.GET({ action: "sheets" });
  assert.strictEqual(sheets.sheets.some((s) => s.name === "Violations"), false);

  // Admin POST can read Violations
  const adm = h.POST({ action: "admin_data", secret: "topsecret", sheet: "Violations" });
  assert.strictEqual(adm.ok, true);
  assert.strictEqual(adm.count, 1);
});

test("username-tied push subscribe (portal-auth locked), status, unlink, remove, and prune former", () => {
  const h = makeHarness({ ADMIN_SECRET: "s1", MEMBER_JOIN_CODE: "TESTCODE", VAPID_PUBLIC: "pub", VAPID_PRIVATE: "priv" });
  h.POST({
    action: "import_sheet",
    secret: "s1",
    sheet: "Members",
    headers: ["id", "current_name", "rank", "status", "power_level"],
    rows: [
      ["m1", "Brattus", "R4", "active", "151.7M"],
      ["m2", "OldPlayer", "R3", "active", "80.0M"],
    ],
  });

  // Claim Member Portal sessions for both commanders
  const cl1 = h.POST({ action: "member_claim", username: "Brattus", joinCode: "TESTCODE", pin: "1234" });
  assert.strictEqual(cl1.ok, true);
  const cl2 = h.POST({ action: "member_claim", username: "OldPlayer", joinCode: "TESTCODE", pin: "5678" });
  assert.strictEqual(cl2.ok, true);

  // Rejects unauthenticated subscribe (must sign in via Member Portal!)
  const bad1 = h.POST({
    action: "push_subscribe",
    username: "Brattus",
    subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: "k1", auth: "a1" } },
  });
  assert.strictEqual(bad1.ok, false);

  // Rejects unknown host even with valid token
  const bad2 = h.POST({
    action: "push_subscribe",
    token: cl1.token,
    username: "Brattus",
    subscription: { endpoint: "https://evil.example.com/push", keys: { p256dh: "k1", auth: "a1" } },
  });
  assert.strictEqual(bad2.ok, false);

  // Valid subscribe binds strictly to authenticated token's member (even if spoofed username passed)
  const sub1 = h.POST({
    action: "push_subscribe",
    token: cl1.token,
    username: "SomeoneElse",
    ua: "iPhone Safari",
    subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/dev1", keys: { p256dh: "k1", auth: "a1" } },
  });
  assert.strictEqual(sub1.ok, true);
  assert.strictEqual(sub1.created, true);
  assert.strictEqual(sub1.username, "Brattus");
  assert.strictEqual(sub1.memberId, "m1");

  // Second member subscribes, then later becomes former
  const sub2 = h.POST({
    action: "push_subscribe",
    token: cl2.token,
    subscription: { endpoint: "https://web.push.apple.com/dev2", keys: { p256dh: "k2", auth: "a2" } },
  });
  assert.strictEqual(sub2.ok, true);
  h.POST({ action: "update_member", secret: "s1", id: "m2", status: "former" });

  // Admin list sees both with ranks and statuses
  const list1 = h.POST({ action: "push_list", secret: "s1", includeDisabled: true });
  assert.strictEqual(list1.count, 2);
  assert.strictEqual(list1.subs[0].memberRank, "R4");
  assert.strictEqual(list1.subs[1].memberStatus, "former");

  // Admin unlinks Brattus
  const unl = h.POST({ action: "push_unlink", secret: "s1", id: sub1.id });
  assert.strictEqual(unl.ok, true);
  assert.strictEqual(unl.previousUsername, "Brattus");

  // Device checks push_status -> sees unlinked=true, subscribed=false
  const st = h.POST({ action: "push_status", endpoint: "https://fcm.googleapis.com/fcm/send/dev1" });
  assert.strictEqual(st.ok, true);
  assert.strictEqual(st.unlinked, true);
  assert.strictEqual(st.subscribed, false);

  // Active push_list excludes unlinked device
  const activeList = h.POST({ action: "push_list", secret: "s1" });
  assert.strictEqual(activeList.count, 1);

  // Prune former deletes both OldPlayer and unlinked device
  const pr = h.POST({ action: "push_prune_former", secret: "s1", mode: "delete" });
  assert.strictEqual(pr.ok, true);
  assert.strictEqual(pr.pruned, 2);

  // Re-subscribe with token and remove by username
  h.POST({
    action: "push_subscribe",
    token: cl1.token,
    subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/dev3", keys: { p256dh: "k3", auth: "a3" } },
  });
  const rm = h.POST({ action: "push_remove", secret: "s1", username: "Brattus" });
  assert.strictEqual(rm.ok, true);
  assert.strictEqual(rm.removed, 1);
});

test("callout + single-send push_claim + push_relay + push_apply pruning", () => {
  const h = makeHarness({ ADMIN_SECRET: "s1", MEMBER_JOIN_CODE: "TESTCODE" });
  h.POST({
    action: "import_sheet",
    secret: "s1",
    sheet: "Members",
    headers: ["id", "current_name", "rank", "status", "power_level"],
    rows: [
      ["ma", "A", "R3", "active", "100M"],
      ["mb", "B", "R3", "active", "100M"],
    ],
  });
  const tokA = h.POST({ action: "member_claim", username: "A", joinCode: "TESTCODE", pin: "1111" }).token;
  const tokB = h.POST({ action: "member_claim", username: "B", joinCode: "TESTCODE", pin: "2222" }).token;

  const c = h.POST({
    action: "callout",
    secret: "s1",
    type: "shoutout",
    commander: "Brattus",
    message: "Carried VS today!",
    hours: 24,
    author: "R5",
  });
  assert.strictEqual(c.ok, true);

  // First claim succeeds; second with different token is blocked; same token succeeds (idempotent retry)
  const cl1 = h.POST({ action: "push_claim", secret: "s1", calloutId: c.id, token: "tokA" });
  assert.strictEqual(cl1.claimed, true);
  const cl2 = h.POST({ action: "push_claim", secret: "s1", calloutId: c.id, token: "tokB" });
  assert.strictEqual(cl2.claimed, false);
  const clRetry = h.POST({ action: "push_claim", secret: "s1", calloutId: c.id, token: "tokA" });
  assert.strictEqual(clRetry.claimed, true);
  assert.strictEqual(clRetry.repeat, true);

  // Relay + apply results (201 stays live, 410 gets disabled)
  h.POST({
    action: "push_subscribe",
    token: tokA,
    subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/live", keys: { p256dh: "k", auth: "a" } },
  });
  h.POST({
    action: "push_subscribe",
    token: tokB,
    subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/dead", keys: { p256dh: "k", auth: "a" } },
  });

  h.setFetchResponder((req) => ({
    getResponseCode: () => (req.url.endsWith("dead") ? 410 : 201),
    getContentText: () => "",
  }));

  const rel = h.POST({
    action: "push_relay",
    secret: "s1",
    items: [
      { endpoint: "https://fcm.googleapis.com/fcm/send/live", headers: { Authorization: "vapid t=x, k=y" }, bodyB64: "AAAA" },
      { endpoint: "https://fcm.googleapis.com/fcm/send/dead", headers: { Authorization: "vapid t=x, k=y" }, bodyB64: "AAAA" },
    ],
  });
  assert.strictEqual(rel.sent, 1);
  assert.strictEqual(rel.gone, 1);

  const app = h.POST({ action: "push_apply", secret: "s1", results: rel.results });
  assert.strictEqual(app.disabled, 1);
  assert.strictEqual(h.POST({ action: "push_list", secret: "s1" }).count, 1);
});

test("Phone OCR sync APIs (sync_members, sync_kills, sync_thp, sync_vs, sync_donations, sync_exercise)", () => {
  const h = makeHarness({ ADMIN_SECRET: "s1" });
  const sm = h.POST({
    action: "sync_members",
    secret: "s1",
    date: "2026-12-12",
    members: [
      { name: "Brattus", rank: "R4", power_level: "155.2M", location: "USA", timezone: "UTC-7", notes: "Rally lead" },
      { name: "Salvotheless", rank: "R3", power_level: "110.5M" },
    ],
  });
  assert.strictEqual(sm.ok, true);
  assert.strictEqual(sm.members.inserted, 2);

  // Test update_member API for location, timezone & notes by name
  const um = h.POST({
    action: "update_member",
    secret: "s1",
    name: "Salvotheless",
    location: "Canada",
    timezone: "America/Toronto",
    notes: "Active evening VS",
  });
  assert.strictEqual(um.ok, true);
  const bootCheck = h.GET({ action: "bootstrap" });
  const salvo = bootCheck.members.find((m) => m.current_name === "Salvotheless");
  assert.strictEqual(salvo.location, "Canada");
  assert.strictEqual(salvo.timezone, "America/Toronto");
  assert.strictEqual(salvo.notes, "Active evening VS");

  const sk = h.POST({
    action: "sync_kills",
    secret: "s1",
    date: "2026-12-12",
    entries: [{ name: "Brattus", kills: 1250000 }],
  });
  assert.strictEqual(sk.ok, true);
  assert.strictEqual(sk.membersUpdated, 1);

  const st = h.POST({
    action: "sync_thp",
    secret: "s1",
    date: "2026-12-12",
    entries: [{ name: "Brattus", thp: "82.4M" }],
  });
  assert.strictEqual(st.ok, true);

  const sv = h.POST({
    action: "sync_vs",
    secret: "s1",
    date: "2026-12-12",
    entries: [{ name: "Brattus", score: 19500000 }],
  });
  assert.strictEqual(sv.ok, true);

  const sd = h.POST({
    action: "sync_donations",
    secret: "s1",
    date: "2026-12-12",
    entries: [{ name: "Brattus", amount: 34500 }],
  });
  assert.strictEqual(sd.ok, true);

  const se = h.POST({
    action: "sync_exercise",
    secret: "s1",
    date: "2026-12-12",
    entries: [{ name: "Brattus", score: 2100000000 }],
  });
  assert.strictEqual(se.ok, true);

  // Verify columnar power_history works
  const ph = h.GET({ action: "power_history" });
  assert.strictEqual(ph.ok, true);
  assert.deepStrictEqual(ph.dates, ["2026-12-12"]);
  assert.strictEqual(ph.members.length, 2);
  assert.strictEqual(ph.thpDates[0], "2026-12-12");

  // Verify module reads
  const vsMod = h.GET({ action: "module", name: "vs" });
  assert.strictEqual(vsMod.scores.length, 1);
  const exMod = h.GET({ action: "module", name: "exercise" });
  assert.strictEqual(exMod.events[0].mvp_member_name, "Brattus");
});

test("Member Portal Auth: join code claim, PIN login, scoped profile/vacation edits, invite reset, revoke & privacy", () => {
  const h = makeHarness({ ADMIN_SECRET: "adm1", MEMBER_JOIN_CODE: "RYSE2254" });
  h.POST({
    action: "import_sheet",
    secret: "adm1",
    sheet: "Members",
    headers: ["id", "current_name", "rank", "status", "power_level", "location", "timezone", "notes"],
    rows: [
      ["m1", "Brattus", "R3", "active", "151.7M", "", "", ""],
      ["m2", "BEEF", "R4", "active", "164.3M", "", "", ""],
    ],
  });

  // Lookup before claim
  const lk1 = h.POST({ action: "member_lookup", username: "Brattus" });
  assert.strictEqual(lk1.ok, true);
  assert.strictEqual(lk1.claimed, false);

  // Wrong join code denied
  const badJoin = h.POST({ action: "member_claim", username: "Brattus", joinCode: "WRONG", pin: "1234" });
  assert.strictEqual(badJoin.ok, false);

  // Valid join code claim succeeds & returns signed token
  const cl = h.POST({ action: "member_claim", username: "Brattus", joinCode: "ryse2254", pin: "4321" });
  assert.strictEqual(cl.ok, true);
  assert.ok(cl.token && cl.token.includes("."));

  // Member Auth sheet is strictly blocked from public GET
  assert.strictEqual(h.GET({ action: "data", sheet: "Member Auth" }).ok, false);

  // Duplicate claim blocked
  const dup = h.POST({ action: "member_claim", username: "Brattus", joinCode: "RYSE2254", pin: "9999" });
  assert.strictEqual(dup.ok, false);

  // Member updates own profile (location, timezone, notes) — rank escalation attempt ignored!
  const upd = h.POST({
    action: "member_update_profile",
    token: cl.token,
    location: "🇨🇦 Canada",
    timezone: "UTC-7 Denver",
    notes: "Tank main",
    rank: "R5", // must be ignored!
  });
  assert.strictEqual(upd.ok, true);
  assert.strictEqual(upd.member.location, "🇨🇦 Canada");
  assert.strictEqual(upd.member.rank, "R3");

  // Self-service vacation writes are disabled (admin-only to prevent misuse)
  const blockedVac = h.POST({
    action: "member_add_vacation",
    token: cl.token,
    record_type: "all",
    start_date: "2026-12-20",
    end_date: "2026-12-25",
    reason: "Holiday",
  });
  assert.strictEqual(blockedVac.ok, false);
  const blockedDel = h.POST({ action: "member_delete_vacation", token: cl.token, id: "any" });
  assert.strictEqual(blockedDel.ok, false);

  // Admin generates 1-click invite/reset token -> Brattus resets PIN
  const inv = h.POST({ action: "admin_member_invite", secret: "adm1", memberId: "m1" });
  assert.strictEqual(inv.ok, true);
  const reset = h.POST({ action: "member_claim", username: "Brattus", inviteToken: inv.inviteToken, pin: "8888" });
  assert.strictEqual(reset.ok, true);
  assert.strictEqual(h.POST({ action: "member_login", username: "Brattus", pin: "4321" }).ok, false);
  assert.strictEqual(h.POST({ action: "member_login", username: "Brattus", pin: "8888" }).ok, true);

  // Admin unclaims -> old token rejected
  const uncl = h.POST({ action: "admin_member_reset", secret: "adm1", memberId: "m1", mode: "unclaim" });
  assert.strictEqual(uncl.ok, true);
  assert.strictEqual(h.POST({ action: "member_me", token: reset.token }).ok, false);

  // Admin rotates join code
  const rot = h.POST({ action: "admin_set_join_code", secret: "adm1", joinCode: "DOMINION2254" });
  assert.strictEqual(rot.ok, true);
  assert.strictEqual(h.POST({ action: "member_claim", username: "Brattus", joinCode: "RYSE2254", pin: "1111" }).ok, false);
  assert.strictEqual(h.POST({ action: "member_claim", username: "Brattus", joinCode: "DOMINION2254", pin: "1111" }).ok, true);
});

test("Server-side Gemini Vision OCR extract with automatic 429 model fallback", () => {
  const h = makeHarness({ ADMIN_SECRET: "adm1" });
  // Set Gemini key via admin endpoint
  const setK = h.POST({ action: "admin_set_gemini_key", secret: "adm1", apiKey: "AIzaSyDemoTestKey1234567890" });
  assert.strictEqual(setK.ok, true);

  // Simulate 429 on first model (flash-lite), 200 JSON on second model (flash)
  let calls = 0;
  h.setFetchResponder((req) => {
    calls++;
    if (calls === 1) return { getResponseCode: () => 429, getContentText: () => "quota" };
    return {
      getResponseCode: () => 200,
      getContentText: () => JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ entries: [{ name: "BEEF", rank: "R4", value: "165.0M" }] }) }] } }],
      }),
    };
  });

  const r = h.POST({
    action: "ocr_extract",
    secret: "adm1",
    category: "members",
    images: [{ mimeType: "image/jpeg", data: "AAAA" }],
  });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.model, "gemini-3.1-flash-lite");
  assert.strictEqual(r.entries.length, 1);
  assert.strictEqual(r.entries[0].name, "BEEF");
});

test("Alliance Star Weekly Awards: sync_alliance_star, date normalization, diacritic matching, module read & OCR", () => {
  const h = makeHarness({ ADMIN_SECRET: "adm1", GEMINI_API_KEY: "AQ.demoKey123456789012345" });
  h.POST({
    action: "import_sheet",
    secret: "adm1",
    sheet: "Members",
    headers: ["id", "current_name", "rank", "status", "power_level"],
    rows: [
      ["m_beef", "BEEF", "R4", "active", "164.3M"],
      ["m_java", "Javaの先輩", "R3", "active", "120.0M"],
    ],
  });

  // Sync with loose Sunday date "2026-12-6" (no week_of -> should compute 2026-11-30) & diacritic "BEĖF"
  const s1 = h.POST({
    action: "sync_alliance_star",
    secret: "adm1",
    event_number: 31,
    event_date: "2026-12-6",
    awards: [
      { page: 1, award_key: "mvp", award_title: "MVP", member_name: "BEĖF", stat_value: 12, stat_text: "Earned 12 Performance Point(s) this week" },
      { page: 4, award_key: "good_helper", member_name: "Javaの先輩", stat_value: 450, stat_text: "Helped allies 450 times" },
    ],
  });
  assert.strictEqual(s1.ok, true);
  assert.strictEqual(s1.event_date, "2026-12-06");
  assert.strictEqual(s1.week_of, "2026-11-30");
  assert.strictEqual(s1.inserted, 2);
  assert.strictEqual(s1.updated, 0);
  assert.strictEqual(s1.total, 2);

  // Re-sync same event_date + award_key -> idempotent update (no duplicates)
  const s2 = h.POST({
    action: "sync_alliance_star",
    secret: "adm1",
    event_number: 31,
    event_date: "2026-12-06",
    awards: [
      { award_key: "mvp", member_name: "BEĖF", stat_value: 15, stat_text: "Earned 15 Performance Point(s) this week" },
    ],
  });
  assert.strictEqual(s2.ok, true);
  assert.strictEqual(s2.inserted, 0);
  assert.strictEqual(s2.updated, 1);

  // Add second week (Sunday 2026-12-13 -> Monday 2026-12-07)
  h.POST({
    action: "sync_alliance_star",
    secret: "adm1",
    event_number: 32,
    event_date: "2026-12-13",
    awards: [
      { page: 5, award_key: "shining_star", member_name: "Javaの先輩", stat_value: 99, stat_text: "Shining Star" },
    ],
  });

  // GET ?action=module&name=alliance_star
  const modAll = h.GET({ action: "module", name: "alliance_star" });
  assert.strictEqual(modAll.ok, true);
  assert.strictEqual(modAll.module, "alliance_star");
  assert.deepStrictEqual(modAll.dates, ["2026-12-13", "2026-12-06"]);
  assert.deepStrictEqual(modAll.weeks, ["2026-12-07", "2026-11-30"]);
  assert.strictEqual(modAll.awards.length, 3);

  // Verify deterministic ID, diacritic member_id resolution, and updated stat_value
  const mvpRow = modAll.awards.find((a) => a.id === "star_2026-12-06_mvp");
  assert.ok(mvpRow);
  assert.strictEqual(mvpRow.member_id, "m_beef");
  assert.strictEqual(mvpRow.stat_value, 15);

  // Filter by week
  const modWk = h.GET({ action: "module", name: "alliance_star", week: "2026-12-07" });
  assert.strictEqual(modWk.awards.length, 1);
  assert.strictEqual(modWk.awards[0].award_key, "shining_star");

  // Test ocr_extract category: "alliance_star"
  h.setFetchResponder(() => ({
    getResponseCode: () => 200,
    getContentText: () => JSON.stringify({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              event_number: 32,
              event_date: "2026-12-13",
              awards: [
                { page: 1, award_key: "mvp", award_title: "MVP", member_name: "BEĖF", stat_value: 12, stat_text: "Earned 12 Performance Point(s) this week" },
              ],
            }),
          }],
        },
      }],
    }),
  }));
  const ocr = h.POST({
    action: "ocr_extract",
    secret: "adm1",
    category: "alliance_star",
    images: [{ mimeType: "image/jpeg", data: "AAAA" }],
  });
  assert.strictEqual(ocr.ok, true);
  assert.strictEqual(ocr.event_number, 32);
  assert.strictEqual(ocr.event_date, "2026-12-13");
  assert.strictEqual(ocr.awards.length, 1);
  assert.strictEqual(ocr.awards[0].member_name, "BEĖF");
});

test("replaceDate wipes only target date before saving & clear_date_data preserves Members profiles", () => {
  const h = makeHarness({ ADMIN_SECRET: "adm1" });
  h.POST({
    action: "import_sheet",
    secret: "adm1",
    sheet: "Members",
    headers: ["id", "current_name", "rank", "status", "power_level", "timezone", "location"],
    rows: [
      ["m1", "BEEF", "R4", "active", "164.3M", "UTC-5", "USA"],
      ["m2", "Makpy", "R4", "active", "150.0M", "UTC+1", "Poland"],
    ],
  });

  // Seed VS scores across two days
  h.POST({
    action: "sync_vs",
    secret: "adm1",
    date: "2026-12-18",
    entries: [
      { member_id: "m1", member_name: "BEEF", score: 10000000 },
      { member_id: "m2", member_name: "Makpy", score: 9000000 },
    ],
  });
  h.POST({
    action: "sync_vs",
    secret: "adm1",
    date: "2026-12-19",
    entries: [
      { member_id: "m1", member_name: "BEEF", score: 12000000 },
      { member_id: "m2", member_name: "Makpy", score: 11000000 },
      { member_id: "m_typo", member_name: "WrongOCRName", score: 5000000 },
    ],
  });

  // Replace 2026-12-19 with corrected list (WrongOCRName omitted)
  const repVs = h.POST({
    action: "sync_vs",
    secret: "adm1",
    date: "2026-12-19",
    replaceDate: true,
    entries: [
      { member_id: "m1", member_name: "BEEF", score: 15000000 },
    ],
  });
  assert.strictEqual(repVs.ok, true);
  assert.strictEqual(repVs.replacedDeleted, 3);
  assert.strictEqual(repVs.vs.inserted, 1);

  const vsRows = h.GET({ action: "data", sheet: "VSScores" }).data;
  const dec18 = vsRows.filter((r) => r.recorded_date === "2026-12-18");
  const dec19 = vsRows.filter((r) => r.recorded_date === "2026-12-19");
  assert.strictEqual(dec18.length, 2, "Previous day rows must remain untouched");
  assert.strictEqual(dec19.length, 1, "Replaced day should only contain new rows");
  assert.strictEqual(dec19[0].member_name, "BEEF");
  assert.strictEqual(Number(dec19[0].score), 15000000);

  // Sync members power snapshot on 2026-12-19, then clear_date_data for members
  h.POST({
    action: "sync_members",
    secret: "adm1",
    date: "2026-12-19",
    members: [
      { id: "m1", name: "BEEF", rank: "R4", power_level: "165.0M" },
      { id: "m2", name: "Makpy", rank: "R4", power_level: "151.0M" },
    ],
  });
  const clrMem = h.POST({
    action: "clear_date_data",
    secret: "adm1",
    category: "members",
    date: "2026-12-19",
  });
  assert.strictEqual(clrMem.ok, true);
  assert.strictEqual(clrMem.deleted, 2);

  // Members profiles (timezone, location) MUST remain completely intact!
  const memRows = h.GET({ action: "data", sheet: "Members" }).data;
  assert.strictEqual(memRows.length, 2);
  assert.strictEqual(memRows.find((m) => m.id === "m1").timezone, "UTC-5");
  const pwrRows = h.GET({ action: "data", sheet: "MemberPowerHistory" }).data;
  assert.strictEqual(pwrRows.length, 0);

  // Clear Alliance Star event date completely (all rows removed, header stays valid)
  h.POST({
    action: "sync_alliance_star",
    secret: "adm1",
    event_date: "2026-12-13",
    awards: [
      { award_key: "mvp", member_name: "BEEF", stat_value: 12 },
      { award_key: "good_helper", member_name: "Makpy", stat_value: 500 },
    ],
  });
  const clrStar = h.POST({
    action: "clear_date_data",
    secret: "adm1",
    category: "alliance_star",
    date: "2026-12-13",
  });
  assert.strictEqual(clrStar.ok, true);
  assert.strictEqual(clrStar.deleted, 2);
  assert.strictEqual(h.GET({ action: "module", name: "alliance_star" }).awards.length, 0);

  // Clear Donations and verify unauthorized call is rejected
  const unauth = h.POST({ action: "clear_date_data", secret: "wrong", category: "vs", date: "2026-12-18" });
  assert.strictEqual(unauth.ok, false);
  const clrVs = h.POST({ action: "clear_date_data", secret: "adm1", category: "vs", date: "2026-12-18" });
  assert.strictEqual(clrVs.ok, true);
  assert.strictEqual(clrVs.deleted, 2);
});

test("sync_members ignores unknown/N/A/0 power values so valid power is never overwritten", () => {
  const h = makeHarness({ ADMIN_SECRET: "adm1" });
  h.POST({
    action: "sync_members",
    secret: "adm1",
    date: "2026-12-21",
    members: [
      { name: "NEVAtheless", rank: "R3", power_level: "94.4M" },
      { name: "bobbydazzlerr", rank: "R3", power_level: "88.1M" },
    ],
  });
  h.POST({
    action: "sync_members",
    secret: "adm1",
    date: "2026-12-22",
    members: [
      { name: "NEVAtheless", rank: "R3", power_level: "0" },
      { name: "bobbydazzlerr", rank: "R3", power_level: "N/A" },
    ],
  });
  const mems = h.GET({ action: "data", sheet: "Members" }).data;
  assert.strictEqual(mems.find((m) => m.current_name === "NEVAtheless").power_level, "94.4M");
  assert.strictEqual(mems.find((m) => m.current_name === "bobbydazzlerr").power_level, "88.1M");
  const hist = h.GET({ action: "data", sheet: "MemberPowerHistory" }).data;
  assert.strictEqual(hist.length, 2, "0 and N/A snapshots must not be written to MemberPowerHistory");
});

console.log(`\n${passed} passed\n`);
