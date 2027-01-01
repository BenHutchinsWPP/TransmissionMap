// ─── Popup system ─────────────────────────────────────────────────────────────
// Role: map-click popups. Owns click priority (CLICKABLE_LAYERS, pinned by
//       src/registry/registry.test.ts), the hover cursor, and rendering: the
//       feature popup, the disambiguation picker and edit mode's copy popups.
//       Which of those a click gets is decided by click-resolve.ts's pure
//       resolveHits(); the HTML body comes from popup-format.ts.
//       While the wildfire Past view is open (ui/line-open.ts pastOpen), a view-mode
//       click on a fire stretch or an OSM transmission line opens the drawer's Line
//       tab on it instead, unless a point is under the tap.
// Deps: state, src/registry (LAYERS — clickPriority), src/registry/feature-name.ts
//       (featureName — a picker row's and the copy popup's name), click-resolve.ts,
//       user-data/copy-mode.ts (copyMode), lines/line-read.ts, lines/line-copy.ts,
//       user-data/copy-rows.ts and user-data/copy-fit.ts (all four dynamic),
//       popup-format.ts, popup-wildfire.ts + ui/grid-copy.ts (a fire popup's and a Wildfire board flame's
//       "Copy summary"; the flame's record is also what lights its stretch), map-input.ts (onMapTap/onMapHover), hover.ts,
//       user-data, layers/map-layers-wecc.ts (clearWeccHighlight), icons.ts,
//       layers/near-stretch.ts (a fire popup lights its stretch of line until it closes),
//       popup-earlier-fires.ts (a fire popup's "Earlier fires here"; its link opens ui/wildfire-open.ts, dynamic),
//       state-bus.ts ('layer:visibility': a tapped feature's outline goes with its
//       layer), measure.ts (updateMeasureReadout, after that clears the info line),
//       feature-id.ts + ui/table-open.ts (the popup's "Show in table" for a
//       queryable layer's feature; the table itself is a lazy chunk),
//       a tap on a Proximity point (px-points) is the Proximity tab's, not a popup's;
//       toolOwnsTap(e) tells other tap subscribers (grid-ops.ts) a tool owns the tap;
//       services/service-spec.ts (SERVICE_LAYER_PREFIX — linked services' layers are clickable);
//       @maplibre/maplibre-gl-style-spec (picker swatches) is a lazy chunk,
//       fetched on the first multi-feature click; src/units.ts (fmtDistance).
//       A feature of a layer with GeoParquet (LayerDef.data.analysis) gets a
//       Copy to My Data button from the lazy lines/ chunk (line-read.ts lookup,
//       line-copy.ts) once one IDX read lands, plus its exact length when it is a line
//       and Line tools (the drawer's Line tab, ui/line-open.ts) when the layer is in the
//       transmission group: the popup renders first, a later
//       click (popupToken) drops a stale answer, and nothing is added when the
//       files are not there. A feature of a tiled point layer with a columns file gets
//       Copy at once (user-data/copy-rows.ts: its max-zoom point; user-data/copy-mode.ts
//       says which layers those are). Edit mode copies both
//       through the same chunks (resolveHits' `copy-tiled`); an analysis owner counts as
//       copyable there only once a one-time probe of the files answered yes (the first
//       edit-mode click awaits it), otherwise it turns into the "can't copy" note. A
//       GeoJSON layer with `data.analysis` (the region layers) copies from the files too
//       once they answered. Every other edit-mode copy of a GeoJSON layer with a stable id
//       takes the feature from the loaded source data (state.sourcesData) by its id, never
//       the hit-test's tile piece; with no source data or id it shows the "can't copy" note.

import * as maplibregl from 'maplibre-gl';
import { LAYERS } from '../src/registry/index.js';
import { featureName } from '../src/registry/feature-name.js';
import { copyMode } from './user-data/copy-mode.js';
import { type MapGeoJSONFeature } from 'maplibre-gl';
import { state } from './state.js';
import { on } from './state-bus.js';
import { updateMeasureReadout } from './measure.js';
import { highlightLine, clearLineHighlight, hoverFillIds } from './hover.js';
import { highlightUserFeature, highlightedFeature, clearUserHighlight, copyFeatureToMyData } from './user-data/user-data.js';
import { buildPopupHtml, LINE_LENGTH_SLOT } from './popup-format.js';
import { wildfireSummary, boardFire, BOARD_LAYER } from './popup-wildfire.js';
import { earlierFires } from './popup-earlier-fires.js';
import { copyText } from './ui/grid-copy.js';
import { fmtDistance } from '../src/units.js';
import { clearWeccHighlight } from './layers/map-layers-wecc.js';
import { resolveHits, hitLit } from './click-resolve.js';
import { selectNearStretch, clearNearStretch } from './layers/near-stretch.js';
import { ICON_SVG } from './icons.js';
import { escapeHtml } from './utils/utils.js';
import { t } from '../src/i18n/index.js';
import { onMapTap, onMapHover, onMapPointLeave, tapBox, type MapPointerEvent } from './map-input.js';
import { featureId } from './feature-id.js';
import { layerSourceId } from './layers/layer-source.js';
import { openTable } from './ui/table-open.js';
import { openLineTools, pastOpen } from './ui/line-open.js';
import { SERVICE_LAYER_PREFIX } from './services/service-spec.js';

