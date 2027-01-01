// ─── Load context layers ──────────────────────────────────────────────────────
// Data center moratoriums: one GeoJSON source (`dc-moratoriums`) drawn at two
// z-levels — planDcMoratoriumAreas() with the context fills (state wash, then
// hatched utility service areas, then counties), planDcMoratoriumPoints() with the
// infrastructure markers. Colours from DCM_CLASSES (src/colors/buckets.ts); the
// utility hatch images are generated here from them (addDcmHatchImages, which
// add-all-layers.ts runs before applying the plans); popups in popup-format.ts.
// Each plan* returns a LayerPlan (layer-plan.ts). wireOsmDataCenters() holds the
// data-centre side effects: the plain twin source refills on the 'layer:data'
// bus event for osm-datacenters, and a cluster tap zooms in.
// planGridOps() holds the Grid Operations (EIA-930) bubbles and arrows, whose
// sources grid-ops/grid-ops.ts fills: edges (width linear in MW, clamped at
// 4,000 MW; arrowheads and MW labels from z3), node bubbles, fuel-mix discs,
// coverage rings (`bai-rings`: per-node `bai-ring-<id>` images, between the
// discs and the labels, not clickable) and labels whose detail lines are empty
// when numbers are off; a node drawn apart (`offArea`) has its label at its right,
// in a layer of its own (`bai-off-labels`). planGridOpsZones() holds the WECC region shading
// (`bai-zones` fill, `bai-zone-lines`), added low in the stack.

import type { ExpressionSpecification, LayerSpecification, Map as MapLibreMap, SymbolLayerSpecification } from "maplibre-gl";
import { state } from '../state.js';
import { planRaster } from './layer-init.js';
import { layerSource } from './layer-source.js';
import type { LayerPlan } from './layer-plan.js';
import { on } from '../state-bus.js';
import { HEAT_DENSITY_COLOR } from '../../src/colors/ramps.js';
import { DCM_CLASSES } from '../../src/colors/buckets.js';
import { onMapTap } from '../map-input.js';

export const planPopDensity = () => planRaster("worldpop-pop-density", { opacity: 0.75 });

// Circle area ∝ facility sqft (radius ∝ √sqft, normalized to the ~135k sq ft
// median). Clamped ×[0.6, 3] so the 26.6M sq ft campuses don't swamp the map;
// rows without im3_sqft (~17%, mostly CA/MX) get a fixed slightly-small ×0.8.
// CSV-built GeoJSON carries string properties and nulls as "" — coerce.
const DC_SIZE_FACTOR: ExpressionSpecification = [
  "case", [">", ["to-number", ["get", "im3_sqft"], 0], 0],
  ["min", 3, ["max", 0.6, ["sqrt", ["/", ["to-number", ["get", "im3_sqft"]], 135000]]]],
  0.8,
] as unknown as ExpressionSpecification;

// Shared by osm-dc-circles (clustered source) and osm-dc-points (plain twin).
const DC_POINT_PAINT = {
  "circle-color": "#6366f1",
  "circle-radius": ["interpolate", ["linear"], ["zoom"],
    0, ["*", 3, DC_SIZE_FACTOR], 4, ["*", 5, DC_SIZE_FACTOR],
    8, ["*", 7, DC_SIZE_FACTOR], 12, ["*", 10, DC_SIZE_FACTOR]],
  "circle-stroke-color": "#ffffff",
  "circle-stroke-width": 1,
  "circle-opacity": 0.85,
};

