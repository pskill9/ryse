/* =============================================================
   [RYsE] Official 2-Trains-Per-Day (14/week) Scheduling Engine
   Supports Competition Week & Rest Week templates, active R3+
   eligibility, vacation exclusions, max 2x/week cap, leaderboard
   cascading, protection hints, and nearest-TZ Conductor/VIP pairing.
   ============================================================= */

export const ELIGIBLE_RANKS = new Set(["R5", "R4", "R3"]);
export const SERVER_OFFSET_HOURS = -2; // Last War server time = GMT-2
export const TRAIN1_SERVER_TIME = "12:00"; // 14:00 UTC
export const TRAIN2_SERVER_TIME = "18:00"; // 20:00 UTC
export const TRAIN1_UTC_HOUR = 14;
export const TRAIN2_UTC_HOUR = 20;

export function normalizeName(s) {
  return String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
}

export function stripDiacritics(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function dateOnly(s) {
  if (!s) return "";
  const m = String(s).match(/(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : String(s).slice(0, 10);
}

export function mondayOfIso(iso) {
  const dt = dateOnly(iso);
  if (!dt) return "";
  const d = new Date(dt + "T00:00:00Z");
  if (isNaN(d.getTime())) return "";
  const day = d.getUTCDay();
  d.setUTCDate(d.getUTCDate() - (day === 0 ? 6 : day - 1));
  return d.toISOString().slice(0, 10);
}

export function sundayOfIso(iso) {
  const dt = dateOnly(iso);
  if (!dt) return "";
  const d = new Date(dt + "T00:00:00Z");
  if (isNaN(d.getTime())) return "";
  d.setUTCDate(d.getUTCDate() - d.getUTCDay());
  return d.toISOString().slice(0, 10);
}

export function nextSundayIso(fromDate = new Date()) {
  const daysUntilSun = (7 - fromDate.getUTCDay()) % 7 || 7;
  return new Date(fromDate.getTime() + daysUntilSun * 86400000).toISOString().slice(0, 10);
}

export function addDaysIso(iso, days) {
  const ms = Date.parse(dateOnly(iso) + "T00:00:00Z");
  return new Date(ms + days * 86400000).toISOString().slice(0, 10);
}

export function fmtMmDdYy(iso) {
  const dt = dateOnly(iso);
  if (!dt || dt.length < 10) return dt;
  return dt.slice(5, 7) + dt.slice(8, 10) + dt.slice(2, 4);
}

export function parsePowerVal(val) {
  if (val === null || val === undefined || val === "") return 0;
  if (typeof val === "number") return isNaN(val) ? 0 : val;
  const s = String(val).trim().replace(/,/g, "").toUpperCase();
  const m = s.match(/^([0-9]*\.?[0-9]+)\s*([KMB])?$/);
  if (!m) return Number(s) || 0;
  const n = parseFloat(m[1]);
  if (m[2] === "B") return Math.round(n * 1e9);
  if (m[2] === "M") return Math.round(n * 1e6);
  if (m[2] === "K") return Math.round(n * 1e3);
  return n;
}

export function parseUtcOffsetHours(tz) {
  if (!tz) return null;
  const s = String(tz).trim();
  const m = s.match(/(?:UTC|GMT)\s*([+-])\s*(\d{1,2})(?::(\d{2}))?/i);
  if (m) {
    return (m[1] === "-" ? -1 : 1) * (Number(m[2]) + Number(m[3] || 0) / 60);
  }
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: s,
      timeZoneName: "shortOffset",
    }).formatToParts(new Date());
    const tzPart = (parts.find((p) => p.type === "timeZoneName") || {}).value || "";
    const m2 = tzPart.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/i);
    if (m2) return (m2[1] === "-" ? -1 : 1) * (Number(m2[2]) + Number(m2[3] || 0) / 60);
    if (tzPart === "GMT" || tzPart === "UTC") return 0;
  } catch {}
  return null;
}

export function tzCircularDiff(offA, offB) {
  if (offA === null || offA === undefined || offB === null || offB === undefined) return null;
  const d = Math.abs(offA - offB);
  return Math.round(Math.min(d, 24 - d) * 10) / 10;
}

export function tzCost(offA, offB) {
  const d = tzCircularDiff(offA, offB);
  return d === null ? 6 : d;
}

/**
 * Format a player's local departure time given the train's server departure time ("12:00" or "18:00" GMT-2).
 */
export function formatLocalDepartureTime(serverTime, offsetHours) {
  if (offsetHours === null || offsetHours === undefined) return "";
  const m = String(serverTime || "12:00").match(/^(\d{1,2}):(\d{2})/);
  const sHour = m ? Number(m[1]) : 12;
  const sMin = m ? Number(m[2]) : 0;
  const utcMinutes = (sHour - SERVER_OFFSET_HOURS) * 60 + sMin;
  let localMinutes = Math.round(utcMinutes + offsetHours * 60);
  let dayShift = "";
  if (localMinutes >= 1440) {
    localMinutes -= 1440;
    dayShift = "+1d";
  } else if (localMinutes < 0) {
    localMinutes += 1440;
    dayShift = "-1d";
  }
  const hh = String(Math.floor(localMinutes / 60) % 24).padStart(2, "0");
  const mm = String(localMinutes % 60).padStart(2, "0");
  return `${hh}:${mm}${dayShift}`;
}

/**
 * Score how well a pair's timezone fits Train 1 (14:00 UTC, EU/Asia friendly)
 * vs Train 2 (20:00 UTC, Americas friendly).
 * Lower = more awake/comfortable (target local time ~17:00 = 5pm).
 */
