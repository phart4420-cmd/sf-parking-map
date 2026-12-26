// San Francisco Street Parking & Sweeping Rules Engine
// Pure ES module (browser + Node.js compatible)

export const SF_TZ = "America/Los_Angeles";

const sfFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: SF_TZ,
  year: "numeric",
  month: "numeric",
  day: "numeric",
  weekday: "short",
  hour: "numeric",
  minute: "numeric",
  hourCycle: "h23",
});

const DOW_SHORT = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
export const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const DAY_NAMES_FULL = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

/**
 * Convert a JS Date into San Francisco wall-clock parts.
 */
export function getSFParts(date = new Date()) {
  const parts = {};
  for (const p of sfFormatter.formatToParts(date)) {
    parts[p.type] = p.value;
  }
  const hour = Number(parts.hour) % 24;
  const minute = Number(parts.minute);
  return {
    y: Number(parts.year),
    mo: Number(parts.month),
    d: Number(parts.day),
    dow: DOW_SHORT[parts.weekday],
    min: hour * 60 + minute,
  };
}

/**
 * Build SF wall-clock parts from an explicit date string (YYYY-MM-DD) and minutes-from-midnight (0..1439).
 */
export function makeSFParts(dateStr, minutes) {
  const [y, mo, d] = dateStr.split("-").map(Number);
  const utc = new Date(Date.UTC(y, mo - 1, d));
  return {
    y: utc.getUTCFullYear(),
    mo: utc.getUTCMonth() + 1,
    d: utc.getUTCDate(),
    dow: utc.getUTCDay(),
    min: Math.max(0, Math.min(1439, Math.round(minutes))),
  };
}

/**
 * Calendar day offset without DST drift.
 */
export function addCalendarDays(y, mo, d, offsetDays) {
  const utc = new Date(Date.UTC(y, mo - 1, d + offsetDays));
  return {
    y: utc.getUTCFullYear(),
    mo: utc.getUTCMonth() + 1,
    d: utc.getUTCDate(),
    dow: utc.getUTCDay(),
  };
}

