// ─── Legends + legend-filter registry ────────────────────────────────────────
// LEGEND_FILTERS pairs each facet record (src/colors/facets.ts: group code,
// buckets, defaults, DOM ids, title, swatch) with its applier from
// ../filters.js's FACET_APPLIERS. ui-filters.ts reads it; the URL codec reads
// the facet records directly.
// showLegendBucket() switches one bucket on for a chart's group (template-actions.ts).
// Live-feed age/degraded-feed status text (relAge, downFor, feedIssue) and the
// chips' colour level (pullAgeMs, chipLevel) come from ../live/feed-age.js,
// which owns those helpers so they can be shared with other live-feed displays.
// rampLegendHtml() renders a ramp's end labels from the RampDef's own `fmt`
// when it has one (a formatter from src/units.ts), so a ramp in a convertible
// unit re-renders in the user's preference on each buildLegends() — which
// ui.ts triggers from the 'units:changed' bus event, and from its one
// 'lang:changed' handler (wireLangChanged), after the DOM translations, so a
// language change rebuilds the legends once. Covered by
// ui-legends.test.ts.
// updateLegends() shows a facet's card when a layer the facet filters is on,
// read from its record (`layerRef` or `mapLayerIds`); cards no record places
// have a row in LEGEND_VISIBILITY, and wildfire-legend.ts builds the wildfire
// views' cards. It also dims the OGF/WestTEC legend that is
// not the active colour key (OGF_COLOR_BY / WESTTEC_COLOR_BY against
// state.ogfColorBy / state.westtecColorBy).
// The live-feed age chips refresh on the 'layer:data' bus event (state-bus.ts)
// and read the feed's pull time and subfeed status from ../layers/layer-data.js
// (liveFeed);
// their stale edge is each feed's kill-switch maxAgeMs, read from the configs
// ../live/wildfire-staleness.js (WILDFIRE_LIVE) and ../live/nws-staleness.js (NWS_LIVE)
// export, so the chip turns red exactly when the kill switch fires. The alert
// chip also says "US down" while the zone and county alerts failed to load or are old
// (../live/nws-zone-join.js zoneAlertsDown, read again on 'nws-zones:settled').
// The Grid Operations card (#gridOpsLegend) lists its fuel colours from
// src/colors/fuel.ts, cut to the fuels ../grid-ops/ba-graph.js's SOURCE_FUEL names.
// In the WECC region grouping it starts with the key of the region shading
// (#gridOpsZoneItems: ba-graph.js zoneKey over ../grid-ops/grid-ops.js's painted
// hour) and opens once on a window wider than 640 px.

import { state } from '../state.js';
import { LAYERS } from '../../src/registry/index.js';
import type { RampDef, BucketedField } from '../../src/types.js';
import { FACETS, facetAllIds, OGF_COLOR_BY, WESTTEC_COLOR_BY } from '../../src/colors/facets.js';
import { FACET_APPLIERS } from '../filters.js';
import { escapeHtml } from '../utils/utils.js';
import { chipLevel, downFor, feedIssue, pullAgeMs, relAge } from '../live/feed-age.js';
import { WILDFIRE_LIVE } from '../live/wildfire-staleness.js';
import { NWS_LIVE } from '../live/nws-staleness.js';
import { zoneAlertsDown } from '../live/nws-zone-join.js';
import { ICON_SVG } from '../icons.js';
import { WEATHER_VARIABLES } from '../../src/registry/conditions.js';
import { t } from '../../src/i18n/index.js';
import { on } from '../state-bus.js';
import { liveFeed } from '../layers/layer-data.js';
import { FUEL_LEGEND } from '../../src/colors/fuel.js';
import { SOURCE_FUEL, zoneKey } from '../grid-ops/ba-graph.js';
import { gridShown, onGridPaint, zoneNodes, type GridShown } from '../grid-ops/grid-ops.js';
import { updateWildfireLegends } from './wildfire-legend.js';

export interface LegendFilter
  extends Omit<BucketedField, 'masterId' | 'legendId' | 'field' | 'mapLayerIds' | 'layerRef'> {
  masterId: string;
  legendId: string;
  itemsId: string;
  apply: () => void;
}

