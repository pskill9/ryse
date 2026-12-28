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
 * Exact minimum-total-ΔTZ bipartite assignment of left[] to right[] via Hungarian algorithm (O(N^3)).
 * Enforces no self-pairing (left[i].id !== right[j].id) with a large penalty.
 * Optional extraCostFn(i, j) adds small tie-breaker penalties (e.g., cross-block swap preference).
 */
export function optimalBipartiteMatch(left, right, extraCostFn = null) {
  const n = Math.min(left.length, right.length);
  if (n === 0) return [];
  const L = left.slice(0, n);
  const R = right.slice(0, n);
  const cost = Array.from({ length: n + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 1; i <= n; i++) {
    const a = L[i - 1];
    for (let j = 1; j <= n; j++) {
      const b = R[j - 1];
      const selfPen = a && b && a.id && b.id && a.id === b.id ? 1000 : 0;
      const extra = extraCostFn ? extraCostFn(i - 1, j - 1) : 0;
      cost[i][j] = tzCost(a ? a.offset : null, b ? b.offset : null) + selfPen + extra;
    }
  }

  const u = new Array(n + 1).fill(0);
  const v = new Array(n + 1).fill(0);
  const p = new Array(n + 1).fill(0);
  const way = new Array(n + 1).fill(0);

  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array(n + 1).fill(Infinity);
    const used = new Array(n + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0];
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (used[j]) continue;
        const cur = cost[i0][j] - u[i0] - v[j];
        if (cur < minv[j]) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j] < delta) {
          delta = minv[j];
          j1 = j;
        }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else {
          minv[j] -= delta;
        }
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0 !== 0);
  }

  const assignRight = new Array(n).fill(0);
  for (let j = 1; j <= n; j++) {
    if (p[j] >= 1 && p[j] <= n) assignRight[p[j] - 1] = j - 1;
  }
  return assignRight.map((j, i) => ({ left: L[i], right: R[j], rightIdx: j }));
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
    // Official Schedule:
    //   T1 (12:00 Server):
    //     Sun: DS A #1      / DS A Randomizer
    //     Mon: DS A #2      / Donations #3
    //     Tue: DS A #3      / Donations #5
    //     Wed: Donations #1 / Donations #7
    //     Thu: VS #1        / VS #6
    //     Fri: VS #3        / VS #8
    //     Sat: VS #5        / R3 Randomizer
    //   T2 (18:00 Server):
    //     Sun: DS B #1         / DS B Randomizer
    //     Mon: DS B #2         / Donations #4
    //     Tue: DS B #3         / Donations #6
    //     Wed: Donations #2    / Donations #8
    //     Thu: VS #2           / VS #7
    //     Fri: VS #4           / VS #9
    //     Sat: Alliance Leader / R4 Randomizer
    //
    // PRIORITY RULE (Max 2 trains/person):
    //   PASS 1: Reserve ALL 14 fixed Conductors FIRST so a VIP NEVER bumps a Conductor!
    //   PASS 2: Fill ALL 10 ranked VIPs (Donations #3..#8, VS #6..#9), cascading automatically
    //           to the next eligible rank in line if someone already has 2 trains!
    //   PASS 3: Fill ALL 4 Randomizer VIPs last (preferring 0-slot members, TZ-matched).

    // --- PASS 1: ALL 14 FIXED CONDUCTORS FIRST ---
    const sunC1 = dsACur.next(); // DS A #1
    const sunC2 = dsBCur.next(); // DS B #1
    const monC1 = dsACur.next(); // DS A #2
    const monC2 = dsBCur.next(); // DS B #2
    const tueC1 = dsACur.next(); // DS A #3
    const tueC2 = dsBCur.next(); // DS B #3
    const wedC1 = donCur.next(); // Donations #1
    const wedC2 = donCur.next(); // Donations #2
    const vsTop5 = vsCur.peekMany(5); // VS #1..#5
    const satVs5 = vsTop5[4] || { mem: null, label: "VS #5 (unfilled)" };

    // Saturday T2 Conductor: Alliance Leader (R5) — reserved in Pass 1 before VIPs!
    let satR5 = null;
    if (canUse(activeR5)) {
      satR5 = markUsed(activeR5);
    } else if (activeR5) {
      const alt = activeR4s.find((m) => canUse(m));
      satR5 = alt ? markUsed(alt) : activeR5;
    }

    // --- PASS 2: ALL 10 RANKED VIPs (Donations #3..#8 + VS #6..#9, cascading on >2 trains!) ---
    const monWedVips = donCur.peekMany(6); // home block: Mon–Wed (rows 0..5 -> Donations #3..#8)
    const thuFriVips = vsCur.peekMany(4);  // home block: Thu–Fri (rows 6..9 -> VS #6..#9)

    const monFriConductors = [
      { mem: monC1.mem, label: monC1.label },
      { mem: monC2.mem, label: monC2.label },
      { mem: tueC1.mem, label: tueC1.label },
      { mem: tueC2.mem, label: tueC2.label },
      { mem: wedC1.mem, label: wedC1.label },
      { mem: wedC2.mem, label: wedC2.label },
      vsTop5[0] || { mem: null, label: "VS #1 (unfilled)" },
      vsTop5[1] || { mem: null, label: "VS #2 (unfilled)" },
      vsTop5[2] || { mem: null, label: "VS #3 (unfilled)" },
      vsTop5[3] || { mem: null, label: "VS #4 (unfilled)" },
    ];
    const monFriVips = [
      ...monWedVips.map((v) => ({ ...v, homeBlock: 0 })),
      ...thuFriVips.map((v) => ({ ...v, homeBlock: 1 })),
    ];
    while (monFriVips.length < 10) {
      monFriVips.push({ mem: null, label: "VIP (unfilled)", homeBlock: monFriVips.length < 6 ? 0 : 1 });
    }

    // Exact 10x10 global min-ΔTZ matching across Mon–Fri (Conductors stay fixed; only VIPs permute!)
    // Small +0.4h cross-block penalty keeps Donations VIPs in Mon–Wed & VS VIPs in Thu–Fri
    // unless a cross-day swap genuinely improves timezone alignment!
    const monFriSlotDays = [
      "Mon T1", "Mon T2", "Tue T1", "Tue T2", "Wed T1", "Wed T2",
      "Thu T1", "Thu T2", "Fri T1", "Fri T2",
    ];
    const monFriDefaultVips = [
      "Donations #3", "Donations #4", "Donations #5", "Donations #6", "Donations #7", "Donations #8",
      "VS #6", "VS #7", "VS #8", "VS #9",
    ];
    const monFriMatches = optimalBipartiteMatch(
      monFriConductors.map((x) => x.mem),
      monFriVips.map((x) => x.mem),
      (i, j) => {
        const condBlock = i < 6 ? 0 : 1;
        const vipBlock = monFriVips[j] ? monFriVips[j].homeBlock : condBlock;
        return condBlock === vipBlock ? (i === j ? 0 : 0.05) : 0.4;
      }
    );
    const monFriPairs = monFriConductors.map((cObj, i) => {
      const m = monFriMatches[i];
      const rIdx = m ? m.rightIdx : i;
      const vObj = monFriVips[rIdx] || { mem: null, label: "VIP (unfilled)" };
      const tzShuffleNote = rIdx !== i
        ? `TZ-Swapped (default: ${monFriDefaultVips[i]} · from ${monFriSlotDays[rIdx]})`
        : "";
      return { conductor: cObj.mem, cCriteria: cObj.label, vip: vObj.mem, vCriteria: vObj.label, tzShuffleNote };
    });

    // --- PASS 3: ALL 4 RANDOMIZER VIP SLOTS (TZ-matched, preferring 0-slot members!) ---
    const dsAPool = lb.dsARanked.length ? lb.dsARanked.map((x) => x.mem) : activeR3s;
    const dsBPool = lb.dsBRanked.length ? lb.dsBRanked.map((x) => x.mem) : activeR3s;

    const sunV1 = markUsed(pickTzRandomizer(dsAPool, sunC1.mem, usage, maxPerWeek, rng));
    const sunV2 = markUsed(pickTzRandomizer(dsBPool, sunC2.mem, usage, maxPerWeek, rng));
    const satV1 = markUsed(pickTzRandomizer(activeR3s, satVs5.mem, usage, maxPerWeek, rng));
    const satV2 = markUsed(pickTzRandomizer(activeR4s, satR5, usage, maxPerWeek, rng));

    slots.push(
      { dayOffset: 0, trainNum: 1, conductor: sunC1.mem, cCriteria: sunC1.label, vip: sunV1, vCriteria: "DS A Randomizer", isRandomV: true },
      { dayOffset: 0, trainNum: 2, conductor: sunC2.mem, cCriteria: sunC2.label, vip: sunV2, vCriteria: "DS B Randomizer", isRandomV: true },
      { dayOffset: 1, trainNum: 1, ...monFriPairs[0] },
      { dayOffset: 1, trainNum: 2, ...monFriPairs[1] },
      { dayOffset: 2, trainNum: 1, ...monFriPairs[2] },
      { dayOffset: 2, trainNum: 2, ...monFriPairs[3] },
      { dayOffset: 3, trainNum: 1, ...monFriPairs[4] },
      { dayOffset: 3, trainNum: 2, ...monFriPairs[5] },
      { dayOffset: 4, trainNum: 1, ...monFriPairs[6] },
      { dayOffset: 4, trainNum: 2, ...monFriPairs[7] },
      { dayOffset: 5, trainNum: 1, ...monFriPairs[8] },
      { dayOffset: 5, trainNum: 2, ...monFriPairs[9] },
      { dayOffset: 6, trainNum: 1, conductor: satVs5.mem, cCriteria: satVs5.label, vip: satV1, vCriteria: "R3 Randomizer", isRandomV: true },
      { dayOffset: 6, trainNum: 2, conductor: satR5, cCriteria: "Alliance Leader (R5)", vip: satV2, vCriteria: "R4 Randomizer", isRandomV: true }
    );
  } else {
    // ================= REST WEEK (14 TRAINS — Official RYsE Schedule) =================
    // T1 (12:00 Server):
    //   Sun: DS A #1              / DS A Randomizer (TZ-matched)
    //   Mon: Alliance Leader (R5) / R4 #5  (R4 #5..#10 TZ-optimized across Mon–Sat T1)
    //   Tue: Warlord (R4)         / R4 #6
    //   Wed: Recruiter (R4)       / R4 #7
    //   Thu: Muse (R4)            / R4 #8
    //   Fri: Butler (R4)          / R4 #9
    //   Sat: R3 Randomizer        / R4 #10
    //
    // T2 (18:00 Server):
    //   Sun: DS B #1              / DS B Randomizer (TZ-matched)
    //   Mon: DS A #2              / DS A #4
    //   Tue: DS B #2              / DS B #4
    //   Wed: Donations #1         / Donations #3 (TZ-paired across Wed–Thu Donations #3/#4)
    //   Thu: Donations #2         / Donations #4
    //   Fri: DS A #3              / R3 Randomizer (TZ-matched)
    //   Sat: DS B #3              / R3 Randomizer (TZ-matched)
    //
    // PRIORITY RULE (Max 2 trains/person):
    //   PASS 1: Reserve ALL 13 fixed Conductors FIRST (Sun DS #1s, Leadership Mon–Fri T1,
    //           and Mon–Sat T2 DS/Donations Conductors) so a VIP NEVER bumps a Conductor!
    //   PASS 2: Fill ALL fixed/ranked VIPs (DS A/B #4, Donations #3/#4, R4 #5..#10),
    //           cascading to the next eligible rank in line if someone already has 2 trains!
    //   PASS 3: Fill ALL 5 Randomizers last.

    // --- PASS 1: ALL 13 FIXED CONDUCTORS FIRST ---
    const sunC1 = dsACur.next(); // Sun T1: DS A #1
    const sunC2 = dsBCur.next(); // Sun T2: DS B #1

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

    // T2 Performance Conductors (reserved BEFORE any VIPs!)
    const dsA2 = dsACur.next(); // Mon T2: DS A #2
    const dsB2 = dsBCur.next(); // Tue T2: DS B #2
    const don1 = donCur.next(); // Wed T2: Donations #1
    const don2 = donCur.next(); // Thu T2: Donations #2
    const dsA3 = dsACur.next(); // Fri T2: DS A #3
    const dsB3 = dsBCur.next(); // Sat T2: DS B #3

    // --- PASS 2: ALL RANKED / R4 VIPs (cascading to next eligible if already at 2 trains!) ---
    const dsA4 = dsACur.next(dsA2.mem?.id); // Mon T2 VIP: DS A #4 (or next eligible)
    const dsB4 = dsBCur.next(dsB2.mem?.id); // Tue T2 VIP: DS B #4 (or next eligible)
    const don3 = donCur.next();             // Wed T2 VIP: Donations #3 (or next eligible)
    const don4 = donCur.next();             // Thu T2 VIP: Donations #4 (or next eligible)

    // Remaining up to 6 active R4s -> Mon–Sat T1 VIPs (R4 #5..#10); skips any R4 already at 2 Conductor trains!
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

    // TZ-optimize Donations #3/#4 pairing with Donations #1/#2 (keep #1/#3 & #2/#4 on ties)
    const donVips = [don3, don4];
    const donMatch = optimalBipartiteMatch(
      [don1.mem, don2.mem],
      donVips.map((x) => x.mem),
      (i, j) => (i === j ? 0 : 0.1)
    );
    const donSwapped = (donMatch[0]?.rightIdx ?? 0) !== 0;
    const wedDonVip = donVips[donMatch[0]?.rightIdx ?? 0] || don3;
    const thuDonVip = donVips[donMatch[1]?.rightIdx ?? 1] || don4;
    const wedDonShuffleNote = donSwapped ? "TZ-Swapped (default: Donations #3 · from Thu T2)" : "";
    const thuDonShuffleNote = donSwapped ? "TZ-Swapped (default: Donations #4 · from Wed T2)" : "";

    // TZ-optimize which 5 of R4 #5..#10 pair with [R5, Warlord, Recruiter, Muse, Butler] on Mon–Fri T1,
    // putting the 6th R4 on Sat T1 (paired with a TZ-matched R3 Randomizer Conductor)
    const leaders5 = [
      { mem: r5Lead, label: "Alliance Leader (R5)" },
      { mem: warlord, label: "Warlord (R4)" },
      { mem: recruiter, label: "Recruiter (R4)" },
      { mem: muse, label: "Muse (R4)" },
      { mem: butler, label: "Butler (R4)" },
    ];
    const r4SlotDays = ["Mon T1", "Tue T1", "Wed T1", "Thu T1", "Fri T1", "Sat T1"];
    const r4Pool6 = remainingR4s.slice(0, 6);
    let bestLeadCost = Infinity;
    let bestLeadAssign = null;
    let bestSatR4 = null;
    let bestSatOrigIdx = 5;

    const satChoices = r4Pool6.length >= 6 ? r4Pool6.map((_, i) => i) : [-1];
    for (const satIdx of satChoices) {
      const satR4 = satIdx >= 0 ? r4Pool6[satIdx] : null;
      const monFriEntries = r4Pool6
        .map((mem, origIdx) => ({ mem, origIdx }))
        .filter((x) => x.origIdx !== satIdx);
      while (monFriEntries.length < 5) monFriEntries.push({ mem: null, origIdx: monFriEntries.length });
      const match = optimalBipartiteMatch(
        leaders5.map((x) => x.mem),
        monFriEntries.map((x) => x.mem),
        (i, j) => (monFriEntries[j].origIdx === i ? 0 : 0.05)
      );
      const satTieBreak = satIdx >= 0 && satIdx !== 5 ? 0.05 : 0;
      const cost = satTieBreak + match.reduce(
        (s, p) => s + tzCost(p.left?.offset, p.right?.offset) + (p.left && p.right && p.left.id === p.right.id ? 1000 : 0),
        0
      );
      if (cost < bestLeadCost) {
        bestLeadCost = cost;
        bestLeadAssign = match.map((p, idx) => {
          const entry = monFriEntries[p.rightIdx] || { mem: null, origIdx: idx };
          const tzShuffleNote = entry.mem && entry.origIdx !== idx
            ? `TZ-Swapped (R4 moved from ${r4SlotDays[entry.origIdx]} for TZ)`
            : "";
          return {
            conductor: leaders5[idx].mem,
            cCriteria: leaders5[idx].label,
            vip: entry.mem || null,
            vCriteria: `R4 #${5 + idx}`,
            tzShuffleNote,
          };
        });
        bestSatR4 = satR4;
        bestSatOrigIdx = satIdx >= 0 ? satIdx : 5;
      }
    }
    const leadPairs = bestLeadAssign || leaders5.map((l, idx) => ({
      conductor: l.mem,
      cCriteria: l.label,
      vip: r4Pool6[idx] || null,
      vCriteria: `R4 #${5 + idx}`,
      tzShuffleNote: "",
    }));
    const satR4ShuffleNote = bestSatR4 && bestSatOrigIdx !== 5
      ? `TZ-Swapped (R4 moved from ${r4SlotDays[bestSatOrigIdx]} for TZ)`
      : "";

    // --- PASS 3: ALL 5 RANDOMIZER SLOTS (0-slot preference & max 2x/week cap!) ---
    const dsAPool = lb.dsARanked.length ? lb.dsARanked.map((x) => x.mem) : activeR3s;
    const dsBPool = lb.dsBRanked.length ? lb.dsBRanked.map((x) => x.mem) : activeR3s;

    const sunV1 = markUsed(pickTzRandomizer(dsAPool, sunC1.mem, usage, maxPerWeek, rng));
    const sunV2 = markUsed(pickTzRandomizer(dsBPool, sunC2.mem, usage, maxPerWeek, rng));
    const satC1 = markUsed(pickTzRandomizer(activeR3s, bestSatR4, usage, maxPerWeek, rng));
    const friV2 = markUsed(pickTzRandomizer(activeR3s, dsA3.mem, usage, maxPerWeek, rng));
    const satV2 = markUsed(pickTzRandomizer(activeR3s, dsB3.mem, usage, maxPerWeek, rng));

    slots.push(
      // Sunday
      { dayOffset: 0, trainNum: 1, conductor: sunC1.mem, cCriteria: sunC1.label, vip: sunV1, vCriteria: "DS A Randomizer", isRandomV: true },
      { dayOffset: 0, trainNum: 2, conductor: sunC2.mem, cCriteria: sunC2.label, vip: sunV2, vCriteria: "DS B Randomizer", isRandomV: true },
      // Monday
      { dayOffset: 1, trainNum: 1, ...leadPairs[0] },
      { dayOffset: 1, trainNum: 2, conductor: dsA2.mem, cCriteria: dsA2.label, vip: dsA4.mem, vCriteria: dsA4.label },
      // Tuesday
      { dayOffset: 2, trainNum: 1, ...leadPairs[1] },
      { dayOffset: 2, trainNum: 2, conductor: dsB2.mem, cCriteria: dsB2.label, vip: dsB4.mem, vCriteria: dsB4.label },
      // Wednesday
      { dayOffset: 3, trainNum: 1, ...leadPairs[2] },
      { dayOffset: 3, trainNum: 2, conductor: don1.mem, cCriteria: don1.label, vip: wedDonVip.mem, vCriteria: wedDonVip.label, tzShuffleNote: wedDonShuffleNote },
      // Thursday
      { dayOffset: 4, trainNum: 1, ...leadPairs[3] },
      { dayOffset: 4, trainNum: 2, conductor: don2.mem, cCriteria: don2.label, vip: thuDonVip.mem, vCriteria: thuDonVip.label, tzShuffleNote: thuDonShuffleNote },
      // Friday
      { dayOffset: 5, trainNum: 1, ...leadPairs[4] },
      { dayOffset: 5, trainNum: 2, conductor: dsA3.mem, cCriteria: dsA3.label, vip: friV2, vCriteria: "R3 Randomizer", isRandomV: true },
      // Saturday
      { dayOffset: 6, trainNum: 1, conductor: satC1, cCriteria: "R3 Randomizer", vip: bestSatR4, vCriteria: "R4 #10", isRandomC: true, tzShuffleNote: satR4ShuffleNote },
      { dayOffset: 6, trainNum: 2, conductor: dsB3.mem, cCriteria: dsB3.label, vip: satV2, vCriteria: "R3 Randomizer", isRandomV: true }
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
      tzShuffleNote: s.tzShuffleNote || "",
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
  tzShuffleNote = "",
}) {
  const diff = tzCircularDiff(conductor ? conductor.offset : null, vip ? vip.offset : null);
  const tzNote = diff === null ? "TZ N/A" : diff === 0 ? "Same TZ" : `ΔTZ ±${diff}h`;
  const prot = computeProtectionHint(conductor, vip);
  const cName = conductor ? conductor.name : "";
  const vName = vip ? vip.name : "";
  const mmddyy = fmtMmDdYy(dt);
  const baseNotes = `${templateLabel} | C: ${cCriteria} | VIP: ${vCriteria} | ${prot.short} | ${tzNote}`;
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
    tzShuffleNote,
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
      notes: tzShuffleNote ? `${baseNotes} | ${tzShuffleNote}` : baseNotes,
    },
  };
}
