// Main MapLibre GL JS Controller & Interactive UI
import {
  getSFParts,
  makeSFParts,
  toDateKey,
  formatTime12h,
  evaluateCurbSegment,
  DAY_NAMES,
} from "./rules.js";
import {
  loadBoundsData,
  loadEntireCity,
  isFullCityLoaded,
  replaceCurbs,
  getAllCurbs,
  getCurbById,
  searchSFPlaces,
} from "./api.js";
import { loadCitywideBundle } from "./bundle.js";
import { applyWazeDarkStyle } from "./waze-style.js";

const MIN_VIEWPORT_ZOOM = 14.5;
const MIN_CITYWIDE_ZOOM = 11.4;

const BASEMAPS = {
  dark: "https://tiles.openfreemap.org/styles/dark",
  voyager: "https://tiles.openfreemap.org/styles/bright",
};

const NEIGHBORHOODS = [
  { name: "Hayes Valley", lon: -122.4242, lat: 37.7764, zoom: 16.2 },
  { name: "Mission", lon: -122.4194, lat: 37.7599, zoom: 16.1 },
  { name: "Marina", lon: -122.4368, lat: 37.8015, zoom: 16.1 },
  { name: "North Beach", lon: -122.4091, lat: 37.8005, zoom: 16.2 },
  { name: "Pacific Heights", lon: -122.435, lat: 37.7918, zoom: 16.1 },
  { name: "Inner Sunset", lon: -122.466, lat: 37.7634, zoom: 16.1 },
  { name: "SoMa", lon: -122.4015, lat: 37.7785, zoom: 16.1 },
  { name: "Castro", lon: -122.435, lat: 37.7615, zoom: 16.2 },
];

const RPP_AREAS = [
  "A","AA","B","BB","C","CC","D","DD","E","EE","F","G","H","HV",
  "I","J","K","L","M","N","O","P","Q","R","S","T","U","V","W","X","Y","Z",
];

const state = {
  isLiveNow: true,
  sfTime: getSFParts(new Date()),
  rppPermit: "",
  selectedCurbId: null,
  currentStyleKey: "dark",
  isLoading: false,
  cityAbort: null,
  lastStatusByNumId: new Map(),
  uploadedCurbCount: 0,
  userMarker: null,
  searchMarker: null,
};

const els = {
  searchInput: document.getElementById("search-input"),
  searchClear: document.getElementById("search-clear"),
  searchResults: document.getElementById("search-results"),
  chips: document.getElementById("neighborhood-chips"),
  loadAllBtn: document.getElementById("load-all-btn"),
  zoomHint: document.getElementById("zoom-hint"),
  loadingPill: document.getElementById("loading-pill"),
  nowBtn: document.getElementById("now-btn"),
  dateInput: document.getElementById("date-input"),
  timeDisplay: document.getElementById("time-display"),
  holidayBadge: document.getElementById("holiday-badge"),
  timeSlider: document.getElementById("time-slider"),
  rppSelect: document.getElementById("rpp-select"),
  locateBtn: document.getElementById("locate-btn"),
  styleBtn: document.getElementById("style-btn"),
  zoomInBtn: document.getElementById("zoom-in-btn"),
  zoomOutBtn: document.getElementById("zoom-out-btn"),
  sheet: document.getElementById("detail-sheet"),
  sheetClose: document.getElementById("sheet-close"),
  sheetContent: document.getElementById("sheet-content"),
};

for (const area of RPP_AREAS) {
  const opt = document.createElement("option");
  opt.value = area;
  opt.textContent = `Permit ${area}`;
  els.rppSelect.appendChild(opt);
}

for (const hood of NEIGHBORHOODS) {
  const btn = document.createElement("button");
  btn.className = "chip";
  btn.type = "button";
  btn.textContent = hood.name;
  btn.addEventListener("click", () => {
    map.flyTo({ center: [hood.lon, hood.lat], zoom: hood.zoom, duration: 850 });
  });
  els.chips.appendChild(btn);
}

