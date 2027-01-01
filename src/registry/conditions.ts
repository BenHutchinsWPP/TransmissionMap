// Layer registry entries — natural hazards & live conditions.
// Role: pure-data LayerDef for the conditions group; consumed by src/registry/index.ts.
// draftConditionLayers holds the layers index.ts adds in development builds only.
// Deps: ../types (LayerDef, LayerData). No side effects.
import type { LayerData, LayerDef, RampDef } from '../types.js';
import {
  SEIS_RAMP_STOPS, SEIS_RAMP_MAX,
  TEMP_RAMP_STOPS, TEMP_RAMP_MIN, TEMP_RAMP_MAX,
  WEATHER_WIND_RAMP_STOPS, WEATHER_WIND_RAMP_MIN, WEATHER_WIND_RAMP_MAX,
  WEATHER_RH_RAMP_STOPS, WEATHER_RH_RAMP_MIN, WEATHER_RH_RAMP_MAX,
  WEATHER_CLOUD_RAMP_STOPS, WEATHER_CLOUD_RAMP_MIN, WEATHER_CLOUD_RAMP_MAX,
  WEATHER_PRESSURE_RAMP_STOPS, WEATHER_PRESSURE_RAMP_MIN, WEATHER_PRESSURE_RAMP_MAX,
} from '../colors/ramps.js';
import { OSM_CREDIT } from './sources.js';
import { NRI_RATINGS } from '../colors/buckets.js';
import { fmtTemp, fmtSpeed, fmtPressure } from '../units.js';
import { HISTORY_SPAN } from './fire-history-years.js';

// Of both layers of the Past view: OpenStreetMap's lines decide which fires are in either file.
const FIRE_HISTORY_CREDIT = OSM_CREDIT + ' · <a href="https://www.mtbs.gov/">MTBS, USGS and USDA Forest Service</a> · <a href="https://data-nifc.opendata.arcgis.com/">NIFC WFIGS</a>. '
  + `Recorded large fires, ${HISTORY_SPAN.first} to ${HISTORY_SPAN.last} (over 1,000 acres in the West, 500 in the East); 2023 and 2024 may still gain fires. `
  + `${HISTORY_SPAN.from} and ${HISTORY_SPAN.last} are preliminary: outlines can still change, and some fires have none. Small and older fires may be missing from the record.`;

// The LUT/ramp domain stays SI (°C, m/s, mb); conversion to the user's
// display-unit preference happens at the legend/hover edge via src/units.ts.
const TEMP_RAMP: RampDef = {
  stops: TEMP_RAMP_STOPS, min: TEMP_RAMP_MIN, max: TEMP_RAMP_MAX, fmt: fmtTemp,
};

const WIND_RAMP: RampDef = {
  stops: WEATHER_WIND_RAMP_STOPS, min: WEATHER_WIND_RAMP_MIN, max: WEATHER_WIND_RAMP_MAX, fmt: fmtSpeed,
};

const RH_RAMP: RampDef = {
  stops: WEATHER_RH_RAMP_STOPS, min: WEATHER_RH_RAMP_MIN, max: WEATHER_RH_RAMP_MAX,
  minLabel: "0%", maxLabel: "100%",
};
const CLOUD_RAMP: RampDef = {
  stops: WEATHER_CLOUD_RAMP_STOPS, min: WEATHER_CLOUD_RAMP_MIN, max: WEATHER_CLOUD_RAMP_MAX,
  minLabel: "0%", maxLabel: "100%",
};
const fmtPct = (v: number) => `${Math.round(v)}%`;

const PRESSURE_RAMP: RampDef = {
  stops: WEATHER_PRESSURE_RAMP_STOPS, min: WEATHER_PRESSURE_RAMP_MIN, max: WEATHER_PRESSURE_RAMP_MAX,
  fmt: fmtPressure,
};