function showCopyPopup(lngLat: maplibregl.LngLat, f: MapGeoJSONFeature) {
  const name = featureLabel(f);
  // A tiled feature, or a GeoJSON feature of a layer whose geometry files have answered, copies from the files.
  const owner = f.sourceLayer || copyableTiled(f) ? tiledOwner(f) : undefined;
  state.popup!.setLngLat(lngLat)
    .setHTML(`<div class="copy-popup">
        <div class="copy-popup-name">${escapeHtml(name)}</div>
        <button type="button" class="copy-popup-btn">${escapeHtml(t('popup.copyToMyData'))}</button>
      </div>`)
    .addTo(state.map!);
  const btn = state.popup!.getElement()?.querySelector<HTMLButtonElement>('.copy-popup-btn');
  btn?.addEventListener('click', () => {
    if (owner) { void copyTiled(owner.id, f, btn); return; }
    const own = ownerOf(f);
    if (own?.data?.kind === 'geojson' && copyMode(own.id) !== 'none') { void copyFromSource(own, f, btn); return; }
    const r = copyFeatureToMyData(f);
    if (r.saved) { state.popup!.remove(); return; }
    // The save failed: nothing was kept, so the button offers the file instead.
    const chars = JSON.stringify(r.feature).length;
    void import('./user-data/copy-fit.js').then(m => {
      btn.disabled = false;
      m.showCopyResult(btn, { ...m.toDownload([r.feature], null, f.layer.id, chars), storageFull: true });
    });
  }, { once: true });
}

// ─── Tiled features with exact geometry: length, copy, Line tools (lines/ chunk) ──
// Bumped by every click and every rendered popup, so a lookup that lands after
// the visitor moved on is dropped.
let popupToken = 0;

type Owner = (typeof LAYERS)[number];
const ownerOf = (f: { layer: { id: string } }): Owner | undefined => LAYERS.find(l => l.mapLayerIds.includes(f.layer.id));

/** The layer of `f` when it has GeoParquet geometry files (LayerDef.data.analysis). */
function analysisOwner(f: { layer: { id: string } }) {
  const owner = ownerOf(f);
  return owner?.data?.analysis ? owner : undefined;
}

/** The layer of `f` when it is a tiled point layer with a columns file: its copy needs no unpublished file. */
function pointOwner(f: { layer: { id: string } }) {
  const owner = ownerOf(f);
  return owner && copyMode(owner.id) === 'point' ? owner : undefined;
}

const tiledOwner = (f: MapGeoJSONFeature) => analysisOwner(f) ?? pointOwner(f);

// Whether each analysis layer's files answered, learned by one probe before the first edit-mode
// click resolves: until a layer answers yes its tiled features count as not copyable there, so a
// host without the files keeps the direct GeoJSON copy and shows no new picker.
const analysisReady = new Map<string, boolean>();
let analysisProbed = false;
let probing: Promise<void> | null = null;

/** One probe at a time: clicks while it runs share it. */
function probeAnalysis(): Promise<void> {
  probing ??= runProbe().finally(() => { probing = null; });
  return probing;
}

async function runProbe() {
  try {
    const m = await import('./lines/line-read.js');
    const settled = await Promise.all(LAYERS.filter(l => l.data?.analysis).map(async l => {
      const r = await m.lineDataset(l.id);
      if (r.ok) analysisReady.set(l.id, true);
      else if (r.reason === 'unavailable') analysisReady.set(l.id, false);
      return r.ok || r.reason === 'unavailable';
    }));
    analysisProbed = settled.every(Boolean);   // offline or timed out: asked again on the next edit-mode click
  } catch { /* the lines chunk did not load: nothing analysis-backed is copyable this click */ }
}

/** Test support: forget what the edit-mode probe learned. */
export function resetAnalysisProbe() { analysisReady.clear(); analysisProbed = false; probing = null; }

const copyableTiled = (f: MapGeoJSONFeature) => {
  const a = analysisOwner(f);
  return a ? analysisReady.get(a.id) === true : !!pointOwner(f);
};

