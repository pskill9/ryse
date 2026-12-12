/**
 * Local development server running the REAL apps-script/Code.gs against
 * the full 24-sheet RYsE dataset (data-exports/ryse_all.json).
 *
 * Usage:
 *   node tools/mock-api.mjs
 * Then open index.html?api=http://localhost:8787 or admin.html?api=http://localhost:8787
 */
import http from "http";
import fs from "fs";
import vm from "vm";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const code = fs.readFileSync(path.join(rootDir, "apps-script/Code.gs"), "utf8");
const dataPath = path.join(rootDir, "data-exports/ryse_all.json");
const vapidPath = path.join(rootDir, "push/.vapid.json");
const vapid = fs.existsSync(vapidPath) ? JSON.parse(fs.readFileSync(vapidPath, "utf8")) : {
  publicKey: "", privateKey: "", subject: "mailto:anubisconsultants@gmail.com", adminSecret: "demo"
};

const sheets = new Map();
const props = new Map([
  ["ADMIN_SECRET", vapid.adminSecret || "demo"],
  ["VAPID_PUBLIC", vapid.publicKey || ""],
  ["VAPID_PRIVATE", vapid.privateKey || ""],
  ["VAPID_SUBJECT", vapid.subject || "mailto:anubisconsultants@gmail.com"],
]);

function makeSheet(name) {
  const grid = [];
  const sh = {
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
  console, Date, Math, JSON, Number, String, Boolean, Array, Object, RegExp, Error, parseFloat, parseInt, isNaN,
  Logger: { log: (...a) => console.log("[GAS]", ...a) },
  SpreadsheetApp: { openById: () => ss },
  PropertiesService: {
    getScriptProperties: () => ({
      getProperty: (k) => (props.has(k) ? props.get(k) : null),
      setProperty: (k, v) => props.set(k, v),
    }),
  },
  LockService: { getScriptLock: () => ({ waitLock: () => {}, releaseLock: () => {} }) },
  ContentService: {
    MimeType: { JSON: "application/json" },
    createTextOutput: (txt) => ({ _txt: txt, setMimeType() { return this; }, getContent() { return this._txt; } }),
  },
  Utilities: {
    formatDate: (d, _tz, fmt) => (fmt === "yyyy-MM-dd" ? d.toISOString().slice(0, 10) : d.toISOString()),
    base64DecodeWebSafe: (s) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64"),
  },
  UrlFetchApp: {
    fetchAll: (reqs) => reqs.map(() => ({ getResponseCode: () => 201, getContentText: () => "" })),
  },
};

vm.createContext(sandbox);
vm.runInContext(code, sandbox);

// Pre-load all 24 sheets
if (fs.existsSync(dataPath)) {
  const all = JSON.parse(fs.readFileSync(dataPath, "utf8"));
  for (const [name, { headers, rows }] of Object.entries(all)) {
    const sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    if (rows.length) sh.getRange(2, 1, rows.length, headers.length).setValues(rows);
  }
  console.log(`Loaded ${Object.keys(all).length} RYsE sheets into mock Apps Script`);
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

const PORT = Number(process.env.PORT || 8787);
const server = http.createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }

  const u = new URL(req.url, `http://localhost:${PORT}`);

  if (u.pathname === "/api" || u.pathname === "/exec" || u.searchParams.has("action") || req.method === "POST") {
    if (req.method === "POST") {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const raw = Buffer.concat(chunks).toString("utf8");
      const out = sandbox.doPost({ parameter: Object.fromEntries(u.searchParams), postData: { contents: raw } });
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(out.getContent());
      return;
    }
    const out = sandbox.doGet({ parameter: Object.fromEntries(u.searchParams) });
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(out.getContent());
    return;
  }

  // Also serve static files so http://localhost:8787/index.html works directly!
  let rel = u.pathname === "/" ? "/index.html" : u.pathname;
  const full = path.resolve(rootDir, "." + rel);
  if (!full.startsWith(rootDir) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    res.writeHead(404); res.end("Not found"); return;
  }
  const ext = path.extname(full);
  res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
  fs.createReadStream(full).pipe(res);
});

server.listen(PORT, () => {
  console.log(`RYsE mock API + static server running at http://localhost:${PORT}/`);
  console.log(`  Public HQ : http://localhost:${PORT}/index.html?api=http://localhost:${PORT}/api`);
  console.log(`  Admin     : http://localhost:${PORT}/admin.html?api=http://localhost:${PORT}/api`);
  console.log(`  Admin PW  : ${props.get("ADMIN_SECRET")}`);
});
