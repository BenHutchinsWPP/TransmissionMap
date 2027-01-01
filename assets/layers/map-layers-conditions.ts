// ─── Hazard layers ────────────────────────────────────────────────────────────
// Role: MapLibre builders for the conditions group — baked-color raster PMTiles
//       (wildfire hazard potential, seismic PGA), live GeoJSON (smoke, wildfire,
//       incidents), and the live ODIN county-outage choropleth (feature-state
//       data-join onto the shared county_boundaries PMTiles — the FIPS→[out,n]
//       join itself lives in ../live/odin-outages.ts; this file only builds the source/layers),
//       and the FEMA National Risk Index county choropleth (same shared-source
//       feature-state pattern; the join lives in ../fema-nri.ts).
// Each plan* returns a LayerPlan (layer-plan.ts), which add-all-layers.ts
// applies — that step registers every inline style-layer filter as its base.
// Deps: layer-init.ts (countyBoundariesSource, planRaster), layer-source.ts
//       (layerSource), layer-plan.ts (LayerPlan type), state, nexrad-radar.ts
//       (GEOMET_RADAR, geometTiles), constants (EMPTY_FC, RADAR_TILE_URL,
//       WEATHER_WASH_OPACITY, COUNTY_SRC*),
//       src/colors/buckets.ts (NRI_RATINGS; bucketColorExpr over NWS_GROUP_BUCKETS),
//       src/registry/index.ts (layerById), near-stretch.ts (planNearCasings, planNearLinks).
//
// planWildfireBoard() is the Wildfire table layer ("wildfire-board"), one flame
// per fire by its status, or the dashed ring when the row is `quiet`; [] when the registry does not hold the layer
// (production builds). Its wildfire-board-near-casing/link/label layers are
// planned with the live feed's near layers, on the "wildfire-live" source; its
// wildfire-board-stretches layer is wildfire-stretches.ts's.
//
// planWildfireAhead() is the Near-term layer ("wildfire-ahead"): a fill and the
// warning (solid) and watch (dashed) outlines of each alert; [] when the registry
// does not hold the layer. Its labels are wildfire-ahead-labels.ts's.
//
// planFireHistoryLines() is the Past layer ("fire-history-lines"): the
// stretches of lines inside recorded past fire perimeters, one see-through brown
// line wider than the transmission line under it; [] when the registry does not
// hold the layer. planFireHistoryFires() is the outlines of those fires
// ("fire-history-fires"): one see-through brown fill, darker where outlines
// overlap, with a solid edge, and a dashed edge in its place on the
// preliminary (NIFC) fires; [] likewise.
//
// All live data shares one source ("wildfire-live") and one GeoJSON file.
// _type field distinguishes: "smoke" | "perimeter" | "hotspot" | "incident"
// Three registry entries control separate layer groups via mapLayerIds:
//   wildfire-smoke     → wildfire-smoke-fill, wildfire-smoke-line
//   wildfire-live      → wildfire-perimeters-fill/line, wildfire-hotspots-heat/circle,
//                        wildfire-live-near-casing/link/label
//   wildfire-incidents → wildfire-incidents-circle, wildfire-incidents-near-casing/link/label
// The near-* layers (near-stretch.ts) draw _type "near_line" for the fire whose popup is open.
//
// planNwsAlerts() is a separate live GeoJSON source ("nws-alerts") — NOAA/NWS
// active alert polygons, colored by the server-computed `_group` prop.
// Registry entry: nws-alerts → nws-alerts-fill, nws-alerts-line.
//
// planWeatherLive() is a live baked-color raster IMAGE source ("weather-live") —
// GFS 0.25° weather fields (temperature, wind, etc.) from scripts/fetch_weather_live.py.
// The refresh loop, age chip and hover-LUT reload live in ../live/weather-live.ts.
// It also adds "weather-admin-lines" (Natural Earth country/state borders,
// scripts/extract_admin_lines.py) — white highlight lines above the wash,
// toggled with the same registry row.
//
// planNexradRadar() is a live external raster tile source ("nexrad-radar") —
// IEM NEXRAD composite reflectivity; no data pipeline. Frame consistency comes
// from polling IEM's tms.json for the current timestamped layer name — the
// poll lives in ../live/nexrad-radar.ts, with the GeoMet source table. Canada
// coverage comes from two ECCC GeoMet WMS raster sources (geomet-radar-rain/
// -snow) added underneath and toggled by the same registry row.