export function planOsmDataCenters(): LayerPlan {
  return [layerSource("osm-datacenters", { spec: {
    cluster: true, clusterRadius: 40, clusterMaxZoom: 12,
    // Per-cluster total facility area (sq ft) — sizes cluster circles + feeds heat weight.
    clusterProperties: { sqft_sum: ["+", ["to-number", ["get", "im3_sqft"], 0]] },
  } }),
  // Unclustered twin source for the Points display mode AND the heatmap
  // (heat needs raw point density; clusters collapse it to one dot per metro). (MapLibre cannot
  // toggle clustering on a live source). Data mirrored from the lazy fetch.
  layerSource("osm-datacenters", { id: "osm-datacenters-plain" }),
  { layer: {
    id: "osm-dc-circles",
    type: "circle",
    source: "osm-datacenters",
    minzoom: 0,
    paint: DC_POINT_PAINT,
    filter: ["!", ["has", "point_count"]],
  } as unknown as LayerSpecification },
  // Cluster bubbles: radius = max(count curve, summed-sqft curve) so a stack of
  // unsized CA/MX sites still grows, and a 2-site hyperscale campus still reads big.
  { layer: {
    id: "osm-dc-clusters", type: "circle", source: "osm-datacenters",
    filter: ["has", "point_count"],
    paint: {
      "circle-color": "#6366f1",
      "circle-radius": ["max",
        ["interpolate", ["linear"], ["get", "point_count"], 2, 10, 10, 15, 50, 22, 200, 30],
        ["interpolate", ["linear"], ["get", "sqft_sum"], 0, 8, 1000000, 14, 10000000, 22, 50000000, 30]],
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 1.5,
      "circle-opacity": 0.85,
    },
  } as unknown as LayerSpecification },
  { layer: {
    id: "osm-dc-cluster-count", type: "symbol", source: "osm-datacenters",
    filter: ["has", "point_count"],
    layout: {
      "text-field": ["get", "point_count_abbreviated"],
      "text-font": ["Noto Sans Regular"],
      "text-size": 11,
      "text-allow-overlap": true,
    },
    paint: { "text-color": "#ffffff" },
  } as unknown as LayerSpecification },
  { layer: {
    id: "osm-dc-points", type: "circle", source: "osm-datacenters-plain",
    minzoom: 0,
    layout: { visibility: "none" },
    paint: DC_POINT_PAINT,
  } as unknown as LayerSpecification },
  // Street-zoom companion for Heatmap mode: sqft-sized points fading in as the
  // heat fades out (z9.5-12), so the mode never goes blank up close.
  { layer: {
    id: "osm-dc-heat-points", type: "circle", source: "osm-datacenters-plain",
    minzoom: 9,
    layout: { visibility: "none" },
    paint: {
      "circle-color": "#6366f1",
      "circle-radius": ["interpolate", ["linear"], ["zoom"],
        8, ["*", 7, DC_SIZE_FACTOR], 12, ["*", 10, DC_SIZE_FACTOR]],
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 1,
      "circle-opacity":        ["interpolate", ["linear"], ["zoom"], 9.5, 0, 12, 0.85],
      "circle-stroke-opacity": ["interpolate", ["linear"], ["zoom"], 9.5, 0, 12, 1],
    },
  } as unknown as LayerSpecification },
  // Heatmap sibling for the Icons/Heatmap/Both toggle (visibility driven by
  // applyGenMode). Weight ∝ facility sqft; unsized rows count as a small site.
  { layer: {
    // Heat mode hands off to points at street zoom: heat fades out z9.5-12
    // while osm-dc-heat-points fades in (see below).
    id: "osm-dc-heat", type: "heatmap", source: "osm-datacenters-plain",
    maxzoom: 12,
    layout: { visibility: "none" },
    paint: {
      "heatmap-weight": ["interpolate", ["linear"],
        ["to-number", ["get", "im3_sqft"], 0],
        0, 0.15, 135000, 0.5, 1000000, 1, 5000000, 2],
      "heatmap-intensity": ["interpolate", ["linear"], ["zoom"], 3, 0.6, 9, 2.5],
      "heatmap-radius":    ["interpolate", ["linear"], ["zoom"], 3, 12, 9, 40, 12, 55],
      "heatmap-color":     HEAT_DENSITY_COLOR,
      "heatmap-opacity":   ["interpolate", ["linear"], ["zoom"], 9.5, 0.85, 12, 0],
    },
  } as unknown as LayerSpecification, beforeId: "osm-dc-circles" }];
}

export function wireOsmDataCenters() {
  on('layer:data', ({ id }) => {
    if (id !== "osm-datacenters" || !state.map) return;
    const src = state.map.getSource("osm-datacenters-plain") as import("maplibre-gl").GeoJSONSource | undefined;
    if (src) src.setData({ type: "FeatureCollection", features: state.sourcesData["osm-datacenters"] || [] } as GeoJSON.FeatureCollection);
  });

  // Click a cluster → zoom into it.
  onMapTap("osm-dc-clusters", async (_e, features) => {
    if (state.measure.active || state.routePick || state.routeInspect) return;
    const f = features[0];
    if (!state.map) return;
    const src = state.map.getSource("osm-datacenters") as import("maplibre-gl").GeoJSONSource;
    const zoom = await src.getClusterExpansionZoom(f.properties.cluster_id);
    state.map.easeTo({ center: (f.geometry as GeoJSON.Point).coordinates as [number, number], zoom });
  });
  // Pointer cursor comes from popup.ts's shared hit-test (CURSOR_ONLY_LAYERS).
}

