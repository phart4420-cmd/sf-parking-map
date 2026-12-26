// DataSF Live Socrata API Client with Spatial Tile Caching & SF Geocoder
import { normalizeSweepingRow, normalizeRegulationRow } from "./rules.js";
import { offsetLineString, attachRegulationsToCurbs } from "./geometry.js";

const SWEEPING_ENDPOINT = "https://data.sfgov.org/resource/yhqp-riqs.json";
const REGS_ENDPOINT = "https://data.sfgov.org/resource/hi6h-neyh.json";

// Spatial cache grid size (~0.006 deg ~ 530m x 670m)
const TILE_SIZE = 0.006;
const PAGE_LIMIT = 5000;

const loadedTiles = new Set();
const inFlightTiles = new Set();
const curbMap = new Map(); // key: cnn_side -> curb object
const regMap = new Map(); // key: objectid -> { norm, lines }

function tileKey(tx, ty) {
  return `${tx}:${ty}`;
}

function tilePolygonWKT(tx, ty) {
  const pad = 0.00035;
  const minLon = tx * TILE_SIZE - pad;
  const maxLon = (tx + 1) * TILE_SIZE + pad;
  const minLat = ty * TILE_SIZE - pad;
  const maxLat = (ty + 1) * TILE_SIZE + pad;
  return `POLYGON((${minLon} ${minLat}, ${maxLon} ${minLat}, ${maxLon} ${maxLat}, ${minLon} ${maxLat}, ${minLon} ${minLat}))`;
}

function getVisibleTiles(bounds) {
  const sw = bounds.getSouthWest();
  const ne = bounds.getNorthEast();
  const minTx = Math.floor(sw.lng / TILE_SIZE);
  const maxTx = Math.floor(ne.lng / TILE_SIZE);
  const minTy = Math.floor(sw.lat / TILE_SIZE);
  const maxTy = Math.floor(ne.lat / TILE_SIZE);
  const tiles = [];
  for (let tx = minTx; tx <= maxTx; tx++) {
    for (let ty = minTy; ty <= maxTy; ty++) {
      tiles.push({ tx, ty, key: tileKey(tx, ty) });
    }
  }
  return tiles;
}

async function fetchAllSocrataPages(baseUrl, whereClause) {
  const rows = [];
  let offset = 0;
  for (let page = 0; page < 4; page++) {
    const url = `${baseUrl}?$where=${encodeURIComponent(whereClause)}&$limit=${PAGE_LIMIT}&$offset=${offset}`;
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`DataSF ${resp.status}`);
    const batch = await resp.json();
    rows.push(...batch);
    if (batch.length < PAGE_LIMIT) break;
    offset += PAGE_LIMIT;
  }
  return rows;
}

function ingestSweepingRows(rows) {
  const newlyAddedCurbs = [];
  for (const row of rows) {
    if (!row.line || row.line.type !== "LineString" || !Array.isArray(row.line.coordinates)) continue;
    if (row.line.coordinates.length < 2) continue;

    const side = row.cnnrightleft === "R" ? "R" : "L";
    const id = `${row.cnn}_${side}`;
    let curb = curbMap.get(id);
    if (!curb) {
      const centerline = row.line.coordinates;
      curb = {
        id,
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
      newlyAddedCurbs.push(curb);
    }

    const norm = normalizeSweepingRow(row);
    if (!curb.sweeps.some((s) => s.id === norm.id)) {
      curb.sweeps.push(norm);
    }
  }
  return newlyAddedCurbs;
}

function ingestRegulationRows(rows) {
  const newlyAddedRegs = [];
  for (const row of rows) {
    if (!row.shape || !row.shape.coordinates) continue;
    const id = String(row.objectid || `${row.fid_100}_${row.regulation}_${row.hours}`);
    if (regMap.has(id)) continue;

    const lines =
      row.shape.type === "MultiLineString"
        ? row.shape.coordinates
        : row.shape.type === "LineString"
        ? [row.shape.coordinates]
        : [];
    if (!lines.length) continue;

    const entry = { norm: normalizeRegulationRow(row), lines };
    regMap.set(id, entry);
    newlyAddedRegs.push(entry);
  }
  return newlyAddedRegs;
}

/**
 * Fetch up to 6 uncached DataSF tiles intersecting the current map bounds.
 * Returns { fetchedCount, hasMore, totalCurbs }.
 */
export async function loadBoundsData(bounds) {
  const tiles = getVisibleTiles(bounds).filter(
    (t) => !loadedTiles.has(t.key) && !inFlightTiles.has(t.key)
  );
  if (!tiles.length) {
    return { fetchedCount: 0, hasMore: false, totalCurbs: curbMap.size };
  }

  const batch = tiles.slice(0, 6);
  const hasMore = tiles.length > batch.length;
  for (const t of batch) inFlightTiles.add(t.key);

  const newCurbsAll = [];
  const newRegsAll = [];

  await Promise.all(
    batch.map(async (t) => {
      const poly = tilePolygonWKT(t.tx, t.ty);
      try {
        const [sweepRows, regsRows] = await Promise.all([
          fetchAllSocrataPages(SWEEPING_ENDPOINT, `intersects(line, '${poly}')`),
          fetchAllSocrataPages(REGS_ENDPOINT, `intersects(shape, '${poly}')`).catch(() => []),
        ]);

        const addedCurbs = ingestSweepingRows(sweepRows);
        const addedRegs = ingestRegulationRows(regsRows);
        newCurbsAll.push(...addedCurbs);
        newRegsAll.push(...addedRegs);
        loadedTiles.add(t.key);
      } finally {
        inFlightTiles.delete(t.key);
      }
    })
  );

  if (newRegsAll.length > 0) {
    attachRegulationsToCurbs(Array.from(curbMap.values()), newRegsAll);
  }
  if (newCurbsAll.length > 0 && regMap.size > 0) {
    attachRegulationsToCurbs(newCurbsAll, Array.from(regMap.values()));
  }

  return { fetchedCount: batch.length, hasMore, totalCurbs: curbMap.size };
}

export function getAllCurbs() {
  return Array.from(curbMap.values());
}

export function getCurbById(id) {
  return curbMap.get(id) || null;
}

/**
 * Search San Francisco addresses & landmarks via OpenStreetMap Nominatim.
 */
export async function searchSFPlaces(query, signal) {
  const q = query.trim();
  if (!q) return [];
  const url =
    "https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=5" +
    "&viewbox=-122.52,37.82,-122.35,37.70&bounded=1&q=" +
    encodeURIComponent(q.toLowerCase().includes("san francisco") ? q : `${q}, San Francisco, CA`);

  const resp = await fetch(url, {
    headers: { Accept: "application/json" },
    signal,
  });
  if (!resp.ok) return [];
  const data = await resp.json();
  return data.map((item) => ({
    name: item.display_name.split(",").slice(0, 2).join(", "),
    full: item.display_name,
    lon: Number(item.lon),
    lat: Number(item.lat),
  }));
}
