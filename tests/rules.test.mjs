import test from "node:test";
import assert from "node:assert/strict";
import {
  makeSFParts,
  getWeekOfMonth,
  getSFHolidayKind,
  parseSocrataTime,
  parseRegulationDays,
  normalizeSweepingRow,
  normalizeRegulationRow,
  evaluateCurbSegment,
} from "../src/rules.js";
import { offsetLineString, attachRegulationsToCurbs } from "../src/geometry.js";

test("week-of-month calculates 1st-5th weekday occurrence accurately", () => {
  assert.equal(getWeekOfMonth(1), 1);
  assert.equal(getWeekOfMonth(7), 1);
  assert.equal(getWeekOfMonth(8), 2);
  assert.equal(getWeekOfMonth(14), 2);
  assert.equal(getWeekOfMonth(15), 3);
  assert.equal(getWeekOfMonth(22), 4);
  assert.equal(getWeekOfMonth(29), 5);
});

test("SF major and minor holiday classification", () => {
  assert.equal(getSFHolidayKind(2026, 1, 1), "major"); // New Year's Day
  assert.equal(getSFHolidayKind(2026, 11, 26), "major"); // Thanksgiving 2026 (4th Thu Nov)
  assert.equal(getSFHolidayKind(2026, 12, 25), "major"); // Christmas
  assert.equal(getSFHolidayKind(2026, 7, 4), "minor"); // Independence Day
  assert.equal(getSFHolidayKind(2026, 11, 27), "minor"); // Day after Thanksgiving
  assert.equal(getSFHolidayKind(2026, 12, 26), null); // Normal Saturday
});

test("Socrata time and day parsing", () => {
  assert.equal(parseSocrataTime("5"), 300);
  assert.equal(parseSocrataTime("900"), 540);
  assert.equal(parseSocrataTime("1800"), 1080);
  assert.equal(parseSocrataTime("2400"), 1440);
  assert.equal(parseSocrataTime("0"), 0);

  const mf = parseRegulationDays("M-F");
  assert.equal(mf.has(1), true);
  assert.equal(mf.has(5), true);
  assert.equal(mf.has(6), false);
  assert.equal(mf.has(0), false);

  const mth = parseRegulationDays("M, TH");
  assert.equal(mth.has(1), true);
  assert.equal(mth.has(4), true);
  assert.equal(mth.has(2), false);
});

test("Active street sweeping -> Red; Sweeping within 60m -> Amber; After -> Green", () => {
  const sweep = normalizeSweepingRow({
    blocksweepid: "1",
    weekday: "Tues",
    fullname: "Tue 1st & 3rd",
    fromhour: "8",
    tohour: "10",
    week1: "1",
    week2: "0",
    week3: "1",
    week4: "0",
    week5: "0",
    holidays: "0",
  });
  const seg = { sweeps: [sweep], regulations: [] };

  // 2026-12-01 is 1st Tuesday of Dec 2026
  const at715 = evaluateCurbSegment(seg, makeSFParts("2026-12-01", 7 * 60 + 15));
  assert.equal(at715.status, "caution");
  assert.match(at715.badge, /Sweeping Soon/i);

  const at830 = evaluateCurbSegment(seg, makeSFParts("2026-12-01", 8 * 60 + 30));
  assert.equal(at830.status, "no-parking");

  const at1005 = evaluateCurbSegment(seg, makeSFParts("2026-12-01", 10 * 60 + 5));
  assert.equal(at1005.status, "allowed");

  // 2026-12-08 is 2nd Tuesday -> week2 = 0 -> allowed at 8:30 AM!
  const secondTue = evaluateCurbSegment(seg, makeSFParts("2026-12-08", 8 * 60 + 30));
  assert.equal(secondTue.status, "allowed");
});

