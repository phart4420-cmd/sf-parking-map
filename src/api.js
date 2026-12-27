// DataSF Live Socrata API Client
// Uses $limit=1000 & $offset=0,1000,2000,...&$order=:id for reliable pagination
import { normalizeSweepingRow, normalizeRegulationRow } from "./rules.js";
import { offsetLineString, attachRegulationsToCurbs } from "./geometry.js";

export const SWEEPING_ENDPOINT = "https://data.sf.gov/resource/yhqp-riqs.json";
export const REGS_ENDPOINT = "https://data.sf.gov/resource/hi6h-neyh.json";

export const PAGE_LIMIT = 1000;
const TILE_SIZE = 0.006;

const loadedTiles = new Set();
const inFlightTiles = new Set();
const curbMap = new Map(); // key: cnn_side -> curb object
const regMap = new Map(); // key: objectid -> { norm, lines }

let nextNumId = 1;
let fullCityLoaded = false;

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

/**
 * Page through a Socrata query in 1,000-row $offset= increments ($limit=1000&$offset=0,1000,2000,...)
 * until batch.length < 1000.
 */
export async function fetchAllSocrataPages(baseUrl, whereClause = "", signal) {
  const rows = [];
  let offset = 0;
  const whereParam = whereClause ? `$where=${encodeURIComponent(whereClause)}&` : "";

  while (true) {
    const url = `${baseUrl}?${whereParam}$limit=${PAGE_LIMIT}&$offset=${offset}&$order=:id`;
    const resp = await fetch(url, { signal });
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
        numId: nextNumId++,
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
 * Viewport-first loader: fetches uncached DataSF tiles intersecting the current map bounds
 * using 1,000-row $offset= pagination so streets appear in <1s on initial load.
 */
export async function loadBoundsData(bounds) {
  if (fullCityLoaded) {
    return { fetchedCount: 0, hasMore: false, totalCurbs: curbMap.size };
  }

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

/**
 * Page through an entire Socrata dataset in 1,000-row $offset= increments ($order=:id)
 * using a small concurrency pool (default 3) so mobile Safari stays responsive.
 */
async function streamEntireDataset(baseUrl, { concurrency = 3, signal, onBatch }) {
  let nextOffset = 0;
  let reachedEnd = false;
  let totalRows = 0;

  async function worker() {
    while (!reachedEnd) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const offset = nextOffset;
      nextOffset += PAGE_LIMIT;

      const url = `${baseUrl}?$limit=${PAGE_LIMIT}&$offset=${offset}&$order=:id`;
      const resp = await fetch(url, { signal });
      if (!resp.ok) throw new Error(`DataSF ${resp.status} at offset ${offset}`);
      const batch = await resp.json();

      totalRows += batch.length;
      if (batch.length > 0) {
        onBatch(batch, offset, totalRows);
      }
      if (batch.length < PAGE_LIMIT) {
        reachedEnd = true;
        break;
      }
    }
  }

  const workers = Array.from({ length: concurrency }, () => worker());
  await Promise.all(workers);
  return totalRows;
}

/**
 * Load the ENTIRE San Francisco Street Sweeping & Parking Regulations datasets
 * by paging 1,000 rows at a time ($limit=1000&$offset=0,1000,2000,...&$order=:id).
 */
export async function loadEntireCity({ onProgress, onBatchCommitted, signal } = {}) {
  if (fullCityLoaded) {
    onProgress?.({ sweepRows: 37878, regRows: regMap.size, totalCurbs: curbMap.size, done: true });
    return { totalCurbs: curbMap.size, done: true };
  }

  let regRowsFetched = 0;
  let sweepRowsFetched = 0;

  // Phase 1: Page through all Parking Regulations (~7,800 rows = ~8 pages of 1,000)
  const newRegsAll = [];
  await streamEntireDataset(REGS_ENDPOINT, {
    concurrency: 3,
    signal,
    onBatch: (batch) => {
      regRowsFetched += batch.length;
      const added = ingestRegulationRows(batch);
      if (added.length) newRegsAll.push(...added);
      onProgress?.({
        phase: "regulations",
        regRows: regRowsFetched,
        sweepRows: sweepRowsFetched,
        totalCurbs: curbMap.size,
        done: false,
      });
    },
  });

  // Attach newly loaded citywide regulations to any viewport curbs already in memory
  if (newRegsAll.length > 0 && curbMap.size > 0) {
    attachRegulationsToCurbs(Array.from(curbMap.values()), newRegsAll);
    onBatchCommitted?.();
  }

  const allRegsList = Array.from(regMap.values());

  // Phase 2: Page through all Street Sweeping (~37,900 rows = ~38 pages of 1,000)
  let pagesSinceCommit = 0;
  let pendingCurbs = [];

  await streamEntireDataset(SWEEPING_ENDPOINT, {
    concurrency: 3,
    signal,
    onBatch: (batch) => {
      sweepRowsFetched += batch.length;
      const added = ingestSweepingRows(batch);
      if (added.length) pendingCurbs.push(...added);
      pagesSinceCommit++;

      // Commit & render every 3 pages (3,000 rows) to keep mobile Safari smooth
      if (pagesSinceCommit >= 3) {
        if (pendingCurbs.length && allRegsList.length) {
          attachRegulationsToCurbs(pendingCurbs, allRegsList);
        }
        pendingCurbs = [];
        pagesSinceCommit = 0;
        onBatchCommitted?.();
      }

      onProgress?.({
        phase: "sweeping",
        regRows: regRowsFetched,
        sweepRows: sweepRowsFetched,
        totalCurbs: curbMap.size,
        done: false,
      });
    },
  });

  // Flush remaining curbs
  if (pendingCurbs.length && allRegsList.length) {
    attachRegulationsToCurbs(pendingCurbs, allRegsList);
  }
  fullCityLoaded = true;
  onBatchCommitted?.();
  onProgress?.({
    phase: "done",
    regRows: regRowsFetched,
    sweepRows: sweepRowsFetched,
    totalCurbs: curbMap.size,
    done: true,
  });

  return { totalCurbs: curbMap.size, sweepRows: sweepRowsFetched, regRows: regRowsFetched, done: true };
}

export function isFullCityLoaded() {
  return fullCityLoaded;
}

export function replaceCurbs(curbs, { citywide = true } = {}) {
  curbMap.clear();
  for (const c of curbs) curbMap.set(c.id, c);
  fullCityLoaded = citywide;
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