function popupContent() {
  return state.popup?.getElement()?.querySelector('.maplibregl-popup-content') ?? null;
}

function copyButton(owner: Owner, f: MapGeoJSONFeature) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'popup-table-btn popup-copy-btn';
  btn.textContent = t('popup.copyToMyData');
  btn.addEventListener('click', () => void copyTiled(owner.id, f, btn), { once: true });
  return btn;
}

function addLineExtras(f: MapGeoJSONFeature, token: number) {
  const owner = analysisOwner(f);
  const id = owner ? featureId(owner.id, f) : undefined;
  if (!owner) {
    const point = pointOwner(f);
    const content = popupContent();
    if (point && content && featureId(point.id, f) !== undefined) content.append(copyButton(point, f));
    return;
  }
  if (id === undefined) return;
  void import('./lines/line-read.js')
    .then(m => m.lookup(owner.id, id))
    .then(got => {
      const content = popupContent();
      if (!got.ok || token !== popupToken || !state.popup?.isOpen() || !content) return;
      const isLine = got.result.geometry !== 'polygon';
      const slot = content.querySelector<HTMLElement>('.' + LINE_LENGTH_SLOT);
      if (slot && isLine) {
        const key = Object.assign(document.createElement('span'), { className: 'popup-key', textContent: t('popup.length') });
        const val = Object.assign(document.createElement('span'), { className: 'popup-val', textContent: fmtDistance(got.result.length_km * 1000) });
        slot.replaceChildren(key, ' ', val);
        slot.hidden = false;
      }
      content.append(copyButton(owner, f));
      if (isLine && owner.group === 'transmission') {
        const tools = document.createElement('button');
        tools.type = 'button';
        tools.className = 'popup-table-btn popup-line-tools-btn';
        tools.textContent = t('line.tools');
        tools.addEventListener('click', () => {
          const properties = JSON.parse(JSON.stringify(f.properties ?? {})) as Record<string, unknown>;
          state.popup?.remove();
          void openLineTools({ layerId: owner.id, fid: id, properties }, state.map?.getCanvas());
        });
        content.append(tools);
      }
    })
    .catch(() => { /* the lines chunk did not load (offline): the popup stays as it is */ });
}

/** A GeoJSON layer's feature from the loaded source data, by its id: the exact geometry, as the
 *  table copies it. The hit-test's piece of `f` is a tile of it and is never copied. */
async function copyFromSource(owner: Owner, f: MapGeoJSONFeature, btn: HTMLButtonElement) {
  const id = featureId(owner.id, f);
  const data = state.sourcesData[layerSourceId(owner.id)] as GeoJSON.Feature[] | undefined;
  const source = id === undefined ? undefined : data?.find(x => featureId(owner.id, x) === id);
  if (!source) { showNotCopyablePopup(state.popup!.getLngLat()); return; }
  btn.disabled = true;
  btn.textContent = t('line.copying');
  try {
    const r = await (await import('./user-data/copy-rows.js')).copyRows(owner.id,
      [{ id: id!, props: { ...source.properties }, feature: source }], undefined, undefined, true);
    (await import('./user-data/copy-fit.js')).showCopyResult(btn, r, true, 'feature', owner.id);
  } catch {
    btn.textContent = t('line.copyFailed', { reason: t('copy.reason.offline') });
  }
}

async function copyTiled(layerId: string, f: MapGeoJSONFeature, btn: HTMLButtonElement) {
  const id = featureId(layerId, f);
  if (id === undefined) return;
  btn.disabled = true;
  btn.textContent = t('line.copying');
  const properties = JSON.parse(JSON.stringify(f.properties ?? {})) as Record<string, unknown>;
  const geometry = JSON.parse(JSON.stringify(f.geometry)) as GeoJSON.Geometry;
  const noun = geometry.type.includes('Line') ? 'line' : 'feature';
  try {
    const fit = await import('./user-data/copy-fit.js');
    let r;
    if (LAYERS.find(l => l.id === layerId)?.data?.analysis) {
      r = await (await import('./lines/line-copy.js')).copyLines(layerId, [{
        fid: id, mapLayerId: f.layer.id, properties, tileGeometry: geometry,
      }]);
      // No files on this host: the edit-mode copy is the tiled "can't copy" note after all.
      if (r.kind === 'refused' && r.reason === 'unavailable' && btn.isConnected && state.popup) {
        analysisReady.set(layerId, false);
        showNotCopyablePopup(state.popup.getLngLat());
        return;
      }
    } else {
      r = await (await import('./user-data/copy-rows.js')).copyRows(layerId,
        [{ id, props: properties, feature: { type: 'Feature', geometry, properties } }], undefined, state.map?.getZoom());
    }
    fit.showCopyResult(btn, r, true, noun, layerId);
  } catch {
    btn.textContent = t('line.copyFailed', { reason: t(noun === 'line' ? 'line.reason.offline' : 'copy.reason.offline') });
  }
}