import type { LayerSpecification, ExpressionSpecification, FilterSpecification, ImageSourceSpecification } from "maplibre-gl";
import { state } from '../state.js';
import {
  EMPTY_FC, RADAR_TILE_URL, WEATHER_WASH_OPACITY, COUNTY_SRC, COUNTY_SRC_LAYER,
} from '../constants.js';
import { countyBoundariesSource, planRaster } from './layer-init.js';
import { layerSource } from './layer-source.js';
import { planNearCasings, planNearLinks } from './near-stretch.js';
import type { LayerPlan } from './layer-plan.js';
import { GEOMET_RADAR, geometTiles } from '../live/nexrad-radar.js';
import { NRI_RATINGS, NWS_GROUP_BUCKETS, bucketColorExpr } from '../../src/colors/buckets.js';
import { layerById } from '../../src/registry/index.js';

function smokeFillOpacity(factor: number): ExpressionSpecification {
  return [
    "match", ["get", "density"],
    "Light",  0.18 * factor,
    "Medium", 0.28 * factor,
    "Heavy",  0.38 * factor,
    0.2 * factor,
  ];
}

export function applySmokeOpacity() {
  if (!state.map) return;
  if (state.map.getLayer("wildfire-smoke-fill")) {
    state.map.setPaintProperty("wildfire-smoke-fill", "fill-opacity", smokeFillOpacity(state.smokeOpacity));
  }
  if (state.map.getLayer("wildfire-smoke-line")) {
    state.map.setPaintProperty("wildfire-smoke-line", "line-opacity", 0.5 * state.smokeOpacity);
  }
}

// Split into two builders so add-all-layers.ts can slot the polygon half
// (smoke + perimeters) below infra vectors and the point half (hotspots +
// incidents) above them — all area fills under all lines/points.
// Every wildfire-live style layer selects one `_type` from the shared source.
const wildfireType = (t: string) => ["==", ["get", "_type"], t] as FilterSpecification;

export function planWildfireLiveAreas(): LayerPlan {

  return [layerSource("wildfire-live"),

  // ── Smoke layers (bottom — below fire perimeters) ──────────────────────────
  { layer: {
    id: "wildfire-smoke-fill",
    type: "fill",
    source: "wildfire-live",
    filter: wildfireType("smoke"),
    paint: {
      "fill-color": [
        "match", ["get", "density"],
        "Light",  "#ffd700",
        "Medium", "#ff8c00",
        "Heavy",  "#8b4513",
        "#aaaaaa",
      ],
      "fill-opacity": smokeFillOpacity(state.smokeOpacity),
    },
  } as LayerSpecification },

  { layer: {
    id: "wildfire-smoke-line",
    type: "line",
    source: "wildfire-live",
    filter: wildfireType("smoke"),
    paint: {
      "line-color": [
        "match", ["get", "density"],
        "Light",  "#c8a000",
        "Medium", "#c86000",
        "Heavy",  "#5a2a00",
        "#888888",
      ],
      "line-width": 1,
      "line-opacity": 0.5 * state.smokeOpacity,
    },
  } as LayerSpecification },

  // ── Fire perimeter fill — thin so basemap terrain reads through ────────────
  { layer: {
    id: "wildfire-perimeters-fill",
    type: "fill",
    source: "wildfire-live",
    filter: wildfireType("perimeter"),
    paint: {
      "fill-color": "#ff6600",
      "fill-opacity": 0.12,
    },
  } as LayerSpecification },

  // ── Perimeter outline — colored by % contained (red→orange→green) ──────────
  { layer: {
    id: "wildfire-perimeters-line",
    type: "line",
    source: "wildfire-live",
    filter: wildfireType("perimeter"),
    paint: {
      "line-color": [
        "interpolate", ["linear"],
        ["to-number", ["get", "pct_contained"], 0],
        0,   "#cc2200",
        50,  "#ff8800",
        100, "#22aa44",
      ],
      "line-width": 2,
      "line-opacity": 0.9,
    },
  } as LayerSpecification },

  ...planNearCasings()];
}

