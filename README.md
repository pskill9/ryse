# [RYsE] Rise of Dominion — Server 2254 Alliance HQ

Alliance Headquarters & Admin Console for **[RYsE] Rise of Dominion** (Last War: Survival · Server 2254).
Static zero-build-step site hosted on GitHub Pages backed by Google Sheets + Google Apps Script + Web Push.

- **Public HQ:** `index.html` — Situation Board, Alliance Power Trajectory + Projection, Shoutouts & Live Alerts, Roster & Commander Dossier, Compare Commanders, Tier Breakdown, VS Performance, Donations & Kills, Marshall's Guard / Desert Storm / Zombie Siege, Train Schedules, Hive Map Viewer, Weekly Reports, and **Username-Tied Push Notifications**.
- **Admin Console:** `admin.html` — Password-protected (server-side `ADMIN_SECRET`), Quick Alerts, Shoutouts & Targeted Push Composer, **Push Subscriber Manager (Unlink / Delete / Prune Former / Direct Ping)**, **Phone OCR Smart Paste & Import**, Roster Mass Edit, Unmatched Names, Waiting List, Train Builder, Hive Map Editor, Violations, Excused Records, Hall of Fame, and Admin Audit Log.
- **Google Sheet:** `https://docs.google.com/spreadsheets/d/17wsaqQ9XOtc0tjGPsNRmKwSsSvZnp-EvEjkJ1wFUmgU/edit`

## Local Development & Testing

```bash
# Run Apps Script unit tests & WebCrypto push tests
node tools/test-backend.mjs
node push/test-encrypt.mjs

# Start local mock API + static server loaded with all 24 RYsE sheets
node tools/mock-api.mjs
# Public HQ: http://localhost:8787/index.html?api=http://localhost:8787/api
# Admin:     http://localhost:8787/admin.html?api=http://localhost:8787/api
```

## Google Apps Script Setup (`apps-script/Code.gs`)

1. Open Google Sheet `17wsaqQ9XOtc0tjGPsNRmKwSsSvZnp-EvEjkJ1wFUmgU` on `anubisconsultants@gmail.com`.
2. **Extensions → Apps Script** → paste `apps-script/Code.gs`.
3. **Project Settings → Script Properties**:
   - `ADMIN_SECRET` — password for `admin.html` and sync APIs
   - `VAPID_PUBLIC` — matches `config.js` `push.publicKey`
   - `VAPID_PRIVATE` — private key from `push/.vapid.json`
   - `VAPID_SUBJECT` — `mailto:anubisconsultants@gmail.com`
4. Run **`authorizePush()`** once in the editor and approve external request permissions.
5. **Deploy → New deployment → Web app** (*Execute as: Me*, *Who has access: Anyone*).
6. Copy the `/exec` URL into `config.js` (`apiUrl`), then run:
   ```bash
   node tools/upload-to-sheets.mjs "<WEB_APP_URL>" "<ADMIN_SECRET>"
   ```

## Phone OCR & External Sync API Reference (`POST <WEB_APP_URL>`)

All write/sync endpoints accept JSON body with `"secret": "<ADMIN_SECRET>"`:

- `sync_members`: `{ action, secret, date, members: [{ name, rank, power_level, status?, location?, timezone?, notes? }] }`
- `update_member`: `{ action, secret, id? | name?, location?, timezone?, notes?, rank?, status?, power_level?, profession? }`
- `sync_kills`: `{ action, secret, date, entries: [{ member_name, score }] }`
- `sync_thp`: `{ action, secret, date, entries: [{ member_name, total_hero_power }] }`
- `sync_vs`: `{ action, secret, date, competition_id?, entries: [{ member_name, score }] }`
- `sync_donations`: `{ action, secret, date, week_of?, entries: [{ member_name, amount }] }`
- `sync_exercise`: `{ action, secret, date, entries: [{ member_name, rank?, score }] }`
- `sync_zombie_siege`: `{ action, secret, date, total_waves?, entries: [{ member_name, waves_survived, is_perfect? }] }`
- `sync_desert_storm`: `{ action, secret, date, event?, scores?, assignments? }`
- `sync_trains`: `{ action, secret, rosters: [{ train_date, departure_time, train_name, conductor_name, vip_name }] }`