export function departureAwakePenalty(pairOffA, pairOffB, utcHour) {
  const offs = [pairOffA, pairOffB].filter((o) => o !== null && o !== undefined);
  if (!offs.length) return 6;
  let sum = 0;
  for (const off of offs) {
    let localH = (utcHour + off) % 24;
    if (localH < 0) localH += 24;
    // Target awake/prime window: 09:00..22:00 (ideal ~16:00). Sleeping 00:00..06:30 penalized heavily.
    const distFromPrime = Math.min(Math.abs(localH - 16), 24 - Math.abs(localH - 16));
    sum += distFromPrime;
  }
  return sum / offs.length;
}

/**
 * Protection hint comparing Conductor vs VIP strength (THP preferred when both present, else power_level).
 * If Conductor is stronger -> "Select VIP"
 * If VIP is stronger -> "Select Guardian Protector"
 */
export function computeProtectionHint(conductor, vip) {
  if (!conductor || !vip) return { short: "Select VIP", full: "Select VIP" };
  const cThp = parsePowerVal(conductor.current_total_hero_power);
  const vThp = parsePowerVal(vip.current_total_hero_power);
  const cPow = parsePowerVal(conductor.power_level);
  const vPow = parsePowerVal(vip.power_level);
  const useThp = cThp > 0 && vThp > 0;
  const cStr = useThp ? cThp : cPow;
  const vStr = useThp ? vThp : vPow;
  if (vStr > cStr) {
    return { short: "Select Guardian", full: "Select Guardian Protector" };
  }
  return { short: "Select VIP", full: "Select VIP" };
}

/**
 * Build member lookup index & helper functions.
 */
export function buildMemberIndex(members = [], excused = [], weekStartIso = "", weekEndIso = "") {
  const byId = new Map();
  const byName = new Map();
  const byStripped = new Map();

  const vacationIds = new Set();
  for (const v of excused || []) {
    const s = dateOnly(v.start_date || v.period_date);
    const e = dateOnly(v.end_date || v.period_date || v.start_date);
    if (s && e && weekStartIso && weekEndIso && s <= weekEndIso && e >= weekStartIso) {
      vacationIds.add(String(v.member_id));
    }
  }

  const enriched = [];
  for (const raw of members || []) {
    const id = String(raw.id || "");
    const rank = String(raw.rank || "").trim().toUpperCase();
    const status = String(raw.status || "active").trim().toLowerCase();
    const onVacation = vacationIds.has(id);
    const eligible = status === "active" && ELIGIBLE_RANKS.has(rank) && !onVacation;
    const m = {
      ...raw,
      id,
      name: String(raw.current_name || raw.name || "").trim(),
      rank,
      status,
      onVacation,
      eligible,
      offset: parseUtcOffsetHours(raw.timezone),
      thpNum: parsePowerVal(raw.current_total_hero_power),
      powerNum: parsePowerVal(raw.power_level),
    };
    enriched.push(m);
    if (id) byId.set(id, m);
    if (m.name) {
      byName.set(normalizeName(m.name), m);
      byStripped.set(stripDiacritics(m.name), m);
    }
    if (raw.previous_names) {
      String(raw.previous_names)
        .split(/[,;|]/)
        .map((x) => x.trim())
        .filter(Boolean)
        .forEach((p) => {
          if (!byName.has(normalizeName(p))) byName.set(normalizeName(p), m);
          if (!byStripped.has(stripDiacritics(p))) byStripped.set(stripDiacritics(p), m);
        });
    }
  }

  function resolve(memberId, memberName) {
    if (memberId && byId.has(String(memberId))) return byId.get(String(memberId));
    if (memberName) {
      const k = normalizeName(memberName);
      if (byName.has(k)) return byName.get(k);
      const st = stripDiacritics(memberName);
      if (byStripped.has(st)) return byStripped.get(st);
    }
    return null;
  }

  return { enriched, byId, resolve, vacationIds };
}

/**
 * Exact minimum-total-ΔTZ bipartite assignment of left[] to right[] (N <= 8).
 * Enforces no self-pairing (left[i].id !== right[j].id).
 * Optional extraCostFn(i, j) adds small tie-breaker penalties (e.g., cross-block swap preference).
 */
export function optimalBipartiteMatch(left, right, extraCostFn = null) {
  const n = Math.min(left.length, right.length);
  if (n === 0) return [];
  const L = left.slice(0, n);
  const R = right.slice(0, n);
  const matrix = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => {
      const a = L[i], b = R[j];
      const selfPen = a && b && a.id && b.id && a.id === b.id ? 1000 : 0;
      const extra = extraCostFn ? extraCostFn(i, j) : 0;
      return tzCost(a ? a.offset : null, b ? b.offset : null) + selfPen + extra;
    })
  );
  const order = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => j).sort((a, b) => matrix[i][a] - matrix[i][b])
  );
  // Lower bound suffix: minimum possible cost for each remaining row i..n-1
  const rowMin = matrix.map((row) => Math.min(...row));
  const suffixMin = new Array(n + 1).fill(0);
  for (let i = n - 1; i >= 0; i--) suffixMin[i] = suffixMin[i + 1] + rowMin[i];

  let bestCost = Infinity;
  let bestPerm = null;
  const used = new Array(n).fill(false);
  const cur = new Array(n);

  function dfs(i, cost) {
    if (cost + suffixMin[i] >= bestCost) return;
    if (i === n) {
      bestCost = cost;
      bestPerm = cur.slice();
      return;
    }
    for (const j of order[i]) {
      if (used[j]) continue;
      const c2 = cost + matrix[i][j];
      if (c2 + suffixMin[i + 1] >= bestCost) continue;
      used[j] = true;
      cur[i] = j;
      dfs(i + 1, c2);
      used[j] = false;
    }
  }
  dfs(0, 0);
  if (!bestPerm) return L.map((a, i) => ({ left: a, right: R[i], rightIdx: i }));
  return bestPerm.map((j, i) => ({ left: L[i], right: R[j], rightIdx: j }));
}

