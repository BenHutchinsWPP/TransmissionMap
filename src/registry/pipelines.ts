// Layer registry entries — natural gas and OSM pipeline layers.
import type { LayerDef } from '../types.js';
import { OSM_CREDIT, HIFLD_EIA_CREDIT } from './sources.js';
import { OSM_NATIVE_FID, OSM_FID } from './osm-fid.js';

export const pipelineLayers: LayerDef[] = [
  {
    id:                  "hifld-natgas-lines",
    urlCode:             "HNL",
    label:               "Gas Pipelines",
    titleKey:            "layer.gasPipelines",
    group:               "pipelines",
    sourceId:            "hifld-natgas",
    data:                { kind: "pmtiles", key: "hifld_natgas_lines", credit: HIFLD_EIA_CREDIT, id: { field: "fid" },
                         analysis: "hifld_natgas_lines" },
    dataset:             "hifld_natgas_lines",
    swatch:              "#f97316",
    defaultOn:           false,
    lineHighlightKeys:   ["name"],
    mapLayerIds:         ["hifld-natgas-interstate", "hifld-natgas-intrastate",
                          "hifld-natgas-hgl", "hifld-natgas-gathering"],
    clickPriority:       {
      "hifld-natgas-interstate": 690, "hifld-natgas-intrastate": 680,
      "hifld-natgas-hgl": 670, "hifld-natgas-gathering": 660,
    },
    regions:             ["usa"],
    downloads: {
      geojson: "data/releases/hifld-natgas-lines.zip",
      shp: "data/releases/hifld-natgas-lines-shp.zip",
    },
  },
  {
    id:             "hifld-natgas-points",
    urlCode:        "HNP",
    label:          "Gas Facilities",
    titleKey:       "layer.gasFacilities",
    group:          "pipelines",
    sourceId:       "hifld-natgas",
    data:           { kind: "geojson", key: "hifld_natgas_points", credit: HIFLD_EIA_CREDIT, id: { field: "fid" } },
    dataset:        "hifld_natgas_points",
    swatch:         "#06b6d4",
    defaultOn:      false,
    mapLayerIds:    ["hifld-natgas-points"],
    clickPriority:  { "hifld-natgas-points": 880 },
    // ~33,200 features, gas + petroleum facilities combined (docs/layers/hifld-natgas.md);
    // icons already render from z3, so gating the fetch to the same zoom skips
    // the download entirely until it would draw anything.
    fromZoom:       3,
    regions:        ["usa"],
    downloads: {
      csv: "data/releases/hifld-natgas-points.zip",
    },
  },
  // Hidden: crude/refined-oil delivery has no grid-planning value (oil peakers
  // are truck-fed; crude feeds refineries, not generators). Map builders still
  // add these layers (hidden). To restore one, uncomment it and give it a
  // clickPriority, a popup renderer, a search row and, for the facilities, a
  // place in the natgasPts facet (src/colors/facets.ts).
  /*
  {
    // Petroleum facilities (POL terminals + SPR) — shares the HIFLD points source,
    // base-filtered to the petroleum fac_types (the gas layer excludes them).
    id:             "hifld-petroleum-facilities",
    urlCode:        "PTF",
    label:          "Oil Terminals & SPR",
    group:          "pipelines",
    sourceId:       "hifld-natgas",
    swatch:         "#94a3b8",
    defaultOn:      false,
    natgasPtsLayer: true,
    mapLayerIds:    ["hifld-petroleum-facilities"],
    downloads: {},   // no pack; wire a csv/geojson pack if restored
  },
  {
    id:                "eia-crude-pipelines",
    urlCode:           "COP",
    label:             "Crude Pipelines",
    group:             "pipelines",
    sourceId:          "eia-atlas",
    data:              { kind: "geojson", key: "eia_crude_pipelines", credit: EIA_ATLAS_CREDIT },
    swatch:            "#7c2d12",
    defaultOn:         false,
    lineHighlightKeys: ["name", "operator"],
    mapLayerIds:       ["eia-crude-pipelines"],
    downloads: {},
  },
  {
    id:                "eia-product-pipelines",
    urlCode:           "PPP",
    label:             "Refined Oil Pipelines",
    group:             "pipelines",
    sourceId:          "eia-atlas",
    data:              { kind: "geojson", key: "eia_product_pipelines", credit: EIA_ATLAS_CREDIT },
    swatch:            "#ca8a04",
    defaultOn:         false,
    lineHighlightKeys: ["name", "operator"],
    mapLayerIds:       ["eia-product-pipelines"],
    downloads: {},
  },
  */
  {
    id:                "osm-pipelines-lines",
    urlCode:           "PLL",
    label:             "OSM Pipelines",
    titleKey:          "layer.osmPipelines",
    group:             "pipelines",
    sourceId:          "osm",
    data:              { kind: "pmtiles", key: "osm_pipelines_lines", credit: OSM_CREDIT, id: OSM_NATIVE_FID,
                         analysis: "osm_pipelines_lines" },
    dataset:           "osm_pipelines_lines",
    swatch:            "#0d9488",
    defaultOn:         false,
    lineHighlightKeys: ["name"],
    mapLayerIds:       ["osm-pipelines-lines"],
    clickPriority:     { "osm-pipelines-lines": 650 },
    regions:           ["global"],
    downloads: {
      geojson: "data/releases/osm-pipelines-lines.zip",
      shp: "data/releases/osm-pipelines-lines-shp.zip",
    },
  },
  // Complements HIFLD Gas Facilities: inline equipment (valves, pig launchers,
  // pressure stations) is absent from the HIFLD taxonomy.
  {
    id:            "osm-pipelines-points",
    urlCode:       "PLP",
    label:         "Pipeline Equipment",
    titleKey:      "layer.pipelineEquipment",
    group:         "pipelines",
    sourceId:      "osm",
    dataset:       "osm_pipelines_points",
    data:          { kind: "geojson", key: "osm_pipelines_points", credit: OSM_CREDIT, id: OSM_FID },
    swatch:        "#64748b",
    defaultOn:     false,
    mapLayerIds:   ["osm-pipelines-points"],
    clickPriority: { "osm-pipelines-points": 860 },
    regions:       ["global"],
    downloads: {
      csv: "data/releases/osm-pipelines-points.zip",
    },
  },
];