function showNotCopyablePopup(lngLat: maplibregl.LngLat) {
  state.popup!.setLngLat(lngLat)
    .setHTML(`<div class="copy-popup">
        <div class="copy-popup-note">${escapeHtml(t('popup.tiledCannotCopy'))}</div>
      </div>`)
    .addTo(state.map!);
}

async function showEditPicker(lngLat: maplibregl.LngLat, features: MapGeoJSONFeature[]) {
  if (!await swatchesReady()) return;
  const rows = features.map((f, i) =>
    `<button type="button" class="feat-pick-btn" data-i="${i}">${featureSwatch(f)}${escapeHtml(featureLabel(f))}</button>`
  ).join('');
  state.popup!.setLngLat(lngLat)
    .setHTML(`<div class="feat-picker">
        <div class="feat-picker-head">${escapeHtml(t('popup.featuresHere', { count: features.length }))}</div>
        <div class="feat-picker-list">${rows}</div>
      </div>`)
    .addTo(state.map!);
  state.popup!.getElement()?.querySelectorAll<HTMLButtonElement>('.feat-pick-btn')
    .forEach(btn => btn.addEventListener('click', () => {
      showCopyPopup(lngLat, features[Number(btn.dataset.i)]);
    }));
}

// Click hit-test priority for style layers that are built (by nws-zone-join.ts)
// but whose LayerDef carries no mapLayerIds entry for them, so the registry has
// nowhere to hang a clickPriority.
export const UNOWNED_CLICKABLE: Record<string, number> = {
  // Feature-state-joined choropleths built outside any mapLayerIds array.
  "nws-zone-fill": 600,
  "nws-county-fill": 590,
};

// All clickable MapLibre layer IDs, derived from every LayerDef.clickPriority
// plus UNOWNED_CLICKABLE and sorted by descending priority — that order is
// what queryRenderedFeatures uses below, so it decides both which feature a
// click resolves to and the disambiguation picker's row order.
// >>> ADD-LAYER: clickable-layers — see docs/adding-a-layer.md §10
const CLICK_PRIORITY: Record<string, number> = { ...UNOWNED_CLICKABLE };
for (const layer of LAYERS) {
  if (layer.clickPriority) Object.assign(CLICK_PRIORITY, layer.clickPriority);
}
export const CLICKABLE_LAYERS = Object.keys(CLICK_PRIORITY)
  .sort((a, b) => CLICK_PRIORITY[b] - CLICK_PRIORITY[a]);

// Layers that earn a pointer cursor but are not popup targets — their click
// does something else (the datacenter cluster zooms in). They ride along in the
// shared hit-test below rather than registering their own mouse delegates.
const CURSOR_ONLY_LAYERS = ["osm-dc-clusters"];

// Switched-off layers are dropped here, not after the query. Style
// .queryRenderedFeatures marks a source as included for every layer id handed
// to it regardless of visibility, and each included source projects the query
// box separately — under 3D terrain that is a ray walk over the DEM per
// corner, so an all-layers list makes one click pay for a sweep per source. A hidden layer has nothing clickable in it either way.
function activeClickableLayers() {
  if (!state.map) return [];
  const userLayerIds = state.userLayers.flatMap(l =>
    [l.id + "-circle", l.id + "-line", l.id + "-fill"]);
  const serviceLayerIds = state.services.flatMap(s =>
    ["-circle", "-line", "-fill"].map(x => SERVICE_LAYER_PREFIX + s.id + x));
  return [...userLayerIds, ...serviceLayerIds, ...CLICKABLE_LAYERS].filter(id =>
    state.map!.getLayer(id) && state.map!.getLayoutProperty(id, "visibility") !== "none");
}

function tryHighlightLine(feature: MapGeoJSONFeature) {
  return !feature.layer.id.startsWith("user-") &&
         highlightLine(feature.layer.id, feature.properties || {});
}

// Both halves of a double tap arrive as taps — the measure tool builds on that —
// and the second lands a pixel or two off the first. Picking a feature is a
// single decision either way, so the pair resolves to one: without this, an
// empty second tap would call popup.remove() on what the first tap just opened.
const DOUBLE_TAP_MS = 350;
let lastTapAt = -Infinity;

// The route pane claims a tap on a hole in its similar-cost areas (it pins a cell card);
// a claimed tap opens no feature popup. Set by ui-route.ts, asked here so the order of the
// two tap subscribers does not matter.
let routeTapClaims: ((e: MapPointerEvent) => boolean) | null = null;
export function setRouteTapClaims(fn: ((e: MapPointerEvent) => boolean) | null) { routeTapClaims = fn; }

