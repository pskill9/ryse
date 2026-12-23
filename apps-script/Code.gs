/**
 * [RYsE] Rise of Dominion (Server 2254) — Google Apps Script Backend
 *
 * Bound Spreadsheet: 17wsaqQ9XOtc0tjGPsNRmKwSsSvZnp-EvEjkJ1wFUmgU
 * Account: anubisconsultants@gmail.com
 *
 * Script Properties required (Project Settings -> Script Properties):
 *   ADMIN_SECRET   - password for admin.html & Phone OCR sync APIs (fail-closed)
 *   VAPID_PUBLIC   - VAPID public key (matches config.js push.publicKey)
 *   VAPID_PRIVATE  - VAPID private key (base64url raw d scalar)
 *   VAPID_SUBJECT  - e.g. mailto:anubisconsultants@gmail.com
 *
 * One-time setup in Apps Script editor:
 *   1. Set the Script Properties above.
 *   2. Run authorizePush() once and approve external URL fetch permission.
 *   3. Deploy -> New deployment -> Web app (Execute as: Me, Who has access: Anyone).
 */

var SPREADSHEET_ID = '17wsaqQ9XOtc0tjGPsNRmKwSsSvZnp-EvEjkJ1wFUmgU';
var ALLIANCE_ID = '6a3b5906cb1a0ea204d1eb84';

// Tabs blocked from unauthenticated public GET endpoints.
var PRIVATE_SHEETS = [
  'Push Subs',
  'Admin Log',
  'Member Auth',
  'Violations',
  'WaitingListMembers',
  'UnmatchedNames',
  'AllianceTasks'
];

var MEMBER_AUTH_SHEET = 'Member Auth';
var MEMBER_AUTH_HEADERS = [
  'MemberId', 'Username', 'Salt', 'PinHash', 'ClaimedAt',
  'LastLogin', 'RevokedBefore', 'InviteToken', 'InviteExpires'
];
var MEMBER_TOKEN_TTL_SEC = 30 * 24 * 3600; // 30 days

// Fields stripped from public reads of specific tabs (e.g. collaborator emails).
var PUBLIC_STRIP_FIELDS = {
  'alliance': ['collaborators', 'viewers', 'owner_id', 'created_by']
};

var CALLOUT_SHEET = 'Shoutouts';
var CALLOUT_HEADERS = [
  'Id', 'Type', 'Commander', 'TargetType', 'TargetValue', 'Badge',
  'Message', 'Created', 'Expires', 'Author', 'Pushed', 'PushToken'
];

var HOF_SHEET = 'Hall of Fame';
var HOF_HEADERS = ['Id', 'Event', 'Week', 'Commander', 'Commendation', 'Notes', 'Created'];

var ADMIN_LOG_SHEET = 'Admin Log';
var ADMIN_LOG_HEADERS = ['Time', 'Event', 'Result', 'Detail'];

var PUSH_SHEET = 'Push Subs';
var PUSH_HEADERS = [
  'Id', 'Username', 'MemberId', 'Endpoint', 'P256dh', 'Auth',
  'Created', 'LastSeen', 'LastResult', 'Fails', 'Disabled', 'UnlinkedAt', 'UA'
];

var PUSH_HOSTS = [
  'fcm.googleapis.com',
  'web.push.apple.com',
  '.push.services.mozilla.com',
  '.notify.windows.com'
];
var PUSH_HEADER_ALLOW = ['Authorization', 'TTL', 'Urgency', 'Topic', 'Content-Encoding'];
var PUSH_MAX_ITEMS = 25;
var PUSH_MAX_BODY = 4300;
var PUSH_SUBS_MAX = 500;
var PUSH_ENDPOINT_MAX = 600;
var PUSH_KEY_MAX = 220;

// ============================================================
// ENTRYPOINTS
// ============================================================

function doGet(e) {
  try {
    var params = (e && e.parameter) ? e.parameter : {};
    var action = String(params.action || 'bootstrap').trim().toLowerCase();
    var ss = SpreadsheetApp.openById(SPREADSHEET_ID);

    if (action === 'bootstrap') return jsonResponse(getBootstrap(ss, params));
    if (action === 'power_history' || action === 'all') return jsonResponse(getPowerHistory(ss, params));
    if (action === 'module') return jsonResponse(getModule(ss, params));
    if (action === 'sheets') return jsonResponse(listSheets(ss));
    if (action === 'data') return jsonResponse(getData(ss, params));
    if (action === 'health') return jsonResponse({ ok: true, time: new Date().toISOString(), alliance: 'RYsE', server: '2254' });

    return jsonResponse({ ok: false, error: 'Unknown action: ' + action });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  try {
    var params = {};
    if (e && e.parameter) {
      for (var k in e.parameter) params[k] = e.parameter[k];
    }
    if (e && e.postData && e.postData.contents) {
      try {
        var body = JSON.parse(e.postData.contents);
        if (body && typeof body === 'object') {
          for (var b in body) params[b] = body[b];
        }
      } catch (ignore) {}
    }

    var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
    var action = String(params.action || '').trim().toLowerCase();

    // Public push subscription actions (no admin secret; endpoint allowlist + proof of ownership)
    if (action === 'push_subscribe') return jsonResponse(pushSubscribe(ss, params));
    if (action === 'push_unsubscribe') return jsonResponse(pushUnsubscribe(ss, params));
    if (action === 'push_status') return jsonResponse(pushStatus(ss, params));

    // Member self-service portal auth & profile endpoints (Join Code + Personal PIN -> signed token)
    if (action === 'member_lookup') return jsonResponse(memberLookup(ss, params));
    if (action === 'member_claim') return jsonResponse(memberClaim(ss, params));
    if (action === 'member_login') return jsonResponse(memberLogin(ss, params));
    if (action === 'member_me') return jsonResponse(memberMe(ss, params));
    if (action === 'member_update_profile') return jsonResponse(memberUpdateProfile(ss, params));
    if (action === 'member_push_remove') return jsonResponse(memberPushRemove(ss, params));

    // Admin member portal management
    if (action === 'admin_member_auth_list') return jsonResponse(adminMemberAuthList(ss, params));
    if (action === 'admin_member_invite') return jsonResponse(adminMemberInvite(ss, params));
    if (action === 'admin_member_reset') return jsonResponse(adminMemberReset(ss, params));
    if (action === 'admin_set_join_code') return jsonResponse(adminSetJoinCode(ss, params));
    if (action === 'admin_set_gemini_key') return jsonResponse(adminSetGeminiKey(ss, params));

    // Admin authentication check
    if (action === 'auth_check' || action === 'callout_check') return jsonResponse(checkAdminAuth(ss, params));

    // Admin callouts / shoutouts / alerts
    if (action === 'callout') return jsonResponse(postCallout(ss, params));
    if (action === 'callout_expire') return jsonResponse(expireCallout(ss, params));

    // Admin push management & relay
    if (action === 'push_key') return jsonResponse(pushKey(ss, params));
    if (action === 'push_list') return jsonResponse(pushList(ss, params));
    if (action === 'push_unlink') return jsonResponse(pushUnlink(ss, params));
    if (action === 'push_remove') return jsonResponse(pushRemove(ss, params));
    if (action === 'push_prune_former') return jsonResponse(pushPruneFormer(ss, params));
    if (action === 'push_claim') return jsonResponse(pushClaim(ss, params));
    if (action === 'push_relay') return jsonResponse(pushRelay(ss, params));
    if (action === 'push_apply') return jsonResponse(pushApplyResults(ss, params));

    // Admin data read/write & Phone OCR sync APIs
    if (action === 'admin_data') return jsonResponse(getAdminData(ss, params));
    if (action === 'entity_upsert') return jsonResponse(entityUpsert(ss, params));
    if (action === 'entity_bulk_upsert') return jsonResponse(entityBulkUpsert(ss, params));
    if (action === 'entity_delete') return jsonResponse(entityDelete(ss, params));
    if (action === 'import_sheet') return jsonResponse(importSheet(ss, params));

    // High-level Phone OCR / Ashed-compatible sync APIs
    if (action === 'ocr_extract') return jsonResponse(ocrExtract(ss, params));
    if (action === 'sync_members') return jsonResponse(syncMembers(ss, params));
    if (action === 'update_member') return jsonResponse(updateMember(ss, params));
    if (action === 'sync_kills') return jsonResponse(syncKills(ss, params));
    if (action === 'sync_thp') return jsonResponse(syncThp(ss, params));
    if (action === 'sync_vs') return jsonResponse(syncVs(ss, params));
    if (action === 'sync_donations') return jsonResponse(syncDonations(ss, params));
    if (action === 'sync_exercise') return jsonResponse(syncExercise(ss, params));
    if (action === 'sync_zombie_siege') return jsonResponse(syncZombieSiege(ss, params));
    if (action === 'sync_desert_storm') return jsonResponse(syncDesertStorm(ss, params));
    if (action === 'sync_trains') return jsonResponse(syncTrains(ss, params));
    if (action === 'sync_alliance_star') return jsonResponse(syncAllianceStar(ss, params));
    if (action === 'clear_date_data') return jsonResponse(clearDateData(ss, params));

    return jsonResponse({ ok: false, error: 'Unknown POST action: ' + action });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  }
}

// ============================================================
// HELPERS
// ============================================================

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function isPrivateSheet(name) {
  var n = String(name || '').trim().toLowerCase();
  for (var i = 0; i < PRIVATE_SHEETS.length; i++) {
    if (PRIVATE_SHEETS[i].toLowerCase() === n) return true;
  }
  return false;
}

function adminSecretOk(provided) {
  var want = '';
  try {
    var props = PropertiesService.getScriptProperties();
    want = props.getProperty('ADMIN_SECRET') || props.getProperty('CALLOUT_SECRET') || '';
  } catch (e) {
    return false;
  }
  want = String(want).trim();
  if (!want) return false; // fail closed
  return String(provided == null ? '' : provided).trim() === want;
}

function todayIso(ss) {
  var tz = (ss && ss.getSpreadsheetTimeZone()) || 'Etc/UTC';
  return Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
}

function makeId(prefix) {
  return (prefix || 'id') + '_' + new Date().getTime() + '_' + Math.floor(Math.random() * 1679616).toString(36);
}

/** Normalize a cell value cleanly (prevents Date timezone drift). */
function normalizeCell(val, ss) {
  if (val === null || val === undefined) return '';
  if (val instanceof Date) {
    var tz = (ss && ss.getSpreadsheetTimeZone()) || 'Etc/UTC';
    var h = val.getUTCHours(), m = val.getUTCMinutes(), s = val.getUTCSeconds();
    if (h === 0 && m === 0 && s === 0) {
      return Utilities.formatDate(val, tz, 'yyyy-MM-dd');
    }
    return val.toISOString();
  }
  return val;
}

/** Read a sheet into an array of objects keyed by header name. */
function readSheetObjects(ss, sheetName, stripFields) {
  var sh = ss.getSheetByName(sheetName);
  if (!sh) return [];
  var lastRow = sh.getLastRow();
  var lastCol = sh.getLastColumn();
  if (lastRow < 2 || lastCol < 1) return [];

  var values = sh.getRange(1, 1, lastRow, lastCol).getValues();
  var headers = values[0].map(function (h) { return String(h).trim(); });
  var stripMap = {};
  if (stripFields && stripFields.length) {
    for (var s = 0; s < stripFields.length; s++) stripMap[stripFields[s].toLowerCase()] = true;
  }

  var rows = [];
  for (var r = 1; r < values.length; r++) {
    var row = values[r];
    var obj = {};
    var nonEmpty = false;
    for (var c = 0; c < headers.length; c++) {
      var h = headers[c];
      if (!h) continue;
      if (stripMap[h.toLowerCase()]) continue;
      var v = normalizeCell(row[c], ss);
      if (v !== '') nonEmpty = true;
      obj[h] = v;
    }
    if (nonEmpty) rows.push(obj);
  }
  return rows;
}

function ensureSheetHeaders(sh, wanted) {
  var lastCol = sh.getLastColumn();
  var headers = [];
  if (sh.getLastRow() >= 1 && lastCol >= 1) {
    headers = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h).trim(); });
  }
  var changed = false;
  for (var i = 0; i < wanted.length; i++) {
    if (headers.indexOf(wanted[i]) === -1) {
      headers.push(wanted[i]);
      changed = true;
    }
  }
  if (changed || sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  }
  var map = {};
  for (var j = 0; j < headers.length; j++) map[headers[j]] = j;
  return { map: map, headers: headers, width: headers.length };
}

function getOrCreateSheet(ss, name, headers) {
  var sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  var info = headers && headers.length ? ensureSheetHeaders(sh, headers) : readHeaderInfo(sh);
  return { sheet: sh, info: info };
}

function readHeaderInfo(sh) {
  var lastCol = sh.getLastColumn();
  if (sh.getLastRow() < 1 || lastCol < 1) return { map: {}, headers: [], width: 0 };
  var headers = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h).trim(); });
  var map = {};
  for (var i = 0; i < headers.length; i++) map[headers[i]] = i;
  return { map: map, headers: headers, width: headers.length };
}

function setCellIfPresent(sh, map, row, header, value) {
  var idx = map[header];
  if (idx !== undefined) sh.getRange(row, idx + 1).setValue(value);
}

/** Parse compact power strings like "151.7M", "1.2B", "950.3K", or plain numbers. */
function parsePowerNumber(val) {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number') return isNaN(val) ? null : val;
  var s = String(val).trim().replace(/,/g, '').toUpperCase();
  var m = s.match(/^([0-9]*\.?[0-9]+)\s*([KMB])?$/);
  if (!m) {
    var n = Number(s);
    return isNaN(n) ? null : n;
  }
  var num = parseFloat(m[1]);
  var suf = m[2] || '';
  if (suf === 'K') return Math.round(num * 1e3);
  if (suf === 'M') return Math.round(num * 1e6);
  if (suf === 'B') return Math.round(num * 1e9);
  return num;
}