export function toDateKey(y, mo, d) {
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/**
 * Occurrence of this weekday in its month (1..5).
 */
export function getWeekOfMonth(dayOfMonth) {
  return Math.floor((dayOfMonth - 1) / 7) + 1;
}

const holidayCache = new Map();

function nthWeekdayOfMonth(year, month, dow, nth) {
  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const delta = (dow - firstDow + 7) % 7;
  return 1 + delta + (nth - 1) * 7;
}

function lastWeekdayOfMonth(year, month, dow) {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const lastDow = new Date(Date.UTC(year, month - 1, lastDay)).getUTCDay();
  const delta = (lastDow - dow + 7) % 7;
  return lastDay - delta;
}

function getHolidaySets(year) {
  if (holidayCache.has(year)) return holidayCache.get(year);

  const thanksgivingDay = nthWeekdayOfMonth(year, 11, 4, 4);
  const major = new Set([
    toDateKey(year, 1, 1), // New Year's Day
    toDateKey(year, 11, thanksgivingDay), // Thanksgiving Day
    toDateKey(year, 12, 25), // Christmas Day
  ]);

  const minor = new Set([
    toDateKey(year, 1, nthWeekdayOfMonth(year, 1, 1, 3)), // MLK Jr. Day
    toDateKey(year, 2, nthWeekdayOfMonth(year, 2, 1, 3)), // Presidents' Day
    toDateKey(year, 5, lastWeekdayOfMonth(year, 5, 1)), // Memorial Day
    toDateKey(year, 6, 19), // Juneteenth
    toDateKey(year, 7, 4), // Independence Day
    toDateKey(year, 9, nthWeekdayOfMonth(year, 9, 1, 1)), // Labor Day
    toDateKey(year, 10, nthWeekdayOfMonth(year, 10, 1, 2)), // Indigenous Peoples' Day
    toDateKey(year, 11, 11), // Veterans Day
    toDateKey(year, 11, thanksgivingDay + 1), // Day after Thanksgiving
  ]);

  const entry = { major, minor };
  holidayCache.set(year, entry);
  return entry;
}

/**
 * Returns 'major' | 'minor' | null for SFMTA street sweeping holidays.
 */
export function getSFHolidayKind(y, mo, d) {
  const key = toDateKey(y, mo, d);
  const { major, minor } = getHolidaySets(y);
  if (major.has(key)) return "major";
  if (minor.has(key)) return "minor";
  return null;
}

/**
 * Parse Socrata time values like "5", "6", "900", "1800", "2400", "0", "8:30".
 */
export function parseSocrataTime(v) {
  if (v == null || v === "") return null;
  const s = String(v).trim();
  if (!s) return null;
  if (s.includes(":")) {
    const [hStr, mStr] = s.split(":");
    const h = Number(hStr);
    const m = Number(mStr || 0);
    if (Number.isNaN(h) || Number.isNaN(m)) return null;
    return h === 24 ? 1440 : h * 60 + m;
  }
  const n = Number(s);
  if (Number.isNaN(n)) return null;
  if (n === 2400 || n === 24) return 1440;
  if (n <= 24) return n * 60;
  return Math.floor(n / 100) * 60 + (n % 100);
}

const SWEEP_WEEKDAY_MAP = {
  sun: 0,
  mon: 1,
  tue: 2,
  tues: 2,
  wed: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  fri: 5,
  sat: 6,
};

/**
 * Normalize one DataSF yhqp-riqs street sweeping row.
 */
export function normalizeSweepingRow(row) {
  const wdRaw = String(row.weekday || "").trim().toLowerCase();
  const isHolidayRow = wdRaw === "holiday";
  const dow = isHolidayRow ? null : (SWEEP_WEEKDAY_MAP[wdRaw] ?? null);
  const startMin = parseSocrataTime(row.fromhour);
  const endMin = parseSocrataTime(row.tohour);
  const weeks = [
    row.week1 === "1" || row.week1 === 1,
    row.week2 === "1" || row.week2 === 1,
    row.week3 === "1" || row.week3 === 1,
    row.week4 === "1" || row.week4 === 1,
    row.week5 === "1" || row.week5 === 1,
  ];
  return {
    id: row.blocksweepid || `${row.cnn}_${row.cnnrightleft}_${wdRaw}_${startMin}`,
    dow,
    isHolidayRow,
    fullname: row.fullname || row.weekday || "",
    startMin: startMin ?? 0,
    endMin: endMin ?? 0,
    weeks,
    enforcedOnHolidays: row.holidays === "1" || row.holidays === 1,
  };
}

const REG_DAY_TOKEN = {
  su: 0,
  sun: 0,
  s: 0,
  m: 1,
  mo: 1,
  mon: 1,
  t: 2,
  tu: 2,
  tue: 2,
  tues: 2,
  w: 3,
  we: 3,
  wed: 3,
  th: 4,
  thu: 4,
  thur: 4,
  f: 5,
  fr: 5,
  fri: 5,
  sa: 6,
  sat: 6,
};

/**
 * Parse DataSF hi6h-neyh days strings like "M-F", "M-Sa", "M-Su", "M-S", "M, TH", "Sa".
 */
export function parseRegulationDays(daysStr) {
  const all = new Set([0, 1, 2, 3, 4, 5, 6]);
  if (!daysStr || !String(daysStr).trim()) return all;
  const clean = String(daysStr).trim().toLowerCase();
  if (clean === "m-su" || clean === "m-s" || clean === "daily" || clean === "all") {
    return all;
  }
  const result = new Set();
  for (const part of clean.split(",")) {
    const p = part.trim();
    if (!p) continue;
    if (p.includes("-")) {
      const [aRaw, bRaw] = p.split("-").map((x) => x.trim());
      const a = REG_DAY_TOKEN[aRaw];
      const b = REG_DAY_TOKEN[bRaw];
      if (a != null && b != null) {
        let cur = a;
        for (let i = 0; i < 7; i++) {
          result.add(cur);
          if (cur === b) break;
          cur = (cur + 1) % 7;
        }
      }
    } else {
      const d = REG_DAY_TOKEN[p];
      if (d != null) result.add(d);
    }
  }
  return result.size ? result : all;
}

/**
 * Categorize a DataSF hi6h-neyh regulation string.
 */
export function classifyRegulation(regStr) {
  const r = String(regStr || "").trim().toLowerCase();
  if (!r) return "advisory";
  if (r.includes("oversized")) return "advisory";
  if (
    r.includes("no parking") ||
    r.includes("no stopping") ||
    r.includes("no overnight") ||
    r.includes("government permit") ||
    r.includes("tow")
  ) {
    return "prohibition";
  }
  if (
    r.includes("time limited") ||
    r.includes("pay or permit") ||
    r.includes("paid + permit") ||
    r.includes("permit")
  ) {
    return "time-limit";
  }
  return "advisory";
}

/**
 * Normalize one DataSF hi6h-neyh parking regulation row.
 */
export function normalizeRegulationRow(row) {
  const regulation = String(row.regulation || "").trim() || "Parking Regulation";
  const category = classifyRegulation(regulation);
  let startMin = parseSocrataTime(row.hrs_begin);
  let endMin = parseSocrataTime(row.hrs_end);

  if ((startMin == null || endMin == null) && row.hours && String(row.hours).includes("-")) {
    const [a, b] = String(row.hours).split("-");
    if (startMin == null) startMin = parseSocrataTime(a);
    if (endMin == null) endMin = parseSocrataTime(b);
  }

  const regLower = regulation.toLowerCase();
  const isAllDay =
    (startMin == null && endMin == null) ||
    regLower.includes("any time") ||
    regLower.includes("anytime");
  if (isAllDay && startMin == null && endMin == null) {
    startMin = 0;
    endMin = 1440;
  }

  const rppArea =
    row.rpparea1 && String(row.rpparea1).trim() && String(row.rpparea1).trim() !== "0"
      ? String(row.rpparea1).trim().toUpperCase()
      : null;

  const hrLimit =
    row.hrlimit && Number(row.hrlimit) > 0 ? Number(row.hrlimit) : null;

  const exceptions = row.exceptions ? String(row.exceptions).trim() : "";
  const rppExempt =
    Boolean(rppArea) &&
    (exceptions.toLowerCase().includes("rpp") ||
      regLower.includes("time limited") ||
      regLower.includes("pay or permit"));

  return {
    id: row.objectid || `reg_${Math.random().toString(36).slice(2, 8)}`,
    regulation,
    category,
    days: parseRegulationDays(row.days),
    daysRaw: row.days || "Daily",
    startMin: startMin ?? 0,
    endMin: endMin ?? 1440,
    hrLimit,
    rppArea,
    rppExempt,
    exceptions,
    fromTime: row.from_time || null,
    toTime: row.to_time || null,
  };
}

export function formatTime12h(minutes) {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const h24 = Math.floor(m / 60);
  const mins = m % 60;
  const period = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return mins === 0 ? `${h12} ${period}` : `${h12}:${String(mins).padStart(2, "0")} ${period}`;
}

export function formatDuration(mins) {
  const m = Math.max(0, Math.round(mins));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h < 24) return rem ? `${h}h ${rem}m` : `${h} hr`;
  const days = Math.floor(h / 24);
  const remH = h % 24;
  return remH ? `${days}d ${remH}h` : `${days}d`;
}