const DARK_STYLE_FALLBACKS = [
  "https://tiles.openfreemap.org/styles/dark",
  "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
];
const LIGHT_STYLE_FALLBACKS = [
  "https://tiles.openfreemap.org/styles/bright",
  "https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json",
];

async function fetchStyleJson(urls) {
  for (const u of urls) {
    try {
      const resp = await fetch(u);
      if (resp.ok) return await resp.json();
    } catch {}
  }
  return urls[0];
}

let cityWorker = null;
let statusReqId = 0;
const statusWaiters = new Map();

function startCityWorker() {
  try {
    cityWorker = new Worker(new URL("./citywide-worker.js", import.meta.url), { type: "module" });
  } catch {
    cityWorker = null;
  }
  return cityWorker;
}

function loadCitywideViaWorker() {
  return new Promise((resolve, reject) => {
    const worker = startCityWorker();
    if (!worker) {
      loadCitywideBundle().then(resolve, reject);
      return;
    }
    const onMsg = (ev) => {
      const msg = ev.data || {};
      if (msg.type === "status") {
        const waiter = statusWaiters.get(msg.reqId);
        if (waiter) {
          statusWaiters.delete(msg.reqId);
          waiter(msg);
        }
        return;
      }
      if (msg.type !== "loaded") return;
      worker.removeEventListener("message", onMsg);
      if (msg.ok) resolve({ curbs: msg.curbs, generated: msg.generated, counts: msg.counts });
      else reject(new Error(msg.error || "bundle failed"));
    };
    worker.addEventListener("message", onMsg);
    worker.addEventListener("error", () => {
      loadCitywideBundle().then(resolve, reject);
    });
    worker.postMessage({ type: "load" });
  });
}

const citywidePromise = loadCitywideViaWorker();

const map = new maplibregl.Map({
  container: "map",
  style: DARK_STYLE_FALLBACKS[0],
  center: [-122.4242, 37.7764],
  zoom: 16.0,
  minZoom: 11,
  maxZoom: 19.5,
  maxBounds: [
    [-122.56, 37.68],
    [-122.32, 37.85],
  ],
  attributionControl: false,
});

map.addControl(new maplibregl.AttributionControl({ compact: true }), "top-right");

function applyUiTheme() {
  const isLight = state.currentStyleKey === "voyager";
  document.body.classList.toggle("theme-light", isLight);
  const meta = document.getElementById("theme-color-meta");
  if (meta) meta.setAttribute("content", isLight ? "#ffffff" : "#12161c");
}
applyUiTheme();

let darkRetryDone = false;
map.on("error", () => {
  if (!darkRetryDone && state.currentStyleKey === "dark" && !map.isStyleLoaded()) {
    darkRetryDone = true;
    map.setStyle(DARK_STYLE_FALLBACKS[1]);
  }
});