function normalizeNameKey(name) {
  return String(name || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function logAdmin(ss, event, result, detail) {
  try {
    var res = getOrCreateSheet(ss, ADMIN_LOG_SHEET, ADMIN_LOG_HEADERS);
    res.sheet.appendRow([
      new Date().toISOString(),
      String(event || ''),
      String(result || ''),
      String(detail == null ? '' : detail).slice(0, 240)
    ]);
  } catch (e) { /* best-effort */ }
}

function extractDateOnly(raw) {
  if (!raw) return '';
  var s = String(raw).trim();
  var m = s.match(/(\d{4})[-_.\/](\d{1,2})[-_.\/](\d{1,2})/);
  if (m) {
    return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  }
  return s.slice(0, 10);
}

function stripDiacritics(str) {
  var s = String(str || '');
  try { s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); } catch (e) {}
  return s;
}

function mondayOfWeek(dateStr) {
  var d = new Date(extractDateOnly(dateStr) + 'T12:00:00Z');
  if (isNaN(d.getTime())) return extractDateOnly(dateStr);
  var day = d.getUTCDay(); // 0=Sun..6=Sat
  var diff = (day === 0 ? -6 : 1 - day);
  d.setUTCDate(d.getUTCDate() + diff);
  return d.toISOString().slice(0, 10);
}

// ============================================================
// PUBLIC READ ENDPOINTS (GET)
// ============================================================

function listSheets(ss) {
  var sheets = ss.getSheets().filter(function (sh) {
    return !isPrivateSheet(sh.getName());
  }).map(function (sh) {
    return {
      name: sh.getName(),
      index: sh.getIndex(),
      rows: Math.max(0, sh.getLastRow() - 1),
      columns: sh.getLastColumn()
    };
  });
  return { ok: true, count: sheets.length, sheets: sheets };
}

function getData(ss, params) {
  var name = String(params.sheet || '').trim();
  if (!name) return { ok: false, error: 'sheet parameter is required' };
  if (isPrivateSheet(name)) {
    return { ok: false, error: 'Sheet not found: ' + name };
  }
  var sh = ss.getSheetByName(name);
  if (!sh) return { ok: false, error: 'Sheet not found: ' + name };

  var strip = PUBLIC_STRIP_FIELDS[name.toLowerCase()] || null;
  var rows = readSheetObjects(ss, name, strip);

  if (params.status) {
    var st = String(params.status).toLowerCase();
    rows = rows.filter(function (r) { return String(r.status || '').toLowerCase() === st; });
  }
  if (params.rank) {
    var rk = String(params.rank).toLowerCase();
    rows = rows.filter(function (r) { return String(r.rank || r.Rank || '').toLowerCase() === rk; });
  }
  if (params.member_id) {
    var mid = String(params.member_id);
    rows = rows.filter(function (r) { return String(r.member_id || r.id || '') === mid; });
  }
  if (params.member_name) {
    var mn = normalizeNameKey(params.member_name);
    rows = rows.filter(function (r) {
      return normalizeNameKey(r.member_name || r.current_name || r.Commander || '') === mn;
    });
  }
  if (params.date) {
    var dt = extractDateOnly(params.date);
    rows = rows.filter(function (r) {
      return extractDateOnly(r.recorded_date || r.event_date || r.train_date || '') === dt;
    });
  }
  if (params.week) {
    var wk = extractDateOnly(params.week);
    rows = rows.filter(function (r) {
      return extractDateOnly(r.week_of || r.week_start || r.competition_id || '') === wk;
    });
  }
  if (params.event_id) {
    var eid = String(params.event_id);
    rows = rows.filter(function (r) { return String(r.event_id || r.exercise_id || '') === eid; });
  }
  if (params.limit) {
    var lim = Number(params.limit);
    if (!isNaN(lim) && lim > 0) rows = rows.slice(0, lim);
  }

  return { ok: true, sheet: name, count: rows.length, data: rows };
}

/**
 * Single fast cold-load payload for index.html.
 * Returns Alliance config (sanitized), Members, Shoutouts, Hall of Fame,
 * ExcusedRecords, latest VS/Donation/Kill summaries, and available module metadata.
 */
function getBootstrap(ss, params) {
  var allianceRows = readSheetObjects(ss, 'Alliance', PUBLIC_STRIP_FIELDS['alliance']);
  var alliance = allianceRows.length ? allianceRows[0] : { tag: 'RYsE', name: 'Rise of Dominion', server_number: '2254' };
  var members = readSheetObjects(ss, 'Members');
  var shoutouts = readSheetObjects(ss, CALLOUT_SHEET);
  var hallOfFame = readSheetObjects(ss, HOF_SHEET);
  var excused = readSheetObjects(ss, 'ExcusedRecords');

  // Lightweight latest-week summaries for instant dashboard cards
  var vsScores = readSheetObjects(ss, 'VSScores');
  var vsWeeksSet = {};
  for (var i = 0; i < vsScores.length; i++) {
    var vDay = extractDateOnly(vsScores[i].competition_id || vsScores[i].recorded_date);
    var w = vDay ? mondayOfWeek(vDay) : '';
    if (w) vsWeeksSet[w] = true;
  }
  var vsWeeks = Object.keys(vsWeeksSet).sort().reverse();
  var latestVsWeek = vsWeeks.length ? vsWeeks[0] : '';
  var latestVsTotals = {};
  if (latestVsWeek) {
    for (var j = 0; j < vsScores.length; j++) {
      var r = vsScores[j];
      var rvDay = extractDateOnly(r.competition_id || r.recorded_date);
      var rw = rvDay ? mondayOfWeek(rvDay) : '';
      if (rw !== latestVsWeek) continue;
      var key = String(r.member_id || r.member_name);
      if (!latestVsTotals[key]) {
        latestVsTotals[key] = { member_id: r.member_id, member_name: r.member_name, byDay: {}, total: 0, days: 0 };
      }
      var sc = Number(r.score) || 0;
      if (!latestVsTotals[key].byDay[rvDay] || sc > latestVsTotals[key].byDay[rvDay]) {
        latestVsTotals[key].byDay[rvDay] = sc;
      }
    }
    for (var vk in latestVsTotals) {
      var daysObj = latestVsTotals[vk].byDay;
      var sum = 0, cnt = 0;
      for (var dk in daysObj) { sum += daysObj[dk]; cnt++; }
      latestVsTotals[vk].total = sum;
      latestVsTotals[vk].days = cnt;
      delete latestVsTotals[vk].byDay;
    }
  }

  var donations = readSheetObjects(ss, 'Donations');
  var donWeeksSet = {};
  for (var d = 0; d < donations.length; d++) {
    var dw = extractDateOnly(donations[d].week_of || mondayOfWeek(donations[d].recorded_date));
    if (dw) donWeeksSet[dw] = true;
  }
  var donWeeks = Object.keys(donWeeksSet).sort().reverse();
  var latestDonWeek = donWeeks.length ? donWeeks[0] : '';
  var latestDonTotals = {};
  if (latestDonWeek) {
    // Dedupe MAX per (member, recorded_date), then SUM across all days in latestDonWeek
    var donDayMax = {};
    for (var d2 = 0; d2 < donations.length; d2++) {
      var dr = donations[d2];
      var drw = extractDateOnly(dr.week_of || mondayOfWeek(dr.recorded_date));
      if (drw !== latestDonWeek) continue;
      var dkey = String(dr.member_id || dr.member_name);
      var recDt = extractDateOnly(dr.recorded_date) || latestDonWeek;
      var dk = dkey + '|' + recDt;
      var amt = Number(dr.amount) || 0;
      if (!donDayMax[dk] || amt > donDayMax[dk].amount) {
        donDayMax[dk] = { dkey: dkey, member_id: dr.member_id, member_name: dr.member_name, amount: amt, recorded_date: recDt };
      }
    }
    var dKeys = Object.keys(donDayMax);
    for (var d3 = 0; d3 < dKeys.length; d3++) {
      var item = donDayMax[dKeys[d3]];
      if (!latestDonTotals[item.dkey]) {
        latestDonTotals[item.dkey] = { member_id: item.member_id, member_name: item.member_name, amount: 0, recorded_date: '' };
      }
      latestDonTotals[item.dkey].amount += item.amount;
      if (!latestDonTotals[item.dkey].recorded_date || item.recorded_date > latestDonTotals[item.dkey].recorded_date) {
        latestDonTotals[item.dkey].recorded_date = item.recorded_date;
      }
    }
  }

  var exercises = readSheetObjects(ss, 'AllianceExercises');
  var dsEvents = readSheetObjects(ss, 'DesertStormEvents');
  var zsEvents = readSheetObjects(ss, 'ZombieSiegeEvents');
  var trains = readSheetObjects(ss, 'TrainRosters');

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    alliance: alliance,
    members: members,
    shoutouts: shoutouts,
    hallOfFame: hallOfFame,
    excused: excused,
    latestSummary: {
      vsWeek: latestVsWeek,
      vsWeeks: vsWeeks,
      vsByMember: Object.keys(latestVsTotals).map(function (k) { return latestVsTotals[k]; }),
      donWeek: latestDonWeek,
      donWeeks: donWeeks,
      donByMember: Object.keys(latestDonTotals).map(function (k) { return latestDonTotals[k]; }),
      exerciseCount: exercises.length,
      desertStormCount: dsEvents.length,
      zombieSiegeCount: zsEvents.length,
      trainCount: trains.length
    }
  };
}

/**
 * Compact columnar power & THP history for charts, movers, sparklines & projections.
 */
function getPowerHistory(ss, params) {
  var since = params.since ? extractDateOnly(params.since) : null;
  var limit = params.limit ? Number(params.limit) : 0;

  var powerRows = readSheetObjects(ss, 'MemberPowerHistory');
  var thpRows = readSheetObjects(ss, 'MemberTHPHistory');

  function buildColumnar(rows, valField) {
    var dateSet = {};
    for (var i = 0; i < rows.length; i++) {
      var dt = extractDateOnly(rows[i].recorded_date);
      if (!dt) continue;
      if (since && dt < since) continue;
      dateSet[dt] = true;
    }
    var dates = Object.keys(dateSet).sort();
    if (limit > 0 && dates.length > limit) dates = dates.slice(dates.length - limit);

    var dateIdx = {};
    for (var d = 0; d < dates.length; d++) dateIdx[dates[d]] = d;

    var byKey = {};
    for (var r = 0; r < rows.length; r++) {
      var row = rows[r];
      var rdt = extractDateOnly(row.recorded_date);
      var di = dateIdx[rdt];
      if (di === undefined) continue;
      var name = String(row.member_name || '').trim();
      var mid = String(row.member_id || '').trim();
      var key = mid || normalizeNameKey(name);
      if (!key) continue;

      var entry = byKey[key];
      if (!entry) {
        var arr = [];
        for (var z = 0; z < dates.length; z++) arr.push(null);
        entry = byKey[key] = {
          id: mid,
          name: name,
          rank: String(row.rank || ''),
          status: String(row.status || 'active'),
          values: arr
        };
      }
      if (name) entry.name = name;
      if (row.rank) entry.rank = String(row.rank);
      if (row.status) entry.status = String(row.status);
      var num = parsePowerNumber(row[valField]);
      if (num !== null && num > 0) entry.values[di] = num;
    }

    var out = [];
    for (var k in byKey) out.push(byKey[k]);
    return { dates: dates, members: out };
  }

  var pCol = buildColumnar(powerRows, 'power_level');
  var tCol = buildColumnar(thpRows, 'total_hero_power');

  return {
    ok: true,
    count: pCol.dates.length,
    dates: pCol.dates,
    members: pCol.members,
    thpDates: tCol.dates,
    thpMembers: tCol.members
  };
}

/** Pre-joined module endpoints for lazy-loaded public tabs. */
function getModule(ss, params) {
  var name = String(params.name || '').trim().toLowerCase();

  if (name === 'vs') {
    var scores = readSheetObjects(ss, 'VSScores');
    var meta = readSheetObjects(ss, 'VSCompetitionMeta');
    var reports = readSheetObjects(ss, 'WeeklyVSReports');
    var weekSet = {};
    for (var i = 0; i < scores.length; i++) {
      var vDay = extractDateOnly(scores[i].competition_id || scores[i].recorded_date);
      var wk = vDay ? mondayOfWeek(vDay) : '';
      if (wk) weekSet[wk] = true;
    }
    var weeks = Object.keys(weekSet).sort().reverse();
    var targetWeek = params.week ? extractDateOnly(params.week) : (weeks[0] || '');
    if (params.week && params.week !== 'all') {
      scores = scores.filter(function (s) {
        var vd = extractDateOnly(s.competition_id || s.recorded_date);
        return vd && mondayOfWeek(vd) === targetWeek;
      });
    }
    return { ok: true, module: 'vs', week: targetWeek, weeks: weeks, scores: scores, meta: meta, reports: reports };
  }

  if (name === 'donations') {
    var dScores = readSheetObjects(ss, 'Donations');
    var dWeeks = {};
    for (var j = 0; j < dScores.length; j++) {
      var dw = extractDateOnly(dScores[j].week_of || mondayOfWeek(dScores[j].recorded_date));
      if (dw) dWeeks[dw] = true;
    }
    var weeksList = Object.keys(dWeeks).sort().reverse();
    if (params.week && params.week !== 'all') {
      var tw = extractDateOnly(params.week);
      dScores = dScores.filter(function (s) {
        return extractDateOnly(s.week_of || mondayOfWeek(s.recorded_date)) === tw;
      });
    }
    return { ok: true, module: 'donations', weeks: weeksList, scores: dScores };
  }

  if (name === 'kills') {
    var kScores = readSheetObjects(ss, 'KillScores');
    var kDates = {};
    for (var k = 0; k < kScores.length; k++) {
      var kd = extractDateOnly(kScores[k].recorded_date);
      if (kd) kDates[kd] = true;
    }
    return { ok: true, module: 'kills', dates: Object.keys(kDates).sort().reverse(), scores: kScores };
  }

  if (name === 'exercise') {
    return {
      ok: true,
      module: 'exercise',
      events: readSheetObjects(ss, 'AllianceExercises'),
      scores: readSheetObjects(ss, 'AllianceExerciseScores')
    };
  }

  if (name === 'desert_storm') {
    return {
      ok: true,
      module: 'desert_storm',
      events: readSheetObjects(ss, 'DesertStormEvents'),
      scores: readSheetObjects(ss, 'DesertStormScores'),
      assignments: readSheetObjects(ss, 'DesertStormMapAssignments')
    };
  }

  if (name === 'zombie_siege') {
    return {
      ok: true,
      module: 'zombie_siege',
      events: readSheetObjects(ss, 'ZombieSiegeEvents'),
      scores: readSheetObjects(ss, 'ZombieSiegeScores')
    };
  }

  if (name === 'trains') {
    return { ok: true, module: 'trains', rosters: readSheetObjects(ss, 'TrainRosters') };
  }

  if (name === 'hive') {
    return { ok: true, module: 'hive', maps: readSheetObjects(ss, 'HiveMaps') };
  }

  if (name === 'reports') {
    return {
      ok: true,
      module: 'reports',
      alliance: readSheetObjects(ss, 'WeeklyAllianceReports'),
      vs: readSheetObjects(ss, 'WeeklyVSReports')
    };
  }

  if (name === 'alliance_star') {
    var allAwards = readSheetObjects(ss, ALLIANCE_STAR_SHEET).map(function (a) {
      return {
        id: String(a.id || ''),
        event_number: a.event_number !== '' && a.event_number !== undefined ? Number(a.event_number) : '',
        event_date: extractDateOnly(a.event_date),
        week_of: extractDateOnly(a.week_of) || (a.event_date ? mondayOfWeek(a.event_date) : ''),
        page: a.page !== '' && a.page !== undefined ? Number(a.page) : '',
        award_key: String(a.award_key || ''),
        award_title: String(a.award_title || ''),
        member_id: String(a.member_id || ''),
        member_name: String(a.member_name || ''),
        stat_value: a.stat_value !== '' && a.stat_value !== undefined && !isNaN(Number(a.stat_value)) ? Number(a.stat_value) : a.stat_value,
        stat_text: String(a.stat_text || ''),
        recorded_date: extractDateOnly(a.recorded_date)
      };
    });

    var dateSet = {}, weekSet = {};
    for (var asI = 0; asI < allAwards.length; asI++) {
      if (allAwards[asI].event_date) dateSet[allAwards[asI].event_date] = true;
      if (allAwards[asI].week_of) weekSet[allAwards[asI].week_of] = true;
    }
    var starDates = Object.keys(dateSet).sort().reverse();
    var starWeeks = Object.keys(weekSet).sort().reverse();

    var filteredAwards = allAwards;
    if (params.week && params.week !== 'all') {
      var wantWk = extractDateOnly(params.week);
      filteredAwards = filteredAwards.filter(function (a) { return a.week_of === wantWk; });
    }
    if (params.date && params.date !== 'all') {
      var wantDt = extractDateOnly(params.date);
      filteredAwards = filteredAwards.filter(function (a) { return a.event_date === wantDt; });
    }
    filteredAwards.sort(function (a, b) {
      if (b.event_date !== a.event_date) return b.event_date < a.event_date ? -1 : 1;
      return (Number(a.page) || 99) - (Number(b.page) || 99);
    });

    return {
      ok: true,
      module: 'alliance_star',
      dates: starDates,
      weeks: starWeeks,
      awards: filteredAwards
    };
  }

  return { ok: false, error: 'Unknown module: ' + name };
}

// ============================================================
// ADMIN AUTH & SHOUTOUTS / ALERTS
// ============================================================

function checkAdminAuth(ss, params) {
  var ok = adminSecretOk(params.secret);
  logAdmin(ss, 'login', ok ? 'ok' : 'denied', String(params.who || '').trim());
  return ok ? { ok: true } : { ok: false, error: 'unauthorized' };
}

function postCallout(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };

  var type = String(params.type || 'announcement').trim().toLowerCase();
  if (!/^[a-z][a-z0-9_-]{0,19}$/.test(type)) type = 'announcement';

  var message = String(params.message == null ? '' : params.message).trim();
  if (!message && type !== 'shoutout' && type !== 'announcement') message = 'Alert.';
  if (!message) return { ok: false, error: 'message is required' };

  var commander = String(params.commander == null ? '' : params.commander).trim();
  if (type === 'shoutout' && !commander) {
    return { ok: false, error: 'a shoutout needs a commander' };
  }

  var now = new Date();
  var mins = Number(params.minutes);
  var hours = Number(params.hours);
  var ms = 0;
  if (!isNaN(mins) && mins > 0) ms = mins * 60 * 1000;
  else if (!isNaN(hours) && hours > 0) ms = hours * 3600 * 1000;
  var expires = ms > 0 ? new Date(now.getTime() + ms) : null;

  var id = makeId('s');
  var res = getOrCreateSheet(ss, CALLOUT_SHEET, CALLOUT_HEADERS);
  var sh = res.sheet, cm = res.info;
  var row = [];
  for (var i = 0; i < cm.width; i++) row.push('');

  var valueFor = {
    'Id': id,
    'Type': type,
    'Commander': commander,
    'TargetType': String(params.targetType || 'all').trim(),
    'TargetValue': String(params.targetValue || '').trim(),
    'Badge': String(params.badge || '').trim(),
    'Message': message,
    'Created': now.toISOString(),
    'Expires': expires ? expires.toISOString() : '',
    'Author': String(params.author || '').trim()
  };
  for (var key in valueFor) {
    if (cm.map[key] !== undefined) row[cm.map[key]] = valueFor[key];
  }
  sh.appendRow(row);
  logAdmin(ss, 'callout', 'ok', type + ' ' + id);

  return {
    ok: true,
    id: id,
    type: type,
    commander: commander,
    badge: valueFor['Badge'],
    expires: expires ? expires.toISOString() : null,
    rowNumber: sh.getLastRow()
  };
}