/**
 * Build ranked leaderboards for a chosen week / event from Sheets modules.
 */
export function buildLeaderboards({
  memberIndex,
  vsScores = [],
  vsWeek = "",
  donationScores = [],
  donationWeek = "",
  dsEvents = [],
  dsScores = [],
  dsEventId = "",
  starAwards = [],
  starEventDate = "",
}) {
  // 1. VS weekly totals (dedupe max per member per day, sum across week)
  const vsDayMax = new Map();
  const vsTargetWk = vsWeek || "";
  for (const s of vsScores || []) {
    const dt = dateOnly(s.competition_id || s.recorded_date);
    if (!dt) continue;
    if (vsTargetWk && mondayOfIso(dt) !== vsTargetWk) continue;
    const mem = memberIndex.resolve(s.member_id, s.member_name);
    if (!mem) continue;
    const k = mem.id + "|" + dt;
    const val = Number(s.score) || 0;
    if (!vsDayMax.has(k) || val > vsDayMax.get(k).val) {
      vsDayMax.set(k, { mem, val });
    }
  }
  const vsTotals = new Map();
  for (const { mem, val } of vsDayMax.values()) {
    const cur = vsTotals.get(mem.id) || { mem, score: 0 };
    cur.score += val;
    vsTotals.set(mem.id, cur);
  }
  const vsRanked = [...vsTotals.values()]
    .sort((a, b) => b.score - a.score)
    .map((x, idx) => ({ mem: x.mem, score: x.score, rank: idx + 1 }));

  // 2. Tech Donations weekly leaderboard (dedupe MAX per member+date, then SUM across all days in week_of)
  const donDayMax = new Map();
  const donTargetWk = donationWeek || "";
  for (const d of donationScores || []) {
    const wk = dateOnly(d.week_of) || mondayOfIso(d.recorded_date || d.date);
    if (donTargetWk && wk !== donTargetWk) continue;
    const mem = memberIndex.resolve(d.member_id, d.member_name);
    if (!mem) continue;
    const recDt = dateOnly(d.recorded_date || d.date) || wk || "single";
    const val = Number(d.amount || d.score) || 0;
    const dk = mem.id + "|" + recDt;
    if (!donDayMax.has(dk) || val > donDayMax.get(dk).val) {
      donDayMax.set(dk, { mem, val });
    }
  }
  const donTotals = new Map();
  for (const { mem, val } of donDayMax.values()) {
    const cur = donTotals.get(mem.id) || { mem, score: 0 };
    cur.score += val;
    donTotals.set(mem.id, cur);
  }
  const donationsRanked = [...donTotals.values()]
    .sort((a, b) => b.score - a.score)
    .map((x, idx) => ({ mem: x.mem, score: x.score, rank: idx + 1 }));

  // 3. Desert Storm Team A & Team B leaderboards (latest event with scores unless specified)
  const sortedDs = (dsEvents || []).slice().sort((a, b) => dateOnly(b.event_date).localeCompare(dateOnly(a.event_date)));
  let chosenDs = dsEventId ? sortedDs.find((e) => e.id === dsEventId) : null;
  if (!chosenDs) {
    chosenDs = sortedDs.find((e) => (dsScores || []).some((s) => s.event_id === e.id)) || sortedDs[0] || null;
  }
  const dsForEvent = chosenDs ? (dsScores || []).filter((s) => s.event_id === chosenDs.id) : [];
  function rankDsTeam(teamLetter) {
    const map = new Map();
    for (const s of dsForEvent) {
      const t = String(s.team || "").trim().toUpperCase();
      if (t !== teamLetter && t !== "TEAM " + teamLetter) continue;
      const mem = memberIndex.resolve(s.member_id, s.member_name);
      if (!mem) continue;
      const val = Number(s.score) || 0;
      const cur = map.get(mem.id);
      if (!cur || val > cur.score) map.set(mem.id, { mem, score: val });
    }
    return [...map.values()]
      .sort((a, b) => b.score - a.score)
      .map((x, idx) => ({ mem: x.mem, score: x.score, rank: idx + 1 }));
  }
  const dsARanked = rankDsTeam("A");
  const dsBRanked = rankDsTeam("B");

  // 4. Alliance Star winners (mvp, good_helper, shining_star)
  const starMap = {};
  const filteredStars = starEventDate
    ? (starAwards || []).filter((a) => dateOnly(a.event_date) === dateOnly(starEventDate))
    : (starAwards || []);
  for (const a of filteredStars) {
    const k = String(a.award_key || "").toLowerCase();
    const mem = memberIndex.resolve(a.member_id, a.member_name);
    if (mem && !starMap[k]) starMap[k] = mem;
  }

  return {
    vsRanked,
    donationsRanked,
    dsEvent: chosenDs,
    dsARanked,
    dsBRanked,
    starMap,
  };
}