export function planWildfireLivePoints(): LayerPlan {

  // ── Hotspot heatmap — FRP-weighted, shown at low zoom ─────────────────────
  // The heatmap is a soft area wash at national zoom — slot it below the
  // point block (beforeId = bottom-most point layer) so generator/substation
  // dots stay visible over it; the discrete circles below go on top as usual.
  return [{ layer: {
    id: "wildfire-hotspots-heat",
    type: "heatmap",
    source: "wildfire-live",
    filter: wildfireType("hotspot"),
    maxzoom: 9,
    paint: {
      // Weight floor + low-density color stops are deliberately hot: a lone
      // low-FRP hotspot must still glow at national zoom (z3–5), where a
      // single detection covers only a few pixels.
      "heatmap-weight": [
        "interpolate", ["linear"], ["to-number", ["get", "frp"], 0],
        0, 0.12,
        10, 0.2,
        50, 0.4,
        200, 0.65,
        500, 0.85,
        2000, 1,
      ],
      "heatmap-intensity": [
        "interpolate", ["linear"], ["zoom"],
        0, 3.2,
        9, 1,
      ],
      "heatmap-radius": ["interpolate", ["linear"], ["zoom"], 4, 11, 9, 22],
      "heatmap-color": [
        "interpolate", ["linear"], ["heatmap-density"],
        0,   "rgba(255,200,0,0)",
        0.02, "rgba(255,200,0,0.4)",
        0.15, "rgba(255,170,0,0.8)",
        0.45, "rgba(255,100,0,0.92)",
        1.0, "rgba(180,0,0,1)",
      ],
      "heatmap-opacity": 0.85,
    },
  } as LayerSpecification, beforeId: "osm-substations-points-hv" },

  // ── Hotspot circles — individual dots at high zoom, colored by confidence ──
  { layer: {
    id: "wildfire-hotspots-circle",
    type: "circle",
    source: "wildfire-live",
    filter: wildfireType("hotspot"),
    minzoom: 8,
    paint: {
      "circle-color": [
        "interpolate", ["linear"],
        ["coalesce", ["to-number", ["get", "age_hours"], null], 24],
        0, "#ff2200",
        24, "#ffcc00",
      ],
      "circle-radius": [
        "interpolate", ["linear"], ["to-number", ["get", "frp"], 0],
        0, 4, 100, 7, 1000, 12,
      ],
      "circle-stroke-color": "#fff",
      "circle-stroke-width": 0.5,
      "circle-opacity": 0.9,
    },
  } as LayerSpecification },

  // Below the incidents, so a fire's icon and name win over the distance label.
  ...planNearLinks(),

  // ── Named incident points — human-reported; always visible, above hotspots ─
  { layer: {
    id: "wildfire-incidents-circle",
    type: "symbol",
    source: "wildfire-live",
    filter: wildfireType("incident"),
    layout: {
      "icon-image": [
        "step", ["to-number", ["get", "pct_contained"], 0],
        "fire-incident-low",
        90,  "fire-incident-high",
        100, "fire-incident-full",
      ],
      "icon-size": [
        "step", ["to-number", ["get", "acres"], 0],
        0.7,
        100,   0.85,
        1000,  1.1,
        10000, 1.3,
      ],
      "icon-allow-overlap": true,
      "text-field": ["step", ["zoom"], "", 6, ["coalesce", ["get", "name"], ""]],
      "text-font": ["Noto Sans Regular"],
      "text-variable-anchor": ["top", "bottom"],
      "text-radial-offset": 0.9,
      "text-size": ["interpolate", ["linear"], ["zoom"], 6, 10, 12, 13, 16, 15],
      "text-max-width": 8,
      "text-optional": true,
    },
    paint: {
      "icon-opacity": 0.9,
      "text-color": "#1a1a2e",
      "text-halo-color": "#ffffff",
      "text-halo-width": 1.5,
      "text-halo-blur": 0.5,
    },
  } as LayerSpecification }];
}