function expireCallout(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };
  var id = String(params.id || '').trim();
  if (!id) return { ok: false, error: 'id is required' };

  var sh = ss.getSheetByName(CALLOUT_SHEET);
  if (!sh || sh.getLastRow() < 2) return { ok: false, error: 'no callouts' };
  var info = readHeaderInfo(sh);
  var idCol = info.map['Id'], expCol = info.map['Expires'];
  if (idCol === undefined || expCol === undefined) return { ok: false, error: 'missing Id/Expires columns' };

  var ids = sh.getRange(2, idCol + 1, sh.getLastRow() - 1, 1).getValues();
  for (var r = 0; r < ids.length; r++) {
    if (String(ids[r][0]).trim() === id) {
      var stamp = new Date().toISOString();
      sh.getRange(r + 2, expCol + 1).setValue(stamp);
      logAdmin(ss, 'callout_expire', 'ok', id);
      return { ok: true, id: id, expires: stamp, rowNumber: r + 2 };
    }
  }
  return { ok: false, error: 'id not found: ' + id };
}

// ============================================================
// USERNAME-TIED PUSH SUBSCRIPTIONS & RELAY
// ============================================================

function pushHostAllowed(endpoint) {
  var m = String(endpoint || '').match(/^https:\/\/([^\/\?#]+)/i);
  if (!m) return false;
  var host = m[1].toLowerCase();
  for (var i = 0; i < PUSH_HOSTS.length; i++) {
    var want = PUSH_HOSTS[i];
    if (want.charAt(0) === '.') {
      if (host.length > want.length && host.slice(-want.length) === want) return true;
    } else if (host === want) {
      return true;
    }
  }
  return false;
}

function pushFindRow(sh, info, endpoint) {
  if (sh.getLastRow() < 2) return 0;
  var col = info.map['Endpoint'];
  if (col === undefined) return 0;
  var values = sh.getRange(2, col + 1, sh.getLastRow() - 1, 1).getValues();
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][0]).trim() === endpoint) return i + 2;
  }
  return 0;
}

function pushFindRowById(sh, info, id) {
  if (sh.getLastRow() < 2) return 0;
  var col = info.map['Id'];
  if (col === undefined) return 0;
  var values = sh.getRange(2, col + 1, sh.getLastRow() - 1, 1).getValues();
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][0]).trim() === id) return i + 2;
  }
  return 0;
}

/** Resolve a username against Members tab (active preferred, supports previous_names & diacritics). */
function resolveMemberRecord(ss, username, explicitMemberId) {
  var members = readSheetObjects(ss, 'Members');
  var targetKey = normalizeNameKey(username);
  var targetAscii = normalizeNameKey(stripDiacritics(username));
  var byId = null, activeMatch = null, anyMatch = null, diacriticMatch = null;

  for (var i = 0; i < members.length; i++) {
    var m = members[i];
    if (explicitMemberId && String(m.id || '') === String(explicitMemberId)) byId = m;
    var isActive = String(m.status || '').toLowerCase() === 'active';
    var mk = normalizeNameKey(m.current_name);
    if (targetKey && mk === targetKey) {
      if (isActive) activeMatch = m;
      else if (!anyMatch) anyMatch = m;
      continue;
    }
    if (targetAscii && normalizeNameKey(stripDiacritics(m.current_name)) === targetAscii) {
      if (isActive || !diacriticMatch) diacriticMatch = m;
      continue;
    }
    if (targetKey && m.previous_names) {
      try {
        var prevs = JSON.parse(String(m.previous_names));
        if (Array.isArray(prevs)) {
          for (var p = 0; p < prevs.length; p++) {
            if (normalizeNameKey(prevs[p]) === targetKey || (targetAscii && normalizeNameKey(stripDiacritics(prevs[p])) === targetAscii)) {
              if (isActive || !diacriticMatch) diacriticMatch = m;
              break;
            }
          }
        }
      } catch (e) {}
    }
  }
  return activeMatch || byId || diacriticMatch || anyMatch || null;
}

/** Public: register or update a push subscription tied to a commander username. */
function pushSubscribe(ss, params) {
  var sub = params.subscription || {};
  var keys = sub.keys || {};
  var endpoint = String(sub.endpoint == null ? '' : sub.endpoint).trim();
  var p256dh = String(keys.p256dh == null ? '' : keys.p256dh).trim();
  var auth = String(keys.auth == null ? '' : keys.auth).trim();
  var username = String(params.username == null ? '' : params.username).trim().slice(0, 80);

  if (!endpoint || !p256dh || !auth) {
    return { ok: false, error: 'subscription must have endpoint, keys.p256dh, and keys.auth' };
  }
  // Push subscriptions are locked behind Member Profile Portal authentication
  // so no one can subscribe under another commander's username.
  var authUser = params.token ? verifyMemberToken(ss, params.token) : null;
  if (!authUser || !authUser.ok) {
    return { ok: false, error: 'Sign in at Member Profile Portal (portal.html) to enable push notifications' };
  }
  username = authUser.username;
  params.memberId = authUser.memberId;
  if (!pushHostAllowed(endpoint)) {
    return { ok: false, error: 'endpoint is not a recognised push service' };
  }
  if (endpoint.length > PUSH_ENDPOINT_MAX || p256dh.length > PUSH_KEY_MAX || auth.length > PUSH_KEY_MAX) {
    return { ok: false, error: 'subscription fields are too long' };
  }

  var matched = resolveMemberRecord(ss, username, params.memberId);
  var canonicalName = matched ? String(matched.current_name || username) : username;
  var memberId = matched ? String(matched.id || '') : String(params.memberId || '').trim();

  var res = getOrCreateSheet(ss, PUSH_SHEET, PUSH_HEADERS);
  var sh = res.sheet, info = res.info;

  var replaces = String(params.replaces == null ? '' : params.replaces).trim();
  if (replaces && replaces !== endpoint) {
    var oldRow = pushFindRow(sh, info, replaces);
    if (oldRow) sh.deleteRow(oldRow);
    info = readHeaderInfo(sh);
  }

  var now = new Date().toISOString();
  var row = pushFindRow(sh, info, endpoint);

  if (row) {
    setCellIfPresent(sh, info.map, row, 'Username', canonicalName);
    setCellIfPresent(sh, info.map, row, 'MemberId', memberId);
    setCellIfPresent(sh, info.map, row, 'P256dh', p256dh);
    setCellIfPresent(sh, info.map, row, 'Auth', auth);
    setCellIfPresent(sh, info.map, row, 'LastSeen', now);
    setCellIfPresent(sh, info.map, row, 'Fails', 0);
    setCellIfPresent(sh, info.map, row, 'Disabled', '');
    setCellIfPresent(sh, info.map, row, 'UnlinkedAt', '');
    if (params.ua) setCellIfPresent(sh, info.map, row, 'UA', String(params.ua).slice(0, 180));
    logAdmin(ss, 'push_subscribe', 'ok', 'updated ' + canonicalName + ' (row ' + row + ')');
    return { ok: true, created: false, username: canonicalName, memberId: memberId, rowNumber: row };
  }

  if (sh.getLastRow() - 1 >= PUSH_SUBS_MAX) {
    logAdmin(ss, 'push_subscribe', 'denied', 'table full');
    return { ok: false, error: 'subscription list is full' };
  }

  var id = makeId('p');
  var vals = {
    'Id': id,
    'Username': canonicalName,
    'MemberId': memberId,
    'Endpoint': endpoint,
    'P256dh': p256dh,
    'Auth': auth,
    'Created': now,
    'LastSeen': now,
    'LastResult': '',
    'Fails': 0,
    'Disabled': '',
    'UnlinkedAt': '',
    'UA': String(params.ua || '').slice(0, 180)
  };
  var line = [];
  for (var i = 0; i < info.width; i++) line.push('');
  for (var k in vals) {
    if (info.map[k] !== undefined) line[info.map[k]] = vals[k];
  }
  sh.appendRow(line);
  logAdmin(ss, 'push_subscribe', 'ok', 'new ' + canonicalName + ' (row ' + sh.getLastRow() + ')');

  return { ok: true, created: true, id: id, username: canonicalName, memberId: memberId, rowNumber: sh.getLastRow() };
}

/** Public: unsubscribe own device using endpoint as proof of ownership. */
function pushUnsubscribe(ss, params) {
  var endpoint = String(params.endpoint || '').trim();
  if (!endpoint) return { ok: false, error: 'endpoint is required' };

  var sh = ss.getSheetByName(PUSH_SHEET);
  if (!sh || sh.getLastRow() < 2) return { ok: true, removed: false };
  var info = readHeaderInfo(sh);
  var row = pushFindRow(sh, info, endpoint);
  if (!row) return { ok: true, removed: false };

  sh.deleteRow(row);
  logAdmin(ss, 'push_unsubscribe', 'ok', 'row ' + row);
  return { ok: true, removed: true };
}

/** Public: check own device status (detects admin unlink/removal). */
function pushStatus(ss, params) {
  var endpoint = String(params.endpoint || '').trim();
  if (!endpoint) return { ok: false, error: 'endpoint is required' };

  var sh = ss.getSheetByName(PUSH_SHEET);
  if (!sh || sh.getLastRow() < 2) {
    return { ok: true, found: false, subscribed: false, username: '', memberId: '', unlinked: false, disabled: '' };
  }
  var info = readHeaderInfo(sh);
  var row = pushFindRow(sh, info, endpoint);
  if (!row) {
    return { ok: true, found: false, subscribed: false, username: '', memberId: '', unlinked: false, disabled: '' };
  }

  var vals = sh.getRange(row, 1, 1, info.width).getValues()[0];
  var username = info.map['Username'] !== undefined ? String(vals[info.map['Username']] || '').trim() : '';
  var memberId = info.map['MemberId'] !== undefined ? String(vals[info.map['MemberId']] || '').trim() : '';
  var disabled = info.map['Disabled'] !== undefined ? String(vals[info.map['Disabled']] || '').trim() : '';
  var unlinkedAt = info.map['UnlinkedAt'] !== undefined ? String(vals[info.map['UnlinkedAt']] || '').trim() : '';

  return {
    ok: true,
    found: true,
    subscribed: !disabled && !!username,
    username: username,
    memberId: memberId,
    unlinked: !!unlinkedAt && !username,
    disabled: disabled
  };
}

/** Admin: list push subscribers enriched with member rank & active status. */
function pushList(ss, params) {
  if (!adminSecretOk(params.secret)) {
    logAdmin(ss, 'push_list', 'denied', '');
    return { ok: false, error: 'unauthorized' };
  }

  var sh = ss.getSheetByName(PUSH_SHEET);
  if (!sh || sh.getLastRow() < 2) return { ok: true, count: 0, activeCount: 0, subs: [] };

  var info = readHeaderInfo(sh);
  var values = sh.getRange(2, 1, sh.getLastRow() - 1, info.width).getValues();
  var includeDisabled = !!params.includeDisabled;

  // Build quick lookup from Members
  var members = readSheetObjects(ss, 'Members');
  var byId = {}, byName = {};
  for (var m = 0; m < members.length; m++) {
    if (members[m].id) byId[String(members[m].id)] = members[m];
    if (members[m].current_name) byName[normalizeNameKey(members[m].current_name)] = members[m];
  }

  var subs = [];
  var activeCount = 0;
  for (var i = 0; i < values.length; i++) {
    var r = values[i];
    var disabled = info.map['Disabled'] !== undefined ? String(r[info.map['Disabled']] || '').trim() : '';
    var endpoint = info.map['Endpoint'] !== undefined ? String(r[info.map['Endpoint']] || '').trim() : '';
    if (!endpoint) continue;

    var username = info.map['Username'] !== undefined ? String(r[info.map['Username']] || '').trim() : '';
    var memberId = info.map['MemberId'] !== undefined ? String(r[info.map['MemberId']] || '').trim() : '';
    var unlinkedAt = info.map['UnlinkedAt'] !== undefined ? String(r[info.map['UnlinkedAt']] || '').trim() : '';
    var member = (memberId && byId[memberId]) || (username && byName[normalizeNameKey(username)]) || null;

    var isLive = !disabled && !!username;
    if (isLive) activeCount++;
    if (!includeDisabled && !isLive) continue;

    subs.push({
      id: info.map['Id'] !== undefined ? String(r[info.map['Id']] || '') : '',
      username: username,
      memberId: memberId || (member ? String(member.id || '') : ''),
      memberStatus: member ? String(member.status || '') : (username ? 'unknown' : 'unlinked'),
      memberRank: member ? String(member.rank || '') : '',
      created: info.map['Created'] !== undefined ? String(r[info.map['Created']] || '') : '',
      lastSeen: info.map['LastSeen'] !== undefined ? String(r[info.map['LastSeen']] || '') : '',
      lastResult: info.map['LastResult'] !== undefined ? r[info.map['LastResult']] : '',
      fails: info.map['Fails'] !== undefined ? Number(r[info.map['Fails']] || 0) : 0,
      disabled: disabled,
      unlinkedAt: unlinkedAt,
      ua: info.map['UA'] !== undefined ? String(r[info.map['UA']] || '') : '',
      endpoint: endpoint,
      keys: {
        p256dh: info.map['P256dh'] !== undefined ? String(r[info.map['P256dh']] || '') : '',
        auth: info.map['Auth'] !== undefined ? String(r[info.map['Auth']] || '') : ''
      }
    });
  }

  return { ok: true, count: subs.length, activeCount: activeCount, subs: subs };
}

/** Admin: remove username association from a subscription (and pause delivery until re-linked). */
function pushUnlink(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };

  var id = String(params.id || '').trim();
  var endpoint = String(params.endpoint || '').trim();
  if (!id && !endpoint) return { ok: false, error: 'id or endpoint is required' };

  var sh = ss.getSheetByName(PUSH_SHEET);
  if (!sh || sh.getLastRow() < 2) return { ok: false, error: 'no subscriptions' };

  var info = ensureSheetHeaders(sh, PUSH_HEADERS);
  var row = id ? pushFindRowById(sh, info, id) : pushFindRow(sh, info, endpoint);
  if (!row) return { ok: false, error: 'subscription not found' };

  var oldUser = info.map['Username'] !== undefined ? String(sh.getRange(row, info.map['Username'] + 1).getValue() || '') : '';
  var now = new Date().toISOString();
  setCellIfPresent(sh, info.map, row, 'Username', '');
  setCellIfPresent(sh, info.map, row, 'MemberId', '');
  setCellIfPresent(sh, info.map, row, 'UnlinkedAt', now);
  setCellIfPresent(sh, info.map, row, 'Disabled', 'unlinked:' + now);

  logAdmin(ss, 'push_unlink', 'ok', (oldUser || id) + ' unlinked');
  return { ok: true, id: id, previousUsername: oldUser, unlinkedAt: now };
}

/** Admin: permanently delete a subscription by id, endpoint, or all devices for a username. */
function pushRemove(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };

  var id = String(params.id || '').trim();
  var endpoint = String(params.endpoint || '').trim();
  var username = String(params.username || '').trim();
  if (!id && !endpoint && !username) return { ok: false, error: 'id, endpoint, or username is required' };

  var sh = ss.getSheetByName(PUSH_SHEET);
  if (!sh || sh.getLastRow() < 2) return { ok: true, removed: 0 };

  var info = readHeaderInfo(sh);
  var removed = 0;

  if (id || endpoint) {
    var row = id ? pushFindRowById(sh, info, id) : pushFindRow(sh, info, endpoint);
    if (row) {
      sh.deleteRow(row);
      removed = 1;
    }
  } else if (username) {
    var target = normalizeNameKey(username);
    var uCol = info.map['Username'];
    if (uCol !== undefined) {
      var vals = sh.getRange(2, uCol + 1, sh.getLastRow() - 1, 1).getValues();
      for (var r = vals.length - 1; r >= 0; r--) {
        if (normalizeNameKey(vals[r][0]) === target) {
          sh.deleteRow(r + 2);
          removed++;
        }
      }
    }
  }

  logAdmin(ss, 'push_remove', 'ok', 'removed=' + removed + ' (' + (username || id || 'endpoint') + ')');
  return { ok: true, removed: removed };
}