/**
 * Deterministic-capable randomizer picker that prefers:
 * 1) Eligible active R3+ members not on vacation, under max 2x/week cap, not equal to partner
 * 2) 0-slot members first (before 1-slot members)
 * 3) Closest timezone(s) to partner (within minΔ + 2h) before randomly choosing
 */
function pickTzRandomizer(candidates, partnerMem, usageMap, maxPerWeek, rng) {
  const partnerId = partnerMem ? partnerMem.id : "";
  const partnerOff = partnerMem ? partnerMem.offset : null;

  const valid = candidates.filter((m) =>
    m && m.eligible && m.id !== partnerId && (usageMap.get(m.id) || 0) < maxPerWeek
  );
  if (!valid.length) return null;

  const zeroUsed = valid.filter((m) => (usageMap.get(m.id) || 0) === 0);
  const tier = zeroUsed.length ? zeroUsed : valid;

  if (partnerOff === null || partnerOff === undefined) {
    return tier[Math.floor(rng() * tier.length)];
  }

  const withDiff = tier.map((m) => ({ m, diff: tzCost(partnerOff, m.offset) }));
  const minDiff = Math.min(...withDiff.map((x) => x.diff));
  const near = withDiff.filter((x) => x.diff <= minDiff + 2.0).map((x) => x.m);
  const pool = near.length ? near : tier;
  return pool[Math.floor(rng() * pool.length)];
}

/**
 * Order two equivalent trains on the same day so EU/Asia-friendly TZ pair gets Train 1 (12:00 GMT-2 / 14:00 UTC)
 * and Americas-friendly TZ pair gets Train 2 (18:00 GMT-2 / 20:00 UTC).
 */
function orderSameDayByServerWindow(pairA, pairB) {
  const penKeep =
    departureAwakePenalty(pairA.conductor?.offset, pairA.vip?.offset, TRAIN1_UTC_HOUR) +
    departureAwakePenalty(pairB.conductor?.offset, pairB.vip?.offset, TRAIN2_UTC_HOUR);
  const penSwap =
    departureAwakePenalty(pairB.conductor?.offset, pairB.vip?.offset, TRAIN1_UTC_HOUR) +
    departureAwakePenalty(pairA.conductor?.offset, pairA.vip?.offset, TRAIN2_UTC_HOUR);
  return penSwap + 0.25 < penKeep ? [pairB, pairA] : [pairA, pairB];
}

/**
 * Main generator: builds all 14 Sunday–Saturday trains for either:
 *   template = "competition" | "rest"
 */
