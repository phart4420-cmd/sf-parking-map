// Waze-inspired dark basemap restyle for OpenFreeMap Dark and CARTO Dark Matter.
// Matches layers by id / source-layer so a missing layer never throws.

const WAZE = {
  land: "#1b222c",
  water: "#132e4a",
  park: "#1b3831",
  building: "#222a36",
  buildingOutline: "#283140",
  roadMinor: "#343f4f",
  roadMajor: "#435268",
  roadMotorway: "#4d5d78",
  roadCasing: "#252d3a",
  path: "#2a3340",
  label: "#e6edf5",
  labelHalo: "#141a22",
  place: "#b7c3d4",
};

function safeSet(map, layerId, prop, value) {
  try {
    map.setPaintProperty(layerId, prop, value);
  } catch {}
}

function safeLayout(map, layerId, prop, value) {
  try {
    map.setLayoutProperty(layerId, prop, value);
  } catch {}
}

export function applyWazeDarkStyle(map) {
  const layers = map.getStyle()?.layers || [];
  for (const layer of layers) {
    const id = layer.id || "";
    const sl = layer["source-layer"] || "";
    const type = layer.type;

    if (type === "background") {
      safeSet(map, id, "background-color", WAZE.land);
      continue;
    }

    if (type === "fill") {
      if (sl === "water" || /water/i.test(id)) {
        safeSet(map, id, "fill-color", WAZE.water);
      } else if (sl === "building" || /building/i.test(id)) {
        safeSet(map, id, "fill-color", WAZE.building);
        safeSet(map, id, "fill-outline-color", WAZE.buildingOutline);
        safeSet(map, id, "fill-opacity", 0.55);
      } else if (/park|wood|grass|forest|landcover|pitch|cemetery/i.test(id) || sl === "park" || sl === "landcover") {
        safeSet(map, id, "fill-color", WAZE.park);
        safeSet(map, id, "fill-opacity", 0.85);
      } else if (/landuse|residential/i.test(id)) {
        safeSet(map, id, "fill-color", WAZE.land);
      }
      continue;
    }

    if (type === "line") {
      if (sl === "waterway" || /waterway/i.test(id)) {
        safeSet(map, id, "line-color", WAZE.water);
        continue;
      }
      if (sl === "transportation" || /highway|road|bridge|tunnel/i.test(id)) {
        safeLayout(map, id, "line-cap", "round");
        safeLayout(map, id, "line-join", "round");
        if (/casing/i.test(id)) {
          safeSet(map, id, "line-color", WAZE.roadCasing);
        } else if (/motorway|trunk/i.test(id)) {
          safeSet(map, id, "line-color", WAZE.roadMotorway);
        } else if (/major|primary|secondary|arterial/i.test(id)) {
          safeSet(map, id, "line-color", WAZE.roadMajor);
        } else if (/path|pedestrian|footway/i.test(id)) {
          safeSet(map, id, "line-color", WAZE.path);
        } else if (/rail/i.test(id)) {
          safeSet(map, id, "line-color", "#2c3544");
        } else {
          safeSet(map, id, "line-color", WAZE.roadMinor);
        }
        safeSet(map, id, "line-opacity", 1);
      }
      continue;
    }

    if (type === "symbol") {
      if (/highway_name|road.*name|transportation_name/i.test(id) || sl === "transportation_name") {
        safeSet(map, id, "text-color", WAZE.label);
        safeSet(map, id, "text-halo-color", WAZE.labelHalo);
        safeSet(map, id, "text-halo-width", 1.6);
      } else if (/place|suburb/i.test(id) || sl === "place") {
        safeSet(map, id, "text-color", WAZE.place);
        safeSet(map, id, "text-halo-color", WAZE.labelHalo);
        safeSet(map, id, "text-halo-width", 1.4);
      } else if (/water_name/i.test(id)) {
        safeSet(map, id, "text-color", "#8fb4d6");
        safeSet(map, id, "text-halo-color", WAZE.water);
      }
    }
  }
}
