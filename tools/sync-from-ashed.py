#!/usr/bin/env python3
"""
Pulls the latest [RYsE] data from ashed.online and syncs it directly to
your live RYsE Google Sheet via the deployed Apps Script API, while
PRESERVING local member profile fields (location, timezone, notes, profession)
and any ExcusedRecords/Vacations added directly on RYsE HQ.

Usage:
  python3 tools/sync-from-ashed.py
"""
import os
import json
import urllib.request
import urllib.parse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VAPID_FILE = os.path.join(ROOT, "push", ".vapid.json")
SECRETS_FILE = os.path.join(ROOT, "tools", ".secrets.json")
CONFIG_FILE = os.path.join(ROOT, "config.js")
JSON_OUT = os.path.join(ROOT, "data-exports", "ryse_all.json")

APP_ID = "692b7e16a524fdd9dff3332d"
ALLIANCE_ID = "6a3b5906cb1a0ea204d1eb84"
ASHED_BASE = f"https://ashed.online/api/apps/{APP_ID}/entities"

ENTITIES = [
    ("Member", "Members"),
    ("VSScore", "VSScores"),
    ("VSCompetitionMeta", "VSCompetitionMeta"),
    ("Donation", "Donations"),
    ("KillScore", "KillScores"),
    ("DesertStormEvent", "DesertStormEvents"),
    ("DesertStormScore", "DesertStormScores"),
    ("DesertStormMapAssignment", "DesertStormMapAssignments"),
    ("ZombieSiegeEvent", "ZombieSiegeEvents"),
    ("ZombieSiegeScore", "ZombieSiegeScores"),
    ("AllianceExercise", "AllianceExercises"),
    ("AllianceExerciseScore", "AllianceExerciseScores"),
    ("TrainRoster", "TrainRosters"),
    ("Violation", "Violations"),
    ("ExcusedRecord", "ExcusedRecords"),
    ("AllianceTask", "AllianceTasks"),
    ("UnmatchedName", "UnmatchedNames"),
    ("WaitingListMember", "WaitingListMembers"),
    ("HiveMap", "HiveMaps"),
    ("WeeklyAllianceReport", "WeeklyAllianceReports"),
    ("WeeklyVSReport", "WeeklyVSReports"),
]

DROP_COLS = {"editors", "editors_v", "is_sample", "created_by_id"}
PRIORITY = [
    "member_name", "current_name", "rank", "status", "location", "timezone",
    "event_date", "competition_id", "recorded_date", "train_date", "departure_time",
    "train_name", "conductor_name", "vip_name", "team", "score", "amount", "kills",
    "waves_survived", "is_perfect", "power_level", "current_total_hero_power",
    "current_kills", "ranking", "mvp_member_name", "mvp_score", "total_waves",
    "stronghold_level", "violation_type_name", "notes", "created_date", "updated_date", "id"
]


def load_creds():
    vapid = json.load(open(VAPID_FILE))
    sec = json.load(open(SECRETS_FILE))
    # Extract apiUrl from config.js
    import re
    cfg_txt = open(CONFIG_FILE).read()
    m = re.search(r'apiUrl:\s*"([^"]+)"', cfg_txt)
    if not m:
        raise RuntimeError("Could not find apiUrl in config.js")
    return sec["ashedToken"], vapid["adminSecret"], m.group(1)


def ashed_headers(token):
    return {
        "Authorization": f"Bearer {token}",
        "Accept": "application/json",
        "Origin": "https://ashed.online",
        "Referer": "https://ashed.online/",
        "User-Agent": "LastWarAssistant/2.0",
    }