function setupCurbLayers() {
  if (state.currentStyleKey === "dark") applyWazeDarkStyle(map);
  if (map.getSource("curbs")) return;

  map.addSource("curbs", {
    type: "geojson",
    tolerance: 0.4,
    buffer: 64,
    maxzoom: 16,
    data: { type: "FeatureCollection", features: [] },
  });

  const firstSymbolId = map.getStyle()?.layers?.find((l) => l.type === "symbol")?.id;
  const isDark = state.currentStyleKey === "dark";

  map.addLayer({
    id: "curb-casing",
    type: "line",
    source: "curbs",
    minzoom: MIN_CITYWIDE_ZOOM,
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": isDark ? "#0b0f14" : "#ffffff",
      "line-opacity": isDark ? 0.85 : 0.9,
      "line-width": ["interpolate", ["linear"], ["zoom"], 11.4, 1.1, 13, 2.2, 14.5, 4.8, 16, 7.8, 18, 11.5],
    },
  }, firstSymbolId);

  map.addLayer({
    id: "curb-lines",
    type: "line",
    source: "curbs",
    minzoom: MIN_CITYWIDE_ZOOM,
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": [
        "match",
        ["coalesce", ["feature-state", "status"], ["get", "status"]],
        "allowed", isDark ? "#22c55e" : "#16a34a",
        "caution", isDark ? "#fbbf24" : "#f59e0b",
        "no-parking", isDark ? "#ef4444" : "#dc2626",
        "#64748b",
      ],
      "line-opacity": 0.96,
      "line-width": ["interpolate", ["linear"], ["zoom"], 11.4, 0.55, 13, 1.3, 14.5, 2.6, 16, 4.6, 18, 7.2],
    },
  }, firstSymbolId);

  map.addLayer({
    id: "curb-selected",
    type: "line",
    source: "curbs",
    minzoom: MIN_CITYWIDE_ZOOM,
    filter: ["==", ["get", "id"], state.selectedCurbId || ""],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": isDark ? "#60a5fa" : "#2563eb",
      "line-opacity": isDark ? 0.55 : 0.45,
      "line-width": ["interpolate", ["linear"], ["zoom"], 13, 6, 14.5, 9, 16, 13, 18, 18],
    },
  }, "curb-casing");
}

function buildGeoJSON() {
  const curbs = getAllCurbs();
  const features = new Array(curbs.length);
  const opts = { rppPermit: state.rppPermit || null };
  state.lastStatusByNumId.clear();

  for (let i = 0; i < curbs.length; i++) {
    const c = curbs[i];
    const evalRes = evaluateCurbSegment(c, state.sfTime, opts);
    state.lastStatusByNumId.set(c.numId, evalRes.status);
    features[i] = {
      type: "Feature",
      id: c.numId,
      geometry: {
        type: "LineString",
        coordinates: c.offsetCoords,
      },
      properties: {
        id: c.id,
        status: evalRes.status,
        corridor: c.corridor,
        side: c.side,
        blockside: c.blockside,
      },
    };
  }
  state.uploadedCurbCount = curbs.length;
  return { type: "FeatureCollection", features };
}

/**
 * Fast GPU-side re-coloring via setFeatureState when only time/permit changed (no geometry re-upload).
 */
function applyStatusPairs(numIds, statuses) {
  for (let i = 0; i < numIds.length; i++) {
    const id = numIds[i];
    const status = statuses[i];
    if (state.lastStatusByNumId.get(id) !== status) {
      state.lastStatusByNumId.set(id, status);
      map.setFeatureState({ source: "curbs", id }, { status });
    }
  }
}

function updateCurbStatusesFast() {
  const src = map.getSource("curbs");
  if (!src) return;
  const curbs = getAllCurbs();
  if (curbs.length !== state.uploadedCurbCount) {
    src.setData(buildGeoJSON());
  } else if (cityWorker && isFullCityLoaded() && curbs.length > 4000) {
    const reqId = ++statusReqId;
    const sfTime = state.sfTime;
    const rppPermit = state.rppPermit || null;
    statusWaiters.set(reqId, (msg) => {
      if (!msg.ok && msg.error) return;
      if (reqId !== statusReqId) return;
      applyStatusPairs(msg.numIds, msg.statuses);
    });
    cityWorker.postMessage({ type: "status", reqId, sfTime, rppPermit });
  } else {
    const opts = { rppPermit: state.rppPermit || null };
    for (let i = 0; i < curbs.length; i++) {
      const c = curbs[i];
      const evalRes = evaluateCurbSegment(c, state.sfTime, opts);
      if (state.lastStatusByNumId.get(c.numId) !== evalRes.status) {
        state.lastStatusByNumId.set(c.numId, evalRes.status);
        map.setFeatureState({ source: "curbs", id: c.numId }, { status: evalRes.status });
      }
    }
  }

  if (map.getLayer("curb-selected")) {
    map.setFilter("curb-selected", ["==", ["get", "id"], state.selectedCurbId || ""]);
  }
  if (state.selectedCurbId) {
    renderDetailSheet(state.selectedCurbId);
  }
}