test("Major holiday suspends even holidays=1 sweeping; minor holiday respects holidays flag", () => {
  const swNormal = normalizeSweepingRow({
    blocksweepid: "2",
    weekday: "Fri",
    fromhour: "8",
    tohour: "10",
    week1: "1", week2: "1", week3: "1", week4: "1", week5: "1",
    holidays: "0",
  });
  const swHolidayEnforced = normalizeSweepingRow({
    blocksweepid: "3",
    weekday: "Fri",
    fromhour: "5",
    tohour: "6",
    week1: "1", week2: "1", week3: "1", week4: "1", week5: "1",
    holidays: "1",
  });

  // 2026-12-25 (Friday, Christmas = major) -> both suspended
  assert.equal(
    evaluateCurbSegment({ sweeps: [swHolidayEnforced], regulations: [] }, makeSFParts("2026-12-25", 5 * 60 + 30)).status,
    "allowed"
  );

  // 2026-11-27 (Friday, Day after Thanksgiving = minor)
  assert.equal(
    evaluateCurbSegment({ sweeps: [swNormal], regulations: [] }, makeSFParts("2026-11-27", 8 * 60 + 30)).status,
    "allowed"
  );
  assert.equal(
    evaluateCurbSegment({ sweeps: [swHolidayEnforced], regulations: [] }, makeSFParts("2026-11-27", 5 * 60 + 30)).status,
    "no-parking"
  );
});

test("Overnight regulation M-F 2200-0600 active Sat 02:00, inactive Sun 02:00", () => {
  const overnight = normalizeRegulationRow({
    objectid: "99",
    regulation: "No overnight parking",
    days: "M-F",
    hrs_begin: "2200",
    hrs_end: "600",
  });
  const seg = { sweeps: [], regulations: [overnight] };

  // 2026-12-26 is Saturday; Friday 22:00 -> Saturday 06:00 is active at 02:00
  assert.equal(evaluateCurbSegment(seg, makeSFParts("2026-12-26", 2 * 60)).status, "no-parking");
  // Saturday 06:30 -> allowed
  assert.equal(evaluateCurbSegment(seg, makeSFParts("2026-12-26", 6 * 60 + 30)).status, "allowed");
  // Sunday 02:00 -> allowed (Saturday night isn't M-F)
  assert.equal(evaluateCurbSegment(seg, makeSFParts("2026-12-27", 2 * 60)).status, "allowed");
});

test("RPP time-limit turns Amber -> Green when matching permit is selected", () => {
  const rpp = normalizeRegulationRow({
    objectid: "101",
    regulation: "Time limited",
    days: "M-Sa",
    hrs_begin: "900",
    hrs_end: "2100",
    hrlimit: "2",
    rpparea1: "HV",
    exceptions: "Yes. RPP holders are exempt from time limits.",
  });
  const seg = { sweeps: [], regulations: [rpp] };
  const satNoon = makeSFParts("2026-12-26", 12 * 60);

  assert.equal(evaluateCurbSegment(seg, satNoon, { rppPermit: null }).status, "caution");
  assert.equal(evaluateCurbSegment(seg, satNoon, { rppPermit: "N" }).status, "caution");
  assert.equal(evaluateCurbSegment(seg, satNoon, { rppPermit: "HV" }).status, "allowed");
});

test("No oversized vehicles stays Green for standard passenger cars", () => {
  const oversized = normalizeRegulationRow({
    objectid: "102",
    regulation: "No oversized vehicles",
    days: "M-Su",
    hrs_begin: "0",
    hrs_end: "2400",
  });
  const res = evaluateCurbSegment({ sweeps: [], regulations: [oversized] }, makeSFParts("2026-12-26", 14 * 60));
  assert.equal(res.status, "allowed");
  assert.equal(res.advisories.length, 1);
});

test("Left and Right curb offsets separate cleanly in opposite directions", () => {
  // Mission St segment heading SW (same as real CNN 9108000)
  const centerline = [
    [-122.415908, 37.775272],
    [-122.417104, 37.774325],
  ];
  const left = offsetLineString(centerline, "L", 4.2, 4.0);
  const right = offsetLineString(centerline, "R", 4.2, 4.0);

  assert.equal(left.length, 2);
  assert.equal(right.length, 2);
  const sepMeters = Math.hypot((left[0][0] - right[0][0]) * 88000, (left[0][1] - right[0][1]) * 111320);
  assert.ok(sepMeters > 7.5 && sepMeters < 9.5, `Expected ~8.4m separation, got ${sepMeters}`);

  // Left of SW travel is SE (higher lon, lower lat); Right is NW (lower lon, higher lat)
  assert.ok(left[0][0] > right[0][0]);
  assert.ok(left[0][1] < right[0][1]);
});