/** Admin: remove or unlink subscriptions tied to former / inactive members. */
function pushPruneFormer(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };

  var mode = String(params.mode || 'delete').toLowerCase(); // 'delete' or 'unlink'
  var sh = ss.getSheetByName(PUSH_SHEET);
  if (!sh || sh.getLastRow() < 2) return { ok: true, pruned: 0, usernames: [] };

  var members = readSheetObjects(ss, 'Members');
  var activeById = {}, activeByName = {};
  for (var m = 0; m < members.length; m++) {
    if (String(members[m].status || '').toLowerCase() === 'active') {
      if (members[m].id) activeById[String(members[m].id)] = true;
      if (members[m].current_name) activeByName[normalizeNameKey(members[m].current_name)] = true;
    }
  }

  var info = ensureSheetHeaders(sh, PUSH_HEADERS);
  var values = sh.getRange(2, 1, sh.getLastRow() - 1, info.width).getValues();
  var prunedUsers = [];
  var now = new Date().toISOString();

  for (var r = values.length - 1; r >= 0; r--) {
    var rowVals = values[r];
    var uname = info.map['Username'] !== undefined ? String(rowVals[info.map['Username']] || '').trim() : '';
    var mid = info.map['MemberId'] !== undefined ? String(rowVals[info.map['MemberId']] || '').trim() : '';
    var isActive = (mid && activeById[mid]) || (uname && activeByName[normalizeNameKey(uname)]);
    if (!isActive) {
      prunedUsers.push(uname || '(unlinked)');
      if (mode === 'unlink') {
        setCellIfPresent(sh, info.map, r + 2, 'Username', '');
        setCellIfPresent(sh, info.map, r + 2, 'MemberId', '');
        setCellIfPresent(sh, info.map, r + 2, 'UnlinkedAt', now);
        setCellIfPresent(sh, info.map, r + 2, 'Disabled', 'former:' + now);
      } else {
        sh.deleteRow(r + 2);
      }
    }
  }

  logAdmin(ss, 'push_prune_former', 'ok', mode + ' ' + prunedUsers.length);
  return { ok: true, pruned: prunedUsers.length, usernames: prunedUsers };
}

function pushKey(ss, params) {
  if (!adminSecretOk(params.secret)) {
    logAdmin(ss, 'push_key', 'denied', String(params.who || ''));
    return { ok: false, error: 'unauthorized' };
  }
  var props = PropertiesService.getScriptProperties();
  var priv = String(props.getProperty('VAPID_PRIVATE') || '').trim();
  var pub = String(props.getProperty('VAPID_PUBLIC') || '').trim();
  var subject = String(props.getProperty('VAPID_SUBJECT') || '').trim();
  if (!priv || !pub) {
    return { ok: false, error: 'VAPID_PRIVATE / VAPID_PUBLIC are not set in Script Properties' };
  }
  logAdmin(ss, 'push_key', 'ok', String(params.who || ''));
  return { ok: true, publicKey: pub, privateKey: priv, subject: subject || 'mailto:anubisconsultants@gmail.com' };
}

function pushClaim(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };
  var id = String(params.calloutId || '').trim();
  if (!id) return { ok: false, error: 'calloutId is required' };

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (e) {
    return { ok: false, error: 'busy, try again' };
  }

  try {
    var res = getOrCreateSheet(ss, CALLOUT_SHEET, CALLOUT_HEADERS);
    var sh = res.sheet, cm = res.info;
    if (sh.getLastRow() < 2) return { ok: false, error: 'no callouts' };
    var idCol = cm.map['Id'], pushCol = cm.map['Pushed'], tokenCol = cm.map['PushToken'];
    var token = String(params.token || '').trim();

    var ids = sh.getRange(2, idCol + 1, sh.getLastRow() - 1, 1).getValues();
    for (var r = 0; r < ids.length; r++) {
      if (String(ids[r][0]).trim() !== id) continue;
      var row = r + 2;
      var already = String(sh.getRange(row, pushCol + 1).getValue() || '').trim();
      var by = tokenCol === undefined ? '' : String(sh.getRange(row, tokenCol + 1).getValue() || '').trim();

      if (already) {
        if (token && by && by === token) {
          logAdmin(ss, 'push_claim', 'retry', id);
          return { ok: true, claimed: true, pushedAt: already, repeat: true };
        }
        if (!params.force) {
          logAdmin(ss, 'push_claim', 'duplicate', id);
          return { ok: true, claimed: false, pushedAt: already };
        }
      }

      var stamp = new Date().toISOString();
      sh.getRange(row, pushCol + 1).setValue(stamp);
      if (tokenCol !== undefined) sh.getRange(row, tokenCol + 1).setValue(token);
      logAdmin(ss, 'push_claim', params.force ? 'forced' : 'ok', id);
      return { ok: true, claimed: true, pushedAt: stamp };
    }
    return { ok: false, error: 'id not found: ' + id };
  } finally {
    lock.releaseLock();
  }
}

function pushRelay(ss, params) {
  if (!adminSecretOk(params.secret)) {
    logAdmin(ss, 'push_relay', 'denied', '');
    return { ok: false, error: 'unauthorized' };
  }

  var items = params.items;
  if (!items || !items.length) return { ok: false, error: 'items is required' };
  if (items.length > PUSH_MAX_ITEMS) return { ok: false, error: 'too many items: ' + items.length };

  var requests = [], rejected = [];
  for (var i = 0; i < items.length; i++) {
    var it = items[i] || {};
    if (!pushHostAllowed(it.endpoint)) {
      rejected.push({ index: i, endpoint: String(it.endpoint || ''), status: 0, error: 'host not allowed' });
      continue;
    }
    if (!it.bodyB64 || String(it.bodyB64).length > PUSH_MAX_BODY) {
      rejected.push({ index: i, endpoint: it.endpoint, status: 0, error: 'body missing or too large' });
      continue;
    }
    var headers = {}, given = it.headers || {};
    for (var h = 0; h < PUSH_HEADER_ALLOW.length; h++) {
      var name = PUSH_HEADER_ALLOW[h];
      if (given[name] !== undefined && given[name] !== null && given[name] !== '') {
        headers[name] = String(given[name]);
      }
    }
    if (!headers['Authorization']) {
      rejected.push({ index: i, endpoint: it.endpoint, status: 0, error: 'missing Authorization' });
      continue;
    }
    if (!headers['TTL']) headers['TTL'] = '86400';

    requests.push({
      index: i,
      endpoint: it.endpoint,
      request: {
        url: it.endpoint,
        method: 'post',
        contentType: 'application/octet-stream',
        headers: headers,
        payload: Utilities.base64DecodeWebSafe(String(it.bodyB64)),
        muteHttpExceptions: true,
        followRedirects: false,
        validateHttpsCertificates: true
      }
    });
  }

  var results = [];
  if (requests.length) {
    var raw = requests.map(function (x) { return x.request; });
    var responses;
    try {
      responses = UrlFetchApp.fetchAll(raw);
    } catch (err) {
      var msg = String(err);
      if (msg.indexOf('permission') !== -1 || msg.indexOf('external_request') !== -1) {
        logAdmin(ss, 'push_relay', 'error', 'not authorized for external requests');
        return { ok: false, error: 'Run authorizePush() once in the Apps Script editor and approve permissions.' };
      }
      logAdmin(ss, 'push_relay', 'error', msg.slice(0, 180));
      return { ok: false, error: 'fetchAll failed: ' + msg };
    }
    for (var k = 0; k < responses.length; k++) {
      var code = responses[k].getResponseCode();
      var entry = { index: requests[k].index, endpoint: requests[k].endpoint, status: code };
      if (code < 200 || code > 299) entry.body = String(responses[k].getContentText() || '').slice(0, 300);
      results.push(entry);
    }
  }

  for (var j = 0; j < rejected.length; j++) results.push(rejected[j]);
  results.sort(function (a, b) { return a.index - b.index; });

  var sent = 0, gone = 0;
  for (var n = 0; n < results.length; n++) {
    if (results[n].status >= 200 && results[n].status <= 299) sent++;
    if (results[n].status === 404 || results[n].status === 410) gone++;
  }
  logAdmin(ss, 'push_relay', 'ok', sent + '/' + results.length + ' sent, ' + gone + ' gone');
  return { ok: true, sent: sent, gone: gone, count: results.length, results: results };
}

function pushApplyResults(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };
  var results = params.results || [];
  var sh = ss.getSheetByName(PUSH_SHEET);
  if (!sh || sh.getLastRow() < 2) return { ok: true, updated: 0, disabled: 0 };

  var info = readHeaderInfo(sh);
  var now = new Date().toISOString();
  var updated = 0, disabled = 0;

  for (var i = 0; i < results.length; i++) {
    var r = results[i] || {};
    var row = pushFindRow(sh, info, String(r.endpoint || '').trim());
    if (!row) continue;
    var status = Number(r.status);
    setCellIfPresent(sh, info.map, row, 'LastResult', status);

    if (status >= 200 && status <= 299) {
      setCellIfPresent(sh, info.map, row, 'LastSeen', now);
      setCellIfPresent(sh, info.map, row, 'Fails', 0);
      updated++;
    } else if (status === 404 || status === 410) {
      setCellIfPresent(sh, info.map, row, 'Disabled', 'gone:' + now);
      disabled++;
    } else if (status !== 429) {
      var col = info.map['Fails'];
      var fails = col === undefined ? 0 : Number(sh.getRange(row, col + 1).getValue() || 0);
      fails = (isNaN(fails) ? 0 : fails) + 1;
      setCellIfPresent(sh, info.map, row, 'Fails', fails);
      if (fails >= 5) {
        setCellIfPresent(sh, info.map, row, 'Disabled', 'fails:' + now);
        disabled++;
      }
      updated++;
    }
  }
  logAdmin(ss, 'push_apply', 'ok', updated + ' updated, ' + disabled + ' disabled');
  return { ok: true, updated: updated, disabled: disabled };
}

// ============================================================
// ADMIN CRUD & BULK IMPORT
// ============================================================

function getAdminData(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };
  var name = String(params.sheet || '').trim();
  if (!name) return { ok: false, error: 'sheet is required' };
  if (name.toLowerCase() === PUSH_SHEET.toLowerCase()) {
    return pushList(ss, { secret: params.secret, includeDisabled: true });
  }
  var sh = ss.getSheetByName(name);
  if (!sh) return { ok: true, sheet: name, count: 0, data: [] };
  var rows = readSheetObjects(ss, name);
  if (params.limit) {
    var lim = Number(params.limit);
    if (!isNaN(lim) && lim > 0) rows = rows.slice(-lim);
  }
  return { ok: true, sheet: name, count: rows.length, data: rows };
}

function entityUpsert(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };
  return entityBulkUpsert(ss, {
    secret: params.secret,
    sheet: params.sheet,
    records: [params.record || {}],
    keyField: params.keyField
  });
}

function entityBulkUpsert(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };
  var sheetName = String(params.sheet || '').trim();
  var records = params.records || [];
  if (!sheetName) return { ok: false, error: 'sheet is required' };
  if (!records.length) return { ok: true, sheet: sheetName, inserted: 0, updated: 0, ids: [] };

  // Collect all headers across incoming records
  var sh = ss.getSheetByName(sheetName);
  if (!sh) sh = ss.insertSheet(sheetName);

  var wanted = [];
  var existingInfo = readHeaderInfo(sh);
  if (existingInfo.headers.length) wanted = existingInfo.headers.slice();
  for (var i = 0; i < records.length; i++) {
    for (var k in records[i]) {
      if (wanted.indexOf(k) === -1) wanted.push(k);
    }
  }
  if (wanted.indexOf('id') === -1 && wanted.indexOf('Id') === -1) wanted.push('id');
  var info = ensureSheetHeaders(sh, wanted);

  var idField = params.keyField || (info.map['id'] !== undefined ? 'id' : (info.map['Id'] !== undefined ? 'Id' : 'id'));
  var idCol = info.map[idField];

  // Read existing rows once
  var lastRow = sh.getLastRow();
  var existingRows = lastRow >= 2 ? sh.getRange(2, 1, lastRow - 1, info.width).getValues() : [];
  var rowIndexById = {};
  if (idCol !== undefined) {
    for (var r = 0; r < existingRows.length; r++) {
      var rid = String(existingRows[r][idCol] || '').trim();
      if (rid) rowIndexById[rid] = r;
    }
  }

  var now = new Date().toISOString();
  var inserted = 0, updated = 0, ids = [];
  var toAppend = [];
  var dirty = false;

  for (var j = 0; j < records.length; j++) {
    var rec = records[j] || {};
    var keyVal = String(rec[idField] || '').trim();
    if (!keyVal && idField.toLowerCase() === 'id') {
      keyVal = makeId(sheetName.slice(0, 3).toLowerCase());
      rec[idField] = keyVal;
    }
    if (info.map['alliance_id'] !== undefined && !rec.alliance_id) rec.alliance_id = ALLIANCE_ID;
    if (info.map['updated_date'] !== undefined) rec.updated_date = now;

    var existingIdx = keyVal ? rowIndexById[keyVal] : undefined;
    if (existingIdx !== undefined) {
      var targetRow = existingRows[existingIdx];
      while (targetRow.length < info.width) targetRow.push('');
      for (var f in rec) {
        var cIdx = info.map[f];
        if (cIdx !== undefined && rec[f] !== undefined) {
          targetRow[cIdx] = typeof rec[f] === 'object' && rec[f] !== null ? JSON.stringify(rec[f]) : rec[f];
        }
      }
      updated++;
      dirty = true;
    } else {
      if (info.map['created_date'] !== undefined && !rec.created_date) rec.created_date = now;
      if (info.map['Created'] !== undefined && !rec.Created) rec.Created = now;
      var newRow = [];
      for (var c = 0; c < info.width; c++) newRow.push('');
      for (var f2 in rec) {
        var cIdx2 = info.map[f2];
        if (cIdx2 !== undefined && rec[f2] !== undefined) {
          newRow[cIdx2] = typeof rec[f2] === 'object' && rec[f2] !== null ? JSON.stringify(rec[f2]) : rec[f2];
        }
      }
      toAppend.push(newRow);
      if (keyVal) rowIndexById[keyVal] = -1;
      inserted++;
    }
    ids.push(keyVal);
  }

  if (dirty && existingRows.length) {
    sh.getRange(2, 1, existingRows.length, info.width).setValues(existingRows);
  }
  if (toAppend.length) {
    var startRow = sh.getLastRow() + 1;
    var rng = sh.getRange(startRow, 1, toAppend.length, info.width);
    rng.setNumberFormat('@');
    rng.setValues(toAppend);
  }

  logAdmin(ss, 'entity_upsert', 'ok', sheetName + ' +' + inserted + ' ~' + updated);
  return { ok: true, sheet: sheetName, inserted: inserted, updated: updated, ids: ids };
}

function entityDelete(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };
  var sheetName = String(params.sheet || '').trim();
  var id = String(params.id || '').trim();
  if (!sheetName || !id) return { ok: false, error: 'sheet and id are required' };

  var sh = ss.getSheetByName(sheetName);
  if (!sh || sh.getLastRow() < 2) return { ok: true, deleted: false };
  var info = readHeaderInfo(sh);
  var idCol = info.map['id'] !== undefined ? info.map['id'] : info.map['Id'];
  if (idCol === undefined) return { ok: false, error: 'sheet has no id column' };

  var ids = sh.getRange(2, idCol + 1, sh.getLastRow() - 1, 1).getValues();
  for (var r = ids.length - 1; r >= 0; r--) {
    if (String(ids[r][0]).trim() === id) {
      sh.deleteRow(r + 2);
      logAdmin(ss, 'entity_delete', 'ok', sheetName + ' ' + id);
      return { ok: true, deleted: true, id: id };
    }
  }
  return { ok: true, deleted: false, id: id };
}