function uploadCurbsGeoJSON() {
  const src = map.getSource("curbs");
  if (!src) return;
  src.setData(buildGeoJSON());
  if (map.getLayer("curb-selected")) {
    map.setFilter("curb-selected", ["==", ["get", "id"], state.selectedCurbId || ""]);
  }
  if (state.selectedCurbId) {
    renderDetailSheet(state.selectedCurbId);
  }
}

let statusRafId = null;
function scheduleStatusUpdate() {
  if (statusRafId !== null) return;
  statusRafId = requestAnimationFrame(() => {
    statusRafId = null;
    updateCurbStatusesFast();
  });
}

let fetchTimer = null;
async function drainViewportTiles() {
  if (isFullCityLoaded() || map.getZoom() < MIN_VIEWPORT_ZOOM) return;
  state.isLoading = true;
  els.loadingPill.classList.remove("hidden");
  try {
    let safety = 0;
    while (safety++ < 5 && map.getZoom() >= MIN_VIEWPORT_ZOOM && !isFullCityLoaded()) {
      const { fetchedCount, hasMore } = await loadBoundsData(map.getBounds());
      if (fetchedCount > 0 || getAllCurbs().length !== state.uploadedCurbCount) {
        uploadCurbsGeoJSON();
      }
      if (!hasMore) break;
    }
  } catch (err) {
    console.error("DataSF load error:", err);
  } finally {
    state.isLoading = false;
    els.loadingPill.classList.add("hidden");
  }
}

function updateZoomHint() {
  const z = map.getZoom();
  const minZ = isFullCityLoaded() ? MIN_CITYWIDE_ZOOM : MIN_VIEWPORT_ZOOM;
  els.zoomHint.classList.toggle("hidden", z >= minZ);
}

function scheduleViewportLoad() {
  updateZoomHint();
  if (isFullCityLoaded() || map.getZoom() < MIN_VIEWPORT_ZOOM) return;
  clearTimeout(fetchTimer);
  fetchTimer = setTimeout(drainViewportTiles, 160);
}

function setCityChip(text, cls) {
  if (!els.loadAllBtn) return;
  els.loadAllBtn.textContent = text;
  els.loadAllBtn.classList.toggle("loading", cls === "loading");
  els.loadAllBtn.classList.toggle("done", cls === "done");
}

let citywideApplied = false;
async function preloadCitywide() {
  setCityChip("Loading all SF…", "loading");
  els.loadingPill.textContent = "Preloading all SF curb lines…";
  els.loadingPill.classList.remove("hidden");
  const t0 = performance.now();
  try {
    const { curbs, counts } = await citywidePromise;
    replaceCurbs(curbs, { citywide: true });
    citywideApplied = true;
    uploadCurbsGeoJSON();
    updateZoomHint();
    const ms = Math.round(performance.now() - t0);
    setCityChip(`All SF · ${curbs.length.toLocaleString()} curbs`, "done");
    els.loadAllBtn.title = `Preloaded ${counts?.sweepRows?.toLocaleString?.() || ""} sweeping rows`;
    window.__sfCitywide = { curbs: curbs.length, ms, source: "bundle" };
  } catch (err) {
    console.warn("Citywide bundle unavailable, loading live DataSF:", err);
    try {
      await loadEntireCity({
        onProgress: ({ phase, sweepRows, done }) => {
          if (!done && phase === "sweeping") setCityChip(`SF: ${sweepRows.toLocaleString()} / 38k…`, "loading");
        },
        onBatchCommitted: () => uploadCurbsGeoJSON(),
      });
      citywideApplied = true;
      uploadCurbsGeoJSON();
      updateZoomHint();
      setCityChip("All SF Loaded ✓", "done");
      window.__sfCitywide = { curbs: getAllCurbs().length, ms: Math.round(performance.now() - t0), source: "live" };
    } catch (liveErr) {
      console.error("Full-city load error:", liveErr);
      setCityChip("Retry SF", "loading");
      scheduleViewportLoad();
    }
  } finally {
    els.loadingPill.classList.add("hidden");
  }
}