// ─── Wildfire table layer (development builds) ─────────────────────────────
export function planWildfireBoard(): LayerPlan {
  if (!layerById("wildfire-board")) return [];
  return [layerSource("wildfire-board"), { layer: {
    id: "wildfire-board-symbols",
    type: "symbol",
    source: "wildfire-board",
    layout: {
      "icon-image": [
        "case", ["==", ["get", "quiet"], true], "wildfire-nodata",
        ["match", ["get", "status"],
          ["Line now inside", "Nearer", "New on the list", "Farther"], "wildfire-changed",
          "No change", "wildfire-same",
          "No newer data", "wildfire-nodata",
          "No longer listed", "wildfire-gone",
          "wildfire-plain",
        ],
      ],
      "icon-allow-overlap": true,
      // The distance is in miles and written as the table's cell is, whatever the display unit.
      "text-field": ["step", ["zoom"], "", 6,
        ["concat", ["get", "fire"], "\n", ["to-string", ["get", "nearest_mi"]], " mi"]],
      "text-font": ["Noto Sans Regular"],
      "text-variable-anchor": ["top", "bottom"],
      "text-radial-offset": 0.9,
      "text-size": ["interpolate", ["linear"], ["zoom"], 6, 10, 12, 13, 16, 15],
      "text-max-width": 8,
      "text-optional": true,
    },
    paint: {
      "text-color": "#1a1a2e",
      "text-halo-color": "#ffffff",
      "text-halo-width": 1.5,
      "text-halo-blur": 0.5,
    },
  } as LayerSpecification }];
}

// ─── Wildfire: Near-term (development builds) ──────────────────────────────
export function planWildfireAhead(): LayerPlan {
  if (!layerById("wildfire-ahead")) return [];
  const outline = (id: string, product: string, color: string, dash?: number[]) => ({ layer: {
    id,
    type: "line",
    source: "wildfire-ahead",
    filter: ["==", ["get", "product"], product],
    paint: { "line-color": color, "line-width": 2, ...(dash && { "line-dasharray": dash }) },
  } as LayerSpecification });
  return [layerSource("wildfire-ahead"), { layer: {
    id: "wildfire-ahead-fill",
    type: "fill",
    source: "wildfire-ahead",
    paint: {
      "fill-color": ["match", ["get", "product"], "Fire Weather Watch", "#fde68a", "#f0abfc"],
      "fill-opacity": 0.3,
    },
  } as LayerSpecification },
  outline("wildfire-ahead-warning", "Red Flag Warning", "#86198f"),
  outline("wildfire-ahead-watch", "Fire Weather Watch", "#92400e", [3, 2])];
}

// ─── Wildfire: Past (development builds) ──────────────────────────────
export function planFireHistoryLines(): LayerPlan {
  if (!layerById("fire-history-lines")) return [];
  return [layerSource("fire-history-lines"), { layer: {
    id: "fire-history-lines-stretch",
    type: "line",
    source: "fire-history-lines",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": "#7c2d12",
      "line-width": ["interpolate", ["linear"], ["zoom"], 4, 4, 10, 8, 16, 14],
      "line-opacity": 0.5,
    },
  } as LayerSpecification }];
}

export function planFireHistoryFires(): LayerPlan {
  if (!layerById("fire-history-fires")) return [];
  return [layerSource("fire-history-fires"), { layer: {
    id: "fire-history-fires-fill",
    type: "fill",
    source: "fire-history-fires",
    paint: {
      "fill-color": "#7c2d12",
      "fill-opacity": 0.18,
      // A fill's edge cannot be dashed: the preliminary fires get theirs from the line layer above.
      "fill-outline-color": ["match", ["get", "source"], "NIFC", "rgba(0,0,0,0)", "#7c2d12"],
    },
  } as LayerSpecification }, { layer: {
    id: "fire-history-fires-preliminary",
    type: "line",
    source: "fire-history-fires",
    filter: ["==", ["get", "source"], "NIFC"],
    paint: { "line-color": "#7c2d12", "line-width": 1, "line-opacity": 0.5, "line-dasharray": [3, 2] },
  } as LayerSpecification }];
}

// ─── NWS active weather alerts (live) ──────────────────────────────────────
// Curated, polygon-bearing alerts only (phase 1). Colored by `_group`
// (server-side grouping of NWS event types — see scripts/fetch_nws_alerts.py).
const NWS_GROUP_COLOR = bucketColorExpr("_group", NWS_GROUP_BUCKETS, "#9ca3af");

export function planNwsAlerts(): LayerPlan {

  return [layerSource("nws-alerts"), { layer: {
    id: "nws-alerts-fill",
    type: "fill",
    source: "nws-alerts",
    paint: {
      "fill-color": NWS_GROUP_COLOR,
      "fill-opacity": 0.25,
    },
  } as LayerSpecification }, { layer: {
    id: "nws-alerts-line",
    type: "line",
    source: "nws-alerts",
    paint: {
      "line-color": NWS_GROUP_COLOR,
      "line-width": ["case", ["==", ["get", "severity"], "Extreme"], 2.5, 1.5],
    },
  } as LayerSpecification }];
}