// ─── Data center moratoriums ──────────────────────────────────────────────────
const DCM_COLOR = [
  "match", ["get", "cls"],
  ...DCM_CLASSES.flatMap(c => [c.id, c.color]),
  "#9ca3af",
] as unknown as ExpressionSpecification;

// "Changed recently": the newest dated event on the feature falls inside the
// last 30 days. ISO dates compare as strings; the cutoff is fixed at load.
const DCM_RECENT_DAYS = 30;
const dcmRecent = (): ExpressionSpecification => [">=", ["get", "last_event"],
  new Date(Date.now() - DCM_RECENT_DAYS * 864e5).toISOString().slice(0, 10)] as ExpressionSpecification;

// Utility service areas are hatched rather than filled, so a county or town
// inside one still reads as its own measure. One "/" stripe tile per class
// colour: 16 device px at pixelRatio 2 (8 CSS px), stripes 1.5 CSS px wide.
function dcmHatch(hex: string): { width: number; height: number; data: Uint8Array } {
  const n = 16, data = new Uint8Array(n * n * 4);
  const rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if ((x + y) % n < 3) data.set([...rgb, 255], (y * n + x) * 4);
    }
  }
  return { width: n, height: n, data };
}

// The utility fills' "/" hatch patterns, one per class colour.
export function addDcmHatchImages(map: MapLibreMap) {
  for (const c of DCM_CLASSES) {
    const id = `dcm-hatch-${c.id}`;
    if (!map.hasImage(id)) map.addImage(id, dcmHatch(c.color), { pixelRatio: 2 });
  }
}

// The kind filters below are structural: the status legend filter
// (FACET_APPLIERS.dcm in filters.ts) is combined with them, never replaces them.
export function planDcMoratoriumAreas(): LayerPlan {
  const isUtility = ["==", ["get", "kind"], "utility"] as ExpressionSpecification;
  return [layerSource("dc-moratoriums"),
  // States are a light wash under a heavy dashed edge, so the county fills and
  // points inside them stay readable.
  { layer: {
    id: "dcm-state-fill", type: "fill", source: "dc-moratoriums",
    filter: ["==", ["get", "kind"], "state"],
    paint: { "fill-color": DCM_COLOR, "fill-opacity": 0.12 },
  } as LayerSpecification },
  { layer: {
    id: "dcm-state-line", type: "line", source: "dc-moratoriums",
    filter: ["==", ["get", "kind"], "state"],
    paint: { "line-color": DCM_COLOR, "line-width": 2.5, "line-dasharray": [3, 2], "line-opacity": 0.8 },
  } as LayerSpecification },
  // Utility (and grid-operator) service areas: hatched in the class colour under
  // a dash-dot edge, below the counties so a county or town inside one wins the
  // click.
  { layer: {
    id: "dcm-utility-fill", type: "fill", source: "dc-moratoriums",
    filter: isUtility,
    paint: { "fill-pattern": ["concat", "dcm-hatch-", ["get", "cls"]], "fill-opacity": 0.7 },
  } as LayerSpecification },
  { layer: {
    id: "dcm-utility-line", type: "line", source: "dc-moratoriums",
    filter: isUtility,
    paint: {
      "line-color": ["case", dcmRecent(), "#1d4ed8", DCM_COLOR],
      "line-width": ["case", dcmRecent(), 2.5, 1.5],
      "line-dasharray": [4, 2, 1, 2],
    },
  } as LayerSpecification },
  { layer: {
    id: "dcm-county-fill", type: "fill", source: "dc-moratoriums",
    filter: ["==", ["get", "kind"], "county"],
    paint: {
      "fill-color": DCM_COLOR,
      "fill-opacity": ["interpolate", ["linear"], ["zoom"], 3, 0.6, 8, 0.45, 11, 0.3],
    },
  } as LayerSpecification },
  { layer: {
    id: "dcm-county-line", type: "line", source: "dc-moratoriums",
    filter: ["==", ["get", "kind"], "county"],
    paint: {
      "line-color": ["case", dcmRecent(), "#1d4ed8", DCM_COLOR],
      "line-width": ["case", dcmRecent(), 2.5, 0.8],
    },
  } as LayerSpecification }];
}