function pushInterval(list, baseOffsetMin, startMin, endMin, meta) {
  if (startMin == null || endMin == null) return;
  if (startMin === endMin) return;
  const s = baseOffsetMin + startMin;
  const e = baseOffsetMin + (endMin > startMin ? endMin : endMin + 1440);
  if (e > 0) {
    list.push({ start: s, end: e, ...meta });
  }
}

/**
 * Evaluate a curb segment at a given SF date/time.
 */
export function evaluateCurbSegment(segment, sfNow, options = {}) {
  const userPermit = options.rppPermit ? String(options.rppPermit).trim().toUpperCase() : null;
  const warnMinutes = options.warnMinutes ?? 60;

  const sweeps = segment.sweeps || [];
  const regulations = segment.regulations || [];

  const hasHolidayOverride = sweeps.some((s) => s.isHolidayRow);
  const sweepIntervals = [];
  const regIntervals = [];
  const advisories = [];

  for (const reg of regulations) {
    if (reg.category === "advisory") {
      advisories.push(reg);
    }
  }

  // Project intervals from dayOffset = -1 (catches overnight rules from yesterday) to +14 days
  for (let dayOffset = -1; dayOffset <= 14; dayOffset++) {
    const cal = addCalendarDays(sfNow.y, sfNow.mo, sfNow.d, dayOffset);
    const baseMin = dayOffset * 1440 - sfNow.min;
    const holidayKind = getSFHolidayKind(cal.y, cal.mo, cal.d);
    const wom = getWeekOfMonth(cal.d);

    // 1. Street sweeping intervals
    if (holidayKind !== "major") {
      for (const sw of sweeps) {
        let applies = false;
        if (holidayKind === "minor") {
          if (hasHolidayOverride) {
            applies = sw.isHolidayRow;
          } else {
            applies = !sw.isHolidayRow && sw.enforcedOnHolidays && sw.dow === cal.dow && sw.weeks[wom - 1];
          }
        } else {
          applies = !sw.isHolidayRow && sw.dow === cal.dow && sw.weeks[wom - 1];
        }
        if (applies) {
          pushInterval(sweepIntervals, baseMin, sw.startMin, sw.endMin, {
            kind: "sweep",
            cal,
            startMin: sw.startMin,
            endMin: sw.endMin,
            rule: sw,
          });
        }
      }
    }

    // 2. Parking regulation intervals (-1..+7 days)
    if (dayOffset <= 7) {
      for (const reg of regulations) {
        if (reg.category === "advisory") continue;
        if (!reg.days.has(cal.dow)) continue;
        const permitExempt = Boolean(userPermit && reg.rppExempt && reg.rppArea === userPermit);
        pushInterval(regIntervals, baseMin, reg.startMin, reg.endMin, {
          kind: "regulation",
          category: reg.category,
          permitExempt,
          cal,
          startMin: reg.startMin,
          endMin: reg.endMin,
          rule: reg,
        });
      }
    }
  }

  sweepIntervals.sort((a, b) => a.start - b.start);
  regIntervals.sort((a, b) => a.start - b.start);

  const activeSweeps = sweepIntervals.filter((iv) => iv.start <= 0 && iv.end > 0);
  const nextSweep = sweepIntervals.find((iv) => iv.start > 0) || null;

  const activeProhibitions = regIntervals.filter(
    (iv) => iv.category === "prohibition" && iv.start <= 0 && iv.end > 0
  );
  const activeTimeLimits = regIntervals.filter(
    (iv) => iv.category === "time-limit" && !iv.permitExempt && iv.start <= 0 && iv.end > 0
  );
  const activeExemptLimits = regIntervals.filter(
    (iv) => iv.category === "time-limit" && iv.permitExempt && iv.start <= 0 && iv.end > 0
  );

  let status = "allowed";
  let badge = "OK to Park";
  let summary = "No active sweeping or parking ban";
  let detailReason = "";

  if (activeSweeps.length > 0) {
    status = "no-parking";
    badge = "No Parking · Sweeping";
    const endIv = activeSweeps.reduce((max, iv) => (iv.end > max.end ? iv : max), activeSweeps[0]);
    summary = `Street sweeping until ${formatTime12h(endIv.endMin)} (${formatDuration(endIv.end)} left)`;
    detailReason = "Active street sweeping window right now.";
  } else if (activeProhibitions.length > 0) {
    status = "no-parking";
    const top = activeProhibitions[0];
    badge = `No Parking · ${top.rule.regulation}`;
    const is247 = top.startMin === 0 && top.endMin === 1440 && top.rule.days.size === 7;
    summary = is247
      ? `${top.rule.regulation} (24/7)`
      : `${top.rule.regulation} until ${formatTime12h(top.endMin)} (${formatDuration(top.end)} left)`;
    detailReason = top.rule.regulation;
  } else if (nextSweep && nextSweep.start <= warnMinutes) {
    status = "caution";
    badge = "Sweeping Soon";
    summary = `Street sweeping starts in ${formatDuration(nextSweep.start)} (at ${formatTime12h(nextSweep.startMin)})`;
    detailReason = `Sweeping ${formatTime12h(nextSweep.startMin)}–${formatTime12h(nextSweep.endMin)}`;
  } else if (activeTimeLimits.length > 0) {
    status = "caution";
    const top = activeTimeLimits[0];
    const limitLabel = top.rule.hrLimit ? `${top.rule.hrLimit}-hr limit` : top.rule.regulation;
    const areaLabel = top.rule.rppArea ? ` · Zone ${top.rule.rppArea}` : "";
    badge = `${limitLabel}${areaLabel}`;
    summary = `${limitLabel} until ${formatTime12h(top.endMin)}${top.rule.rppArea ? ` (Permit ${top.rule.rppArea} exempt)` : ""}`;
    detailReason = top.rule.exceptions || top.rule.regulation;
  } else {
    status = "allowed";
    if (activeExemptLimits.length > 0) {
      badge = `OK · Permit ${userPermit} Exempt`;
    } else {
      badge = "OK to Park";
    }
    if (nextSweep) {
      const dayLabel =
        nextSweep.cal.y === sfNow.y && nextSweep.cal.mo === sfNow.mo && nextSweep.cal.d === sfNow.d
          ? "Today"
          : `${DAY_NAMES[nextSweep.cal.dow]} ${nextSweep.cal.mo}/${nextSweep.cal.d}`;
      summary = `Next sweep: ${dayLabel} ${formatTime12h(nextSweep.startMin)}–${formatTime12h(nextSweep.endMin)}`;
    } else {
      summary = "No scheduled sweeping in the next 14 days";
    }
  }

  return {
    status,
    badge,
    summary,
    detailReason,
    activeSweeps,
    activeProhibitions,
    activeTimeLimits,
    activeExemptLimits,
    advisories,
    nextSweep,
    holidayKind: getSFHolidayKind(sfNow.y, sfNow.mo, sfNow.d),
  };
}