els.loadAllBtn?.addEventListener("click", () => {
  if (!isFullCityLoaded()) preloadCitywide();
});

map.on("load", () => {
  setupCurbLayers();
  preloadCitywide();
});

map.on("style.load", () => {
  setupCurbLayers();
  uploadCurbsGeoJSON();
});

map.on("moveend", scheduleViewportLoad);

map.on("mouseenter", "curb-lines", () => {
  map.getCanvas().style.cursor = "pointer";
});
map.on("mouseleave", "curb-lines", () => {
  map.getCanvas().style.cursor = "";
});

map.on("click", (e) => {
  if (!map.getLayer("curb-lines")) return;
  const pad = 8;
  const bbox = [
    [e.point.x - pad, e.point.y - pad],
    [e.point.x + pad, e.point.y + pad],
  ];
  const hits = map.queryRenderedFeatures(bbox, { layers: ["curb-lines"] });
  if (hits.length > 0) {
    const id = hits[0].properties.id;
    state.selectedCurbId = id;
    if (map.getLayer("curb-selected")) {
      map.setFilter("curb-selected", ["==", ["get", "id"], id]);
    }
    renderDetailSheet(id);
    els.sheet.classList.remove("hidden");
  } else {
    closeDetailSheet();
  }
});

function closeDetailSheet() {
  state.selectedCurbId = null;
  els.sheet.classList.add("hidden");
  if (map.getLayer("curb-selected")) {
    map.setFilter("curb-selected", ["==", ["get", "id"], ""]);
  }
}
els.sheetClose.addEventListener("click", closeDetailSheet);

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatWeeksLabel(weeks) {
  const nums = [];
  for (let i = 0; i < 5; i++) {
    if (weeks[i]) nums.push(["1st", "2nd", "3rd", "4th", "5th"][i]);
  }
  if (nums.length === 5) return "Every week";
  if (nums.length === 0) return "None";
  return nums.join(", ");
}

function renderDetailSheet(curbId) {
  const curb = getCurbById(curbId);
  if (!curb) return;
  const evalRes = evaluateCurbSegment(curb, state.sfTime, {
    rppPermit: state.rppPermit || null,
  });

  const statusClass =
    evalRes.status === "allowed"
      ? "status-allowed"
      : evalRes.status === "caution"
      ? "status-caution"
      : "status-no-parking";

  const sweepsHtml = curb.sweeps.length
    ? curb.sweeps
        .map(
          (sw) => `
        <div class="rule-row">
          <div class="rule-main">
            <strong>${escapeHtml(sw.isHolidayRow ? "Holidays" : sw.fullname || DAY_NAMES[sw.dow])}</strong>
            <span class="rule-meta">${escapeHtml(sw.isHolidayRow ? "City holiday override" : formatWeeksLabel(sw.weeks))}${sw.enforcedOnHolidays && !sw.isHolidayRow ? " · Enforced on holidays" : ""}</span>
          </div>
          <div class="rule-time">${formatTime12h(sw.startMin)} – ${formatTime12h(sw.endMin)}</div>
        </div>`
        )
        .join("")
    : '<p class="muted">No scheduled street sweeping on file for this curb.</p>';

  const regsHtml = curb.regulations.length
    ? curb.regulations
        .map((reg) => {
          const hrs =
            reg.startMin === 0 && reg.endMin === 1440
              ? "24 hours"
              : `${formatTime12h(reg.startMin)} – ${formatTime12h(reg.endMin)}`;
          const metaParts = [reg.daysRaw];
          if (reg.hrLimit) metaParts.push(`${reg.hrLimit}-hr limit`);
          if (reg.rppArea) metaParts.push(`RPP Zone ${reg.rppArea}`);
          return `
        <div class="rule-row">
          <div class="rule-main">
            <strong>${escapeHtml(reg.regulation)}</strong>
            <span class="rule-meta">${escapeHtml(metaParts.join(" · "))}</span>
            ${reg.exceptions ? `<span class="rule-sub">${escapeHtml(reg.exceptions)}</span>` : ""}
          </div>
          <div class="rule-time">${escapeHtml(hrs)}</div>
        </div>`;
        })
        .join("")
    : '<p class="muted">No additional RPP or time-limit regulations mapped on this block.</p>';

  els.sheetContent.innerHTML = `
    <div class="sheet-header-row">
      <div>
        <div class="status-pill ${statusClass}">${escapeHtml(evalRes.badge)}</div>
        <h2 class="street-title">${escapeHtml(curb.corridor)}</h2>
        <div class="street-subtitle">
          ${curb.limits ? escapeHtml(curb.limits) + " · " : ""}${escapeHtml(curb.blockside)} Side (${curb.side})
        </div>
      </div>
    </div>
    <div class="summary-banner ${statusClass}">
      ${escapeHtml(evalRes.summary)}
    </div>
    <div class="section-block">
      <h3>Street Sweeping Schedule</h3>
      ${sweepsHtml}
    </div>
    <div class="section-block">
      <h3>Parking Regulations &amp; Permits</h3>
      ${regsHtml}
    </div>
    <p class="disclaimer">Live DataSF (SFMTA) schedule. Always check posted curb signs before leaving your car.</p>
  `;
}