export function planDcMoratoriumPoints(): LayerPlan {
  const isPoint = ["==", ["get", "kind"], "point"] as ExpressionSpecification;
  // A blue ring marks a point that changed in the last DCM_RECENT_DAYS.
  return [{ layer: {
    id: "dcm-points-recent", type: "circle", source: "dc-moratoriums",
    filter: ["all", isPoint, dcmRecent()],
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 6, 8, 10, 12, 14],
      "circle-color": "rgba(0,0,0,0)",
      "circle-stroke-color": "#1d4ed8",
      "circle-stroke-width": 2,
    },
  } as LayerSpecification },
  { layer: {
    id: "dcm-points", type: "circle", source: "dc-moratoriums",
    filter: isPoint,
    paint: {
      "circle-color": DCM_COLOR,
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 3, 8, 6, 12, 9],
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 1,
      "circle-opacity": 0.9,
    },
  } as LayerSpecification }];
}

// ─── Grid Operations (EIA-930) ───────────────────────────────────────────────
// Two GeoJSON sources grid-ops/grid-ops.ts fills for the hour shown: a point
// per BA (or group) and a line per pair of neighbours, drawn from the
// exporter, plus a point at each line's middle (grid-ops.ts) carrying the
// arrowhead's own rotation, so the head always lies along its line. A node's
// `r` is its radius in px at zoom 5 (grid-ops.ts sizes each interconnection
// against its own largest node), halved at 3 and doubled at 7, so the bubbles
// and discs keep their place among the BAs as the map zooms; its label sits
// just outside that radius. The bubble circle stays the click target in the
// disc glyph, transparent.
export const PUDL_EIA930_CREDIT = '<a href="https://catalyst.coop/pudl/">PUDL</a> (EIA-930, CC-BY-4.0)';
const GRID_ZOOM_SCALE = (r: ExpressionSpecification | number): ExpressionSpecification =>
  ["interpolate", ["linear"], ["zoom"], 3, ["*", 0.5, r], 5, r, 7, ["*", 2, r], 10, ["*", 4, r]];

const ZONES_CREDIT = 'Region shading: EIA, <a href="https://www.geoboundaries.org/">geoBoundaries</a> (CC BY 4.0)';

// The WECC region shading under the ties: grid-ops.ts fills it and shows it in
// the WECC region grouping. `on` outlines the selected node's ground, on top.
export function planGridOpsZones(): LayerPlan {
  const on = ["==", ["get", "on"], true] as ExpressionSpecification;
  return [
    { source: "ba-interchange-zones", spec: { type: "geojson", data: { type: "FeatureCollection", features: [] }, attribution: ZONES_CREDIT } },
    { layer: {
      id: "bai-zones", type: "fill", source: "ba-interchange-zones",
      layout: { visibility: "none" },
      paint: { "fill-color": ["get", "color"], "fill-opacity": 0.5, "fill-antialias": false },
    } as LayerSpecification },
    { layer: {
      id: "bai-zone-lines", type: "line", source: "ba-interchange-zones",
      layout: { visibility: "none", "line-sort-key": ["case", on, 1, 0] },
      paint: { "line-color": ["case", on, "#0f172a", "#ffffff"], "line-width": ["case", on, 2.5, 1] },
    } as LayerSpecification },
  ];
}

