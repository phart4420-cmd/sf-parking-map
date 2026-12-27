// Build a compact precomputed citywide curb bundle from live DataSF.
// Pages both datasets with $limit=1000&$offset=0,1000,2000,...&$order=:id
import { writeFile, mkdir } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { normalizeSweepingRow, normalizeRegulationRow } from "../src/rules.js";
import { offsetLineString, attachRegulationsToCurbs } from "../src/geometry.js";

const SWEEPING = "https://data.sf.gov/resource/yhqp-riqs.json";
const REGS = "https://data.sf.gov/resource/hi6h-neyh.json";
const PAGE = 1000;

async function pageAll(base) {
  const rows = [];
  for (let offset = 0; ; offset += PAGE) {
    const url = `${base}?$limit=${PAGE}&$offset=${offset}&$order=:id`;
    let resp;
    for (let attempt = 0; attempt < 4; attempt++) {
      resp = await fetch(url);
      if (resp.ok) break;
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }
    if (!resp.ok) throw new Error(`${resp.status} ${url}`);
    const batch = await resp.json();
    rows.push(...batch);
    process.stdout.write(`\r${base.split("/").pop()} offset=${offset} rows=${rows.length}   `);
    if (batch.length < PAGE) break;
  }
  process.stdout.write("\n");
  return rows;
}

const t0 = Date.now();
const [sweepRows, regRows] = await Promise.all([pageAll(SWEEPING), pageAll(REGS)]);

const curbMap = new Map();
let numId = 1;
for (const row of sweepRows) {
  if (!row.line || row.line.type !== "LineString" || !Array.isArray(row.line.coordinates) || row.line.coordinates.length < 2) continue;
  const side = row.cnnrightleft === "R" ? "R" : "L";
  const id = `${row.cnn}_${side}`;
  let curb = curbMap.get(id);
  if (!curb) {
    const centerline = row.line.coordinates;
    curb = {
      id,
      numId: numId++,
      cnn: String(row.cnn || ""),
      side,
      blockside: row.blockside || (side === "L" ? "Left" : "Right"),
      corridor: row.corridor || "Unnamed Street",
      limits: (row.limits || "").replace(/\s+/g, " ").trim(),
      centerline,
      offsetCoords: offsetLineString(centerline, side, 4.2, 4.0),
      sweeps: [],
      regulations: [],
    };
    curbMap.set(id, curb);
  }
  const norm = normalizeSweepingRow(row);
  if (!curb.sweeps.some((s) => s.id === norm.id)) curb.sweeps.push(norm);
}

const regMap = new Map();
for (const row of regRows) {
  if (!row.shape || !row.shape.coordinates) continue;
  const id = String(row.objectid || `${row.fid_100}_${row.regulation}_${row.hours}`);
  if (regMap.has(id)) continue;
  const lines = row.shape.type === "MultiLineString" ? row.shape.coordinates : row.shape.type === "LineString" ? [row.shape.coordinates] : [];
  if (!lines.length) continue;
  regMap.set(id, { norm: normalizeRegulationRow(row), lines });
}

const curbs = Array.from(curbMap.values());
attachRegulationsToCurbs(curbs, Array.from(regMap.values()));

// Dictionaries for repeated strings
function dict() {
  const list = [];
  const idx = new Map();
  return {
    list,
    id(v) {
      const s = v == null ? "" : String(v);
      if (!idx.has(s)) { idx.set(s, list.length); list.push(s); }
      return idx.get(s);
    },
  };
}
const streets = dict();
const sides = dict();
const sweepNames = dict();
const regNames = dict();
const regDays = dict();
const regExc = dict();
const rpp = dict();

const round5 = (n) => Math.round(n * 1e5) / 1e5;

const outCurbs = curbs.map((c) => {
  const flat = [];
  let px = 0, py = 0;
  c.offsetCoords.forEach(([lon, lat], i) => {
    const x = Math.round(lon * 1e5);
    const y = Math.round(lat * 1e5);
    if (i === 0) { flat.push(x, y); }
    else {
      if (x === px && y === py) return;
      flat.push(x - px, y - py);
    }
    px = x; py = y;
  });
  return [
    c.id,
    c.numId,
    streets.id(c.corridor),
    streets.id(c.limits),
    sides.id(c.blockside),
    c.side === "R" ? 1 : 0,
    flat,
    c.sweeps.map((s) => [
      s.dow == null ? -1 : s.dow,
      s.isHolidayRow ? 1 : 0,
      sweepNames.id(s.fullname),
      s.startMin,
      s.endMin,
      s.weeks.reduce((m, w, i) => m | (w ? 1 << i : 0), 0),
      s.enforcedOnHolidays ? 1 : 0,
    ]),
    c.regulations.map((r) => [
      regNames.id(r.regulation),
      r.category === "prohibition" ? 2 : r.category === "time-limit" ? 1 : 0,
      Array.from(r.days).sort((a, b) => a - b).join(""),
      regDays.id(r.daysRaw),
      r.startMin,
      r.endMin,
      r.hrLimit || 0,
      r.rppArea ? rpp.id(r.rppArea) : -1,
      r.rppExempt ? 1 : 0,
      regExc.id(r.exceptions),
      String(r.id),
    ]),
  ];
});

const bundle = {
  v: 1,
  generated: new Date().toISOString(),
  counts: { sweepRows: sweepRows.length, regRows: regRows.length, curbs: curbs.length, curbsWithRegs: curbs.filter((c) => c.regulations.length).length },
  dicts: {
    streets: streets.list,
    sides: sides.list,
    sweepNames: sweepNames.list,
    regNames: regNames.list,
    regDays: regDays.list,
    regExc: regExc.list,
    rpp: rpp.list,
  },
  curbs: outCurbs,
};

await mkdir(new URL("../data/", import.meta.url), { recursive: true });
const json = JSON.stringify(bundle);
await writeFile(new URL("../data/citywide.json", import.meta.url), json);
const gz = gzipSync(Buffer.from(json), { level: 9 });
console.log(JSON.stringify({ ...bundle.counts, bytes: json.length, gzipBytes: gz.length, ms: Date.now() - t0 }));