/**
 * Bulk sheet migration endpoint (used to upload all 24 historical Ashed sheets cleanly).
 * Stores cells with plain-text format ('@') so ISO dates & IDs never mutate.
 */
function importSheet(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };
  var sheetName = String(params.sheet || '').trim();
  var headers = params.headers || [];
  var rows = params.rows || [];
  var mode = String(params.mode || 'replace').toLowerCase();
  if (!sheetName) return { ok: false, error: 'sheet is required' };

  var sh = ss.getSheetByName(sheetName);
  if (!sh) sh = ss.insertSheet(sheetName);

  if (mode === 'replace') {
    sh.clear();
    if (headers.length) {
      var hRng = sh.getRange(1, 1, 1, headers.length);
      hRng.setNumberFormat('@');
      hRng.setValues([headers]);
      sh.setFrozenRows(1);
    }
  } else if (sh.getLastRow() === 0 && headers.length) {
    var hRng2 = sh.getRange(1, 1, 1, headers.length);
    hRng2.setNumberFormat('@');
    hRng2.setValues([headers]);
    sh.setFrozenRows(1);
  }

  var written = 0;
  if (rows.length) {
    var width = headers.length || rows[0].length;
    var normalized = rows.map(function (row) {
      var out = [];
      for (var c = 0; c < width; c++) {
        var v = row[c];
        out.push(v === null || v === undefined ? '' : String(v));
      }
      return out;
    });
    var startRow = sh.getLastRow() + 1;
    var rng = sh.getRange(startRow, 1, normalized.length, width);
    rng.setNumberFormat('@');
    rng.setValues(normalized);
    written = normalized.length;
  }

  return { ok: true, sheet: sheetName, mode: mode, written: written, totalRows: Math.max(0, sh.getLastRow() - 1) };
}

// ============================================================
// SERVER-SIDE GEMINI VISION OCR (KEY IN SCRIPT PROPERTIES)
// ============================================================

var OCR_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-2.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-3-flash-preview'
];

/**
 * Admin: set or rotate GEMINI_API_KEY in Script Properties without opening Apps Script.
 */
function adminSetGeminiKey(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };
  var key = String(params.apiKey || '').trim();
  if (!key || key.length < 20) return { ok: false, error: 'valid Gemini API key is required' };
  PropertiesService.getScriptProperties().setProperty('GEMINI_API_KEY', key);
  logAdmin(ss, 'admin_set_gemini_key', 'ok', 'key updated (' + key.slice(0, 6) + '...)');
  return { ok: true, configured: true };
}

/**
 * Admin: extract structured rows from 1..6 base64 JPEG screenshots using Gemini Vision.
 * Automatically tries Flash-Lite (high 500 RPD quota) and falls back across OCR_MODELS on 429/404.
 *
 * POST { action:'ocr_extract', secret:'...', category:'members'|'kills'|'thp'|'vs'|'donations'|'exercise'|'zombie_siege',
 *        images: [{ mimeType:'image/jpeg', data:'<base64>' }], model?: '...' }
 */
function ocrExtract(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };

  var apiKey = String(PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY') || '').trim();
  if (!apiKey) {
    return { ok: false, error: 'GEMINI_API_KEY is not set in Script Properties' };
  }

  var images = params.images || [];
  if (!images.length) return { ok: false, error: 'images array is required' };
  if (images.length > 6) return { ok: false, error: 'send at most 6 screenshots per batch to avoid timeout' };

  var category = String(params.category || 'members').toLowerCase();
  var promptMap = {
    members: 'Extract every Last War: Survival alliance member visible in these screenshots. Return JSON {"entries":[{"name":"exact player name including non-Latin/emoji characters","rank":"R1|R2|R3|R4|R5 or empty","position":"Leader|Warlord|Recruiter|Muse|Butler or empty","value":"exact power string like 151.7M or 1.2B"}]}. Look carefully for officer title badges shown on R5/R4 cards (Leader, Warlord, Recruiter, Muse, Butler) and set position to that exact title (empty string for regular members). Ignore headers/UI chrome. Deduplicate identical players across overlapping screenshots.',
    kills: 'Extract every player and their cumulative kill count from these Last War screenshots. Return JSON {"entries":[{"name":"exact player name","rank":"R1-R5 if shown else empty","value":"numeric kill count as string, digits only"}]}. Deduplicate overlapping screenshots.',
    thp: 'Extract every [RYsE] player and their Total Hero Power (THP) from these Last War screenshots. If alliance tags are shown, ONLY include [RYsE] players. Return JSON {"entries":[{"name":"exact player name without [RYsE] tag","rank":"","value":"exact THP string like 82.4M or numeric value"}]}. Deduplicate overlapping screenshots.',
    vs: 'Extract every player and their VS Duel score from these Last War screenshots. Return JSON {"entries":[{"name":"exact player name","rank":"","value":"exact score string or digits"}]}. Deduplicate overlapping screenshots.',
    donations: 'Extract every player and their Alliance Tech Donation points from these Last War screenshots. Return JSON {"entries":[{"name":"exact player name","rank":"","value":"numeric donation amount as string"}]}. Deduplicate overlapping screenshots.',
    exercise: 'Extract every player and their Marshall\'s Guard / Alliance Exercise damage score from these Last War screenshots. Return JSON {"entries":[{"name":"exact player name","rank":"rank number if shown","value":"exact damage score string or digits"}]}. Deduplicate overlapping screenshots.',
    zombie_siege: 'Extract every player and their Zombie Siege waves survived (number 0-20) from these Last War screenshots. Return JSON {"entries":[{"name":"exact player name","rank":"","value":"waves survived number as string"}]}. Deduplicate overlapping screenshots.',
    alliance_star: 'Extract the Last War: Survival "Alliance Star" weekly awards book from these 1–5 screenshots. Preserve exact player names including CJK, diacritics, and symbols (e.g. "Javaの先輩", "BEĖF", "ANUBIS 아누비스"). Extract event_number (integer, e.g. 32 from "Event 32"), event_date (YYYY-MM-DD, zero-padded), and all visible awards using ONLY these exact award_key values and pages:\nPage 1: mvp ("MVP"), alliance_champion ("Alliance Champion"), star_of_desert_storm ("Star of Desert Storm")\nPage 2: soldier_crusher ("Soldier Crusher"), guardian_defender ("Guardian Defender"), divine_healer ("Divine Healer")\nPage 3: grind_king ("Grind King"), alliance_exercise_mvp ("Alliance Exercise MVP"), doom_elite_slayer ("Doom Elite Slayer")\nPage 4: best_manager ("Best Manager"), alliance_sponsor ("Alliance Sponsor"), good_helper ("Good Helper")\nPage 5: excavator_radar ("Excavator Radar"), shining_star ("Shining Star")\nFor each award include numeric stat_value (parsed number if shown, else 0) and exact stat_text caption.'
  };
  var promptText = promptMap[category] || promptMap.members;

  var parts = [{ text: promptText }];
  for (var i = 0; i < images.length; i++) {
    var img = images[i] || {};
    var b64 = String(img.data || '').replace(/^data:[^;]+;base64,/, '').trim();
    if (!b64) continue;
    parts.push({
      inlineData: {
        mimeType: String(img.mimeType || 'image/jpeg'),
        data: b64
      }
    });
  }

  var isAllianceStar = category === 'alliance_star';
  var schema = isAllianceStar ? {
    type: 'OBJECT',
    properties: {
      event_number: { type: 'INTEGER' },
      event_date: { type: 'STRING' },
      awards: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            page: { type: 'INTEGER' },
            award_key: { type: 'STRING' },
            award_title: { type: 'STRING' },
            member_name: { type: 'STRING' },
            stat_value: { type: 'NUMBER' },
            stat_text: { type: 'STRING' }
          },
          required: ['award_key', 'member_name']
        }
      }
    },
    required: ['awards']
  } : {
    type: 'OBJECT',
    properties: {
      entries: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            name: { type: 'STRING' },
            rank: { type: 'STRING' },
            position: { type: 'STRING' },
            value: { type: 'STRING' }
          },
          required: ['name', 'value']
        }
      }
    },
    required: ['entries']
  };

  var bodyObj = {
    contents: [{ role: 'user', parts: parts }],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
      responseSchema: schema
    }
  };

  var models = params.model ? [String(params.model)].concat(OCR_MODELS) : OCR_MODELS.slice();
  var tried = [];
  var lastErr = '';

  for (var m = 0; m < models.length; m++) {
    var model = models[m];
    if (tried.indexOf(model) !== -1) continue;
    tried.push(model);

    var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent';
    var resp;
    try {
      resp = UrlFetchApp.fetch(url, {
        method: 'post',
        contentType: 'application/json',
        headers: { 'x-goog-api-key': apiKey },
        payload: JSON.stringify(bodyObj),
        muteHttpExceptions: true
      });
    } catch (err) {
      lastErr = String(err);
      continue;
    }

    var code = resp.getResponseCode();
    var txt = resp.getContentText();
    if (code === 429 || code === 404 || code === 503) {
      lastErr = model + ' HTTP ' + code + ': ' + txt.slice(0, 180);
      continue; // auto-fallback to next model!
    }
    if (code < 200 || code >= 300) {
      logAdmin(ss, 'ocr_extract', 'error', model + ' HTTP ' + code);
      return { ok: false, error: 'Gemini HTTP ' + code + ': ' + txt.slice(0, 240) };
    }

    try {
      var parsed = JSON.parse(txt);
      var outText = parsed.candidates && parsed.candidates[0] &&
        parsed.candidates[0].content && parsed.candidates[0].content.parts &&
        parsed.candidates[0].content.parts[0] && parsed.candidates[0].content.parts[0].text;
      var data = JSON.parse(outText || (isAllianceStar ? '{"awards":[]}' : '{"entries":[]}'));
      if (isAllianceStar) {
        var rawAwards = Array.isArray(data.awards) ? data.awards : [];
        var normDate = data.event_date ? extractDateOnly(data.event_date) : '';
        var awards = rawAwards.map(function (a) {
          var meta = ALLIANCE_STAR_CATALOG[String(a.award_key || '').toLowerCase()] || {};
          return {
            page: a.page || meta.page || '',
            award_key: String(a.award_key || '').toLowerCase(),
            award_title: String(a.award_title || meta.title || a.award_key || ''),
            member_name: String(a.member_name || '').trim(),
            stat_value: a.stat_value !== undefined && a.stat_value !== null ? a.stat_value : '',
            stat_text: String(a.stat_text || '')
          };
        }).filter(function (a) { return !!a.award_key && !!a.member_name; });
        logAdmin(ss, 'ocr_extract', 'ok', 'alliance_star ' + images.length + 'img -> ' + awards.length + ' awards (' + model + ')');
        return {
          ok: true,
          model: model,
          category: 'alliance_star',
          imageCount: images.length,
          event_number: data.event_number || '',
          event_date: normDate,
          awards: awards
        };
      }
      var entries = Array.isArray(data.entries) ? data.entries : [];
      logAdmin(ss, 'ocr_extract', 'ok', category + ' ' + images.length + 'img -> ' + entries.length + ' rows (' + model + ')');
      return { ok: true, model: model, category: category, imageCount: images.length, entries: entries };
    } catch (parseErr) {
      lastErr = 'Parse error (' + model + '): ' + String(parseErr);
    }
  }

  logAdmin(ss, 'ocr_extract', 'error', lastErr.slice(0, 180));
  return { ok: false, error: 'All OCR models failed: ' + lastErr };
}

// ============================================================
// HIGH-LEVEL PHONE OCR / ASHED-COMPATIBLE SYNC APIS
// ============================================================

function normalizeMemberPosition(raw) {
  var s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  if (s === 'leader' || s === 'alliance leader' || s === 'r5') return 'Leader';
  if (s === 'warlord') return 'Warlord';
  if (s === 'recruiter') return 'Recruiter';
  if (s === 'muse') return 'Muse';
  if (s === 'butler') return 'Butler';
  return '';
}

function syncMembers(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };
  var date = extractDateOnly(params.date) || todayIso(ss);
  var incoming = params.members || [];
  if (!incoming.length) return { ok: false, error: 'members array is required' };

  var existing = readSheetObjects(ss, 'Members');
  var byId = {}, byName = {};
  for (var i = 0; i < existing.length; i++) {
    if (existing[i].id) byId[String(existing[i].id)] = existing[i];
    if (existing[i].current_name) byName[normalizeNameKey(existing[i].current_name)] = existing[i];
  }

  var memberUpserts = [];
  var powerSnapshots = [];
  var seenIds = {};
  var assignedPositions = {}; // position -> memberId (unique officer seats)

  for (var j = 0; j < incoming.length; j++) {
    var item = incoming[j] || {};
    var name = String(item.name || item.current_name || '').trim();
    if (!name) continue;
    var match = (item.id && byId[String(item.id)]) || byName[normalizeNameKey(name)] || null;
    var id = match ? String(match.id) : makeId('m');
    seenIds[id] = true;

    var rec = {
      id: id,
      alliance_id: ALLIANCE_ID,
      current_name: match ? match.current_name : name,
      rank: item.rank || (match ? match.rank : 'R1'),
      status: item.status || 'active',
      recorded_date: date
    };
    var rawPwr = item.power_level !== undefined && item.power_level !== '' ? item.power_level : item.power;
    var parsedPwr = parsePowerNumber(rawPwr);
    if (parsedPwr !== null && parsedPwr > 0) rec.power_level = String(rawPwr).trim();
    if (item.current_total_hero_power !== undefined) {
      var parsedThp = parsePowerNumber(item.current_total_hero_power);
      if (parsedThp !== null && parsedThp > 0) rec.current_total_hero_power = item.current_total_hero_power;
    }
    if (item.current_kills !== undefined) rec.current_kills = item.current_kills;
    if (item.level !== undefined) rec.level = item.level;
    if (item.location !== undefined) rec.location = String(item.location);
    if (item.timezone !== undefined) rec.timezone = String(item.timezone);
    if (item.notes !== undefined) rec.notes = String(item.notes);
    if (item.profession !== undefined) rec.profession = String(item.profession);
    if (item.position !== undefined) {
      rec.position = normalizeMemberPosition(item.position);
      if (rec.position) assignedPositions[rec.position] = id;
    } else if (String(rec.rank).toUpperCase() === 'R5' && (!match || !match.position)) {
      rec.position = 'Leader';
      assignedPositions['Leader'] = id;
    }
    if (!match) rec.join_date = date;

    memberUpserts.push(rec);

    if (rec.power_level) {
      powerSnapshots.push({
        member_name: rec.current_name,
        rank: rec.rank,
        status: rec.status,
        recorded_date: date,
        power_level: rec.power_level,
        member_id: id
      });
    }
  }

  // If a unique officer position (Leader/Warlord/Recruiter/Muse/Butler) moved to a new member,
  // clear it from any previous holder not already updated in this sync.
  for (var k = 0; k < existing.length; k++) {
    var ex = existing[k];
    var exId = String(ex.id || '');
    var exPos = normalizeMemberPosition(ex.position);
    if (exPos && assignedPositions[exPos] && assignedPositions[exPos] !== exId && !seenIds[exId]) {
      memberUpserts.push({ id: exId, position: '' });
    }
  }

  if (params.markMissingInactive) {
    for (var m = 0; m < existing.length; m++) {
      if (String(existing[m].status || '').toLowerCase() === 'active' && !seenIds[String(existing[m].id)]) {
        memberUpserts.push({ id: existing[m].id, status: 'former' });
      }
    }
  }

  var mRes = entityBulkUpsert(ss, { secret: params.secret, sheet: 'Members', records: memberUpserts });
  var replacedDeleted = 0;
  if (isReplaceDateFlag(params)) {
    // Only replace that date's power snapshots — never delete Members profiles!
    replacedDeleted = deleteRowsWhere(ss, 'MemberPowerHistory', function (r) {
      return extractDateOnly(r.recorded_date) === date;
    });
    logAdmin(ss, 'replace_date', 'ok', 'members ' + date + ' -' + replacedDeleted);
  }
  var pRes = upsertCompositeRows(ss, 'MemberPowerHistory',
    ['member_name', 'rank', 'status', 'recorded_date', 'power_level', 'member_id'],
    powerSnapshots,
    function (r) { return String(r.member_id || normalizeNameKey(r.member_name)) + '|' + extractDateOnly(r.recorded_date); }
  );

  return { ok: true, date: date, members: mRes, powerHistory: pRes, replacedDeleted: replacedDeleted };
}