export const LEGEND_FILTERS: LegendFilter[] = FACETS.map(f => {
  const legendId = f.legendId ?? `${f.key}Legend`;
  return {
    ...f,
    masterId: f.masterId ?? `${f.key}AllCb`, legendId, itemsId: `${legendId}Items`,
    apply: FACET_APPLIERS[f.key],
  };
});

export const LEGEND_FILTERS_BY_KEY = Object.fromEntries(LEGEND_FILTERS.map(c => [c.key, c]));

// Continuous color-ramp legend HTML
export function rampLegendHtml(entry: { id: string; ramp?: RampDef }) {
  if (!entry.ramp) return "";
  const { stops, min = 0, max, unit, minLabel, maxLabel, fmt } = entry.ramp;
  const css = stops
    .map(([v, rgb]: (number | string)[]) =>
      `rgb(${rgb}) ${Math.round((((v as number) - min) / (max - min)) * 100)}%`)
    .join(", ");
  // minLabel still wins at the bottom end: a ramp starting at zero reads better
  // bare than with a unit repeated from the other end.
  const minStr = minLabel ?? (fmt ? escapeHtml(fmt(min)) : String(min));
  const maxStr = fmt ? escapeHtml(fmt(max, "+")) : (maxLabel ?? `${max}+ ${escapeHtml(unit ?? "")}`);
  return `
    <div class="ramp-legend">
      <span class="ramp-min">${minStr}</span>
      <span class="ramp-bar-wrap">
        <span class="ramp-bar" style="background:linear-gradient(to right, ${css})"></span>
      </span>
      <span class="ramp-max">${maxStr}</span>
    </div>`;
}

// ── Raster color-scale legend boxes ───────────────────────────────────────────
// The legend container is the keeper of every raster's continuous color scale;
// the value under the cursor shows in the hover bubble (raster-probes.ts), so
// the layer-panel rows carry no ramp. Rendered into #rasterRampLegends on
// every updateLegends() pass.
function renderRasterRampLegends(): boolean {
  const host = document.getElementById("rasterRampLegends");
  if (!host) return false;
  host.innerHTML = LAYERS
    .filter(l => l.ramp && state.layerVisibility[l.id])
    .map(entry => {
      return `<div class="legend">
        <div class="legend-title"><span class="legend-title-label">${escapeHtml(t(entry.titleKey))}</span></div>
        <div class="legend-items">${rampLegendHtml(entry)}</div></div>`;
    }).join("");
  return host.innerHTML.trim() !== "";
}

// Weather Forecast's scale lives in its static legend box (#weather-legend-ramp
// inside #weatherLegend) and swaps with the variable dropdown. Called from
// layer-controls.ts on dropdown change and from updateLegends().
export function refreshWeatherRampBlock() {
  const el = document.getElementById("weather-legend-ramp");
  if (!el) return;
  const v = WEATHER_VARIABLES.find(w => w.id === state.weatherVar) ?? WEATHER_VARIABLES[0];
  // noWash variables (Windstream) paint no color raster, so a color scale
  // would be misleading — rampLegendHtml() already renders "" for no ramp.
  el.innerHTML = rampLegendHtml({ id: "weather-live", ramp: v.noWash ? undefined : v.ramp });
}

export function syncLegendMaster(cfg: LegendFilter) {
  const master = document.getElementById(cfg.masterId) as HTMLInputElement | null;
  if (!master) return;
  const active = state.legendFilters[cfg.key].size;
  const total  = facetAllIds(cfg).length;
  master.checked       = active > 0;
  master.indeterminate = active > 0 && active < total;
}

function buildLegendSection(cfg: LegendFilter) {
  const titleText = (cfg as { titleKey?: string }).titleKey
    ? t((cfg as { titleKey?: string }).titleKey!)
    : cfg.title;
  const title = document.querySelector(`#${cfg.legendId} .legend-title-label`);
  if (title) title.innerHTML =
    `<label style="display:flex;align-items:center;gap:6px;cursor:pointer">` +
    `<input type="checkbox" class="legend-master-cb" id="${cfg.masterId}" data-legend-key="${cfg.key}"> ${escapeHtml(titleText)}</label>`;

  const items = document.getElementById(cfg.itemsId);
  if (items) items.innerHTML = cfg.buckets.map(b => {
    const checked = state.legendFilters[cfg.key].has(b.id) ? " checked" : "";
    const swatch  = cfg.swatch === "icon"
      ? `<svg class="legend-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${ICON_SVG[(b as { icon?: string }).icon ?? ""] ?? ""}</svg>`
      : cfg.swatch === "none"
      ? ""
      : cfg.swatch === "line"
      ? `<span class="legend-line-swatch${b.id === "underground" || b.id === "existing" ? " legend-line-swatch--dashed" : ""}"></span>`
      : `<span class="legend-swatch" style="background:${b.color}"></span>`;
    const labelText = (b as { labelKey?: string }).labelKey
      ? t((b as { labelKey?: string }).labelKey!)
      : b.label;
    return `<label class="legend-item legend-filter-item">
       <input type="checkbox" class="legend-filter-cb" data-legend-key="${cfg.key}" data-bucket-id="${b.id}"${checked}>
       ${swatch}
       <span>${escapeHtml(labelText)}</span>
     </label>`;
  }).join("");

  syncLegendMaster(cfg);
}