// A tool holds the tap: the measure tool, the route pane's pick / inspect, or a tap it claims.
const toolHoldsTap = (e: MapPointerEvent) =>
  !!(state.measure.active || state.routePick || state.routeInspect || routeTapClaims?.(e));
/** Whether a tool owns this tap — one of the above, or edit mode (whose taps copy
 *  features) — so a panel such as the Grid Ops tab (grid-ops.ts) does not open on it. */
export function toolOwnsTap(e: MapPointerEvent): boolean {
  return toolHoldsTap(e) || state.editMode === 'edit';
}

/** MapboxDraw is sketching or editing a shape: a click places a vertex, it does not pick a feature. */
const drawing = () => {
  const mode = state.draw?.getMode();
  return !!mode && mode !== 'simple_select' && mode !== 'static';
};

function onMapClick(e: MapPointerEvent) {
  if (toolHoldsTap(e)) return;
  if (!state.map || !state.popup) return;
  // A tap on a Proximity point focuses its table row (ui/proximity/proximity-map.ts), not a feature popup.
  if (state.map.getLayer('px-points') && state.map.queryRenderedFeatures(tapBox(e), { layers: ['px-points'] }).length) return;
  const at = performance.now();
  if (at - lastTapAt < DOUBLE_TAP_MS) return;
  lastTapAt = at;
  popupToken++;
  const activeLayers = activeClickableLayers();
  if (!activeLayers.length) {
    if (!drawing()) resolveClick(e, []);
    return;
  }

  const box = tapBox(e);

  // Edit mode: click any feature (including user loaded layers) to get a Copy button.
  if (state.editMode === 'edit') {
    // While MapboxDraw is sketching a new shape or editing an existing one's
    // vertices, a click is placing/dragging a vertex, not picking a feature to
    // copy — the copy popup would otherwise pop up on top of the in-progress shape.
    if (drawing()) return;
    // The first click on an analysis-backed feature waits for the one-time probe of the geometry files
    // (copyableTiled reads its answer); any other click resolves at once.
    const features = state.map.queryRenderedFeatures(box, { layers: activeLayers });
    if (!analysisProbed && features.some(f => analysisOwner(f))) {
      // The features under the tap are taken now. The answer is dropped when another click came first, edit mode
      // was left, a tool took over, or a shape is being drawn.
      const token = popupToken;
      void probeAnalysis().then(() => {
        if (token === popupToken && state.editMode === 'edit' && !toolHoldsTap(e) && !drawing()) resolveClick(e, features);
      });
      return;
    }
    resolveClick(e, features);
    return;
  }
  resolveClick(e, state.map.queryRenderedFeatures(box, { layers: activeLayers }));
}

const OSM_LINES = 'osm-transmission-lines';

/** The Past view's click on a line: the Line tab with its fire history. A fire stretch wins over a plain
 *  line, both over polygons; false, and nothing done, for a point under the tap or no such line. */
function openPastLine(features: MapGeoJSONFeature[]): boolean {
  const lit = features.filter(hitLit);
  if (lit.some(f => f.geometry?.type === 'Point' || f.geometry?.type === 'MultiPoint')) return false;
  const stretch = lit.find(f => f.layer.id === 'fire-history-lines-stretch');
  const line = stretch ?? lit.find(f => ownerOf(f)?.id === OSM_LINES);
  const p = line?.properties ?? {};
  const fid: string | number | undefined = stretch ? p.line_id : line && featureId(OSM_LINES, line);
  if (fid === undefined || fid === null) return false;
  const properties = stretch ? { name: p.line, nominal_kv: p.nominal_kv, operator: p.operator }
    : JSON.parse(JSON.stringify(p)) as Record<string, unknown>;
  state.popup!.remove();
  clearUserHighlight(); clearLineHighlight(); clearWeccHighlight();
  void openLineTools({ layerId: OSM_LINES, fid, properties, fromPast: true }, state.map?.getCanvas());
  return true;
}

function resolveClick(e: MapPointerEvent, features: MapGeoJSONFeature[]) {
  if (!state.map || !state.popup) return;
  if (state.editMode !== 'edit' && !drawing() && pastOpen() && openPastLine(features)) return;
  const hit = resolveHits(features, state.editMode === 'edit' ? 'edit' : 'view', copyableTiled);
  switch (hit.kind) {
    case 'copy-picker':  void showEditPicker(e.lngLat, hit.features); return;
    case 'copy':
    case 'copy-tiled':   showCopyPopup(e.lngLat, hit.feature); return;
    case 'not-copyable': showNotCopyablePopup(e.lngLat); return;
    case 'picker':       void showFeaturePicker(e.lngLat, hit.features); return;
    case 'single':       renderFeature(e.lngLat, hit.feature); return;
    case 'none':
      state.popup.remove();
      if (state.editMode !== 'edit') { clearUserHighlight(); clearLineHighlight(); clearWeccHighlight(); }
  }
}