/**
 * Convenience admin API to update a single member's profile fields
 * (location, timezone, notes, rank, status, power_level, profession, etc.)
 * by either `id` or `name` / `current_name`.
 */
function updateMember(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };
  var id = String(params.id || params.member_id || '').trim();
  var name = String(params.name || params.current_name || '').trim();
  if (!id && !name) return { ok: false, error: 'id or name is required' };

  var matched = resolveMemberRecord(ss, name, id);
  if (!matched && !params.createIfMissing) {
    return { ok: false, error: 'member not found: ' + (name || id) };
  }

  var rec = { id: matched ? String(matched.id) : (id || makeId('m')) };
  if (!matched && name) {
    rec.current_name = name;
    rec.status = params.status || 'active';
    rec.rank = params.rank || 'R1';
    rec.join_date = todayIso(ss);
  }
  var allowed = [
    'current_name', 'rank', 'status', 'power_level', 'current_total_hero_power',
    'current_kills', 'location', 'timezone', 'notes', 'profession', 'level'
  ];
  for (var i = 0; i < allowed.length; i++) {
    var k = allowed[i];
    if (params[k] !== undefined) rec[k] = params[k];
  }
  var res = entityUpsert(ss, { secret: params.secret, sheet: 'Members', record: rec });
  return { ok: true, id: rec.id, member: rec, result: res };
}

function syncKills(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };
  var date = extractDateOnly(params.date) || todayIso(ss);
  var entries = params.entries || [];
  if (!entries.length) return { ok: false, error: 'entries array is required' };

  var members = readSheetObjects(ss, 'Members');
  var byId = {}, byName = {};
  for (var i = 0; i < members.length; i++) {
    if (members[i].id) byId[String(members[i].id)] = members[i];
    if (members[i].current_name) byName[normalizeNameKey(members[i].current_name)] = members[i];
  }

  var now = new Date().toISOString();
  var rows = [], memberUpdates = [];
  for (var j = 0; j < entries.length; j++) {
    var e = entries[j] || {};
    var m = (e.member_id && byId[String(e.member_id)]) || byName[normalizeNameKey(e.member_name || e.name)] || null;
    var score = Number(e.score != null ? e.score : e.kills);
    if (isNaN(score)) continue;
    var mName = m ? m.current_name : String(e.member_name || e.name || '').trim();
    var mId = m ? m.id : String(e.member_id || '');
    if (!mName) continue;

    rows.push({
      id: makeId('ks'),
      alliance_id: ALLIANCE_ID,
      member_id: mId,
      member_name: mName,
      recorded_date: date,
      score: score,
      created_date: now,
      updated_date: now,
      created_by: String(params.author || 'api')
    });
    if (m && score >= (Number(m.current_kills) || 0)) {
      memberUpdates.push({ id: m.id, current_kills: score });
    }
  }

  var replacedDeleted = 0;
  if (isReplaceDateFlag(params)) {
    replacedDeleted = deleteRowsWhere(ss, 'KillScores', function (r) {
      return extractDateOnly(r.recorded_date) === date;
    });
    logAdmin(ss, 'replace_date', 'ok', 'kills ' + date + ' -' + replacedDeleted);
  }
  var kRes = upsertCompositeRows(ss, 'KillScores',
    ['member_name', 'recorded_date', 'score', 'created_date', 'updated_date', 'id', 'alliance_id', 'member_id', 'created_by'],
    rows,
    function (r) { return String(r.member_id || normalizeNameKey(r.member_name)) + '|' + extractDateOnly(r.recorded_date); }
  );
  if (memberUpdates.length) {
    entityBulkUpsert(ss, { secret: params.secret, sheet: 'Members', records: memberUpdates });
  }
  return { ok: true, date: date, kills: kRes, membersUpdated: memberUpdates.length, replacedDeleted: replacedDeleted };
}

function syncThp(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };
  var date = extractDateOnly(params.date) || todayIso(ss);
  var entries = params.entries || [];
  if (!entries.length) return { ok: false, error: 'entries array is required' };

  var members = readSheetObjects(ss, 'Members');
  var byId = {}, byName = {};
  for (var i = 0; i < members.length; i++) {
    if (members[i].id) byId[String(members[i].id)] = members[i];
    if (members[i].current_name) byName[normalizeNameKey(members[i].current_name)] = members[i];
  }

  var rows = [], memberUpdates = [];
  for (var j = 0; j < entries.length; j++) {
    var e = entries[j] || {};
    var m = (e.member_id && byId[String(e.member_id)]) || byName[normalizeNameKey(e.member_name || e.name)] || null;
    var thp = parsePowerNumber(e.total_hero_power != null ? e.total_hero_power : e.thp);
    if (thp === null || thp <= 0) continue;
    var mName = m ? m.current_name : String(e.member_name || e.name || '').trim();
    var mId = m ? m.id : String(e.member_id || '');
    if (!mName) continue;

    rows.push({
      member_name: mName,
      rank: m ? (m.rank || '') : '',
      status: m ? (m.status || 'active') : 'active',
      recorded_date: date,
      total_hero_power: thp,
      member_id: mId
    });
    if (m) memberUpdates.push({ id: m.id, current_total_hero_power: thp });
  }

  var replacedDeleted = 0;
  if (isReplaceDateFlag(params)) {
    replacedDeleted = deleteRowsWhere(ss, 'MemberTHPHistory', function (r) {
      return extractDateOnly(r.recorded_date) === date;
    });
    logAdmin(ss, 'replace_date', 'ok', 'thp ' + date + ' -' + replacedDeleted);
  }
  var tRes = upsertCompositeRows(ss, 'MemberTHPHistory',
    ['member_name', 'rank', 'status', 'recorded_date', 'total_hero_power', 'member_id'],
    rows,
    function (r) { return String(r.member_id || normalizeNameKey(r.member_name)) + '|' + extractDateOnly(r.recorded_date); }
  );
  if (memberUpdates.length) {
    entityBulkUpsert(ss, { secret: params.secret, sheet: 'Members', records: memberUpdates });
  }
  return { ok: true, date: date, thp: tRes, membersUpdated: memberUpdates.length, replacedDeleted: replacedDeleted };
}

function syncVs(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };
  var date = extractDateOnly(params.date) || todayIso(ss);
  var compId = extractDateOnly(params.competition_id) || mondayOfWeek(date);
  var entries = params.entries || [];
  if (!entries.length) return { ok: false, error: 'entries array is required' };

  var now = new Date().toISOString();
  var rows = entries.map(function (e) {
    return {
      id: e.id || makeId('vs'),
      alliance_id: ALLIANCE_ID,
      member_id: String(e.member_id || ''),
      member_name: String(e.member_name || e.name || '').trim(),
      competition_id: compId,
      recorded_date: date,
      score: Number(e.score) || 0,
      created_date: now,
      updated_date: now,
      created_by: String(params.author || 'api')
    };
  }).filter(function (r) { return !!r.member_name; });

  var replacedDeleted = 0;
  if (isReplaceDateFlag(params)) {
    replacedDeleted = deleteRowsWhere(ss, 'VSScores', function (r) {
      return extractDateOnly(r.recorded_date) === date;
    });
    logAdmin(ss, 'replace_date', 'ok', 'vs ' + date + ' -' + replacedDeleted);
  }
  var res = upsertCompositeRows(ss, 'VSScores',
    ['member_name', 'competition_id', 'recorded_date', 'score', 'created_date', 'updated_date', 'id', 'alliance_id', 'member_id', 'alliance_size_at_record', 'created_by'],
    rows,
    function (r) { return String(r.member_id || normalizeNameKey(r.member_name)) + '|' + extractDateOnly(r.recorded_date); }
  );
  return { ok: true, date: date, competition_id: compId, vs: res, replacedDeleted: replacedDeleted };
}

function syncDonations(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };
  var date = extractDateOnly(params.date) || todayIso(ss);
  var weekOf = extractDateOnly(params.week_of) || mondayOfWeek(date);
  var entries = params.entries || [];
  if (!entries.length) return { ok: false, error: 'entries array is required' };

  var now = new Date().toISOString();
  var rows = entries.map(function (e) {
    return {
      id: e.id || makeId('don'),
      alliance_id: ALLIANCE_ID,
      member_id: String(e.member_id || ''),
      member_name: String(e.member_name || e.name || '').trim(),
      recorded_date: date,
      week_of: weekOf,
      amount: Number(e.amount != null ? e.amount : e.score) || 0,
      created_date: now,
      updated_date: now,
      created_by: String(params.author || 'api')
    };
  }).filter(function (r) { return !!r.member_name; });

  var replacedDeleted = 0;
  if (isReplaceDateFlag(params)) {
    replacedDeleted = deleteRowsWhere(ss, 'Donations', function (r) {
      return extractDateOnly(r.recorded_date) === date;
    });
    logAdmin(ss, 'replace_date', 'ok', 'donations ' + date + ' -' + replacedDeleted);
  }
  var res = upsertCompositeRows(ss, 'Donations',
    ['member_name', 'recorded_date', 'amount', 'created_date', 'updated_date', 'id', 'alliance_id', 'member_id', 'week_of', 'created_by'],
    rows,
    function (r) { return String(r.member_id || normalizeNameKey(r.member_name)) + '|' + extractDateOnly(r.recorded_date); }
  );
  return { ok: true, date: date, week_of: weekOf, donations: res, replacedDeleted: replacedDeleted };
}

function syncExercise(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };
  var date = extractDateOnly(params.date) || todayIso(ss);
  var entries = params.entries || [];
  var now = new Date().toISOString();

  // Find or create event
  var events = readSheetObjects(ss, 'AllianceExercises');
  var ev = null;
  for (var i = 0; i < events.length; i++) {
    if ((params.exercise_id && events[i].id === params.exercise_id) || extractDateOnly(events[i].event_date) === date) {
      ev = events[i];
      break;
    }
  }
  var exId = ev ? ev.id : makeId('ex');

  // Compute MVP
  var mvp = null;
  for (var j = 0; j < entries.length; j++) {
    var sc = Number(entries[j].score) || 0;
    if (!mvp || sc > mvp.score) mvp = { name: entries[j].member_name || entries[j].name, id: entries[j].member_id || '', score: sc };
  }

  entityUpsert(ss, {
    secret: params.secret,
    sheet: 'AllianceExercises',
    record: {
      id: exId,
      alliance_id: ALLIANCE_ID,
      event_date: date,
      mvp_member_name: mvp ? mvp.name : (ev ? ev.mvp_member_name : ''),
      mvp_member_id: mvp ? mvp.id : (ev ? ev.mvp_member_id : ''),
      mvp_score: mvp ? mvp.score : (ev ? ev.mvp_score : ''),
      notes: params.notes != null ? params.notes : (ev ? ev.notes : ''),
      created_by: String(params.author || 'api')
    }
  });

  var rows = entries.map(function (e, idx) {
    return {
      id: e.id || makeId('exs'),
      alliance_id: ALLIANCE_ID,
      exercise_id: exId,
      member_id: String(e.member_id || ''),
      member_name: String(e.member_name || e.name || '').trim(),
      rank: e.rank || (idx + 1),
      recorded_date: date,
      score: Number(e.score) || 0,
      created_date: now,
      updated_date: now,
      created_by: String(params.author || 'api')
    };
  }).filter(function (r) { return !!r.member_name; });

  var replacedDeleted = 0;
  if (isReplaceDateFlag(params)) {
    replacedDeleted = deleteRowsWhere(ss, 'AllianceExerciseScores', function (r) {
      return String(r.exercise_id) === String(exId) || extractDateOnly(r.recorded_date) === date;
    });
    logAdmin(ss, 'replace_date', 'ok', 'exercise ' + date + ' -' + replacedDeleted);
  }
  var sRes = upsertCompositeRows(ss, 'AllianceExerciseScores',
    ['member_name', 'rank', 'recorded_date', 'score', 'created_date', 'updated_date', 'id', 'alliance_id', 'exercise_id', 'member_id', 'created_by'],
    rows,
    function (r) { return String(r.exercise_id) + '|' + String(r.member_id || normalizeNameKey(r.member_name)); }
  );

  return { ok: true, exercise_id: exId, date: date, scores: sRes, replacedDeleted: replacedDeleted };
}

function syncZombieSiege(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };
  var date = extractDateOnly(params.date) || todayIso(ss);
  var entries = params.entries || [];
  var now = new Date().toISOString();

  var events = readSheetObjects(ss, 'ZombieSiegeEvents');
  var ev = null;
  for (var i = 0; i < events.length; i++) {
    if ((params.event_id && events[i].id === params.event_id) || extractDateOnly(events[i].event_date) === date) {
      ev = events[i];
      break;
    }
  }
  var evId = ev ? ev.id : makeId('zs');

  entityUpsert(ss, {
    secret: params.secret,
    sheet: 'ZombieSiegeEvents',
    record: {
      id: evId,
      alliance_id: ALLIANCE_ID,
      event_date: date,
      total_waves: params.total_waves || (ev ? ev.total_waves : 20),
      stronghold_level: params.stronghold_level || (ev ? ev.stronghold_level : ''),
      notes: params.notes != null ? params.notes : (ev ? ev.notes : ''),
      created_by: String(params.author || 'api')
    }
  });

  var rows = entries.map(function (e, idx) {
    return {
      id: e.id || makeId('zss'),
      alliance_id: ALLIANCE_ID,
      event_id: evId,
      member_id: String(e.member_id || ''),
      member_name: String(e.member_name || e.name || '').trim(),
      recorded_date: date,
      waves_survived: Number(e.waves_survived || e.waves || 0),
      is_perfect: e.is_perfect ? 'True' : 'False',
      power_level: e.power_level || '',
      ranking: e.ranking || (idx + 1),
      created_date: now,
      updated_date: now,
      created_by: String(params.author || 'api')
    };
  }).filter(function (r) { return !!r.member_name; });

  var replacedDeleted = 0;
  if (isReplaceDateFlag(params)) {
    replacedDeleted = deleteRowsWhere(ss, 'ZombieSiegeScores', function (r) {
      return String(r.event_id) === String(evId) || extractDateOnly(r.recorded_date) === date;
    });
    logAdmin(ss, 'replace_date', 'ok', 'zombie_siege ' + date + ' -' + replacedDeleted);
  }
  var sRes = upsertCompositeRows(ss, 'ZombieSiegeScores',
    ['member_name', 'recorded_date', 'waves_survived', 'is_perfect', 'power_level', 'ranking', 'created_date', 'updated_date', 'id', 'alliance_id', 'event_id', 'member_id', 'created_by'],
    rows,
    function (r) { return String(r.event_id) + '|' + String(r.member_id || normalizeNameKey(r.member_name)); }
  );

  return { ok: true, event_id: evId, date: date, scores: sRes, replacedDeleted: replacedDeleted };
}

function syncDesertStorm(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };
  var date = extractDateOnly(params.date) || todayIso(ss);
  var evId = (params.event && params.event.id) || params.event_id || '';
  if (!evId) {
    var dsEvents = readSheetObjects(ss, 'DesertStormEvents');
    for (var i = 0; i < dsEvents.length; i++) {
      if (extractDateOnly(dsEvents[i].event_date) === date) {
        evId = dsEvents[i].id;
        break;
      }
    }
    if (!evId) evId = makeId('ds');
  }
  var out = { ok: true, event_id: evId, date: date, replacedDeleted: 0 };

  if (params.event) {
    params.event.id = evId;
    params.event.event_date = params.event.event_date || date;
    out.event = entityUpsert(ss, { secret: params.secret, sheet: 'DesertStormEvents', record: params.event });
  }
  if (isReplaceDateFlag(params)) {
    out.replacedDeleted = deleteRowsWhere(ss, 'DesertStormScores', function (r) {
      return String(r.event_id) === String(evId) || extractDateOnly(r.recorded_date) === date;
    });
    logAdmin(ss, 'replace_date', 'ok', 'desert_storm ' + date + ' -' + out.replacedDeleted);
  }
  if (params.scores && params.scores.length) {
    var sRows = params.scores.map(function (s) {
      s.event_id = s.event_id || evId;
      s.recorded_date = s.recorded_date || date;
      return s;
    });
    out.scores = upsertCompositeRows(ss, 'DesertStormScores',
      ['member_name', 'recorded_date', 'team', 'score', 'created_date', 'updated_date', 'id', 'alliance_id', 'event_id', 'member_id', 'created_by'],
      sRows,
      function (r) { return String(r.event_id) + '|' + String(r.member_id || normalizeNameKey(r.member_name)); }
    );
  }
  if (params.assignments && params.assignments.length) {
    var aRows = params.assignments.map(function (a) {
      a.event_id = a.event_id || evId;
      return a;
    });
    out.assignments = entityBulkUpsert(ss, { secret: params.secret, sheet: 'DesertStormMapAssignments', records: aRows });
  }
  return out;
}