export function generateWeeklyTrainSchedule({
  template = "competition",
  weekStartSunday,
  members = [],
  excused = [],
  vsScores = [],
  vsWeek = "",
  donationScores = [],
  donationWeek = "",
  dsEvents = [],
  dsScores = [],
  dsEventId = "",
  starAwards = [],
  starEventDate = "",
  officers = {}, // { warlord, recruiter, muse, butler } member IDs for Rest Week
  maxPerWeek = 2,
  rng = Math.random,
}) {
  const startSun = sundayOfIso(weekStartSunday || nextSundayIso());
  const endSat = addDaysIso(startSun, 6);
  const memberIndex = buildMemberIndex(members, excused, startSun, endSat);
  const lb = buildLeaderboards({
    memberIndex,
    vsScores,
    vsWeek,
    donationScores,
    donationWeek,
    dsEvents,
    dsScores,
    dsEventId,
    starAwards,
    starEventDate,
  });

  const usage = new Map(); // memberId -> count (max 2)
  const canUse = (m, excludeId = "") =>
    !!m && m.eligible && m.id !== excludeId && (usage.get(m.id) || 0) < maxPerWeek;
  const markUsed = (m) => {
    if (!m || !m.id) return m;
    usage.set(m.id, (usage.get(m.id) || 0) + 1);
    return m;
  };

  // Take next eligible member from a ranked leaderboard starting from a cursor (cascades automatically!)
  function createCursor(rankedList, labelPrefix) {
    let idx = 0;
    const pickedIds = new Set();
    return {
      next(excludeId = "") {
        while (idx < rankedList.length) {
          const item = rankedList[idx++];
          if (pickedIds.has(item.mem.id)) continue;
          if (!canUse(item.mem, excludeId)) continue;
          pickedIds.add(item.mem.id);
          markUsed(item.mem);
          return { mem: item.mem, label: `${labelPrefix} #${item.rank}` };
        }
        return { mem: null, label: `${labelPrefix} (unfilled)` };
      },
      peekMany(count) {
        const out = [];
        while (idx < rankedList.length && out.length < count) {
          const item = rankedList[idx++];
          if (pickedIds.has(item.mem.id)) continue;
          if (!canUse(item.mem)) continue;
          pickedIds.add(item.mem.id);
          markUsed(item.mem);
          out.push({ mem: item.mem, label: `${labelPrefix} #${item.rank}` });
        }
        return out;
      },
      allMembers() {
        return rankedList.map((x) => x.mem);
      },
    };
  }

  const activeR5 = memberIndex.enriched.find((m) => m.eligible && m.rank === "R5") ||
    memberIndex.enriched.find((m) => m.status === "active" && m.rank === "R5") || null;
  const activeR4s = memberIndex.enriched
    .filter((m) => m.eligible && m.rank === "R4")
    .sort((a, b) => b.powerNum - a.powerNum);
  const activeR3s = memberIndex.enriched
    .filter((m) => m.eligible && m.rank === "R3")
    .sort((a, b) => b.powerNum - a.powerNum);

  const dsACur = createCursor(lb.dsARanked, "DS A");
  const dsBCur = createCursor(lb.dsBRanked, "DS B");
  const donCur = createCursor(lb.donationsRanked, "Donations");
  const vsCur = createCursor(lb.vsRanked, "VS");

  const slots = []; // 14 items: { dayOffset 0..6, trainNum 1|2, conductor, cCriteria, vip, vCriteria, isRandomC, isRandomV }
  const isComp = template !== "rest";

  if (isComp) {
    // ================= COMPETITION WEEK (14 TRAINS) =================
    // Reserve deterministic fixed Conductors & Star VIPs first so randomizers respect the 2x/week cap!

    // Sunday Conductors: DS A #1, DS B #1
    const sunC1 = dsACur.next();
    const sunC2 = dsBCur.next();

    // Monday Conductors: DS A #2, DS B #2; VIPs: Good Helper, Shining Star
    const monC1 = dsACur.next();
    const monC2 = dsBCur.next();

    const pickStarOrFallback = (key, title, excludeId, fallbackCur) => {
      const m = lb.starMap[key];
      if (canUse(m, excludeId)) {
        markUsed(m);
        return { mem: m, label: `${title} (Alliance Star)` };
      }
      const fb = fallbackCur.next(excludeId);
      return { mem: fb.mem, label: fb.mem ? `${title} fallback (${fb.label})` : `${title} (unfilled)` };
    };
    const monV1 = pickStarOrFallback("good_helper", "Good Helper", monC1.mem?.id, donCur);
    const monV2 = pickStarOrFallback("shining_star", "Shining Star", monC2.mem?.id, vsCur);

    // Tuesday–Friday fixed Conductors (exact template T1/T2 order!):
    //   Tue T1: DS A #3 | Tue T2: DS B #3
    //   Wed T1: Tech Donations #1 | Wed T2: Tech Donations #2
    //   Thu T1: VS #1 | Thu T2: VS #2
    //   Fri T1: VS #3 | Fri T2: VS #4
    //   (plus reserve VS #5 for Sat T1)
    const tueC1 = dsACur.next();
    const tueC2 = dsBCur.next();
    const wedC1 = donCur.next();
    const wedC2 = donCur.next();
    const wedC1Lbl = wedC1.label.replace(/^Donations/, "Tech Donations");
    const wedC2Lbl = wedC2.label.replace(/^Donations/, "Tech Donations");

    const vsTop5 = vsCur.peekMany(5); // VS #1..#5
    const satVs5 = vsTop5[4] || { mem: null, label: "VS #5 (unfilled)" };

    // Ranked VIP pool across Tue–Fri: 4 Donations VIPs (#3..#6) + 4 VS VIPs (#6..#9)
    const tueWedVips = donCur.peekMany(4); // home block: Tue–Wed (rows 0..3)
    const thuFriVips = vsCur.peekMany(4);  // home block: Thu–Fri (rows 4..7)

    const tueFriConductors = [
      { mem: tueC1.mem, label: tueC1.label },
      { mem: tueC2.mem, label: tueC2.label },
      { mem: wedC1.mem, label: wedC1Lbl },
      { mem: wedC2.mem, label: wedC2Lbl },
      vsTop5[0] || { mem: null, label: "VS #1 (unfilled)" },
      vsTop5[1] || { mem: null, label: "VS #2 (unfilled)" },
      vsTop5[2] || { mem: null, label: "VS #3 (unfilled)" },
      vsTop5[3] || { mem: null, label: "VS #4 (unfilled)" },
    ];
    const tueFriVips = [
      ...tueWedVips.map((v) => ({ ...v, homeBlock: 0 })),
      ...thuFriVips.map((v) => ({ ...v, homeBlock: 1 })),
    ];
    while (tueFriVips.length < 8) {
      tueFriVips.push({ mem: null, label: "VIP (unfilled)", homeBlock: tueFriVips.length < 4 ? 0 : 1 });
    }

    // Exact 8x8 global min-ΔTZ matching across Tue–Fri!
    // Small +0.4h tie-breaker keeps VIPs in their natural block (Tue–Wed vs Thu–Fri)
    // unless a cross-day swap genuinely improves timezone alignment!
    const tueFriMatches = optimalBipartiteMatch(
      tueFriConductors.map((x) => x.mem),
      tueFriVips.map((x) => x.mem),
      (i, j) => {
        const condBlock = i < 4 ? 0 : 1;
        const vipBlock = tueFriVips[j] ? tueFriVips[j].homeBlock : condBlock;
        return condBlock === vipBlock ? 0 : 0.4;
      }
    );
    const tueFriPairs = tueFriConductors.map((cObj, i) => {
      const m = tueFriMatches[i];
      const vObj = (m && tueFriVips[m.rightIdx]) || { mem: null, label: "VIP (unfilled)" };
      return { conductor: cObj.mem, cCriteria: cObj.label, vip: vObj.mem, vCriteria: vObj.label };
    });

    // Saturday T2 Conductor: Alliance Leader (R5)
    let satR5 = null;
    if (canUse(activeR5)) {
      satR5 = markUsed(activeR5);
    } else if (activeR5) {
      // Fallback to top eligible R4 if R5 is on vacation/capped
      const alt = activeR4s.find((m) => canUse(m));
      satR5 = alt ? markUsed(alt) : activeR5;
    }

    // Now fill all 4 Randomizer VIP slots (TZ-matched to their Conductor, preferring 0-slot members!)
    const dsAPool = lb.dsARanked.length ? lb.dsARanked.map((x) => x.mem) : activeR3s;
    const dsBPool = lb.dsBRanked.length ? lb.dsBRanked.map((x) => x.mem) : activeR3s;

    const sunV1 = markUsed(pickTzRandomizer(dsAPool, sunC1.mem, usage, maxPerWeek, rng));
    const sunV2 = markUsed(pickTzRandomizer(dsBPool, sunC2.mem, usage, maxPerWeek, rng));
    const satV1 = markUsed(pickTzRandomizer(activeR3s, satVs5.mem, usage, maxPerWeek, rng));
    const satV2 = markUsed(pickTzRandomizer(activeR4s, satR5, usage, maxPerWeek, rng));

    slots.push(
      { dayOffset: 0, trainNum: 1, conductor: sunC1.mem, cCriteria: sunC1.label, vip: sunV1, vCriteria: "DS A Randomizer", isRandomV: true },
      { dayOffset: 0, trainNum: 2, conductor: sunC2.mem, cCriteria: sunC2.label, vip: sunV2, vCriteria: "DS B Randomizer", isRandomV: true },
      { dayOffset: 1, trainNum: 1, conductor: monC1.mem, cCriteria: monC1.label, vip: monV1.mem, vCriteria: monV1.label },
      { dayOffset: 1, trainNum: 2, conductor: monC2.mem, cCriteria: monC2.label, vip: monV2.mem, vCriteria: monV2.label },
      { dayOffset: 2, trainNum: 1, ...tueFriPairs[0] },
      { dayOffset: 2, trainNum: 2, ...tueFriPairs[1] },
      { dayOffset: 3, trainNum: 1, ...tueFriPairs[2] },
      { dayOffset: 3, trainNum: 2, ...tueFriPairs[3] },
      { dayOffset: 4, trainNum: 1, ...tueFriPairs[4] },
      { dayOffset: 4, trainNum: 2, ...tueFriPairs[5] },
      { dayOffset: 5, trainNum: 1, ...tueFriPairs[6] },
      { dayOffset: 5, trainNum: 2, ...tueFriPairs[7] },
      { dayOffset: 6, trainNum: 1, conductor: satVs5.mem, cCriteria: satVs5.label, vip: satV1, vCriteria: "R3 Randomizer", isRandomV: true },
      { dayOffset: 6, trainNum: 2, conductor: satR5, cCriteria: "Alliance Leader (R5)", vip: satV2, vCriteria: "R4 Randomizer", isRandomV: true }
    );
  } else {
    // ================= REST WEEK (14 TRAINS) =================
    // Resolve the 4 officers (Warlord, Recruiter, Muse, Butler) + remaining R4 #5..#10
    const usedOfficerIds = new Set();
    const resolveOfficer = (id) => {
      const m = id ? memberIndex.resolve(id, "") : null;
      if (m && canUse(m) && !usedOfficerIds.has(m.id)) {
        usedOfficerIds.add(m.id);
        return markUsed(m);
      }
      const nextR4 = activeR4s.find((x) => canUse(x) && !usedOfficerIds.has(x.id));
      if (nextR4) {
        usedOfficerIds.add(nextR4.id);
        return markUsed(nextR4);
      }
      return null;
    };

    const r5Lead = canUse(activeR5) ? markUsed(activeR5) : (activeR4s.find((x) => canUse(x)) ? markUsed(activeR4s.find((x) => canUse(x))) : activeR5);
    if (r5Lead) usedOfficerIds.add(r5Lead.id);
    const warlord = resolveOfficer(officers.warlord);
    const recruiter = resolveOfficer(officers.recruiter);
    const muse = resolveOfficer(officers.muse);
    const butler = resolveOfficer(officers.butler);

    // Remaining 6 active R4s -> R4 #5..#10 (fallback to top eligible R3 if <6 remain)
    const remainingR4s = [];
    for (const r4 of activeR4s) {
      if (remainingR4s.length >= 6) break;
      if (usedOfficerIds.has(r4.id) || !canUse(r4)) continue;
      usedOfficerIds.add(r4.id);
      remainingR4s.push(markUsed(r4));
    }
    for (const r3 of activeR3s) {
      if (remainingR4s.length >= 6) break;
      if (!canUse(r3)) continue;
      remainingR4s.push(markUsed(r3));
    }

    // Reserve fixed VIPs: DS A #1..#4, DS B #1..#4, Donations #1..#6, and Fri T2 Conductor MVP
    const dsA1 = dsACur.next(r5Lead?.id);
    const dsB1 = dsBCur.next(warlord?.id);
    const dsA2 = dsACur.next(recruiter?.id);
    const dsB2 = dsBCur.next(muse?.id);
    const dsA3 = dsACur.next(butler?.id);

    const dsB3 = dsBCur.next();
    const dsA4 = dsACur.next();
    const dsB4 = dsBCur.next();

    const mvpMem = lb.starMap.mvp;
    const friMvp = canUse(mvpMem)
      ? { mem: markUsed(mvpMem), label: "MVP (Alliance Star)" }
      : { mem: vsCur.next().mem, label: "MVP fallback (VS #1)" };

    const donTop6 = donCur.peekMany(6); // Donations #1..#6

    // TZ-optimize which of remainingR4s (R4 #5..#10) pairs with Tue-Wed DS VIPs (dsB3, dsA4, dsB4)
    // vs Thu-Fri Donations VIPs! First match the 6 R4s to [dsB3, dsA4, dsB4] + 3 Donations slots!
    // We solve: match the 7 fixed VIPs? Specifically:
    //   Slots for R4 #5..#10: 3 DS VIPs (Tue T2, Wed T1, Wed T2) + 3 Donations VIPs (Thu T1, Thu T2, Fri T1).
    //   Plus Fri T2 Conductor = MVP gets 1 of Donations #1..#6.
    //   Remaining 2 of Donations #1..#6 go to Saturday T1 & T2 with TZ-matched R3 Randomizer Conductors!
    // Step A: Pair MVP + 3 R4s with best-TZ subset of Donations #1..#6, and remaining 3 R4s with [dsB3, dsA4, dsB4].
    const dsVips3 = [dsB3, dsA4, dsB4];
    const r4Pool6 = remainingR4s.slice(0, 6);

    // Exhaustive over C(6,3)=20 subsets of R4s assigned to DS vs Donations (runs in <1ms!)
    let bestRestCost = Infinity;
    let bestDsAssign = null;
    let bestDonAssign = null;
    let bestSatDons = null;

    const r4Indices = r4Pool6.map((_, i) => i);
    function combos(arr, k) {
      if (k === 0) return [[]];
      if (arr.length < k) return [];
      const [h, ...t] = arr;
      return [...combos(t, k - 1).map((c) => [h, ...c]), ...combos(t, k)];
    }

    const r4Subsets = r4Indices.length >= 3 ? combos(r4Indices, 3) : [r4Indices];
    const donIndices = donTop6.map((_, i) => i);
    const donSubsets4 = donIndices.length >= 4 ? combos(donIndices, 4) : [donIndices];

    for (const dsR4Idx of r4Subsets) {
      const dsR4s = dsR4Idx.map((i) => r4Pool6[i]);
      const donR4s = r4Indices.filter((i) => !dsR4Idx.includes(i)).map((i) => r4Pool6[i]);
      const dsMatch = optimalBipartiteMatch(dsR4s, dsVips3.map((x) => x.mem));
      const dsCost = dsMatch.reduce((s, p) => s + tzCost(p.left?.offset, p.right?.offset) + (p.left && p.right && p.left.id === p.right.id ? 1000 : 0), 0);
      if (dsCost >= bestRestCost) continue;

      const thuFriConductors = [...donR4s, friMvp.mem];
      for (const donIdx4 of donSubsets4) {
        const chosen4 = donIdx4.map((i) => donTop6[i]);
        const donMatch = optimalBipartiteMatch(thuFriConductors, chosen4.map((x) => x.mem));
        const donCost = donMatch.reduce((s, p) => s + tzCost(p.left?.offset, p.right?.offset) + (p.left && p.right && p.left.id === p.right.id ? 1000 : 0), 0);
        if (dsCost + donCost < bestRestCost) {
          bestRestCost = dsCost + donCost;
          bestDsAssign = dsMatch.map((p) => {
            const vObj = dsVips3.find((v) => v.mem && p.right && v.mem.id === p.right.id) || { mem: p.right, label: "DS VIP" };
            return { conductor: p.left, vip: vObj.mem, vCriteria: vObj.label };
          });
          bestDonAssign = donMatch.map((p, idx) => {
            const vObj = chosen4.find((v) => v.mem && p.right && v.mem.id === p.right.id) || { mem: p.right, label: "Donations VIP" };
            return {
              conductor: p.left,
              cCriteria: idx === donMatch.length - 1 ? friMvp.label : `R4 #${8 + idx}`,
              vip: vObj.mem,
              vCriteria: vObj.label,
            };
          });
          bestSatDons = donIndices.filter((i) => !donIdx4.includes(i)).map((i) => donTop6[i]);
        }
      }
    }

    // Order the 3 DS R4 assignments back into Tue T2 (DS B #3), Wed T1 (DS A #4), Wed T2 (DS B #4)
    const findDsSlot = (targetObj, fallbackIdx, r4Num) => {
      const hit = (bestDsAssign || []).find((x) => x.vip && targetObj.mem && x.vip.id === targetObj.mem.id) || (bestDsAssign || [])[fallbackIdx];
      return {
        conductor: hit?.conductor || null,
        cCriteria: `R4 #${r4Num}`,
        vip: targetObj.mem,
        vCriteria: targetObj.label,
      };
    };
    const tueT2 = findDsSlot(dsB3, 0, 5);
    const wedT1 = findDsSlot(dsA4, 1, 6);
    const wedT2 = findDsSlot(dsB4, 2, 7);

    // Keep exact template T1/T2 order on Thursday (R4 #8 on T1, R4 #9 on T2)
    const donAssignArr = bestDonAssign || [];
    const thuT1 = donAssignArr[0] || { conductor: null, cCriteria: "R4 #8", vip: null, vCriteria: "Donations" };
    const thuT2 = donAssignArr[1] || { conductor: null, cCriteria: "R4 #9", vip: null, vCriteria: "Donations" };
    const friT1 = donAssignArr[2] || { conductor: null, cCriteria: "R4 #10", vip: null, vCriteria: "Donations" };
    const friT2 = donAssignArr[3] || { conductor: friMvp.mem, cCriteria: friMvp.label, vip: null, vCriteria: "Donations" };

    // Saturday T1 & T2: VIPs = remaining 2 Donations #1..#6, Conductors = TZ-matched R3 Randomizers
    const satDon1 = (bestSatDons || [])[0] || { mem: null, label: "Donations #3" };
    const satDon2 = (bestSatDons || [])[1] || { mem: null, label: "Donations #6" };
    const satC1 = markUsed(pickTzRandomizer(activeR3s, satDon1.mem, usage, maxPerWeek, rng));
    const satC2 = markUsed(pickTzRandomizer(activeR3s, satDon2.mem, usage, maxPerWeek, rng));
    const satT1 = { conductor: satC1, cCriteria: "R3 Randomizer", vip: satDon1.mem, vCriteria: satDon1.label, isRandomC: true };
    const satT2 = { conductor: satC2, cCriteria: "R3 Randomizer", vip: satDon2.mem, vCriteria: satDon2.label, isRandomC: true };

    slots.push(
      { dayOffset: 0, trainNum: 1, conductor: r5Lead, cCriteria: "Alliance Leader (R5)", vip: dsA1.mem, vCriteria: dsA1.label },
      { dayOffset: 0, trainNum: 2, conductor: warlord, cCriteria: "Warlord (R4)", vip: dsB1.mem, vCriteria: dsB1.label },
      { dayOffset: 1, trainNum: 1, conductor: recruiter, cCriteria: "Recruiter (R4)", vip: dsA2.mem, vCriteria: dsA2.label },
      { dayOffset: 1, trainNum: 2, conductor: muse, cCriteria: "Muse (R4)", vip: dsB2.mem, vCriteria: dsB2.label },
      { dayOffset: 2, trainNum: 1, conductor: butler, cCriteria: "Butler (R4)", vip: dsA3.mem, vCriteria: dsA3.label },
      { dayOffset: 2, trainNum: 2, ...tueT2 },
      { dayOffset: 3, trainNum: 1, ...wedT1 },
      { dayOffset: 3, trainNum: 2, ...wedT2 },
      { dayOffset: 4, trainNum: 1, ...thuT1 },
      { dayOffset: 4, trainNum: 2, ...thuT2 },
      { dayOffset: 5, trainNum: 1, ...friT1 },
      { dayOffset: 5, trainNum: 2, ...friT2 },
      { dayOffset: 6, trainNum: 1, ...satT1 },
      { dayOffset: 6, trainNum: 2, ...satT2 }
    );
  }

  const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const templateLabel = isComp ? "Competition Week" : "Rest Week";

  const trains = slots.map((s) => {
    const dt = addDaysIso(startSun, s.dayOffset);
    const dayLbl = dayNames[s.dayOffset];
    const depTime = s.trainNum === 1 ? TRAIN1_SERVER_TIME : TRAIN2_SERVER_TIME;
    return buildTrainItem({
      dt,
      dayLbl,
      trainNum: s.trainNum,
      depTime,
      templateLabel,
      conductor: s.conductor,
      cCriteria: s.cCriteria,
      vip: s.vip,
      vCriteria: s.vCriteria,
      isRandomC: !!s.isRandomC,
      isRandomV: !!s.isRandomV,
    });
  });

  const knownDiffs = trains.map((t) => t.diff).filter((d) => d !== null);
  const avgDiff = knownDiffs.length
    ? Number((knownDiffs.reduce((a, b) => a + b, 0) / knownDiffs.length).toFixed(1))
    : null;

  return {
    template,
    templateLabel,
    weekStart: startSun,
    weekEnd: endSat,
    avgDiff,
    trains,
    usageCounts: Object.fromEntries(usage.entries()),
    vacationSkippedCount: memberIndex.vacationIds.size,
    sources: {
      vsWeek,
      donationWeek,
      dsEventDate: lb.dsEvent ? dateOnly(lb.dsEvent.event_date) : "",
      starEventDate: dateOnly(starEventDate),
    },
  };
}