// The user-highlight outline a map tap drew: its registry layer and the feature.
// It is the tap's only while highlightedFeature is that feature.
let outline: { layer?: string; feature: GeoJSON.Feature } | null = null;

// A tapped feature's marks go with its layer (hover.ts does its own two).
function onLayerVisibility({ id, visible }: { id: string; visible: boolean }) {
  if (visible) return;
  if (id === 'wecc-paths') clearWeccHighlight();
  if (outline?.layer !== id || outline.feature !== highlightedFeature) return;
  clearUserHighlight();
  // clearUserHighlight() empties #featureInfo, which a running measurement owns.
  if (state.measure.active) updateMeasureReadout();
}

// The guess where featureName() has no answer: a feature without a name (an
// unnamed substation shows its operator) and user- and svc- layers, whose
// fields are unknown. First non-empty wins. "NAME" is the Census county name,
// shown with its STATE_NAME: a copied county or a linked county service has both.
const LABEL_FIELDS = ["name", "Name", "NAME", "label", "title", "plant_name",
  "operator", "pipeline", "comname", "unitname", "OWNER", "RROWNER", "zcta5"];

function featureLabel(f: MapGeoJSONFeature) {
  const p = f.properties || {};
  const guess = LABEL_FIELDS.find(k => p[k]);
  const name = featureName(f.layer.id, p)
    ?? (guess === "NAME" && p.STATE_NAME ? `${p.NAME}, ${p.STATE_NAME}` : guess && String(p[guess]));
  const mw = p.nameplate_mw ?? p.output_mw;
  if (name) return mw ? `${name} (${mw} MW)` : name;
  // Fallback: prettify the layer id (e.g. "eia-gen-circles" → "Eia Gen").
  return f.layer.id.replace(/-(circles|points|lines|fill|hv|lv|mv|unknown).*$/, "")
    .replace(/-/g, " ").replace(/\b\w/g, c => c.toUpperCase());
}

function renderFeature(lngLat: maplibregl.LngLat, f: MapGeoJSONFeature) {
  const gt = f.geometry?.type;
  const clipped = !!f.sourceLayer && gt !== "Point" && gt !== "MultiPoint";
  const layer = ownerOf(f)?.id;
  if (layer !== 'wecc-paths') clearWeccHighlight();
  clearUserHighlight();   // a picked My Data row gives its highlight up to the tap
  if (!tryHighlightLine(f)) {
    clearLineHighlight();
    // queryRenderedFeatures includes MapLibre-only class instances; keep only
    // JSON-safe GeoJSON fields before setData sends it to the worker.
    const plainFeature = JSON.parse(JSON.stringify({
      type: 'Feature',
      ...(f.id == null ? {} : { id: f.id }),
      properties: f.properties || {},
      geometry: f.geometry,
    })) as GeoJSON.Feature;
    highlightUserFeature(plainFeature, { info: !clipped });
    outline = { layer, feature: plainFeature };
  }

  // Feature-state-joined layers (ODIN outages) carry their data in f.state, not
  // f.properties — merge it in so the renderer sees both the tile attributes
  // (county NAME/STATE_NAME) and the joined numbers (out, n).
  const props = f.state && Object.keys(f.state).length
    ? { ...(f.properties || {}), ...f.state }
    : (f.properties || {});
  const html = buildPopupHtml(f.layer.id, props as Record<string, unknown>, f.id);
  const token = ++popupToken;
  if (html) {
    state.popup!.setLngLat(lngLat).setHTML(html).addTo(state.map!);
    const record = layer === 'wildfire-board' ? boardFire(props).record : props as Record<string, unknown>;
    selectNearStretch(layer, record);
    if (layer === 'wildfire-board' || FIRE_LAYERS.includes(f.layer.id)) addEarlierFires(record);
    addShowInTable(f);
    addCopySummary(f, props as Record<string, unknown>);
    addLineExtras(f, token);
  }
}

// A current fire's "Earlier fires here" (popup-earlier-fires.ts). Its link closes the popup and its click
// highlights and opens the Past view.
function addEarlierFires(record: Record<string, unknown>) {
  const content = state.popup!.getElement()?.querySelector('.maplibregl-popup-content');
  if (!content) return;
  const section = earlierFires(record, () => {
    state.popup?.remove();
    clearUserHighlight(); clearLineHighlight(); clearWeccHighlight();
    void import('./ui/wildfire-open.js').then(m => m.openWildfireView('past'));
  });
  if (section) content.append(section);
}