// Weather Forecast dropdown entries, in dropdown order. Each carries its own
// color ramp (SI-unit domain, matching the .i16.gz LUT baked by
// scripts/fetch_weather_live.py) and a display-edge formatter — SI in, a
// display-unit string out. Consumed by layer-controls.ts (dropdown), ui-legends.ts (legend
// ramp), raster-probes.ts (hover readout), view-settings.ts (wv param).
// `file` points a combined view at another entry's baked raster/LUT files
// (no extra pipeline output); absent means the entry bakes its own. `noWash`
// suppresses the color raster image itself (weather-live.ts crossfades a
// transparent placeholder instead) while keeping particles + hover cursor —
// used by "Windstream" for a flow-only view over the basemap.
// FEMA National Risk Index picker entries, in dropdown order: the composite
// index, then the hazards that matter most to grid assets, then the rest. `id`
// is FEMA's field prefix and must appear in the served table's `hazards` list
// (scripts/extract_fema_nri.py HAZARDS); the URL carries it lowercased (`nr=`).
// Consumed by view-settings.ts (the dropdown's values), fema-nri.ts (labels, join).
export const NRI_HAZARDS: { id: string; label: string }[] = [
  { id: "RISK", label: "Overall Risk (all hazards)" },
  { id: "WFIR", label: "Wildfire" },
  { id: "HRCN", label: "Hurricane" },
  { id: "ISTM", label: "Ice Storm" },
  { id: "SWND", label: "Strong Wind" },
  { id: "TRND", label: "Tornado" },
  { id: "HWAV", label: "Heat Wave" },
  { id: "CWAV", label: "Cold Wave" },
  { id: "WNTW", label: "Winter Weather" },
  { id: "IFLD", label: "Inland Flooding" },
  { id: "CFLD", label: "Coastal Flooding" },
  { id: "ERQK", label: "Earthquake" },
  { id: "HAIL", label: "Hail" },
  { id: "LTNG", label: "Lightning" },
  { id: "DRGT", label: "Drought" },
  { id: "LNDS", label: "Landslide" },
  { id: "AVLN", label: "Avalanche" },
  { id: "TSUN", label: "Tsunami" },
  { id: "VLCN", label: "Volcanic Activity" },
];
export const DEFAULT_NRI_HAZARD = "RISK";

export const WEATHER_VARIABLES: {
  id: string; label: string; labelKey?: string; urlCode: string; ramp: RampDef; format: (v: number) => string;
  file?: string; noWash?: boolean;
}[] = [
  { id: "tempwind", label: "Temp & Wind",  labelKey: "weather.tempWind", urlCode: "tw", ramp: TEMP_RAMP,    format: fmtTemp, file: "temp" },
  { id: "temp",     label: "Temperature",  labelKey: "weather.temperature", urlCode: "t", ramp: TEMP_RAMP,     format: fmtTemp },
  { id: "wind",     label: "Wind",         labelKey: "weather.wind", urlCode: "w", ramp: WIND_RAMP,     format: fmtSpeed },
  { id: "windstream", label: "Windstream", labelKey: "weather.windstream", urlCode: "ws", ramp: WIND_RAMP,    format: fmtSpeed, file: "wind", noWash: true },
  { id: "gust",     label: "Wind Gust",    labelKey: "weather.gust", urlCode: "g", ramp: WIND_RAMP,     format: fmtSpeed },
  { id: "rh",       label: "Humidity",     labelKey: "weather.rh", urlCode: "h", ramp: RH_RAMP,       format: fmtPct },
  { id: "dewpoint", label: "Dew Point",    labelKey: "weather.dewpoint", urlCode: "d", ramp: TEMP_RAMP,     format: fmtTemp },
  { id: "cloud",    label: "Cloud Cover",  labelKey: "weather.cloud", urlCode: "c", ramp: CLOUD_RAMP,    format: fmtPct },
  { id: "pressure", label: "Pressure",     labelKey: "weather.pressure", urlCode: "p", ramp: PRESSURE_RAMP, format: fmtPressure },
];