/**
 * Build (or rebuild after a manual override) a single train slot + Sheets record.
 */
export function buildTrainItem({
  dt,
  dayLbl,
  trainNum,
  depTime,
  templateLabel,
  conductor,
  cCriteria,
  vip,
  vCriteria,
  isRandomC = false,
  isRandomV = false,
}) {
  const diff = tzCircularDiff(conductor ? conductor.offset : null, vip ? vip.offset : null);
  const tzNote = diff === null ? "TZ N/A" : diff === 0 ? "Same TZ" : `ΔTZ ±${diff}h`;
  const prot = computeProtectionHint(conductor, vip);
  const cName = conductor ? conductor.name : "";
  const vName = vip ? vip.name : "";
  const mmddyy = fmtMmDdYy(dt);
  return {
    dt,
    dayLbl,
    trainNum,
    depTime,
    templateLabel,
    conductor,
    cCriteria,
    vip,
    vCriteria,
    isRandomC,
    isRandomV,
    diff,
    tzNote,
    protection: prot,
    cLocalTime: formatLocalDepartureTime(depTime, conductor ? conductor.offset : null),
    vLocalTime: formatLocalDepartureTime(depTime, vip ? vip.offset : null),
    record: {
      id: `tr_${dt}_t${trainNum}`,
      train_date: dt,
      departure_time: depTime,
      train_name: `${mmddyy} T${trainNum} ${cName || "TBD"}`,
      conductor_id: conductor ? conductor.id : "",
      conductor_name: cName,
      vip_id: vip ? vip.id : "",
      vip_name: vName,
      roster_type: "scheduled",
      notes: `${templateLabel} | C: ${cCriteria} | VIP: ${vCriteria} | ${prot.short} | ${tzNote}`,
    },
  };
}