// A feature of a queryable layer (a field schema and a stable id) gets a
// "Show in table" button: the popup and its click highlights close, and the
// drawer opens on its layer with this row active (the table's highlight).
function addShowInTable(f: MapGeoJSONFeature) {
  const owner = LAYERS.find(l => l.mapLayerIds.includes(f.layer.id));
  if (!owner?.dataset || !owner.data?.id) return;
  const id = featureId(owner.id, f);
  const content = state.popup!.getElement()?.querySelector('.maplibregl-popup-content');
  if (id === undefined || !content) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'popup-table-btn';
  btn.textContent = t('table.open');
  btn.addEventListener('click', () => {
    state.popup?.remove();
    clearUserHighlight(); clearLineHighlight(); clearWeccHighlight();
    void openTable({ layerId: owner.id, focusId: id });
  });
  content.append(btn);
}

// A fire popup with line distances, a Wildfire board flame's, or that of either's copy in My Data, gets a
// "Copy summary" button. The text is built at the click, in the current units and language; a board fire's
// record is the one taken when the popup opened.
const FIRE_LAYERS: unknown[] = ['wildfire-perimeters-fill', 'wildfire-incidents-circle'];
function addCopySummary(f: MapGeoJSONFeature, props: Record<string, unknown>) {
  const src = f.layer.id.startsWith('user-') ? props.__src : f.layer.id;
  const content = state.popup!.getElement()?.querySelector('.maplibregl-popup-content');
  const board = src === BOARD_LAYER ? boardFire(props) : undefined;
  const summary = () => board ? wildfireSummary(board.record, board) : wildfireSummary(props);
  if (!(board || FIRE_LAYERS.includes(src)) || !content || summary() === null) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'popup-table-btn';
  btn.textContent = t('wf.copy');
  btn.addEventListener('click', () => {
    const text = summary();
    if (text !== null) copyText(text, () => { btn.textContent = t('wf.copied'); });
  });
  content.append(btn);
}

// Resolve a feature's rendered color by evaluating its layer's color paint
// expression against the feature. Returns a CSS color string, or null.
type ColorPaintProperty = 'circle-color' | 'line-color' | 'fill-color' | 'fill-extrusion-color';
const COLOR_PROP: Record<string, ColorPaintProperty> = {
  circle: 'circle-color', line: 'line-color',
  fill: 'fill-color', 'fill-extrusion': 'fill-extrusion-color',
};
// The style-spec expression engine only paints picker swatches, so it loads on
// the first picker. A tap made while it loads supersedes the one that asked.
// When the chunk cannot load (offline), the picker opens without swatches and
// the next picker tries again.
type CreateExpression = typeof import('@maplibre/maplibre-gl-style-spec').createExpression;
let createExpression: CreateExpression | null = null;
let createExpressionLoad: Promise<CreateExpression | null> | null = null;
async function swatchesReady(): Promise<boolean> {
  if (createExpression) return true;
  const tap = lastTapAt;
  createExpression = await (createExpressionLoad ??= import('@maplibre/maplibre-gl-style-spec')
    .then(({ createExpression }) => createExpression)
    .catch(() => { createExpressionLoad = null; return null; }));
  return tap === lastTapAt;
}

// createExpression's TS sig wants a full property spec; only `type` matters at runtime.
const COLOR_SPEC = { type: 'color', 'property-type': 'data-driven',
  transition: false, overridable: false } as unknown as Parameters<CreateExpression>[2];
function featureColor(f: MapGeoJSONFeature): string | null {
  const lt = state.map!.getLayer(f.layer.id)?.type;
  const prop = lt && COLOR_PROP[lt];
  if (!prop || !createExpression) return null;
  const raw = state.map!.getPaintProperty(f.layer.id, prop);
  if (raw == null) return null;
  const c = createExpression(raw, prop, COLOR_SPEC);
  if (c.result !== 'success') return null;
  // ponytail: color comes from our own style, not user input — safe to inline.
  return String(c.value.evaluate({ zoom: state.map!.getZoom() }, f as never));
}

// Symbol layers (generators, plant/natgas/pipeline points) use icon-image —
// resolve it per feature and inline the matching SVG from ICON_SVG.
function featureIcon(f: MapGeoJSONFeature): string | null {
  if (state.map!.getLayer(f.layer.id)?.type !== 'symbol') return null;
  const raw = state.map!.getLayoutProperty(f.layer.id, 'icon-image');
  if (raw == null) return null;
  let name: string;
  if (typeof raw === 'string') name = raw;
  else {
    if (!createExpression) return null;
    const c = createExpression(raw, 'icon-image');
    if (c.result !== 'success') return null;
    name = String(c.value.evaluate({ zoom: state.map!.getZoom() }, f as never));
  }
  const body = ICON_SVG[name];
  return body
    ? `<svg class="feat-sw-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${body}</svg>`
    : null;
}