// One live file carries all three fire layers (smoke, hotspots/perimeters,
// incidents), so they declare the same data and draw from one map source.
const WILDFIRE_LIVE_DATA: LayerData = {
  kind: "geojson", key: "wildfire_live",
  credit: '<a href="https://firms.modaps.eosdis.nasa.gov/">NASA FIRMS</a> · <a href="https://data-nifc.opendata.arcgis.com/">NIFC WFIGS</a> · <a href="https://cwfis.cfs.nrcan.gc.ca/">CWFIS</a> · <a href="https://www.ospo.noaa.gov/Products/land/hms.html">NOAA HMS</a>',
};

export const conditionLayers: LayerDef[] = [
  {
    id:          "wildfire-live",
    urlCode:     "WFL",
    label:       "Fire: Active (~24h)",
    titleKey:    "layer.wildfireLive",
    group:       "conditions",
    sourceId:    "nasa-firms-nifc",
    data:        WILDFIRE_LIVE_DATA,
    swatch:      "#ff4400",
    live:        true,
    defaultOn:   false,
    mapLayerIds: ["wildfire-perimeters-fill", "wildfire-perimeters-line", "wildfire-hotspots-heat", "wildfire-hotspots-circle",
                  "wildfire-live-near-casing", "wildfire-live-near-link", "wildfire-live-near-label"],
    clickPriority: { "wildfire-perimeters-fill": 550, "wildfire-hotspots-circle": 560 },
    regions:     ["global"],
    downloads: {},
  },
  {
    id:          "wildfire-smoke",
    urlCode:     "SMK",
    label:       "Fire: Smoke (~24h)",
    titleKey:    "layer.wildfireSmoke",
    group:       "conditions",
    sourceId:    "noaa-hms",
    data:        WILDFIRE_LIVE_DATA,
    swatch:      "#ff8c00",
    live:        true,
    defaultOn:   false,
    mapLayerIds: ["wildfire-smoke-fill", "wildfire-smoke-line"],
    clickPriority: { "wildfire-smoke-fill": 580 },
    regions:     ["usa"],
    downloads: {},
  },
  {
    id:          "wildfire-incidents",
    urlCode:     "WFI",
    label:       "Fire: Incidents (~24h)",
    titleKey:    "layer.wildfireIncidents",
    group:       "conditions",
    sourceId:    "nasa-firms-nifc",
    data:        WILDFIRE_LIVE_DATA,
    swatch:      "#cc0000",
    live:        true,
    defaultOn:   false,
    mapLayerIds: ["wildfire-incidents-circle",
                  "wildfire-incidents-near-casing", "wildfire-incidents-near-link", "wildfire-incidents-near-label"],
    clickPriority: { "wildfire-incidents-circle": 570 },
    regions:     ["usa"],
    downloads: {},
  },
  {
    id:           "usfs-wildfire-potential",
    urlCode:      "WHP",
    label:        "Fire: Hazard Potential",
    titleKey:     "layer.usfsWildfirePotential",
    group:        "conditions",
    sourceId:     "usfs-firelab",
    data:         { kind: "raster", key: "usfs_wildfire_potential", credit: '<a href="https://research.fs.usda.gov/firelab/products/dataandtools/wildfire-hazard-potential">USFS Fire Lab</a>' },
    swatch:       "#FF0000",
    defaultOn:    false,
    mapLayerIds:  ["usfs-wildfire-potential"],
    regions:      ["usa"],
    downloads: {},
  },
  {
    id:          "nws-alerts",
    urlCode:     "NWS",
    label:       "✂️ Weather Alerts (live, Filtered)",
    titleKey:    "layer.nwsAlerts",
    group:       "conditions",
    sourceId:    "noaa-nws",
    data:        { kind: "geojson", key: "nws_alerts", credit: '<a href="https://www.weather.gov/alerts">NOAA NWS</a> · <a href="https://api.weather.gc.ca">ECCC MSC GeoMet</a>' },
    swatch:      "#a855f7",
    live:        true,
    defaultOn:   false,
    mapLayerIds: ["nws-alerts-fill", "nws-alerts-line"],
    clickPriority: { "nws-alerts-fill": 610 },
    regions:     ["usa"],
    downloads: {},
  },
  {
    id:          "odin-outages",
    urlCode:     "OUT",
    label:       "Power Outages (US, live)",
    titleKey:    "layer.odinOutages",
    group:       "conditions",
    sourceId:    "ornl-odin",
    swatch:      "#fd8d3c",   // mid-bucket (100–1k) of the YlOrRd outage ramp
    live:        true,
    defaultOn:   false,
    exclusiveGroup: "county-choropleth",
    mapLayerIds: ["odin-outages-fill", "odin-outages-line"],
    clickPriority: { "odin-outages-fill": 460 },
    regions:     ["usa"],
    downloads: {},
  },
  {
    id:          "fema-nri",
    urlCode:     "NRI",
    label:       "Natural Hazard Risk (FEMA NRI)",
    titleKey:    "layer.femaNri",
    group:       "conditions",
    sourceId:    "fema-nri",
    swatch:      NRI_RATINGS[3].color,
    // No static legend ramp: five rating classes, one legend for every hazard
    // (index.html #femaNriLegend); the picker swaps which hazard is joined.
    nriHazardLayer: true,
    defaultOn:   false,
    exclusiveGroup: "county-choropleth",
    mapLayerIds: ["fema-nri-fill", "fema-nri-line"],
    clickPriority: { "fema-nri-fill": 455 },
    regions:     ["usa"],
    downloads:   {},
  },
  {
    id:          "nexrad-radar",
    urlCode:     "RAD",
    label:       "Weather: Radar (live)",
    titleKey:    "layer.nexradRadar",
    group:       "conditions",
    sourceId:    "iem-nexrad",
    swatch:      "#04e304",
    live:        true,
    defaultOn:   false,
    mapLayerIds: ["geomet-radar-rain", "geomet-radar-snow", "nexrad-radar"],
    regions:     ["usa"],
    downloads: {},
  },
  {
    id:          "weather-live",
    urlCode:     "WX",
    label:       "Weather Forecast",
    titleKey:    "layer.weatherLive",
    group:       "conditions",
    sourceId:    "noaa-gfs",
    swatch:      `rgb(${TEMP_RAMP_STOPS[6][1]})`,   // 30 °C — the warm end of the ramp
    // No static `ramp` here — the legend ramp swaps per-variable from
    // WEATHER_VARIABLES[].ramp (see ui-legends.ts refreshWeatherRampBlock()).
    live:        true,
    weatherVarLayer: true,
    defaultOn:   false,
    mapLayerIds: ["weather-live", "weather-live-b", "weather-admin-lines-states", "weather-admin-lines-countries"],
    regions:     ["global"],
    downloads: {},
  },
  {
    id:           "usgs-seismic-pga",
    urlCode:      "PGA",
    label:        "Seismic Hazard (PGA, 2% in 50yr)",
    titleKey:     "layer.seismicPga",
    group:        "conditions",
    sourceId:     "usgs-nshm",
    data:         { kind: "raster", key: "usgs_seismic_pga", credit: '<a href="https://doi.org/10.5066/P9GNPCOD">USGS NSHM</a>' },
    swatch:       `rgb(${SEIS_RAMP_STOPS[3][1]})`,
    ramp:         { stops: SEIS_RAMP_STOPS, max: SEIS_RAMP_MAX, unit: "g" },
    defaultOn:    false,
    mapLayerIds:  ["usgs-seismic-pga"],
    regions:      ["usa"],
    downloads: {},
  },
  {
    // Hourly balancing-authority operations (EIA-930), read live from PUDL's
    // Parquet by assets/grid-ops/ for the hour the bar below the map picks.
    // No `data`: its two GeoJSON sources are filled by grid-ops.ts, credited in
    // planGridOps(). Raw MW only; no download pack (PUDL publishes the tables).
    id:            "ba-interchange",
    urlCode:       "BAI",
    label:         "Grid Operations (EIA-930 PUDL)",
    titleKey:      "layer.baInterchange",
    group:         "conditions",
    sourceId:      "pudl-eia930",
    swatch:        "#1e293b",
    defaultOn:     false,
    gridOpsLayer:  true,
    mapLayerIds:   ["bai-edges", "bai-arrows", "bai-bubbles", "bai-discs", "bai-rings", "bai-labels", "bai-off-labels", "bai-zones", "bai-zone-lines"],
    clickPriority: { "bai-bubbles": 598, "bai-arrows": 597 },
    regions:       ["usa"],
    downloads: {},
  },
];