function syncTimeUI() {
  const t = state.sfTime;
  const dateStr = toDateKey(t.y, t.mo, t.d);
  if (els.dateInput.value !== dateStr) {
    els.dateInput.value = dateStr;
  }
  const snapped = Math.floor(t.min / 15) * 15;
  els.timeSlider.value = String(snapped);

  const dayStr = `${DAY_NAMES[t.dow]}, ${t.mo}/${t.d}`;
  els.timeDisplay.textContent = `${dayStr} · ${formatTime12h(t.min)} PT`;
  els.nowBtn.classList.toggle("active", state.isLiveNow);

  const sampleEval = evaluateCurbSegment({ sweeps: [], regulations: [] }, t);
  if (sampleEval.holidayKind) {
    els.holidayBadge.textContent =
      sampleEval.holidayKind === "major" ? "SF Major Holiday" : "SF Holiday";
    els.holidayBadge.classList.remove("hidden");
  } else {
    els.holidayBadge.classList.add("hidden");
  }
}

els.nowBtn.addEventListener("click", () => {
  state.isLiveNow = true;
  state.sfTime = getSFParts(new Date());
  syncTimeUI();
  scheduleStatusUpdate();
});

els.dateInput.addEventListener("change", () => {
  if (!els.dateInput.value) return;
  state.isLiveNow = false;
  state.sfTime = makeSFParts(els.dateInput.value, state.sfTime.min);
  syncTimeUI();
  scheduleStatusUpdate();
});

els.timeSlider.addEventListener("input", () => {
  state.isLiveNow = false;
  const mins = Number(els.timeSlider.value);
  state.sfTime = makeSFParts(
    els.dateInput.value || toDateKey(state.sfTime.y, state.sfTime.mo, state.sfTime.d),
    mins
  );
  syncTimeUI();
  scheduleStatusUpdate();
});

els.rppSelect.addEventListener("change", () => {
  state.rppPermit = els.rppSelect.value;
  scheduleStatusUpdate();
});

setInterval(() => {
  if (!state.isLiveNow) return;
  const fresh = getSFParts(new Date());
  if (fresh.min !== state.sfTime.min || fresh.d !== state.sfTime.d) {
    state.sfTime = fresh;
    syncTimeUI();
    scheduleStatusUpdate();
  }
}, 30000);

