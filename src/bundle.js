// Hydrate the compact precomputed citywide bundle (data/citywide.json)
// Built by scripts/build-citywide.mjs from DataSF yhqp-riqs + hi6h-neyh.

const CATS = ["advisory", "time-limit", "prohibition"];

function decodeCoords(flat) {
  const coords = new Array(flat.length / 2);
  let x = 0;
  let y = 0;
  for (let i = 0, k = 0; i < flat.length; i += 2, k++) {
    if (i === 0) {
      x = flat[0];
      y = flat[1];
    } else {
      x += flat[i];
      y += flat[i + 1];
    }
    coords[k] = [x / 1e5, y / 1e5];
  }
  return coords;
}

export function hydrateBundle(bundle) {
  const d = bundle.dicts;
  const curbs = new Array(bundle.curbs.length);
  for (let i = 0; i < bundle.curbs.length; i++) {
    const [id, numId, streetI, limitsI, sideI, sideFlag, flat, sweeps, regs] = bundle.curbs[i];
    curbs[i] = {
      id,
      numId,
      cnn: String(id).split("_")[0],
      side: sideFlag ? "R" : "L",
      blockside: d.sides[sideI] || (sideFlag ? "Right" : "Left"),
      corridor: d.streets[streetI] || "Unnamed Street",
      limits: d.streets[limitsI] || "",
      offsetCoords: decodeCoords(flat),
      sweeps: sweeps.map((s) => ({
        id: `${id}_${s[0]}_${s[3]}_${s[4]}`,
        dow: s[0] < 0 ? null : s[0],
        isHolidayRow: s[1] === 1,
        fullname: d.sweepNames[s[2]] || "",
        startMin: s[3],
        endMin: s[4],
        weeks: [0, 1, 2, 3, 4].map((w) => Boolean(s[5] & (1 << w))),
        enforcedOnHolidays: s[6] === 1,
      })),
      regulations: regs.map((r) => ({
        id: r[10],
        regulation: d.regNames[r[0]] || "Parking Regulation",
        category: CATS[r[1]] || "advisory",
        days: new Set(String(r[2]).split("").map(Number)),
        daysRaw: d.regDays[r[3]] || "Daily",
        startMin: r[4],
        endMin: r[5],
        hrLimit: r[6] || null,
        rppArea: r[7] >= 0 ? d.rpp[r[7]] : null,
        rppExempt: r[8] === 1,
        exceptions: d.regExc[r[9]] || "",
      })),
    };
  }
  return { curbs, generated: bundle.generated, counts: bundle.counts };
}

export async function loadCitywideBundle(url = new URL("../data/citywide.json", import.meta.url)) {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`citywide bundle ${resp.status}`);
  const bundle = await resp.json();
  if (!bundle || bundle.v !== 1 || !Array.isArray(bundle.curbs)) {
    throw new Error("Unexpected citywide bundle format");
  }
  return hydrateBundle(bundle);
}
