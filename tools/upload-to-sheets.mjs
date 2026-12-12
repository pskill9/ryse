/**
 * Uploads all 24 RYsE sheets from data-exports/ryse_all.json to Google Sheets
 * via the deployed Apps Script Web App (`import_sheet` endpoint).
 *
 * Usage:
 *   node tools/upload-to-sheets.mjs <WEB_APP_URL> [ADMIN_SECRET]
 */
import fs from "fs";

const url = process.argv[2];
const vapidFile = new URL("../push/.vapid.json", import.meta.url);
const saved = fs.existsSync(vapidFile) ? JSON.parse(fs.readFileSync(vapidFile, "utf8")) : {};
const secret = process.argv[3] || saved.adminSecret || process.env.ADMIN_SECRET;

if (!url || !secret) {
  console.error("Usage: node tools/upload-to-sheets.mjs <WEB_APP_URL> [ADMIN_SECRET]");
  process.exit(1);
}

const data = JSON.parse(fs.readFileSync(new URL("../data-exports/ryse_all.json", import.meta.url), "utf8"));
const CHUNK = 350;

async function postJson(body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify(body),
    redirect: "follow",
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Non-JSON response (${res.status}): ${text.slice(0, 300)}`);
  }
}

const names = Object.keys(data);
console.log(`Uploading ${names.length} sheets to ${url} ...\n`);

for (const name of names) {
  const { headers, rows } = data[name];
  if (!rows.length) {
    const r = await postJson({ action: "import_sheet", secret, sheet: name, headers, rows: [], mode: "replace" });
    console.log(`  ${name.padEnd(28)} -> ${r.ok ? "0 rows" : "ERROR: " + r.error}`);
    continue;
  }
  let written = 0;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK);
    const mode = i === 0 ? "replace" : "append";
    const r = await postJson({ action: "import_sheet", secret, sheet: name, headers, rows: slice, mode });
    if (!r.ok) {
      throw new Error(`Failed uploading ${name} chunk ${i}: ${r.error}`);
    }
    written += r.written;
  }
  console.log(`  ${name.padEnd(28)} -> ${written} / ${rows.length} rows`);
}

console.log("\nVerifying public bootstrap...");
const boot = await (await fetch(`${url}?action=bootstrap`)).json();
console.log("Bootstrap OK:", boot.ok, "| Alliance:", boot.alliance?.tag, "| Members:", boot.members?.length);
