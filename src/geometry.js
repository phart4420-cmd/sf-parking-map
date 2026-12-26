// Curb-Side Offset Geometry & Spatial Regulation Matching
// Pure ES module (browser + Node.js compatible)

const DEG_TO_RAD = Math.PI / 180;
const METERS_PER_DEG_LAT = 111320;

function metersPerDegLon(lat) {
  return METERS_PER_DEG_LAT * Math.cos(lat * DEG_TO_RAD);
}

/**
 * Offset a centerline LineString to the Left ('L') or Right ('R') curb side in meters,
 * with miter clamping on corners and slight end-trimming so intersections look crisp.
 *
 * Verified against DataSF yhqp-riqs:
 * - cnnrightleft === 'L' -> left normal (-dy, dx) of vertex travel direction
 * - cnnrightleft === 'R' -> right normal (dy, -dx) of vertex travel direction
 */
export function offsetLineString(coords, side, offsetMeters = 4.2, trimEndMeters = 4.0) {
  if (!coords || coords.length < 2) return coords || [];

  const pts = [coords[0]];
  for (let i = 1; i < coords.length; i++) {
    const prev = pts[pts.length - 1];
    if (Math.abs(coords[i][0] - prev[0]) > 1e-9 || Math.abs(coords[i][1] - prev[1]) > 1e-9) {
      pts.push(coords[i]);
    }
  }
  if (pts.length < 2) return coords;

  const refLat = pts[0][1];
  const refLon = pts[0][0];
  const mLon = metersPerDegLon(refLat);

  const xy = pts.map(([lon, lat]) => [
    (lon - refLon) * mLon,
    (lat - refLat) * METERS_PER_DEG_LAT,
  ]);

  const sideSign = side === "L" ? 1 : -1;
  const segNormals = [];

  for (let i = 0; i < xy.length - 1; i++) {
    const dx = xy[i + 1][0] - xy[i][0];
    const dy = xy[i + 1][1] - xy[i][1];
    const len = Math.hypot(dx, dy) || 1;
    segNormals.push([(-dy / len) * sideSign, (dx / len) * sideSign]);
  }

  const outXY = [];
  for (let i = 0; i < xy.length; i++) {
    let nx, ny;
    let scale = offsetMeters;

    if (i === 0) {
      [nx, ny] = segNormals[0];
    } else if (i === xy.length - 1) {
      [nx, ny] = segNormals[segNormals.length - 1];
    } else {
      const [n1x, n1y] = segNormals[i - 1];
      const [n2x, n2y] = segNormals[i];
      const bx = n1x + n2x;
      const by = n1y + n2y;
      const blen = Math.hypot(bx, by);
      if (blen < 1e-4) {
        nx = n1x;
        ny = n1y;
      } else {
        nx = bx / blen;
        ny = by / blen;
        const dot = nx * n1x + ny * n1y;
        const miter = dot > 0.1 ? 1 / dot : 1.8;
        scale = offsetMeters * Math.min(miter, 1.8);
      }
    }

    outXY.push([xy[i][0] + nx * scale, xy[i][1] + ny * scale]);
  }

  let totalLen = 0;
  for (let i = 0; i < outXY.length - 1; i++) {
    totalLen += Math.hypot(outXY[i + 1][0] - outXY[i][0], outXY[i + 1][1] - outXY[i][1]);
  }
  if (totalLen > 24 && trimEndMeters > 0) {
    const [x0, y0] = outXY[0];
    const [x1, y1] = outXY[1];
    const seg0 = Math.hypot(x1 - x0, y1 - y0);
    if (seg0 > trimEndMeters * 1.5) {
      const t = trimEndMeters / seg0;
      outXY[0] = [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t];
    }
    const n = outXY.length;
    const [xa, ya] = outXY[n - 2];
    const [xb, yb] = outXY[n - 1];
    const segLast = Math.hypot(xb - xa, yb - ya);
    if (segLast > trimEndMeters * 1.5) {
      const t = trimEndMeters / segLast;
      outXY[n - 1] = [xb - (xb - xa) * t, yb - (yb - ya) * t];
    }
  }

  return outXY.map(([x, y]) => [
    refLon + x / mLon,
    refLat + y / METERS_PER_DEG_LAT,
  ]);
}