export const draftConditionLayers: LayerDef[] = [
  {
    id:          "wildfire-board",
    urlCode:     "WFB",
    label:       "Wildfire",
    titleKey:    "layer.wildfireBoard",
    group:       "conditions",
    sourceId:    "nasa-firms-nifc",
    dataset:     "wildfire_board",
    data:        { kind: "geojson", key: "wildfire_board", id: { field: "fire_id" },
                   credit: '<a href="https://data-nifc.opendata.arcgis.com/">NIFC WFIGS</a> · <a href="https://cwfis.cfs.nrcan.gc.ca/">CWFIS</a> · <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>. Not an alarm. Confirm with your own tools and the incident command.' },
    swatch:      "#ea580c",
    live:        true,
    defaultOn:   false,
    mapLayerIds: ["wildfire-board-symbols", "wildfire-board-near-casing", "wildfire-board-near-link", "wildfire-board-near-label",
                  "wildfire-board-stretches"],
    clickPriority: { "wildfire-board-symbols": 615 },
    regions:     ["global"],
    downloads: {},
  },
  {
    id:          "wildfire-ahead",
    urlCode:     "WFW",
    label:       "Wildfire: Near-term",
    titleKey:    "layer.wildfireAhead",
    group:       "conditions",
    sourceId:    "noaa-nws",
    dataset:     "wildfire_ahead",
    data:        { kind: "geojson", key: "wildfire_ahead", id: { field: "alert_id" },
                   credit: '<a href="https://www.weather.gov/alerts">NWS</a> · <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>. Not an alarm. Confirm with your own tools and the incident command.' },
    swatch:      "#86198f",
    live:        true,
    defaultOn:   false,
    mapLayerIds: ["wildfire-ahead-fill", "wildfire-ahead-warning", "wildfire-ahead-watch", "wildfire-ahead-label"],
    clickPriority: { "wildfire-ahead-fill": 612 },
    regions:     ["usa"],
    downloads: {},
  },
  {
    id:          "fire-history-lines",
    urlCode:     "WFH",
    label:       "Wildfire: Past",
    titleKey:    "layer.fireHistoryLines",
    group:       "conditions",
    sourceId:    "osm",   // the lines' source; the release adds MTBS and NIFC to sources.ts together with their entries in index.html
    dataset:     "fire_history_lines",
    data:        { kind: "geojson", key: "fire_history_lines", id: { field: "id" },
                   credit: FIRE_HISTORY_CREDIT },
    swatch:      "#7c2d12",
    defaultOn:   false,
    mapLayerIds: ["fire-history-lines-stretch"],
    clickPriority: { "fire-history-lines-stretch": 805 },   // over the transmission line it lies on, under points
    regions:     ["usa"],
    downloads: {},
  },
  {
    id:          "fire-history-fires",
    urlCode:     "WFP",
    label:       "Wildfire: Past perimeters",
    titleKey:    "layer.fireHistoryFires",
    group:       "conditions",
    sourceId:    "osm",   // as fire-history-lines, until the release adds MTBS and NIFC
    areaAs:      "fire_history_lines",   // the outlines follow the rows (assets/layers/fire-history-outlines.ts)
    data:        { kind: "geojson", key: "fire_history_fires", credit: FIRE_HISTORY_CREDIT },
    swatch:      "#7c2d12",
    defaultOn:   false,
    mapLayerIds: ["fire-history-fires-fill", "fire-history-fires-preliminary"],
    regions:     ["usa"],
    downloads: {},
  },
];