function syncTrains(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };
  var rosters = params.rosters || [];
  if (!rosters.length) return { ok: false, error: 'rosters array is required' };
  return entityBulkUpsert(ss, { secret: params.secret, sheet: 'TrainRosters', records: rosters });
}

var ALLIANCE_STAR_SHEET = 'AllianceStarAwards';
var ALLIANCE_STAR_HEADERS = [
  'id', 'event_number', 'event_date', 'week_of', 'page', 'award_key',
  'award_title', 'member_id', 'member_name', 'stat_value', 'stat_text', 'recorded_date'
];
var ALLIANCE_STAR_CATALOG = {
  'mvp': { page: 1, title: 'MVP' },
  'alliance_champion': { page: 1, title: 'Alliance Champion' },
  'star_of_desert_storm': { page: 1, title: 'Star of Desert Storm' },
  'soldier_crusher': { page: 2, title: 'Soldier Crusher' },
  'guardian_defender': { page: 2, title: 'Guardian Defender' },
  'divine_healer': { page: 2, title: 'Divine Healer' },
  'grind_king': { page: 3, title: 'Grind King' },
  'alliance_exercise_mvp': { page: 3, title: 'Alliance Exercise MVP' },
  'doom_elite_slayer': { page: 3, title: 'Doom Elite Slayer' },
  'best_manager': { page: 4, title: 'Best Manager' },
  'alliance_sponsor': { page: 4, title: 'Alliance Sponsor' },
  'good_helper': { page: 4, title: 'Good Helper' },
  'excavator_radar': { page: 5, title: 'Excavator Radar' },
  'shining_star': { page: 5, title: 'Shining Star' }
};

/**
 * Admin: idempotently upsert Alliance Star Weekly Awards (14 awards across pages 1-5)
 * keyed by event_date + "|" + award_key with deterministic id = "star_" + event_date + "_" + award_key.
 */
function syncAllianceStar(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };
  var rawEventDate = params.event_date || params.date || '';
  var eventDate = extractDateOnly(rawEventDate);
  if (!eventDate) return { ok: false, error: 'event_date is required (YYYY-MM-DD)' };

  var weekOf = params.week_of ? extractDateOnly(params.week_of) : mondayOfWeek(eventDate);
  var eventNum = params.event_number !== undefined && params.event_number !== null && params.event_number !== ''
    ? Number(params.event_number) : '';
  var recordedDate = extractDateOnly(params.recorded_date) || todayIso(ss);
  var incoming = params.awards || [];
  if (!incoming.length) return { ok: false, error: 'awards array is required' };

  var rows = [];
  for (var i = 0; i < incoming.length; i++) {
    var a = incoming[i] || {};
    var key = String(a.award_key || '').trim().toLowerCase();
    var mName = String(a.member_name || '').trim();
    if (!key || !mName) continue;

    var cat = ALLIANCE_STAR_CATALOG[key] || {};
    var matched = resolveMemberRecord(ss, mName, a.member_id || '');
    var resolvedId = matched ? String(matched.id) : String(a.member_id || '');
    var rowDate = a.event_date ? extractDateOnly(a.event_date) : eventDate;
    var rowWeek = a.week_of ? extractDateOnly(a.week_of) : (rowDate === eventDate ? weekOf : mondayOfWeek(rowDate));

    rows.push({
      id: 'star_' + rowDate + '_' + key,
      event_number: a.event_number !== undefined && a.event_number !== '' ? Number(a.event_number) : eventNum,
      event_date: rowDate,
      week_of: rowWeek,
      page: a.page !== undefined && a.page !== '' ? Number(a.page) : (cat.page || ''),
      award_key: key,
      award_title: String(a.award_title || cat.title || key),
      member_id: resolvedId,
      member_name: mName,
      stat_value: a.stat_value !== undefined && a.stat_value !== null ? a.stat_value : '',
      stat_text: String(a.stat_text || ''),
      recorded_date: recordedDate
    });
  }

  var replacedDeleted = 0;
  if (isReplaceDateFlag(params)) {
    replacedDeleted = deleteRowsWhere(ss, ALLIANCE_STAR_SHEET, function (r) {
      return extractDateOnly(r.event_date) === eventDate;
    });
    logAdmin(ss, 'replace_date', 'ok', 'alliance_star ' + eventDate + ' -' + replacedDeleted);
  }

  var res = upsertCompositeRows(ss, ALLIANCE_STAR_SHEET, ALLIANCE_STAR_HEADERS, rows,
    function (r) { return extractDateOnly(r.event_date) + '|' + String(r.award_key || '').trim().toLowerCase(); }
  );
  logAdmin(ss, 'sync_alliance_star', 'ok', eventDate + ' +' + res.inserted + ' ~' + res.updated);
  return {
    ok: true,
    event_date: eventDate,
    week_of: weekOf,
    inserted: res.inserted,
    updated: res.updated,
    total: res.inserted + res.updated,
    replacedDeleted: replacedDeleted
  };
}

function isReplaceDateFlag(params) {
  return params && (
    params.replaceDate === true || params.replaceDate === 'true' ||
    params.replace_date === true || params.replace_date === 'true'
  );
}

/**
 * Fast batch delete: keeps non-matching rows in a single setValues() call and clears trailing cells
 * (safe even when row 1 is frozen and all data rows are removed).
 */
function deleteRowsWhere(ss, sheetName, predicate) {
  var sh = ss.getSheetByName(sheetName);
  if (!sh) return 0;
  var lastRow = sh.getLastRow();
  if (lastRow < 2) return 0;
  var info = readHeaderInfo(sh);
  if (!info.width) return 0;

  var existingRows = sh.getRange(2, 1, lastRow - 1, info.width).getValues();
  var kept = [];
  var deleted = 0;
  for (var r = 0; r < existingRows.length; r++) {
    var obj = {};
    for (var c = 0; c < info.headers.length; c++) {
      obj[info.headers[c]] = normalizeCell(existingRows[r][c], ss);
    }
    if (predicate(obj)) {
      deleted++;
    } else {
      kept.push(existingRows[r]);
    }
  }
  if (!deleted) return 0;

  var clearCols = Math.max(info.width, sh.getLastColumn() || info.width);
  if (kept.length) {
    sh.getRange(2, 1, kept.length, info.width).setValues(kept);
  }
  sh.getRange(2 + kept.length, 1, deleted, clearCols).clearContent();
  return deleted;
}

/**
 * Admin: delete all recorded rows for a specific category + date (YYYY-MM-DD).
 * Safe boundary: category "members" ONLY clears MemberPowerHistory snapshots and NEVER deletes Members profiles.
 */
function clearDateData(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };
  var cat = String(params.category || '').trim().toLowerCase();
  var date = extractDateOnly(params.date || params.event_date);
  if (!cat || !date) return { ok: false, error: 'category and date (YYYY-MM-DD) are required' };

  var deleted = 0;
  var note = '';
  if (cat === 'members') {
    deleted = deleteRowsWhere(ss, 'MemberPowerHistory', function (r) {
      return extractDateOnly(r.recorded_date) === date;
    });
    note = 'MemberPowerHistory cleared (Members profiles preserved)';
  } else if (cat === 'kills') {
    deleted = deleteRowsWhere(ss, 'KillScores', function (r) {
      return extractDateOnly(r.recorded_date) === date;
    });
  } else if (cat === 'thp') {
    deleted = deleteRowsWhere(ss, 'MemberTHPHistory', function (r) {
      return extractDateOnly(r.recorded_date) === date;
    });
  } else if (cat === 'vs') {
    deleted = deleteRowsWhere(ss, 'VSScores', function (r) {
      return extractDateOnly(r.recorded_date) === date;
    });
  } else if (cat === 'donations') {
    deleted = deleteRowsWhere(ss, 'Donations', function (r) {
      return extractDateOnly(r.recorded_date) === date;
    });
  } else if (cat === 'exercise') {
    var exIds = {};
    var exEvents = readSheetObjects(ss, 'AllianceExercises');
    for (var i = 0; i < exEvents.length; i++) {
      if (extractDateOnly(exEvents[i].event_date) === date) exIds[String(exEvents[i].id)] = true;
    }
    deleted += deleteRowsWhere(ss, 'AllianceExerciseScores', function (r) {
      return exIds[String(r.exercise_id)] || extractDateOnly(r.recorded_date) === date;
    });
    deleted += deleteRowsWhere(ss, 'AllianceExercises', function (r) {
      return extractDateOnly(r.event_date) === date;
    });
  } else if (cat === 'zombie_siege') {
    var zsIds = {};
    var zsEvents = readSheetObjects(ss, 'ZombieSiegeEvents');
    for (var j = 0; j < zsEvents.length; j++) {
      if (extractDateOnly(zsEvents[j].event_date) === date) zsIds[String(zsEvents[j].id)] = true;
    }
    deleted += deleteRowsWhere(ss, 'ZombieSiegeScores', function (r) {
      return zsIds[String(r.event_id)] || extractDateOnly(r.recorded_date) === date;
    });
    deleted += deleteRowsWhere(ss, 'ZombieSiegeEvents', function (r) {
      return extractDateOnly(r.event_date) === date;
    });
  } else if (cat === 'desert_storm') {
    var dsIds = {};
    var dsEvents = readSheetObjects(ss, 'DesertStormEvents');
    for (var k = 0; k < dsEvents.length; k++) {
      if (extractDateOnly(dsEvents[k].event_date) === date) dsIds[String(dsEvents[k].id)] = true;
    }
    deleted += deleteRowsWhere(ss, 'DesertStormScores', function (r) {
      return dsIds[String(r.event_id)] || extractDateOnly(r.recorded_date) === date;
    });
    deleted += deleteRowsWhere(ss, 'DesertStormEvents', function (r) {
      return extractDateOnly(r.event_date) === date;
    });
  } else if (cat === 'alliance_star') {
    deleted = deleteRowsWhere(ss, ALLIANCE_STAR_SHEET, function (r) {
      return extractDateOnly(r.event_date) === date;
    });
  } else if (cat === 'trains') {
    deleted = deleteRowsWhere(ss, 'TrainRosters', function (r) {
      return extractDateOnly(r.train_date) === date;
    });
  } else {
    return { ok: false, error: 'Unsupported category for clear_date_data: ' + cat };
  }

  logAdmin(ss, 'clear_date_data', 'ok', cat + ' ' + date + ' -' + deleted);
  return { ok: true, category: cat, date: date, deleted: deleted, note: note };
}

/** Upsert rows using a composite key function (e.g. member_id|recorded_date). */
function upsertCompositeRows(ss, sheetName, defaultHeaders, incoming, keyFn) {
  var res = getOrCreateSheet(ss, sheetName, defaultHeaders);
  var sh = res.sheet, info = res.info;
  var lastRow = sh.getLastRow();
  var existingRows = lastRow >= 2 ? sh.getRange(2, 1, lastRow - 1, info.width).getValues() : [];

  var idxByKey = {};
  for (var r = 0; r < existingRows.length; r++) {
    var obj = {};
    for (var c = 0; c < info.headers.length; c++) {
      obj[info.headers[c]] = normalizeCell(existingRows[r][c], ss);
    }
    var k = keyFn(obj);
    if (k) idxByKey[k] = r;
  }

  var inserted = 0, updated = 0, toAppend = [], dirty = false;
  for (var i = 0; i < incoming.length; i++) {
    var rec = incoming[i];
    var rk = keyFn(rec);
    var exIdx = rk ? idxByKey[rk] : undefined;
    if (exIdx !== undefined && exIdx >= 0) {
      var target = existingRows[exIdx];
      while (target.length < info.width) target.push('');
      for (var f in rec) {
        if (f === 'id' || f === 'created_date') continue;
        var col = info.map[f];
        if (col !== undefined && rec[f] !== undefined && rec[f] !== '') target[col] = rec[f];
      }
      updated++;
      dirty = true;
    } else {
      var line = [];
      for (var c2 = 0; c2 < info.width; c2++) line.push('');
      for (var f2 in rec) {
        var col2 = info.map[f2];
        if (col2 !== undefined && rec[f2] !== undefined) line[col2] = rec[f2];
      }
      toAppend.push(line);
      if (rk) idxByKey[rk] = -1;
      inserted++;
    }
  }

  if (dirty && existingRows.length) {
    sh.getRange(2, 1, existingRows.length, info.width).setValues(existingRows);
  }
  if (toAppend.length) {
    var rng = sh.getRange(sh.getLastRow() + 1, 1, toAppend.length, info.width);
    rng.setNumberFormat('@');
    rng.setValues(toAppend);
  }
  return { inserted: inserted, updated: updated };
}

// ============================================================
// MEMBER SELF-SERVICE PORTAL AUTH (JOIN CODE + PERSONAL PIN)
// ============================================================

function sha256Hex(str) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(str), Utilities.Charset.UTF_8);
  var out = '';
  for (var i = 0; i < bytes.length; i++) {
    var b = (bytes[i] + 256) % 256;
    out += (b < 16 ? '0' : '') + b.toString(16);
  }
  return out;
}

function hmacB64Url(data, secret) {
  var sig = Utilities.computeHmacSha256Signature(String(data), String(secret), Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(sig).replace(/=+$/, '');
}

function b64UrlEncodeStr(str) {
  return Utilities.base64EncodeWebSafe(Utilities.newBlob(String(str)).getBytes()).replace(/=+$/, '');
}

function b64UrlDecodeStr(str) {
  var bytes = Utilities.base64DecodeWebSafe(String(str));
  return Utilities.newBlob(bytes).getDataAsString('UTF-8');
}

function getSessionSecret() {
  var props = PropertiesService.getScriptProperties();
  var s = String(props.getProperty('SESSION_SECRET') || '').trim();
  if (!s) {
    // Derive a stable fallback from ADMIN_SECRET + SPREADSHEET_ID so tokens work immediately
    var adm = String(props.getProperty('ADMIN_SECRET') || '').trim();
    if (!adm) return '';
    s = sha256Hex('ryse-session:' + adm + ':' + SPREADSHEET_ID);
  }
  return s;
}

function getMemberJoinCode() {
  var props = PropertiesService.getScriptProperties();
  return String(props.getProperty('MEMBER_JOIN_CODE') || '').trim();
}

function signMemberToken(memberId, username) {
  var sec = getSessionSecret();
  if (!sec) return '';
  var now = Math.floor(Date.now() / 1000);
  var payload = {
    mid: String(memberId),
    u: String(username),
    iat: now,
    exp: now + MEMBER_TOKEN_TTL_SEC
  };
  var body = b64UrlEncodeStr(JSON.stringify(payload));
  var sig = hmacB64Url(body, sec);
  return body + '.' + sig;
}

function findMemberAuthRow(sh, info, memberId) {
  if (!sh || sh.getLastRow() < 2) return 0;
  var col = info.map['MemberId'];
  if (col === undefined) return 0;
  var vals = sh.getRange(2, col + 1, sh.getLastRow() - 1, 1).getValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][0]).trim() === String(memberId)) return i + 2;
  }
  return 0;
}

function verifyMemberToken(ss, token) {
  var raw = String(token || '').trim();
  var parts = raw.split('.');
  if (parts.length !== 2) return { ok: false, error: 'invalid token' };
  var sec = getSessionSecret();
  if (!sec) return { ok: false, error: 'auth not configured' };

  var expected = hmacB64Url(parts[0], sec);
  if (expected !== parts[1]) return { ok: false, error: 'invalid signature' };

  var payload;
  try { payload = JSON.parse(b64UrlDecodeStr(parts[0])); } catch (e) { return { ok: false, error: 'corrupt token' }; }
  var now = Math.floor(Date.now() / 1000);
  if (!payload || !payload.mid || !payload.exp || payload.exp < now) {
    return { ok: false, error: 'session expired — please sign in again' };
  }

  // Check revocation + active status
  var sh = ss.getSheetByName(MEMBER_AUTH_SHEET);
  if (!sh || sh.getLastRow() < 2) return { ok: false, error: 'account not found' };
  var info = readHeaderInfo(sh);
  var row = findMemberAuthRow(sh, info, payload.mid);
  if (!row) return { ok: false, error: 'account unclaimed — please claim again' };

  var rVals = sh.getRange(row, 1, 1, info.width).getValues()[0];
  var revokedBefore = info.map['RevokedBefore'] !== undefined ? String(rVals[info.map['RevokedBefore']] || '').trim() : '';
  if (revokedBefore) {
    var revSec = Math.floor(Date.parse(revokedBefore) / 1000);
    if (!isNaN(revSec) && payload.iat < revSec) {
      return { ok: false, error: 'session revoked — please sign in again' };
    }
  }

  var member = resolveMemberRecord(ss, payload.u, payload.mid);
  if (!member || String(member.status || '').toLowerCase() !== 'active') {
    return { ok: false, error: 'member is no longer active' };
  }

  return { ok: true, memberId: String(member.id), username: String(member.current_name), member: member };
}