function getLineMidpointAndBearing(coords) {
  const n = coords.length;
  const mid = coords[Math.floor(n / 2)];
  const a = coords[0];
  const b = coords[n - 1];
  const dx = (b[0] - a[0]) * Math.cos(a[1] * DEG_TO_RAD);
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1;
  return { lon: mid[0], lat: mid[1], ux: dx / len, uy: dy / len };
}

function getBbox(coords) {
  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
  for (const [lon, lat] of coords) {
    if (lon < minLon) minLon = lon;
    if (lat < minLat) minLat = lat;
    if (lon > maxLon) maxLon = lon;
    if (lat > maxLat) maxLat = lat;
  }
  return [minLon, minLat, maxLon, maxLat];
}

function pointToSegmentDistMeters(px, py, ax, ay, bx, by, mLon) {
  const dx = (bx - ax) * mLon;
  const dy = (by - ay) * METERS_PER_DEG_LAT;
  const vx = (px - ax) * mLon;
  const vy = (py - ay) * METERS_PER_DEG_LAT;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq > 0 ? Math.max(0, Math.min(1, (vx * dx + vy * dy) / lenSq)) : 0;
  const cx = vx - t * dx;
  const cy = vy - t * dy;
  return Math.hypot(cx, cy);
}

function pointToPolylineDistMeters(lon, lat, coords) {
  const mLon = metersPerDegLon(lat);
  let best = Infinity;
  for (let i = 0; i < coords.length - 1; i++) {
    const d = pointToSegmentDistMeters(
      lon, lat,
      coords[i][0], coords[i][1],
      coords[i + 1][0], coords[i + 1][1],
      mLon
    );
    if (d < best) best = d;
  }
  return best;
}

/**
 * Spatially attach normalized hi6h-neyh parking regulations to nearby curb segments.
 * Uses offsetCoords midpoint & compares L vs R distance for the same CNN so regulations
 * offset to one side of a street only attach to that curb, while centerline regulations
 * (equidistant within 1.5m) attach to both sides.
 */
export function attachRegulationsToCurbs(curbs, regFeatures) {
  if (!curbs.length || !regFeatures.length) return;

  const PAD = 0.00024; // ~26 meters
  const curbMeta = curbs.map((c) => {
    const coords = c.offsetCoords && c.offsetCoords.length >= 2 ? c.offsetCoords : c.centerline;
    const bbox = getBbox(coords);
    const info = getLineMidpointAndBearing(coords);
    return { curb: c, bbox, info };
  });

  // Group siblings by CNN so we can compare L vs R distance to each regulation line
  const byCnn = new Map();
  for (const cm of curbMeta) {
    const cnn = cm.curb.cnn || cm.curb.id.split("_")[0];
    if (!byCnn.has(cnn)) byCnn.set(cnn, []);
    byCnn.get(cnn).push(cm);
  }

  for (const rf of regFeatures) {
    for (const line of rf.lines) {
      if (!line || line.length < 2) continue;
      const rBbox = getBbox(line);
      const rInfo = getLineMidpointAndBearing(line);

      // Collect candidate matches grouped by CNN
      const cnnCandidates = new Map();

      for (const cm of curbMeta) {
        if (
          cm.bbox[2] + PAD < rBbox[0] ||
          cm.bbox[0] - PAD > rBbox[2] ||
          cm.bbox[3] + PAD < rBbox[1] ||
          cm.bbox[1] - PAD > rBbox[3]
        ) {
          continue;
        }

        const dot = Math.abs(cm.info.ux * rInfo.ux + cm.info.uy * rInfo.uy);
        if (dot < 0.78) continue;

        const dist = pointToPolylineDistMeters(cm.info.lon, cm.info.lat, line);
        if (dist <= 18) {
          const cnn = cm.curb.cnn || cm.curb.id.split("_")[0];
          if (!cnnCandidates.has(cnn)) cnnCandidates.set(cnn, []);
          cnnCandidates.get(cnn).push({ cm, dist });
        }
      }

      for (const [, list] of cnnCandidates) {
        const minDist = Math.min(...list.map((x) => x.dist));
        for (const { cm, dist } of list) {
          // Attach if this side is the closest side (or within 1.5m of the closest side -> centerline reg)
          if (dist <= minDist + 1.5) {
            if (!cm.curb.regulations.some((existing) => existing.id === rf.norm.id)) {
              cm.curb.regulations.push(rf.norm);
            }
          }
        }
      }
    }
  }
}