// ── Live-data age readout ─────────────────────────────────────────────────────
// The three wildfire layers share one file and one `generated_utc` (the pull
// time). We show the *pull age* (now − generated_utc) — the true staleness of
// what's on screen, including how long the page has sat open without refetching.
let liveGeneratedUtc: string | undefined;
// Per-feed degradation flags from the pipeline (stamped on the first feature,
// same carrier as generated_utc). A fresh pull can still be missing a feed —
// e.g. ArcGIS down → zero perimeters — and that must not look like a calm day.
let liveFeedStatus: Record<string, string> | undefined;
// Per-subfeed last-successful-pull stamps (top-level `feed_last_ok`, written
// by the fetch scripts) — a down feed shows the last good data carried
// forward, and this says how old that carry is.
let liveFeedLastOk: Record<string, string | null> | undefined;

// Chip element id → the upstream feeds it depends on (hotspots hard-fail the
// whole pull, so they never appear here — a published file always has them).
const CHIP_FEEDS: Record<string, string[]> = {
  wildfireAge: ["perimeters_us", "perimeters_ca"],
  incidentAge: ["incidents"],
  smokeAge:    ["smoke"],
};

// NWS alerts: ~10 min cadence — a tighter fresh threshold than wildfire. feed_status carries per-feed degradation (e.g. {"eccc":"failed"}
// when the Canada pull failed and the file shipped US-only).
let nwsGeneratedUtc: string | undefined;
let nwsFeedStatus: Record<string, string> | undefined;
let nwsFeedLastOk: Record<string, string | null> | undefined;

const NWS_FEED_NAMES: Record<string, string> = { nws: "feed.us", eccc: "feed.canada" };

function nwsIssues(): string[] {
  const down = Object.entries(nwsFeedStatus ?? {}).filter(([, status]) => status !== "ok").map(([feed]) => feed);
  const issues = down.map(feed => t("age.feedDown", {
    name: NWS_FEED_NAMES[feed] ? t(NWS_FEED_NAMES[feed]) : feed, age: downFor(nwsFeedLastOk?.[feed]),
  }));
  // The US alerts by zone and county come from a request of their own.
  const ageMs = pullAgeMs(nwsGeneratedUtc);
  if (zoneAlertsDown() && !down.includes("nws") && ageMs !== null && ageMs <= NWS_LIVE.maxAgeMs) {
    issues.push(t("age.feedDown", { name: t("feed.us"), age: "" }));
  }
  return issues;
}

function renderNwsAge() {
  if (!nwsGeneratedUtc) return;
  const el = document.getElementById("nwsAge");
  if (!el) return;
  const { short, abs } = relAge(nwsGeneratedUtc);
  const issues = nwsIssues();
  el.textContent = issues.length ? `${short} · ${issues.join(", ")}` : short;
  el.title = abs + t("age.nwsTip") + (issues.length ? t("age.degradedTip") : "");
  el.className = `legend-age legend-age--${chipLevel(pullAgeMs(nwsGeneratedUtc), 60 * 60_000, NWS_LIVE.maxAgeMs, issues.length > 0)}`;
}