def fetch_ashed_all(token, entity_name):
    all_rows, seen = [], set()
    skip, limit = 0, 1000
    q = urllib.parse.quote(json.dumps({"alliance_id": ALLIANCE_ID}))
    hdrs = ashed_headers(token)
    while True:
        url = f"{ASHED_BASE}/{entity_name}?q={q}&limit={limit}&skip={skip}"
        req = urllib.request.Request(url, headers=hdrs)
        try:
            with urllib.request.urlopen(req, timeout=25) as resp:
                data = json.loads(resp.read().decode("utf-8"))
        except Exception as e:
            print(f"  WARN {entity_name}: {e}")
            return []
        if not isinstance(data, list) or not data:
            break
        added = 0
        for row in data:
            rid = row.get("id") or row.get("_id")
            if rid and rid in seen:
                continue
            if rid:
                seen.add(rid)
            all_rows.append(row)
            added += 1
        if len(data) < limit or added == 0:
            break
        skip += limit
    return all_rows


def gas_post(api_url, payload):
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        api_url,
        data=body,
        headers={"Content-Type": "text/plain;charset=utf-8"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.loads(resp.read().decode("utf-8"))


def gas_get(api_url, params):
    url = api_url + "?" + urllib.parse.urlencode(params)
    with urllib.request.urlopen(url, timeout=60) as resp:
        return json.loads(resp.read().decode("utf-8"))


def clean_cell(v):
    if v is None:
        return ""
    if isinstance(v, bool):
        return "True" if v else "False"
    if isinstance(v, (int, float)):
        return str(v)
    if isinstance(v, str):
        s = "".join(ch for ch in v if ord(ch) >= 32 or ch in "\t\n\r")
        return s[:49500]
    # Compact JSON avoids crossing Google Sheets' 50,000 char/cell limit (e.g. 30x30 HiveMaps tiles)
    s = json.dumps(v, ensure_ascii=False, separators=(",", ":"))
    return s[:49500]


def to_table(rows):
    seen, col_set = set(), []
    for r in rows:
        for k in r.keys():
            if k in DROP_COLS or k in seen:
                continue
            seen.add(k)
            col_set.append(k)
    cols = [c for c in PRIORITY if c in seen] + [c for c in col_set if c not in PRIORITY]
    data_rows = [[clean_cell(r.get(c)) for c in cols] for r in rows]
    return cols, data_rows


def main():
    ashed_token, admin_secret, api_url = load_creds()

    # 1. Read existing Google Sheet Members & ExcusedRecords to PRESERVE local edits!
    print("Reading existing Google Sheet data to preserve local countries, timezones, notes & vacations...")
    boot = gas_get(api_url, {"action": "bootstrap"})
    existing_members_by_id = {str(m.get("id")): m for m in (boot.get("members") or []) if m.get("id")}
    existing_excused = boot.get("excused") or []
    print(f"  Preserving local fields from {len(existing_members_by_id)} existing members and {len(existing_excused)} excused records.")

    sheets_bundle = {}

    # 2. Fetch Alliance record
    try:
        req = urllib.request.Request(f"{ASHED_BASE}/Alliance/{ALLIANCE_ID}", headers=ashed_headers(ashed_token))
        with urllib.request.urlopen(req, timeout=20) as resp:
            alliance_obj = json.loads(resp.read().decode("utf-8"))
        if isinstance(alliance_obj, dict):
            sheets_bundle["Alliance"] = [alliance_obj]
    except Exception as e:
        print("  WARN Alliance:", e)

    # 3. Fetch all entities from ashed.online
    raw_members = []
    for ent, label in ENTITIES:
        rows = fetch_ashed_all(ashed_token, ent)
        if not rows:
            continue
        if ent == "Member":
            raw_members = rows
            merged_members = []
            for r in rows:
                clean = {k: v for k, v in r.items() if not k.endswith("_history") and k != "squad_power_snapshots"}
                old = existing_members_by_id.get(str(clean.get("id")))
                if old:
                    # Preserve local location, timezone, notes, profession if already set on Google Sheet
                    for pf in ("location", "timezone", "notes", "profession"):
                        if old.get(pf) and not clean.get(pf):
                            clean[pf] = old[pf]
                        elif pf in ("location", "timezone") and old.get(pf):
                            # Always prefer our richer country-flag location & curated timezone
                            clean[pf] = old[pf]
                merged_members.append(clean)
            sheets_bundle[label] = merged_members
        elif ent == "ExcusedRecord":
            # Union merge: keep any locally-created vacations in Google Sheet not in Ashed
            ashed_ids = {str(r.get("id")) for r in rows if r.get("id")}
            local_only = [ex for ex in existing_excused if str(ex.get("id")) not in ashed_ids]
            sheets_bundle[label] = rows + local_only
        else:
            sheets_bundle[label] = rows
        print(f"  Fetched {label:28s}: {len(sheets_bundle[label])} rows")

    # 4. Flattened Power & THP History
    if raw_members:
        power_hist, thp_hist = [], []
        for m in raw_members:
            mid, name, rank, status = m.get("id", ""), m.get("current_name", ""), m.get("rank", ""), m.get("status", "")
            for h in (m.get("power_level_history") or []):
                if isinstance(h, dict):
                    power_hist.append({
                        "member_name": name, "rank": rank, "status": status,
                        "recorded_date": h.get("recorded_date", ""),
                        "power_level": h.get("value", h.get("power_level", "")),
                        "member_id": mid,
                    })
            for h in (m.get("total_hero_power_history") or []):
                if isinstance(h, dict):
                    thp_hist.append({
                        "member_name": name, "rank": rank, "status": status,
                        "recorded_date": h.get("recorded_date", ""),
                        "total_hero_power": h.get("value", h.get("total_hero_power", "")),
                        "member_id": mid,
                    })
        if power_hist:
            power_hist.sort(key=lambda x: (x["recorded_date"], x["member_name"]), reverse=True)
            sheets_bundle["MemberPowerHistory"] = power_hist
            print(f"  Built   {'MemberPowerHistory':28s}: {len(power_hist)} rows")
        if thp_hist:
            thp_hist.sort(key=lambda x: (x["recorded_date"], x["member_name"]), reverse=True)
            sheets_bundle["MemberTHPHistory"] = thp_hist
            print(f"  Built   {'MemberTHPHistory':28s}: {len(thp_hist)} rows")

    # Save local JSON snapshot (gitignored)
    os.makedirs(os.path.dirname(JSON_OUT), exist_ok=True)
    export_json = {}
    for name, rows in sheets_bundle.items():
        cols, data_rows = to_table(rows)
        export_json[name] = {"headers": cols, "rows": data_rows}
    with open(JSON_OUT, "w") as f:
        json.dump(export_json, f)

    # 5. Upload all sheets to Google Sheets via import_sheet
    print("\nUploading synced sheets to Google Spreadsheet...")
    CHUNK = 350
    for name, payload in export_json.items():
        headers, rows = payload["headers"], payload["rows"]
        written = 0
        if not rows:
            res = gas_post(api_url, {"action": "import_sheet", "secret": admin_secret, "sheet": name, "headers": headers, "rows": [], "mode": "replace"})
            print(f"  {name:28s} -> 0 rows ({res.get('ok')})")
            continue
        for i in range(0, len(rows), CHUNK):
            sl = rows[i:i + CHUNK]
            mode = "replace" if i == 0 else "append"
            res = gas_post(api_url, {"action": "import_sheet", "secret": admin_secret, "sheet": name, "headers": headers, "rows": sl, "mode": mode})
            if not res.get("ok"):
                raise RuntimeError(f"Failed uploading {name} chunk {i}: {res}")
            written += res.get("written", 0)
        print(f"  {name:28s} -> {written} / {len(rows)} rows")

    # 6. Verify live bootstrap
    after = gas_get(api_url, {"action": "bootstrap"})
    mems = after.get("members") or []
    with_loc = sum(1 for m in mems if m.get("location"))
    with_tz = sum(1 for m in mems if m.get("timezone"))
    print(f"\nSYNC COMPLETE! Members={len(mems)} | With Location={with_loc} | With Timezone={with_tz} | VS Weeks={after.get('latestSummary', {}).get('vsWeeks')}")


if __name__ == "__main__":
    main()
