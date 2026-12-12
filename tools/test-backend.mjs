/**
 * Runs the REAL apps-script/Code.gs inside an in-memory Google Apps Script harness.
 * Usage: node tools/test-backend.mjs
 */
import fs from "fs";
import vm from "vm";
import assert from "assert";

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
      formatDate: (d, _tz, fmt) => {
        const iso = d.toISOString();
        return fmt === "yyyy-MM-dd" ? iso.slice(0, 10) : iso;
      },
      base64DecodeWebSafe: (s) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64"),
    },
    UrlFetchApp: {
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

test("username-tied push subscribe, status, unlink, remove, and prune former", () => {
  const h = makeHarness({ ADMIN_SECRET: "s1", VAPID_PUBLIC: "pub", VAPID_PRIVATE: "priv" });
  h.POST({
    action: "import_sheet",
    secret: "s1",
    sheet: "Members",
    headers: ["id", "current_name", "rank", "status", "power_level"],
    rows: [
      ["m1", "Brattus", "R4", "active", "151.7M"],
      ["m2", "OldPlayer", "R3", "former", "80.0M"],
    ],
  });

  // Requires username
  const bad1 = h.POST({
    action: "push_subscribe",
    subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: "k1", auth: "a1" } },
  });
  assert.strictEqual(bad1.ok, false);

  // Rejects unknown host
  const bad2 = h.POST({
    action: "push_subscribe",
    username: "Brattus",
    subscription: { endpoint: "https://evil.example.com/push", keys: { p256dh: "k1", auth: "a1" } },
  });
  assert.strictEqual(bad2.ok, false);

  // Valid subscribe ties to memberId m1
  const sub1 = h.POST({
    action: "push_subscribe",
    username: "brattus",
    ua: "iPhone Safari",
    subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/dev1", keys: { p256dh: "k1", auth: "a1" } },
  });
  assert.strictEqual(sub1.ok, true);
  assert.strictEqual(sub1.created, true);
  assert.strictEqual(sub1.username, "Brattus");
  assert.strictEqual(sub1.memberId, "m1");

  // Second member (former)
  const sub2 = h.POST({
    action: "push_subscribe",
    username: "OldPlayer",
    subscription: { endpoint: "https://web.push.apple.com/dev2", keys: { p256dh: "k2", auth: "a2" } },
  });
  assert.strictEqual(sub2.ok, true);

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

  // Re-subscribe and remove by username
  h.POST({
    action: "push_subscribe",
    username: "Brattus",
    subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/dev3", keys: { p256dh: "k3", auth: "a3" } },
  });
  const rm = h.POST({ action: "push_remove", secret: "s1", username: "Brattus" });
  assert.strictEqual(rm.ok, true);
  assert.strictEqual(rm.removed, 1);
});

test("callout + single-send push_claim + push_relay + push_apply pruning", () => {
  const h = makeHarness({ ADMIN_SECRET: "s1" });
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
    username: "A",
    subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/live", keys: { p256dh: "k", auth: "a" } },
  });
  h.POST({
    action: "push_subscribe",
    username: "B",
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

console.log(`\n${passed} passed\n`);