els.zoomInBtn.addEventListener("click", () => map.zoomIn({ duration: 220 }));
els.zoomOutBtn.addEventListener("click", () => map.zoomOut({ duration: 220 }));

els.styleBtn.addEventListener("click", async () => {
  state.currentStyleKey = state.currentStyleKey === "dark" ? "voyager" : "dark";
  applyUiTheme();
  const urls = state.currentStyleKey === "dark" ? DARK_STYLE_FALLBACKS : LIGHT_STYLE_FALLBACKS;
  const styleJson = await fetchStyleJson(urls);
  map.setStyle(styleJson);
});

els.locateBtn.addEventListener("click", () => {
  if (!navigator.geolocation) {
    alert("Geolocation is not supported by your browser.");
    return;
  }
  els.locateBtn.classList.add("locating");
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      els.locateBtn.classList.remove("locating");
      const { longitude, latitude } = pos.coords;
      if (!state.userMarker) {
        const dot = document.createElement("div");
        dot.className = "user-location-dot";
        state.userMarker = new maplibregl.Marker({ element: dot })
          .setLngLat([longitude, latitude])
          .addTo(map);
      } else {
        state.userMarker.setLngLat([longitude, latitude]);
      }
      map.flyTo({ center: [longitude, latitude], zoom: 16.5, duration: 900 });
    },
    (err) => {
      els.locateBtn.classList.remove("locating");
      alert("Could not get your location: " + err.message);
    },
    { enableHighAccuracy: true, timeout: 10000 }
  );
});

let searchDebounce = null;
let searchController = null;
let searchSeq = 0;

els.searchInput.addEventListener("input", () => {
  const val = els.searchInput.value.trim();
  els.searchClear.classList.toggle("hidden", !val);
  clearTimeout(searchDebounce);
  if (searchController) {
    searchController.abort();
    searchController = null;
  }
  if (val.length < 2) {
    els.searchResults.classList.add("hidden");
    return;
  }
  const mySeq = ++searchSeq;
  searchDebounce = setTimeout(async () => {
    searchController = new AbortController();
    try {
      const results = await searchSFPlaces(val, searchController.signal);
      if (mySeq !== searchSeq) return;
      if (!results.length) {
        els.searchResults.innerHTML = '<div class="search-empty">No SF places found</div>';
      } else {
        els.searchResults.innerHTML = results
          .map(
            (r, i) => `
          <button type="button" class="search-item" data-idx="${i}">
            <strong>${escapeHtml(r.name)}</strong>
            <span>${escapeHtml(r.full)}</span>
          </button>`
          )
          .join("");
        els.searchResults.querySelectorAll(".search-item").forEach((btn) => {
          btn.addEventListener("click", () => {
            const item = results[Number(btn.dataset.idx)];
            els.searchInput.value = item.name;
            els.searchResults.classList.add("hidden");
            if (state.searchMarker) state.searchMarker.remove();
            state.searchMarker = new maplibregl.Marker({ color: "#ea4335" })
              .setLngLat([item.lon, item.lat])
              .addTo(map);
            map.flyTo({ center: [item.lon, item.lat], zoom: 16.5, duration: 900 });
          });
        });
      }
      els.searchResults.classList.remove("hidden");
    } catch (err) {
      if (err?.name !== "AbortError") {
        els.searchResults.classList.add("hidden");
      }
    }
  }, 300);
});

els.searchClear.addEventListener("click", () => {
  els.searchInput.value = "";
  els.searchClear.classList.add("hidden");
  els.searchResults.classList.add("hidden");
  if (searchController) {
    searchController.abort();
    searchController = null;
  }
  if (state.searchMarker) {
    state.searchMarker.remove();
    state.searchMarker = null;
  }
});

document.addEventListener("click", (e) => {
  if (!e.target.closest(".search-box")) {
    els.searchResults.classList.add("hidden");
  }
});

syncTimeUI();