// A little shape swatch: icon for symbol points, else dot/bar/square by geometry.
function featureSwatch(f: MapGeoJSONFeature): string {
  const icon = featureIcon(f);
  if (icon) return icon;
  const color = featureColor(f) || '#888';
  const gt = f.geometry?.type || '';
  const shape = /Line/.test(gt) ? 'line' : /Polygon/.test(gt) ? 'sq' : 'dot';
  return `<span class="feat-sw feat-sw-${shape}" style="background:${color}"></span>`;
}

// Multiple features under the cursor: list them, click one to drill in.
async function showFeaturePicker(lngLat: maplibregl.LngLat, features: MapGeoJSONFeature[]) {
  if (!await swatchesReady()) return;
  const rows = features.map((f, i) =>
    `<button type="button" class="feat-pick-btn" data-i="${i}">${featureSwatch(f)}${escapeHtml(featureLabel(f))}</button>`
  ).join('');
  state.popup!.setLngLat(lngLat)
    .setHTML(`<div class="feat-picker">
        <div class="feat-picker-head">${escapeHtml(t('popup.featuresHere', { count: features.length }))}</div>
        <div class="feat-picker-list">${rows}</div>
      </div>`)
    .addTo(state.map!);
  state.popup!.getElement()?.querySelectorAll<HTMLButtonElement>('.feat-pick-btn')
    .forEach(btn => btn.addEventListener('click', () => {
      renderFeature(lngLat, features[Number(btn.dataset.i)]);
    }));
}

export function initPopups() {
  if (!state.map) return;
  // closeOnClick:false — we manage lifecycle in onMapClick (empty-tap removes the
  // popup), so one tap can never both open a popup and close it again.
  state.popup = new maplibregl.Popup({ closeButton: true, closeOnClick: false, maxWidth: "280px" });
  state.popup.on('close', clearNearStretch);

  onMapTap(onMapClick);
  on('layer:visibility', onLayerVisibility);

  // Cursor feedback: one hit-test per animation frame across every clickable
  // layer at once, rather than a per-layer mouseenter/mouseleave pair.
  // MapLibre's layer-scoped delegates each run their own queryRenderedFeatures
  // on every mousemove — 50-odd of them here — and under 3D terrain a query
  // projects its box onto the ground, a ray walk over the DEM per corner per
  // source. One shared query holds that to one per frame however many layers
  // are clickable.
  //
  // Querying everything together (rather than trusting the layer the delegate
  // fired for) is also what makes feature-state-joined layers behave: they
  // hit-test their transparent unlit features too, so with e.g. ODIN on, an
  // unlit county covers the whole map. hitLit() (click-resolve.ts) decides, and a lit feature
  // underneath an unlit polygon still gets the pointer.
  //
  // The hit-test is also skipped while the camera is in motion: a pointer
  // shape during a drag has nothing to report, and every frame is already
  // busy re-rendering the view. moveend runs the deferred one so the cursor
  // lands correct.
  let hoverPoint: [number, number] | null = null;
  let hoverFrame = 0;
  const updateCursor = () => {
    hoverFrame = 0;
    if (!state.map || !hoverPoint || state.routePick || state.map.isMoving()) return;
    // activeClickableLayers() and hoverFillIds() are already visibility-gated;
    // the cursor-only ids need the same treatment before joining them.
    const layers = [...new Set([...activeClickableLayers(), ...hoverFillIds(),
      ...CURSOR_ONLY_LAYERS.filter(id => state.map!.getLayer(id)
        && state.map!.getLayoutProperty(id, "visibility") !== "none")])];
    const lit = layers.length > 0 &&
      state.map.queryRenderedFeatures(hoverPoint, { layers }).some(hitLit);
    state.map.getCanvas().style.cursor = lit ? "pointer" : "";
  };
  const scheduleCursor = () => {
    if (!hoverFrame) hoverFrame = requestAnimationFrame(updateCursor);
  };
  onMapHover(e => {
    if (state.measure.active || state.routePick) return;
    hoverPoint = [e.point.x, e.point.y];
    scheduleCursor();
  });
  state.map.on("moveend", scheduleCursor);
  onMapPointLeave(() => {
    hoverPoint = null;
    if (!state.measure.active && !state.routePick) state.map!.getCanvas().style.cursor = "";
  });
}