function renderLiveAge() {
  if (!liveGeneratedUtc) return;
  const { short, abs } = relAge(liveGeneratedUtc);
  const ageMs = pullAgeMs(liveGeneratedUtc);
  for (const id of ["smokeAge", "wildfireAge", "incidentAge"]) {
    const el = document.getElementById(id);
    if (!el) continue;
    const issues = CHIP_FEEDS[id]
      .map(f => feedIssue(f, liveFeedStatus?.[f] ?? "ok", liveFeedLastOk?.[f]))
      .filter((s): s is string => s !== null);
    el.textContent = issues.length ? `${short} · ${issues.join(", ")}` : short;
    el.title = abs + t("age.fireTip") + (issues.length ? t("age.degradedTip") : "");
    // Cron misses of 1–3h are routine and VIIRS obs are hours old anyway — the
    // chip stays fresh for 3 h.
    el.className = `legend-age legend-age--${chipLevel(ageMs, 180 * 60_000, WILDFIRE_LIVE.maxAgeMs, issues.length > 0)}`;
  }
  for (const id of ["smokeDataTimestamp", "wildfireDataTimestamp", "incidentDataTimestamp"]) {
    const el = document.getElementById(id);
    // The pull time replaces the "loading…" placeholder; a language change
    // must not put the placeholder back.
    if (el) { el.removeAttribute("data-i18n"); el.textContent = abs; }
  }
}

// Register live-data listener and refresh interval once at module load.
// Hoisted outside buildLegends() to prevent stacking multiple listeners/intervals
// when buildLegends() is called multiple times (init + reset).
on('layer:data', ({ id }) => {
  if (id === "wildfire-live") {
    ({ generatedUtc: liveGeneratedUtc, feedStatus: liveFeedStatus, feedLastOk: liveFeedLastOk } = liveFeed(id));
    renderLiveAge();
  } else if (id === "nws-alerts") {
    ({ generatedUtc: nwsGeneratedUtc, feedStatus: nwsFeedStatus, feedLastOk: nwsFeedLastOk } = liveFeed(id));
    renderNwsAge();
  }
});
on('nws-zones:settled', renderNwsAge);
setInterval(() => { renderLiveAge(); renderNwsAge(); }, 60_000);

// Grid Operations' fuel colours: the legend rows EIA-930's sources fold into
// (ba-graph.ts SOURCE_FUEL), in legend order; a key, not a filter.
const GRID_FUELS = new Set(Object.values(SOURCE_FUEL));
function buildGridOpsFuelItems() {
  const host = document.getElementById("gridOpsFuelItems");
  if (host) host.innerHTML = FUEL_LEGEND.filter(f => GRID_FUELS.has(f.id)).map(f =>
    `<div class="legend-item"><span class="legend-swatch" style="background:${f.color}"></span><span>${escapeHtml(f.label)}</span></div>`).join("");
}

// The region shading's key, for the hour shown. The card opens when the shown
// grouping becomes the WECC region one, on a window wide enough to keep the map.
let zoneKeyOn = false;
function renderGridZoneKey(s: GridShown | null = gridShown()) {
  const host = document.getElementById("gridOpsZoneItems");
  if (!host) return;
  const show = !!s && s.group === "zone";
  host.hidden = !show;
  if (s) {
    if (show && !zoneKeyOn && window.innerWidth > 640) openCard(host.closest("[data-collapsible]"));
    zoneKeyOn = show;
  }
  if (!show) { host.innerHTML = ""; return; }
  host.innerHTML = zoneKey(zoneNodes(s)).map(({ region, color, zones }) => {
    const lines = zones.map(z => ({ label: z.label, codes: z.codes.join(", ") }));
    const alone = lines.length === 1 && lines[0].label === region;
    const head = alone ? `${region}: ${lines[0].codes}` : region;
    return `<div class="legend-item"><span class="legend-swatch gridops-zone-swatch" style="background:${color}"></span><span>${escapeHtml(head)}</span></div>`
      + (alone ? "" : lines.map(l => `<div class="gridops-zone">${escapeHtml(`${l.label}: ${l.codes}`)}</div>`).join(""));
  }).join("") + `<div class="gridops-zone-note">${escapeHtml(t("gridOps.keyShaded"))}</div>`;
}
onGridPaint(renderGridZoneKey);

function openCard(card: Element | null) {
  card?.classList.remove("collapsed");
  const btn = card?.querySelector(".collapse-btn");
  btn?.setAttribute("aria-expanded", "true");
  if (btn) btn.textContent = "▾";
}