function getMemberPortalBundle(ss, member) {
  var mid = String(member.id);
  var unameKey = normalizeNameKey(member.current_name);

  var vacs = readSheetObjects(ss, 'ExcusedRecords').filter(function (v) {
    return String(v.member_id || '') === mid;
  });

  var devices = [];
  var psh = ss.getSheetByName(PUSH_SHEET);
  if (psh && psh.getLastRow() >= 2) {
    var pInfo = readHeaderInfo(psh);
    var pVals = psh.getRange(2, 1, psh.getLastRow() - 1, pInfo.width).getValues();
    for (var i = 0; i < pVals.length; i++) {
      var r = pVals[i];
      var rMid = pInfo.map['MemberId'] !== undefined ? String(r[pInfo.map['MemberId']] || '').trim() : '';
      var rUser = pInfo.map['Username'] !== undefined ? String(r[pInfo.map['Username']] || '').trim() : '';
      if ((rMid && rMid === mid) || (rUser && normalizeNameKey(rUser) === unameKey)) {
        devices.push({
          id: pInfo.map['Id'] !== undefined ? String(r[pInfo.map['Id']] || '') : '',
          ua: pInfo.map['UA'] !== undefined ? String(r[pInfo.map['UA']] || '') : '',
          created: pInfo.map['Created'] !== undefined ? String(r[pInfo.map['Created']] || '') : '',
          lastSeen: pInfo.map['LastSeen'] !== undefined ? String(r[pInfo.map['LastSeen']] || '') : '',
          disabled: pInfo.map['Disabled'] !== undefined ? String(r[pInfo.map['Disabled']] || '') : ''
        });
      }
    }
  }

  return { member: member, vacations: vacs, devices: devices };
}

/** Public: check whether a commander name exists, is active, and has already claimed a PIN. */
function memberLookup(ss, params) {
  var username = String(params.username || '').trim();
  if (!username) return { ok: false, error: 'username is required' };
  var m = resolveMemberRecord(ss, username, '');
  if (!m) return { ok: true, exists: false, active: false, claimed: false };

  var active = String(m.status || '').toLowerCase() === 'active';
  var claimed = false;
  var sh = ss.getSheetByName(MEMBER_AUTH_SHEET);
  if (sh && sh.getLastRow() >= 2) {
    var info = readHeaderInfo(sh);
    var row = findMemberAuthRow(sh, info, m.id);
    if (row && info.map['PinHash'] !== undefined) {
      claimed = !!String(sh.getRange(row, info.map['PinHash'] + 1).getValue() || '').trim();
    }
  }
  return {
    ok: true,
    exists: true,
    active: active,
    claimed: claimed,
    memberId: String(m.id),
    username: String(m.current_name),
    rank: String(m.rank || '')
  };
}

/** Public: claim an unclaimed active profile using Alliance Join Code (or Admin Invite/Reset Token) + personal PIN. */
function memberClaim(ss, params) {
  var username = String(params.username || '').trim();
  var pin = String(params.pin || '').trim();
  var joinCode = String(params.joinCode || '').trim();
  var inviteToken = String(params.inviteToken || '').trim();

  if (!username) return { ok: false, error: 'Commander username is required' };
  if (pin.length < 4 || pin.length > 64) return { ok: false, error: 'PIN/password must be 4–64 characters' };

  var m = resolveMemberRecord(ss, username, '');
  if (!m) return { ok: false, error: 'Commander not found on RYsE roster' };
  if (String(m.status || '').toLowerCase() !== 'active') {
    return { ok: false, error: 'Only active RYsE members can claim a profile' };
  }

  var res = getOrCreateSheet(ss, MEMBER_AUTH_SHEET, MEMBER_AUTH_HEADERS);
  var sh = res.sheet, info = res.info;
  var row = findMemberAuthRow(sh, info, m.id);

  var existingHash = '';
  var savedInvite = '';
  var savedInviteExp = '';
  if (row) {
    var rVals = sh.getRange(row, 1, 1, info.width).getValues()[0];
    existingHash = info.map['PinHash'] !== undefined ? String(rVals[info.map['PinHash']] || '').trim() : '';
    savedInvite = info.map['InviteToken'] !== undefined ? String(rVals[info.map['InviteToken']] || '').trim() : '';
    savedInviteExp = info.map['InviteExpires'] !== undefined ? String(rVals[info.map['InviteExpires']] || '').trim() : '';
  }

  // Validate either a valid per-member Invite/Reset token OR the Alliance Join Code
  var inviteValid = false;
  if (inviteToken && savedInvite && inviteToken === savedInvite) {
    var expMs = savedInviteExp ? Date.parse(savedInviteExp) : 0;
    if (!expMs || expMs > Date.now()) inviteValid = true;
  }

  if (!inviteValid) {
    if (existingHash) {
      return { ok: false, error: 'This profile is already claimed. Sign in with your PIN, or ask R4/R5 for a reset link.' };
    }
    var wantJoin = getMemberJoinCode();
    if (!wantJoin) return { ok: false, error: 'Alliance join code is not configured yet. Ask R4/R5.' };
    if (joinCode.toLowerCase() !== wantJoin.toLowerCase()) {
      logAdmin(ss, 'member_claim', 'denied', m.current_name + ' wrong join code');
      return { ok: false, error: 'Incorrect Alliance Join Code' };
    }
  }

  var now = new Date().toISOString();
  var salt = makeId('slt');
  var hash = sha256Hex(salt + ':' + pin);

  if (row) {
    setCellIfPresent(sh, info.map, row, 'Username', m.current_name);
    setCellIfPresent(sh, info.map, row, 'Salt', salt);
    setCellIfPresent(sh, info.map, row, 'PinHash', hash);
    setCellIfPresent(sh, info.map, row, 'ClaimedAt', now);
    setCellIfPresent(sh, info.map, row, 'LastLogin', now);
    setCellIfPresent(sh, info.map, row, 'InviteToken', '');
    setCellIfPresent(sh, info.map, row, 'InviteExpires', '');
  } else {
    var line = [];
    for (var c = 0; c < info.width; c++) line.push('');
    var obj = {
      'MemberId': String(m.id),
      'Username': String(m.current_name),
      'Salt': salt,
      'PinHash': hash,
      'ClaimedAt': now,
      'LastLogin': now,
      'RevokedBefore': '',
      'InviteToken': '',
      'InviteExpires': ''
    };
    for (var k in obj) {
      if (info.map[k] !== undefined) line[info.map[k]] = obj[k];
    }
    sh.appendRow(line);
  }

  var token = signMemberToken(m.id, m.current_name);
  logAdmin(ss, 'member_claim', 'ok', m.current_name + (inviteValid ? ' (via invite)' : ' (via join code)'));
  var bundle = getMemberPortalBundle(ss, m);
  return { ok: true, token: token, member: bundle.member, vacations: bundle.vacations, devices: bundle.devices };
}

/** Public: sign in with Commander username + personal PIN. */
function memberLogin(ss, params) {
  var username = String(params.username || '').trim();
  var pin = String(params.pin || '').trim();
  if (!username || !pin) return { ok: false, error: 'username and PIN are required' };

  var m = resolveMemberRecord(ss, username, '');
  if (!m || String(m.status || '').toLowerCase() !== 'active') {
    return { ok: false, error: 'Active commander not found' };
  }

  var sh = ss.getSheetByName(MEMBER_AUTH_SHEET);
  if (!sh || sh.getLastRow() < 2) return { ok: false, error: 'Profile not claimed yet' };
  var info = readHeaderInfo(sh);
  var row = findMemberAuthRow(sh, info, m.id);
  if (!row) return { ok: false, error: 'Profile not claimed yet — use Alliance Join Code first' };

  var rVals = sh.getRange(row, 1, 1, info.width).getValues()[0];
  var salt = info.map['Salt'] !== undefined ? String(rVals[info.map['Salt']] || '') : '';
  var wantHash = info.map['PinHash'] !== undefined ? String(rVals[info.map['PinHash']] || '') : '';
  if (!wantHash) return { ok: false, error: 'Profile not claimed yet' };

  if (sha256Hex(salt + ':' + pin) !== wantHash) {
    logAdmin(ss, 'member_login', 'denied', m.current_name);
    return { ok: false, error: 'Incorrect PIN' };
  }

  setCellIfPresent(sh, info.map, row, 'LastLogin', new Date().toISOString());
  var token = signMemberToken(m.id, m.current_name);
  var bundle = getMemberPortalBundle(ss, m);
  return { ok: true, token: token, member: bundle.member, vacations: bundle.vacations, devices: bundle.devices };
}

function memberMe(ss, params) {
  var auth = verifyMemberToken(ss, params.token);
  if (!auth.ok) return { ok: false, error: auth.error };
  var bundle = getMemberPortalBundle(ss, auth.member);
  return { ok: true, member: bundle.member, vacations: bundle.vacations, devices: bundle.devices };
}

/** Authenticated member: update ONLY their own allowlisted profile fields. */
function memberUpdateProfile(ss, params) {
  var auth = verifyMemberToken(ss, params.token);
  if (!auth.ok) return { ok: false, error: auth.error };

  var rec = { id: auth.memberId };
  var selfAllowed = ['location', 'timezone', 'notes', 'profession', 'current_squad_power', 'avatar'];
  var touched = [];
  for (var i = 0; i < selfAllowed.length; i++) {
    var k = selfAllowed[i];
    if (params[k] !== undefined) {
      rec[k] = typeof params[k] === 'object' && params[k] !== null
        ? JSON.stringify(params[k])
        : String(params[k]).slice(0, 500);
      touched.push(k);
    }
  }
  if (!touched.length) return { ok: false, error: 'no editable profile fields provided' };

  // Internal write (bypassing admin secret check because verifyMemberToken already scoped rec.id strictly)
  var adminSec = PropertiesService.getScriptProperties().getProperty('ADMIN_SECRET') || '';
  var res = entityUpsert(ss, { secret: adminSec, sheet: 'Members', record: rec });
  if (!res.ok) return res;

  logAdmin(ss, 'member_profile', 'ok', auth.username + ' updated ' + touched.join(','));
  var refreshed = resolveMemberRecord(ss, auth.username, auth.memberId);
  var bundle = getMemberPortalBundle(ss, refreshed || auth.member);
  return { ok: true, member: bundle.member, vacations: bundle.vacations, devices: bundle.devices };
}

function memberPushRemove(ss, params) {
  var auth = verifyMemberToken(ss, params.token);
  if (!auth.ok) return { ok: false, error: auth.error };
  var id = String(params.id || '').trim();
  if (!id) return { ok: false, error: 'id is required' };

  var sh = ss.getSheetByName(PUSH_SHEET);
  if (!sh || sh.getLastRow() < 2) return { ok: true, removed: false };
  var info = readHeaderInfo(sh);
  var row = pushFindRowById(sh, info, id);
  if (!row) return { ok: true, removed: false };

  var rVals = sh.getRange(row, 1, 1, info.width).getValues()[0];
  var rMid = info.map['MemberId'] !== undefined ? String(rVals[info.map['MemberId']] || '').trim() : '';
  var rUser = info.map['Username'] !== undefined ? String(rVals[info.map['Username']] || '').trim() : '';
  if (rMid !== auth.memberId && normalizeNameKey(rUser) !== normalizeNameKey(auth.username)) {
    return { ok: false, error: 'cannot remove another member device' };
  }

  sh.deleteRow(row);
  logAdmin(ss, 'member_push_remove', 'ok', auth.username + ' removed ' + id);
  var bundle = getMemberPortalBundle(ss, auth.member);
  return { ok: true, removed: true, devices: bundle.devices };
}

/** Admin: list claimed member portal accounts (never returns PinHash or Salt). */
function adminMemberAuthList(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };
  var rows = readSheetObjects(ss, MEMBER_AUTH_SHEET, ['Salt', 'PinHash', 'InviteToken']);
  return {
    ok: true,
    joinCodeConfigured: !!getMemberJoinCode(),
    joinCode: getMemberJoinCode(),
    count: rows.length,
    accounts: rows
  };
}

/** Admin: generate a 7-day 1-click claim / PIN-reset token for any member. */
function adminMemberInvite(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };
  var m = resolveMemberRecord(ss, params.username || '', params.memberId || '');
  if (!m) return { ok: false, error: 'member not found' };

  var res = getOrCreateSheet(ss, MEMBER_AUTH_SHEET, MEMBER_AUTH_HEADERS);
  var sh = res.sheet, info = res.info;
  var row = findMemberAuthRow(sh, info, m.id);
  var inv = makeId('inv') + '_' + Math.floor(Math.random() * 1e9).toString(36);
  var exp = new Date(Date.now() + 7 * 86400000).toISOString();

  if (row) {
    setCellIfPresent(sh, info.map, row, 'Username', m.current_name);
    setCellIfPresent(sh, info.map, row, 'InviteToken', inv);
    setCellIfPresent(sh, info.map, row, 'InviteExpires', exp);
  } else {
    var line = [];
    for (var c = 0; c < info.width; c++) line.push('');
    var obj = { 'MemberId': String(m.id), 'Username': String(m.current_name), 'InviteToken': inv, 'InviteExpires': exp };
    for (var k in obj) {
      if (info.map[k] !== undefined) line[info.map[k]] = obj[k];
    }
    sh.appendRow(line);
  }
  logAdmin(ss, 'admin_member_invite', 'ok', m.current_name);
  return { ok: true, memberId: String(m.id), username: String(m.current_name), inviteToken: inv, expires: exp };
}

/** Admin: revoke active sessions or unclaim a member's portal account. */
function adminMemberReset(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };
  var mid = String(params.memberId || '').trim();
  var mode = String(params.mode || 'unclaim').toLowerCase();
  if (!mid) return { ok: false, error: 'memberId is required' };

  var sh = ss.getSheetByName(MEMBER_AUTH_SHEET);
  if (!sh || sh.getLastRow() < 2) return { ok: true, updated: false };
  var info = readHeaderInfo(sh);
  var row = findMemberAuthRow(sh, info, mid);
  if (!row) return { ok: true, updated: false };

  if (mode === 'revoke') {
    setCellIfPresent(sh, info.map, row, 'RevokedBefore', new Date().toISOString());
  } else {
    sh.deleteRow(row);
  }
  logAdmin(ss, 'admin_member_reset', 'ok', mode + ' ' + mid);
  return { ok: true, mode: mode, memberId: mid };
}

/** Admin: set or rotate the Alliance Join Code right from admin.html. */
function adminSetJoinCode(ss, params) {
  if (!adminSecretOk(params.secret)) return { ok: false, error: 'unauthorized' };
  var code = String(params.joinCode || '').trim();
  if (code.length < 4 || code.length > 40) return { ok: false, error: 'Join code must be 4–40 characters' };
  PropertiesService.getScriptProperties().setProperty('MEMBER_JOIN_CODE', code);
  logAdmin(ss, 'admin_set_join_code', 'ok', 'updated join code');
  return { ok: true, joinCode: code };
}

// ============================================================
// EDITOR SETUP & SANITY CHECKS
// ============================================================

/** Run ONCE in the Apps Script editor to grant UrlFetchApp permission. */
function authorizePush() {
  var res = UrlFetchApp.fetch('https://fcm.googleapis.com/fcm/send/authorize-probe', {
    method: 'post',
    contentType: 'application/octet-stream',
    payload: 'probe',
    muteHttpExceptions: true
  });
  Logger.log('Authorized! FCM status=' + res.getResponseCode());
}

function testBootstrap() {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var out = getBootstrap(ss, {});
  Logger.log('Alliance: ' + JSON.stringify(out.alliance.tag) + ' Members: ' + out.members.length);
}