export function planGridOps(): LayerPlan {
  const empty = { type: "FeatureCollection" as const, features: [] };
  const external = ["==", ["get", "kind"], "external"] as ExpressionSpecification;
  const labelFull = ["case", ["==", ["get", "detail"], ""], ["get", "tag"],
    ["format", ["get", "tag"], { "text-font": ["literal", ["Noto Sans Bold"]] }, "\n", {}, ["get", "detail"], { "font-scale": 0.88 }]] as ExpressionSpecification;
  // Detail lines from z4.5, or at every zoom (`early`): numbers turned on, or ties in words.
  const labelText: SymbolLayerSpecification["layout"] = {
    "text-field": ["step", ["zoom"], ["case", ["get", "early"], labelFull, ["get", "tag"]], 4.5, labelFull],
    "text-font": ["Noto Sans Regular"], "text-size": 11, "text-line-height": 1.15,
    "text-radial-offset": GRID_ZOOM_SCALE(["/", ["+", ["get", "r"], 6], 11]),
    "symbol-sort-key": ["-", 0, ["get", "size"]], "text-padding": 1,
  };
  const labelPaint = { "text-color": "#0f172a", "text-halo-color": "#ffffff", "text-halo-width": 1.6 };
  const mwWidth = (lo: number, hi: number): ExpressionSpecification =>
    ["interpolate", ["linear"], ["get", "mw"], 0, lo, 4000, hi];
  return [
    { source: "ba-interchange-edges", spec: { type: "geojson", data: empty } },
    { source: "ba-interchange-nodes", spec: { type: "geojson", data: empty, attribution: PUDL_EIA930_CREDIT } },
    { layer: {
      id: "bai-edges", type: "line", source: "ba-interchange-edges",
      filter: ["==", ["geometry-type"], "LineString"],
      layout: { "line-cap": "round" },
      paint: { "line-color": "#475569", "line-opacity": 0.75, "line-width": mwWidth(0.8, 9) },
    } as LayerSpecification },
    { layer: {
      id: "bai-arrows", type: "symbol", source: "ba-interchange-edges",
      filter: ["==", ["geometry-type"], "Point"],
      layout: {
        "icon-image": "bai-arrow", "icon-size": mwWidth(0.55, 1.5),
        "icon-rotate": ["get", "rotate"], "icon-rotation-alignment": "map",
        "icon-allow-overlap": true, "icon-ignore-placement": true,
        "text-field": ["step", ["zoom"], "", 3, ["get", "label"]],
        "text-font": ["Noto Sans Bold"], "text-size": 12,
        "text-offset": [0, 1.1], "text-optional": true,
        "symbol-sort-key": ["-", 0, ["get", "mw"]],
      },
      paint: {
        "icon-color": "#1e293b",
        "text-color": "#1e293b", "text-halo-color": "#ffffff", "text-halo-width": 2,
      },
    } as LayerSpecification },
    { layer: {
      id: "bai-bubbles", type: "circle", source: "ba-interchange-nodes",
      layout: { "circle-sort-key": ["-", 0, ["get", "size"]] },
      paint: {
        "circle-radius": GRID_ZOOM_SCALE(["get", "r"]),
        "circle-color": ["case", external, "#f1f5f9", ["get", "exp"], "#1e293b", "#ffffff"],
        "circle-stroke-color": ["case", external, "#94a3b8", "#1e293b"],
        "circle-stroke-width": 1.5,
        "circle-opacity": ["case", ["get", "disc"], 0, 1],
        "circle-stroke-opacity": ["case", ["get", "disc"], 0, 1],
      },
    } as LayerSpecification },
    { layer: {
      id: "bai-discs", type: "symbol", source: "ba-interchange-nodes",
      filter: ["!=", ["get", "pie"], ""],
      layout: {
        "icon-image": ["get", "pie"], "icon-size": GRID_ZOOM_SCALE(1),
        "icon-allow-overlap": true, "icon-ignore-placement": true,
        "symbol-sort-key": ["-", 0, ["get", "size"]],
      },
    } as LayerSpecification },
    { layer: {
      id: "bai-rings", type: "symbol", source: "ba-interchange-nodes",
      filter: ["!=", ["get", "ring"], ""],
      layout: {
        "icon-image": ["get", "ring"], "icon-size": GRID_ZOOM_SCALE(1),
        "icon-allow-overlap": true, "icon-ignore-placement": true,
        "symbol-sort-key": ["-", 0, ["get", "size"]],
      },
    } as LayerSpecification },
    { layer: {
      id: "bai-labels", type: "symbol", source: "ba-interchange-nodes",
      filter: ["==", ["get", "offArea"], ""],
      // Beside the circle, not inside it: below, else above when that collides.
      layout: { ...labelText, "text-variable-anchor": ["top", "bottom"] },
      paint: labelPaint,
    } as LayerSpecification },
    // Above bai-labels, so it is placed first: it has one place, the others have two.
    { layer: {
      id: "bai-off-labels", type: "symbol", source: "ba-interchange-nodes",
      filter: ["!=", ["get", "offArea"], ""],
      layout: { ...labelText, "text-variable-anchor": ["left"], "text-justify": "left" },
      paint: labelPaint,
    } as LayerSpecification },
  ];
}