/** Switch one bucket of a legend on, on the map and in the card. The caller commits ('url:write'). */
export function showLegendBucket(key: string, bucketId: string) {
  const cfg = LEGEND_FILTERS_BY_KEY[key];
  const active = state.legendFilters[key];
  if (!cfg || !active || active.has(bucketId) || !cfg.buckets.some(b => b.id === bucketId)) return;
  active.add(bucketId);
  cfg.apply();
  buildLegendSection(cfg);
}

export function buildLegends() {
  for (const cfg of LEGEND_FILTERS) buildLegendSection(cfg);
  buildGridOpsFuelItems();
  renderGridZoneKey();
  updateLegends();
}

// Every layer switch (visibility.ts's setLayerVisibility) re-runs the show/hide pass.
on('layer:visibility', () => { renderGridZoneKey(); updateLegends(); });

interface LegendRow { el: string; show: () => boolean; colorKey?: () => boolean }

// Hand rows, for the cards no facet record places: facets that name no layers,
// and cards that are not facets.
export const LEGEND_VISIBILITY: LegendRow[] = [
  { el: "voltageLegend",    show: () => LAYERS.some(l => l.voltageLayer  && state.layerVisibility[l.id]) },
  { el: "linePlacementLegend", show: () => !!state.layerVisibility["osm-transmission-lines"] || !!state.layerVisibility["hifld-transmission-lines"] },
  { el: "fuelLegend",       show: () => LAYERS.some(l => l.fuelLayer     && state.layerVisibility[l.id]) },
  { el: "sectorLegend",     show: () => !!state.layerVisibility["eia-generators"] },
  { el: "whpLegend",             show: () => !!state.layerVisibility["usfs-wildfire-potential"] },
  { el: "smokeLiveLegend",        show: () => !!state.layerVisibility["wildfire-smoke"] },
  { el: "wildfireLiveLegend",    show: () => !!state.layerVisibility["wildfire-live"] },
  { el: "incidentLegend",        show: () => !!state.layerVisibility["wildfire-incidents"] },
  { el: "odinLegend",            show: () => !!state.layerVisibility["odin-outages"] },
  { el: "femaNriLegend",         show: () => !!state.layerVisibility["fema-nri"] },
  { el: "routeConstraintsLegend", show: () => !!state.layerVisibility["route-constraints"] },
  { el: "radarLegend",           show: () => !!state.layerVisibility["nexrad-radar"] },
  { el: "weatherLegend",         show: () => !!state.layerVisibility["weather-live"] },
  { el: "gridOpsLegend",         show: () => LAYERS.some(l => l.gridOpsLayer && state.layerVisibility[l.id]) },
];

// One row per facet whose record names layers: shown when one of them is on.
// `colorKey`: for a card that colours the lines in one colour-by mode, whether
// that mode is current; otherwise its swatches dim (it stays a filter).
const FACET_VISIBILITY: LegendRow[] = FACETS.flatMap(({ key, layerRef, mapLayerIds }, i) => {
  if (!layerRef && !mapLayerIds) return [];
  const ids = LAYERS
    .filter(l => layerRef ? l.id === layerRef : l.mapLayerIds.some(m => mapLayerIds!.includes(m)))
    .map(l => l.id);
  const colorKey = Object.values(OGF_COLOR_BY).includes(key)
    ? () => OGF_COLOR_BY[state.ogfColorBy] === key
    : Object.values(WESTTEC_COLOR_BY).includes(key)
    ? () => WESTTEC_COLOR_BY[state.westtecColorBy] === key
    : undefined;
  return [{ el: LEGEND_FILTERS[i].legendId, show: () => ids.some(id => state.layerVisibility[id]), colorKey }];
});

export function updateLegends() {
  let anyShown = renderRasterRampLegends();
  refreshWeatherRampBlock();
  for (const { el, show, colorKey } of [...LEGEND_VISIBILITY, ...FACET_VISIBILITY]) {
    const visible = show();
    if (visible) anyShown = true;
    const node = document.getElementById(el);
    if (node) node.hidden = !visible;
    if (node && colorKey) node.classList.toggle("legend--not-color-key", !colorKey());
  }
  if (updateWildfireLegends()) anyShown = true;

  const container = document.getElementById("legendContainer");
  // The route planner's card (ui-route.ts) and a template's county overlay card
  // (../county-overlay.ts) live here too and keep the container shown.
  if (container) container.hidden = !anyShown && !container.querySelector(":scope > .rp-legend:not([hidden]), :scope > .tpl-overlay-legend");
}