export const planSeismicHazard = () => planRaster("usgs-seismic-pga");

// ─── NEXRAD live radar (external tiles, no pipeline) ──────────────────────────
// The frame poll that keeps every tile on one scan lives in ../live/nexrad-radar.ts.
export function planNexradRadar(): LayerPlan {
  const eccc = '<a href="https://eccc-msc.github.io/open-data/">Environment and Climate Change Canada</a>';
  // GeoMet (Canada) first so the IEM layer draws on top where coverage overlaps.
  return ([
    ...GEOMET_RADAR.map(([srcId, wmsLayer]) => [srcId, geometTiles(wmsLayer, "0"), eccc] as const),
    // "-0" alias until the first tms.json answer
    ["nexrad-radar", [RADAR_TILE_URL], '<a href="https://mesonet.agron.iastate.edu/">Iowa Environmental Mesonet</a>'] as const,
  ]).flatMap(([id, tiles, attribution]): LayerPlan => [
    { source: id, spec: { type: "raster", tiles: [...tiles], tileSize: 256, attribution } },
    { layer: {
      id,
      type: "raster",
      source: id,
      paint: { "raster-opacity": 0.7, "raster-resampling": "linear" },
    } as LayerSpecification },
  ]);
}

// ─── ODIN live county-outage choropleth ───────────────────────────────────────
// A geometry-less FIPS→[customers_out, incident_count] snapshot is joined onto
// the shared county_boundaries PMTiles by MapLibre feature-state — promoteId
// makes each county feature's id its 5-digit GEOID string (never parseInt a
// FIPS — leading zeros matter). Counties with NO feature-state paint fully
// transparent; the null guard comes first because arithmetic on a null
// feature-state value poisons the whole expression. The join + refresh logic
// lives in ../live/odin-outages.ts.
export function planOdinOutages(): LayerPlan {
  const out = ["feature-state", "odin_out"] as ExpressionSpecification;
  // YlOrRd choropleth — customers-out buckets: <100 / 100–1k / 1k–5k / 5k+.
  return planCountyChoropleth("odin-outages", out, {
    "fill-color": ["step", out,
      "#fed976",          // <100
      100,  "#fd8d3c",    // 100–1k
      1000, "#e31a1c",    // 1k–5k
      5000, "#800026",    // 5k+
    ],
    "fill-opacity": 0.6,
  }, { "line-color": "#800026", "line-width": 0.6, "line-opacity": 0.7 });
}

// A fill + thin outline pair on the shared county_boundaries tiles, painting
// only counties whose feature-state `key` is set. The null guard comes first
// (no feature-state → transparent). The source is SHARED infra owned by
// layer-init.ts; applyLayerPlan adds it once, whichever county layer plans it first.
function planCountyChoropleth(
  id: string, key: ExpressionSpecification,
  fill: Record<string, unknown>, line: Record<string, unknown>,
): LayerPlan {
  const unlit = ["==", key, null];
  return [countyBoundariesSource(), ...([["fill", fill], ["line", line]] as const).map(([type, paint]) => {
    const color = `${type}-color`;
    return { layer: {
      id: `${id}-${type}`,
      type,
      source: COUNTY_SRC,
      "source-layer": COUNTY_SRC_LAYER,
      paint: { ...paint, [color]: ["case", unlit, "rgba(0,0,0,0)", paint[color]] },
    } as LayerSpecification };
  })];
}

// ─── FEMA National Risk Index county choropleth ───────────────────────────────
// ../fema-nri.ts joins the selected hazard's rating code onto the shared
// county_boundaries tiles as feature-state `nri_r` (and the score as `nri_s`),
// so switching hazards re-joins the data and never touches this paint. Counties
// without a code (not applicable, or not yet joined) stay transparent — null
// guard first, as in planOdinOutages(). Fill fades as you zoom in so the
// infrastructure drawn over it stays legible.
export function planFemaNri(): LayerPlan {
  const rating = ["feature-state", "nri_r"] as ExpressionSpecification;
  return planCountyChoropleth("fema-nri", rating, {
    "fill-color": ["match", rating, ...NRI_RATINGS.flatMap(r => [r.code, r.color]), "rgba(0,0,0,0)"],
    "fill-opacity": ["interpolate", ["linear"], ["zoom"], 3, 0.7, 8, 0.55, 11, 0.35],
  }, { "line-color": "#6b2150", "line-width": 0.4, "line-opacity": 0.5 });
}