test("Live DataSF integration test (Hayes Valley bbox)", async () => {
  const poly = "POLYGON((-122.426 37.774, -122.421 37.774, -122.421 37.778, -122.426 37.778, -122.426 37.774))";
  const [swResp, regResp] = await Promise.all([
    fetch(`https://data.sf.gov/resource/yhqp-riqs.json?$where=${encodeURIComponent(`intersects(line, '${poly}')`)}&$limit=100`),
    fetch(`https://data.sf.gov/resource/hi6h-neyh.json?$where=${encodeURIComponent(`intersects(shape, '${poly}')`)}&$limit=100`),
  ]);
  assert.equal(swResp.ok, true);
  assert.equal(regResp.ok, true);
  const swRows = await swResp.json();
  const regRows = await regResp.json();
  assert.ok(swRows.length > 0);
  assert.ok(regRows.length > 0);

  const curbs = swRows.slice(0, 20).map((r) => ({
    id: `${r.cnn}_${r.cnnrightleft}`,
    centerline: r.line.coordinates,
    offsetCoords: offsetLineString(r.line.coordinates, r.cnnrightleft === "R" ? "R" : "L"),
    sweeps: [normalizeSweepingRow(r)],
    regulations: [],
  }));
  const regFeatures = regRows.map((r) => ({
    norm: normalizeRegulationRow(r),
    lines: r.shape?.type === "MultiLineString" ? r.shape.coordinates : [],
  }));
  attachRegulationsToCurbs(curbs, regFeatures);

  const withRegs = curbs.filter((c) => c.regulations.length > 0);
  assert.ok(withRegs.length > 0, "Expected at least one curb to match a Hayes Valley parking regulation");

  // Evaluate every curb without throwing
  const now = makeSFParts("2026-12-26", 13 * 60);
  for (const c of curbs) {
    const out = evaluateCurbSegment(c, now);
    assert.ok(["allowed", "caution", "no-parking"].includes(out.status));
  }
});

test("Live DataSF 1000-row $offset= pagination returns distinct pages", async () => {
  const [r0, r1] = await Promise.all([
    fetch("https://data.sf.gov/resource/yhqp-riqs.json?$limit=1000&$offset=0&$order=:id"),
    fetch("https://data.sf.gov/resource/yhqp-riqs.json?$limit=1000&$offset=1000&$order=:id"),
  ]);
  assert.equal(r0.ok, true);
  assert.equal(r1.ok, true);
  const [d0, d1] = await Promise.all([r0.json(), r1.json()]);
  assert.equal(d0.length, 1000);
  assert.equal(d1.length, 1000);
  const ids0 = new Set(d0.map((x) => x.blocksweepid));
  const overlap = d1.filter((x) => ids0.has(x.blocksweepid)).length;
  assert.equal(overlap, 0);
});

test("citywide bundle hydrates every SF curb side with valid coordinates", async () => {
  const { readFile } = await import("node:fs/promises");
  const { hydrateBundle } = await import("../src/bundle.js");
  const bundle = JSON.parse(await readFile(new URL("../data/citywide.json", import.meta.url), "utf8"));
  const { curbs, counts } = hydrateBundle(bundle);
  assert.equal(bundle.v, 1);
  assert.ok(curbs.length > 20000, "expected citywide curb sides");
  assert.equal(curbs.length, counts.curbs);
  const sides = new Set(curbs.map((c) => c.side));
  assert.ok(sides.has("L") && sides.has("R"));
  for (const c of curbs.slice(0, 200)) {
    assert.ok(c.offsetCoords.length >= 2);
    assert.ok(c.offsetCoords.every(([lon, lat]) => lon < -122.3 && lon > -122.6 && lat > 37.6 && lat < 37.9));
  }
});