// ─── Live weather fields (baked-color images, every ~3 h) ──────────────────────
// WEBP mosaics (GFS 0.25° temperature, wind, humidity, etc.) served as
// MapLibre `image` sources, not tiles — a whole-continent field is ~40–60 KB per
// variable, so tiling it would buy nothing. Started holding a 1×1 transparent PNG
// so visitors who never enable the layer never fetch; ../live/weather-live.ts
// calls updateImage() on first enable and on every ~3-hourly refresh, and also
// owns the age chip and the hover-LUT reload.
// weather-admin-lines `level`: 1 = state borders; 0 = country borders and
// 2 = coastline, which both get the prominent style.
const ADMIN_STATE_LINES   = ["==", ["get", "level"], 1] as FilterSpecification;
const ADMIN_COUNTRY_LINES = ["!=", ["get", "level"], 1] as FilterSpecification;

// Corner coordinates of the weather image (must match WEST/EAST/SOUTH/NORTH in
// scripts/fetch_weather_live.py). Only the initial placement — every refresh re-sets
// them from the meta JSON's bbox, so a grid change in the script self-heals.
// MapLibre's image-source `coordinates` is a 4-tuple: NW, NE, SE, SW.
const WEATHER_IMAGE_COORDS: ImageSourceSpecification["coordinates"] = [
  [-180, 85], [180, 85], [180, -85], [-180, -85],
];
// 1×1 transparent PNG. The image source is created with this so a visitor who
// never enables the layer never downloads the real (~130 KB) mosaic; weather-live.ts
// swaps in the real image on first enable.
// Carries a full 5-byte scanline (filter byte + RGBA), which is what the
// 1×1 RGBA header declares — strict image decoders reject a short one.
const TRANSPARENT_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=";

export function planWeatherLive(): LayerPlan {
  // MapLibre's image-source spec has no `attribution` field (unlike raster/geojson),
  // so the GFS credit rides in the credits dialog (index.html,
  // data-source-credit="noaa-gfs") instead of the attribution control.
  // A/B pair: weather-live.ts paints each new step/variable/bake onto the
  // hidden partner and crossfades raster-opacity — a lone updateImage() swaps
  // the texture with a hard pop. The fade is driven per-frame by paintImage()
  // (a complement curve that keeps combined coverage constant — two linear
  // transitions dip toward the basemap mid-fade), so the property's own
  // transition must be instant. "weather-live" starts as the front layer.
  const plan = ([
    ["weather-live", WEATHER_WASH_OPACITY],
    ["weather-live-b", 0],
  ] as const).flatMap(([id, opacity]): LayerPlan => [
    { source: id, spec: {
      type: "image",
      url: TRANSPARENT_PNG,
      coordinates: WEATHER_IMAGE_COORDS,
    } },
    { layer: {
      id,
      type: "raster",
      source: id,
      paint: {
        "raster-opacity": opacity,
        "raster-opacity-transition": { duration: 0 },
        "raster-resampling": "linear",
      },
    } as LayerSpecification },
  ]);

  // White country/state border highlights over the wash —
  // the dark ramp colors swallow the basemap's own borders. Natural Earth
  // lines, lazily loaded via the weather-live alias in layer-data.ts and
  // toggled by the same registry row (mapLayerIds).
  plan.push({ source: "weather-admin-lines", spec: { type: "geojson", data: EMPTY_FC } });
  for (const [id, filter, width, opacity] of [
    ["weather-admin-lines-states", ADMIN_STATE_LINES, 0.8, 0.45],
    ["weather-admin-lines-countries", ADMIN_COUNTRY_LINES, 1.4, 0.7],
  ] as const) {
    plan.push({ layer: {
      id,
      type: "line",
      source: "weather-admin-lines",
      filter,
      paint: { "line-color": "#ffffff", "line-width": width, "line-opacity": opacity },
    } });
  }
  return plan;
}

export const planWildfireHazard = () => planRaster("usfs-wildfire-potential", { resampling: "nearest" });
