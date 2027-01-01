// ─── User data: layer management + My Data tab + selection highlight ──────────
// Deps: state, utils, feature-id, src/registry (LAYERS, featureName), user-data-geom, user-data-colors, user-data-store (the
// persistence store: key, hold-back, flush, drawn cache) (no back-imports from url-state)
// Exports the UserLayer type (state.userLayers); state.ts imports it type-only.
// Builds the one store over window.localStorage, with the "storage full" alert
// as its write-error handler.
// Every edit ends in one `commit()` (save + re-render the My Data tab),
// exported as `commitUserData()` for draw, import and the geocoder.
// `loadUserData()` restores without writing: layers mount without a commit, the
// drawings restore, and the tab renders once; a save held back until the read
// is flushed by the store afterwards.
// It also listens for other tabs: `onOtherTab()` runs the store's `sync()` when
// another tab saves and on return to the page, and `applyStored()` takes the
// payload over with no save, zoom or alert. The list render waits while a name
// field or colour menu is open in it (`renderWhenIdle()`).
// `restoreDrawnFeatures()` is called by `initDraw()` (user-data-draw.ts) once
// `state.draw` and its listeners exist, to replay the store's drawn features
// loaded before draw was ready; a stored feature MapboxDraw rejects is skipped,
// the rest restore.

import type { GeoJSONSource, FilterSpecification, LayerSpecification, MapGeoJSONFeature } from 'maplibre-gl';
import { state } from '../state.js';
import { ensureFeatureUid, ensureGeoJsonFeatureUids } from '../utils/utils-uid.js';
import { escapeHtml } from '../utils/utils.js';
import { collectCoords, coordsBounds, showFeatureInfo, clearFeatureInfo } from './user-data-geom.js';
import { drawnFeatureColor, colorPickerInner } from './user-data-colors.js';
import { t } from '../../src/i18n/index.js';
import { createUserDataStore, STORAGE_KEY, type StoredLayer, type UserDataPayload } from './user-data-store.js';
import { featureId } from '../feature-id.js';
import { LAYERS } from '../../src/registry/index.js';
import { featureName } from '../../src/registry/feature-name.js';

// ─── User-layer palette + threshold ──────────────────────────────────────────
const USER_LAYER_COLORS = [
  '#e74c3c', '#3498db', '#2ecc71', '#f39c12',
  '#9b59b6', '#1abc9c', '#e67e22', '#16a085',
];
// Files with at most this many features can be expanded to a per-feature list.
const USER_FEATURE_THRESHOLD = 20;

// One drawn or file-loaded layer in the My Data tab (state.userLayers).
export interface UserLayer {
  id: string;
  filename: string;
  geojson: GeoJSON.FeatureCollection;
  visible: boolean;
  color: string;
  expanded?: boolean;
}

const USER_SUBLAYER_SUFFIXES = ['-fill', '-line', '-circle', '-point-label', '-line-label'];

function addUserLayerToMap(layer: UserLayer) {
  const map = state.map;
  if (!map) return;
  const { id, geojson, color } = layer;
  map.addSource(id, { type: 'geojson', data: geojson });
  map.addLayer({
    id: id + '-fill', type: 'fill', source: id,
    filter: ['==', '$type', 'Polygon'] as FilterSpecification,
    paint: {
      'fill-color': ['coalesce', ['get', 'fill'], color] as unknown,
      'fill-opacity': ['coalesce', ['get', 'fill-opacity'], 0.25] as unknown,
    },
  } as LayerSpecification);
  map.addLayer({
    id: id + '-line', type: 'line', source: id,
    filter: ['in', '$type', 'LineString', 'Polygon'] as FilterSpecification,
    paint: {
      'line-color': ['coalesce', ['get', 'stroke'], color] as unknown,
      'line-width': ['coalesce', ['get', 'stroke-width'], 2] as unknown,
    },
  } as LayerSpecification);
  map.addLayer({
    id: id + '-circle', type: 'circle', source: id,
    filter: ['==', '$type', 'Point'] as FilterSpecification,
    paint: {
      'circle-color': ['coalesce', ['get', 'marker-color'], ['get', 'icon-color'], color] as unknown,
      'circle-radius': 5, 'circle-stroke-width': 1, 'circle-stroke-color': '#fff',
    },
  } as LayerSpecification);

  const nameExpr = ['coalesce', ['get', 'name'], ['get', 'Name'], ['get', 'label'], ['get', 'title'], ''] as unknown;
  const hasName  = ['!=', nameExpr, ''] as FilterSpecification;
  map.addLayer({
    id: id + '-point-label', type: 'symbol', source: id, minzoom: 3,
    filter: ['all', ['in', ['geometry-type'], ['literal', ['Point', 'MultiPoint']]], hasName] as FilterSpecification,
    layout: {
      'text-field': nameExpr,
      'text-font': ['Noto Sans Regular'],
      'text-variable-anchor': ['top', 'bottom'],
      'text-radial-offset': 0.9,
      'text-size': ['interpolate', ['linear'], ['zoom'], 8, 10, 14, 13, 18, 15] as unknown,
      'text-max-width': 8,
      'text-optional': true,
    },
    paint: { 'text-color': '#1a1a2e', 'text-halo-color': '#ffffff', 'text-halo-width': 1.5, 'text-halo-blur': 0.5 },
  } as LayerSpecification);
  map.addLayer({
    id: id + '-line-label', type: 'symbol', source: id, minzoom: 4,
    filter: ['all', ['in', ['geometry-type'], ['literal', ['LineString', 'MultiLineString']]], hasName] as FilterSpecification,
    layout: {
      'symbol-placement': 'line',
      'text-field': nameExpr,
      'text-font': ['Noto Sans Regular'],
      'text-size': ['interpolate', ['linear'], ['zoom'], 9, 9, 12, 11, 15, 13] as unknown,
      'symbol-spacing': 400,
      'text-max-angle': 30,
      'text-keep-upright': true,
      'text-optional': true,
      'text-allow-overlap': false,
    },
    paint: { 'text-color': color, 'text-halo-color': 'rgba(255,255,255,0.85)', 'text-halo-width': 2, 'text-halo-blur': 0.5 },
  } as LayerSpecification);

  // Pointer cursor comes from popup.ts's shared hit-test, which already folds
  // in every user layer's -fill/-line/-circle via activeClickableLayers().
}

function unmountLayer(id: string) {
  for (const suffix of USER_SUBLAYER_SUFFIXES) {
    if (state.map?.getLayer(id + suffix)) state.map.removeLayer(id + suffix);
  }
  if (state.map?.getSource(id)) state.map.removeSource(id);
}

export function removeUserLayer(id: string) {
  const idx = state.userLayers.findIndex(l => l.id === id);
  if (idx === -1) return;
  unmountLayer(id);
  state.userLayers.splice(idx, 1);
  commit();
}

function applyLayerVisibility(layer: UserLayer, visible: boolean) {
  layer.visible = visible;
  const viz = visible ? 'visible' : 'none';
  for (const suffix of USER_SUBLAYER_SUFFIXES) {
    if (state.map?.getLayer(layer.id + suffix)) {
      state.map.setLayoutProperty(layer.id + suffix, 'visibility', viz);
    }
  }
}

export function toggleUserLayerVisibility(id: string, visible: boolean) {
  const layer = state.userLayers.find(l => l.id === id);
  if (!layer) return;
  applyLayerVisibility(layer, visible);
  commit();
}

export function removeUserFeature(layerId: string, featureUid: string) {
  const layer = state.userLayers.find(l => l.id === layerId);
  if (!layer) return;
  layer.geojson.features = layer.geojson.features.filter(
    f => String(f.id) !== featureUid && String(f.properties?.__uid) !== featureUid
  );
  (state.map?.getSource(layerId) as GeoJSONSource)?.setData(layer.geojson);
  commit();
}

function zoomToUserLayer(layer: UserLayer) {
  const coords = layer.geojson.features.flatMap(f => collectCoords(f.geometry));
  const b = coordsBounds(coords);
  if (b) {
    state.map?.fitBounds([[b.minLng, b.minLat], [b.maxLng, b.maxLat]], { padding: 60, maxZoom: 14 });
  }
}

// ─── My Data tab rendering ────────────────────────────────────────────────────
export function renderMyDataTab() {
  _renderWait?.disconnect();
  const body = document.getElementById('myDataBody');
  if (!body) return;

  const frag = document.createDocumentFragment();

  if (state.userLayers.length > 0) {
    const sec = document.createElement('div');
    sec.className = 'my-data-section';
    sec.innerHTML = `<div class="section-title">${escapeHtml(t('mydata.loadedFiles'))}</div>`;
    for (const layer of state.userLayers) {
      try {
        sec.appendChild(buildFileRow(layer));
      } catch (err) {
        console.error('[MyData] buildFileRow error (layer:', layer.id,
                      'expanded:', layer.expanded, ')', err);
        layer.expanded = false;
        try { sec.appendChild(buildFileRow(layer)); } catch (_) { /* skip */ }
      }
    }
    frag.appendChild(sec);
  }

  const drawSec = document.createElement('div');
  drawSec.className = 'my-data-section';
  drawSec.innerHTML = `<div class="section-title">${escapeHtml(t('mydata.myDrawings'))}</div>`;
  const drawn = state.draw ? state.draw.getAll().features : [];
  if (drawn.length === 0) {
    drawSec.insertAdjacentHTML('beforeend',
      `<p class="my-data-empty">${escapeHtml(t('mydata.noDrawings'))}</p>`);
  } else {
    for (const f of drawn) {
      drawSec.appendChild(buildDrawnFeatureRow(f));
    }
  }
  frag.appendChild(drawSec);

  body.innerHTML = '';
  body.appendChild(frag);
}

// Renders now, or, while a name field or colour menu is open in the list, as
// soon as it is gone. Any other render of the list ends the wait.
let _renderWait: MutationObserver | null = null;

function renderWhenIdle() {
  const body = document.getElementById('myDataBody');
  if (!body?.querySelector('.my-feature-name-edit, .color-menu:not([hidden])')) { renderMyDataTab(); return; }
  _renderWait?.disconnect();
  _renderWait = new MutationObserver(renderWhenIdle);
  _renderWait.observe(body, { childList: true, subtree: true, attributeFilter: ['hidden'] });
}

function buildFileRow(layer: UserLayer) {
  const count = layer.geojson.features.length;
  const isSmall = count <= USER_FEATURE_THRESHOLD;
  const expandable = isSmall && count > 0;
  const expanded = expandable && !!layer.expanded;

  const wrap = document.createElement('div');
  wrap.className = 'my-file-row';
  wrap.dataset.layerId = layer.id;
  wrap.innerHTML = fileRowHeaderHtml(layer, count, expandable, expanded);
  if (expanded) wrap.appendChild(buildFileFeatureList(layer));
  return wrap;
}

function fileRowHeaderHtml(layer: UserLayer, count: number, expandable: boolean, expanded: boolean) {
  const caret = expandable
    ? `<button type="button" class="my-caret-btn"
               data-action="toggle-expand" data-layer-id="${escapeHtml(layer.id)}"
               title="${escapeHtml(expanded ? t('mydata.collapse') : t('mydata.expand'))}">
         <span class="my-caret${expanded ? ' my-caret--open' : ''}">▸</span>
       </button>`
    : '<span class="my-caret my-caret--empty"></span>';
  return `
    <div class="my-file-header">
      ${caret}
      <button class="my-vis-btn${layer.visible ? ' my-vis-btn--on' : ''}"
              data-action="toggle-layer" data-layer-id="${escapeHtml(layer.id)}"
              title="${escapeHtml(layer.visible ? t('mydata.hide') : t('mydata.show'))}" type="button">👁</button>
      <span class="my-file-name truncate" title="${escapeHtml(layer.filename)}">${escapeHtml(layer.filename)}</span>
      <span class="my-file-count">${escapeHtml(t('mydata.featCount', { count }))}</span>
      <button class="my-delete-btn" data-action="delete-layer" data-layer-id="${escapeHtml(layer.id)}"
              title="${escapeHtml(t('mydata.remove'))}" type="button">🗑</button>
    </div>`;
}

function buildFileFeatureList(layer: UserLayer) {
  const list = document.createElement('div');
  list.className = 'my-feature-list';
  for (const f of layer.geojson.features) {
    const uid = ensureFeatureUid(f, layer.id);
    list.insertAdjacentHTML('beforeend', fileFeatureRowHtml(layer, f, uid));
  }
  return list;
}

function fileFeatureRowHtml(layer: UserLayer, f: GeoJSON.Feature, uid: string) {
  const idx = layer.geojson.features.indexOf(f);
  const p = f.properties;
  const name = p?.name || p?.Name || (p && featureName(p.__src, p)) || p?.label
               || `${f.geometry?.type ?? 'Feature'} ${idx + 1}`;
  const active = state.userHighlightKey === fileKey(layer, uid) ? ' my-feature-row--active' : '';
  return `
        <div class="my-feature-row${active}">
          <span class="my-feature-name truncate" data-edit="file-feature"
                data-layer-id="${escapeHtml(layer.id)}"
                data-feature-uid="${escapeHtml(String(uid))}">${escapeHtml(String(name))}</span>
          <button class="my-delete-btn my-delete-btn--sm"
                  data-action="delete-feature"
                  data-layer-id="${escapeHtml(layer.id)}"
                  data-feature-uid="${escapeHtml(String(uid))}"
                  type="button" title="${escapeHtml(t('mydata.delete'))}">×</button>
        </div>`;
}

function buildDrawnFeatureRow(feature: GeoJSON.Feature) {
  const typeLabel = feature.geometry?.type ?? 'Feature';
  const name = feature.properties?.name || `${typeLabel} ${String(feature.id ?? '').slice(0, 6)}`;
  const fid = escapeHtml(String(feature.id ?? ''));
  const color = drawnFeatureColor(feature);
  const active = state.userHighlightKey === String(feature.id ?? '') ? ' my-feature-row--active' : '';
  const row = document.createElement('div');
  row.className = 'my-feature-row' + active;
  row.innerHTML = `
    <span class="color-picker" data-target="feature" data-feature-id="${fid}">${colorPickerInner(color)}</span>
    <span class="my-feature-name truncate" data-edit="drawn" data-feature-id="${fid}">${escapeHtml(name)}</span>
    <button class="my-delete-btn my-delete-btn--sm"
            data-action="delete-drawn"
            data-feature-id="${fid}"
            type="button" title="${escapeHtml(t('mydata.delete'))}">×</button>`;
  return row;
}

function startInlineEdit(span: HTMLElement) {
  if (span.dataset.editing) return;
  span.dataset.editing = '1';
  const original = span.textContent;
  const input = document.createElement('input');
  input.type = 'text';
  input.value = original;
  input.className = 'my-feature-name-edit';
  span.textContent = '';
  span.appendChild(input);
  input.focus();
  input.select();

  let committed = false;

  input.addEventListener('blur', () => {
    if (committed) return;
    committed = true;
    saveFeatureName(span, input.value.trim() || original);
  });

  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
    if (e.key === 'Escape') {
      e.preventDefault();
      committed = true;
      span.textContent = original;
    }
  });
}

function saveFeatureName(span: HTMLElement, newName: string) {
  if (span.dataset.edit === 'drawn') {
    if (state.draw?.get(span.dataset.featureId!)) {   // else deleted in another tab meanwhile
      state.draw.setFeatureProperty(span.dataset.featureId!, 'name', newName);
      state.draw.set(state.draw.getAll());
    }
  } else if (span.dataset.edit === 'file-feature') {
    const layer = state.userLayers.find(l => l.id === span.dataset.layerId);
    if (layer) {
      const uid = span.dataset.featureUid;
      const feat = layer.geojson.features.find(
        f => String(f.id) === uid || String(f.properties?.__uid) === uid
      );
      if (feat) {
        feat.properties = feat.properties ?? {};
        feat.properties.name = newName;
        (state.map?.getSource(layer.id) as GeoJSONSource)?.setData(layer.geojson);
      }
    }
  }
  commit();
}

// ─── Feature highlight ────────────────────────────────────────────────────────
// state.userHighlightKey is a drawing's Draw id, or fileKey() for a feature of a
// loaded file: another file's feature or a drawing can have the same uid. It holds
// the filename, since a file another tab changed is mounted again under a new layer id.
const fileKey = (layer: UserLayer | undefined, uid: unknown) => `${layer?.filename}/${uid}`;

/** The highlight key of a My Data row's name element. */
export const rowHighlightKey = (span: HTMLElement) =>
  span.dataset.edit === 'drawn' ? span.dataset.featureId ?? null
    : fileKey(state.userLayers.find(l => l.id === span.dataset.layerId), span.dataset.featureUid);

const EMPTY_HIGHLIGHT = { type: 'FeatureCollection' as const, features: [] as GeoJSON.Feature[] };

function ensureHighlightLayers() {
  if (!state.map || state.map.getSource('user-highlight')) return;
  state.map.addSource('user-highlight', { type: 'geojson', data: EMPTY_HIGHLIGHT });
  const lineLike = ['in', ['geometry-type'], ['literal', ['LineString', 'MultiLineString', 'Polygon', 'MultiPolygon']]] as FilterSpecification;
  const pointLike = ['in', ['geometry-type'], ['literal', ['Point', 'MultiPoint']]] as FilterSpecification;
  state.map.addLayer({
    id: 'user-highlight-casing', type: 'line', source: 'user-highlight',
    filter: lineLike,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#ffffff', 'line-width': 8, 'line-opacity': 0.9 },
  } as LayerSpecification);
  state.map.addLayer({
    id: 'user-highlight-line', type: 'line', source: 'user-highlight',
    filter: lineLike,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#3b82f6', 'line-width': 4 },
  } as LayerSpecification);
  state.map.addLayer({
    id: 'user-highlight-circle', type: 'circle', source: 'user-highlight',
    filter: pointLike,
    paint: {
      'circle-radius': 10, 'circle-color': 'rgba(59,130,246,0.25)',
      'circle-stroke-color': '#3b82f6', 'circle-stroke-width': 4,
    },
  } as LayerSpecification);
}

/** The feature highlightUserFeature() was last given, null once cleared. */
export let highlightedFeature: GeoJSON.Feature | null = null;

export function highlightUserFeature(feature: GeoJSON.Feature, opts: { info?: boolean; zoom?: boolean } = {}) {
  if (!feature?.geometry) return;
  ensureHighlightLayers();
  highlightedFeature = feature;
  (state.map?.getSource('user-highlight') as GeoJSONSource)?.setData({ type: 'FeatureCollection', features: [feature] });
  if (opts.info === false) clearFeatureInfo();
  else showFeatureInfo(feature.geometry);

  if (!opts.zoom) return;
  const coords = collectCoords(feature.geometry);
  if (coords.length === 1) {
    state.map?.easeTo({ center: coords[0] as [number, number] });
  } else if (coords.length > 1) {
    const b = coordsBounds(coords);
    if (b) state.map?.fitBounds([[b.minLng, b.minLat], [b.maxLng, b.maxLat]], { padding: 80, maxZoom: 15 });
  }
}

export function clearUserHighlight() {
  highlightedFeature = null;
  state.userHighlightKey = null;
  (state.map?.getSource('user-highlight') as GeoJSONSource)?.setData(EMPTY_HIGHLIGHT);
  clearFeatureInfo();
  document.querySelectorAll('.my-feature-row--active')
    .forEach(r => r.classList.remove('my-feature-row--active'));
}

export function selectUserFeature(span: HTMLElement) {
  let feature: GeoJSON.Feature | null = null;
  if (span.dataset.edit === 'drawn') {
    const key = span.dataset.featureId ?? null;
    feature = key ? state.draw?.get(key) as GeoJSON.Feature : null;
  } else if (span.dataset.edit === 'file-feature') {
    const layer = state.userLayers.find(l => l.id === span.dataset.layerId);
    const key = span.dataset.featureUid;
    feature = (layer?.geojson.features.find(
      f => String(f.id) === key || String(f.properties?.__uid) === key) as GeoJSON.Feature) || null;
  }
  if (!feature) return;
  state.userHighlightKey = rowHighlightKey(span);
  highlightUserFeature(feature, { zoom: true });
  document.querySelectorAll('.my-feature-row--active')
    .forEach(r => r.classList.remove('my-feature-row--active'));
  span.closest('.my-feature-row')?.classList.add('my-feature-row--active');
}

export { startInlineEdit };

// ─── User layer add ───────────────────────────────────────────────────────────
type AddLayerOpts = { color?: string; visible?: boolean; skipZoom?: boolean };

// Adds the layer to state and the map; writes nothing (the restore path uses it directly).
function mountLayer(filename: string, geojson: GeoJSON.FeatureCollection, { color, visible = true, skipZoom = false }: AddLayerOpts): string {
  const id = 'user-' + state.userLayerCounter++;
  const layerColor = color ?? USER_LAYER_COLORS[state.userLayers.length % USER_LAYER_COLORS.length];
  ensureGeoJsonFeatureUids(geojson, filename);
  const layer: UserLayer = { id, filename, geojson, visible: true, color: layerColor };
  state.userLayers.push(layer);
  addUserLayerToMap(layer);
  if (!visible) applyLayerVisibility(layer, false);
  if (!skipZoom) zoomToUserLayer(layer);
  return id;
}

function addUserLayer(filename: string, geojson: GeoJSON.FeatureCollection, opts: AddLayerOpts = {}) {
  const id = mountLayer(filename, geojson, opts);
  return { id, saved: commit() };
}

// A file from disk: `__src` is set only by copyFeatureToMyData, so a file's own
// value is dropped rather than let it pick a main layer's popup renderer.
export function addImportedLayer(filename: string, geojson: GeoJSON.FeatureCollection) {
  for (const f of geojson.features) if (f.properties) delete f.properties.__src;
  addUserLayer(filename, geojson);
}

// ─── Copy a main-map feature into My Data ─────────────────────────────────────
const COPY_LAYER_NAME = 'Copied from map';

// ponytail: queryRenderedFeatures returns tile-clipped geometry — lines/polygons
// spanning tile boundaries get truncated. Points are exact. Transmission lines
// copy their full geometry instead (lines/line-copy.ts → addCopiedFeatures).
// A native stable id rides on the tile feature id, not in the properties, so it
// is written back under its declared field (OSM `fid`) for the copy's popup link.
// A copy of a My Data feature gets its own `__uid` and keeps the `__src` it has, if any.
export function copyFeatureToMyData(f: MapGeoJSONFeature): { saved: boolean; feature: GeoJSON.Feature } {
  const owner = LAYERS.find(l => l.mapLayerIds.includes(f.layer.id));
  const decl = owner?.data?.id;
  const nativeId = decl?.native ? featureId(owner!.id, f) : undefined;
  const props = { ...f.properties };
  delete props.__uid;
  const feature: GeoJSON.Feature = {
    type: 'Feature',
    geometry: f.geometry,
    properties: {
      ...props,
      ...(nativeId != null && { [decl!.field]: nativeId }),
      ...(!f.layer.id.startsWith('user-') && { __src: f.layer.id }),
    },
  };
  const fallback = structuredClone(feature);   // before the commit adds its ids
  return { saved: addCopiedFeatures([feature]).saved, feature: fallback };
}

// Features copied from the map: appended to the "Copied from map" layer, or,
// with `layerName`, a new layer of their own (a table selection). Each feature's
// `__src` names the map layer whose popup renderer it keeps. When the save
// fails the features are taken back out and `saved` is false.
export function addCopiedFeatures(features: GeoJSON.Feature[], layerName?: string): { saved: boolean } {
  const fc: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features };
  const layer = !layerName && state.userLayers.find(l => l.filename === COPY_LAYER_NAME);
  if (!layer) {
    const added = addUserLayer(layerName ?? COPY_LAYER_NAME, fc, { skipZoom: true });
    if (!added.saved) removeUserLayer(added.id);
    else if (layerName) zoomToUserLayer(state.userLayers.find(l => l.id === added.id)!);
    return { saved: added.saved };
  }
  ensureGeoJsonFeatureUids(fc, layer.id);
  const before = layer.geojson.features.length;
  layer.geojson.features.push(...features);
  (state.map?.getSource(layer.id) as GeoJSONSource)?.setData(layer.geojson);
  const saved = commit();
  if (!saved) {
    layer.geojson.features.splice(before);
    (state.map?.getSource(layer.id) as GeoJSONSource)?.setData(layer.geojson);
    commit();
  }
  return { saved };
}

/** Characters the stored My Data payload holds now (0 when storage is unreadable). */
export function storedUserDataChars(): number {
  try { return localStorage.getItem(STORAGE_KEY)?.length ?? 0; } catch { return 0; }
}

// ─── Persistence (user-data-store.ts) ─────────────────────────────────────────
let _storageQuotaAlertShown = false;

// The layers that have been in storage. One that never was (storage full) is
// kept when another tab's payload lacks it.
const _stored = new WeakSet<UserLayer>();

// A shape whose tool is on but has no position yet is not stored: the map
// cannot draw it, so it would blank the drawings of a tab that took it over.
const positioned = (fc: GeoJSON.FeatureCollection): GeoJSON.FeatureCollection =>
  ({ ...fc, features: fc.features.filter(f => collectCoords(f.geometry)[0]?.length) });

// Reaches window.localStorage inside each call, so an access that throws
// (storage blocked) lands in the store's error handling.
const _store = createUserDataStore(
  {
    getItem: k => localStorage.getItem(k),
    setItem: (k, v) => {
      localStorage.setItem(k, v);
      for (const l of state.userLayers) _stored.add(l);
    },
  },
  () => ({ layers: state.userLayers, drawn: state.draw ? positioned(state.draw.getAll()) : null }),
  () => {
    if (_storageQuotaAlertShown) return;
    _storageQuotaAlertShown = true;
    alert('Storage full: could not save your data. Please delete some layers or drawings.');
  },
);

// Persists without re-rendering (a colour pick repaints its swatch in place).
export function saveUserData(): boolean {
  return _store.save();
}

// The one ending of every My Data edit: persist, then re-render the tab.
function commit(): boolean {
  const saved = saveUserData();
  renderMyDataTab();
  return saved;
}
export { commit as commitUserData };

function restoreLayer(l: StoredLayer) {
  const n = state.userLayers.length;
  try {
    mountLayer(l.filename, l.geojson, { color: l.color, visible: l.visible, skipZoom: true });
  } catch (e) {
    console.warn('[TransmissionMap] failed to restore layer', l.filename, e);
  }
  if (state.userLayers.length > n) _stored.add(state.userLayers[n]);
}

function loadDrawChunk() {
  if (!state.map) return;
  import('./draw-chunk.js').then(chunk => {
    if (!state.draw) chunk.initDraw();
  }).catch(err => console.warn('[TransmissionMap] lazy draw load failed:', err));
}

// Restores the stored payload alongside any edits made before it ran. Writes
// nothing to localStorage unless such an edit was held back; the store then
// saves once, after the restore.
export function loadUserData() {
  window.addEventListener('storage', onOtherTab);
  window.addEventListener('pageshow', onOtherTab);
  document.addEventListener('visibilitychange', onOtherTab);
  _store.load(({ layers, drawn }) => {
    if (!layers.length && !drawn.features.length) return;
    for (const l of layers) restoreLayer(l);
    if (drawn.features.length) {
      if (state.draw) {
        restoreDrawnFeatures();
      } else {
        loadDrawChunk();
      }
    }
    renderMyDataTab();
  });
}

// ─── Taking over another tab's save ───────────────────────────────────────────
// Storage is read again on return to the page: a sleeping tab may miss the event.
// One named function, so a repeated loadUserData() adds no second listener.
function onOtherTab(e: Event) {
  if (e.type === 'storage' ? (e as StorageEvent).key === STORAGE_KEY : document.visibilityState === 'visible') {
    _store.sync(applyStored);
  }
}

function applyStored(now: UserDataPayload, before: GeoJSON.FeatureCollection, allLayers: boolean, saved: StoredLayer[] | null) {
  applyStoredLayers(now.layers, allLayers, saved);
  if (state.draw) applyStoredDrawings(now.drawn, before);
  else if (now.drawn.features.length) loadDrawChunk();
  const key = state.userHighlightKey;
  if (key) {
    const moved = state.draw?.get(key);   // the ring follows its drawing
    if (moved) (state.map?.getSource('user-highlight') as GeoJSONSource)?.setData({ type: 'FeatureCollection', features: [moved] });
    else if (!state.userLayers.some(l => l.geojson.features.some(
      f => fileKey(l, f.id) === key || fileKey(l, f.properties?.__uid) === key))) clearUserHighlight();
  }
  renderWhenIdle();
}

// Without `__uid`: each tab makes up its own for a stored feature that has none.
const geojsonText = (g: GeoJSON.FeatureCollection) => JSON.stringify(g, (k, v) => (k === '__uid' ? undefined : v));

const sameLayer = (l: UserLayer, s: StoredLayer) =>
  l.filename === s.filename && (s.color ?? l.color) === l.color
  && l.geojson.features.length === s.geojson.features.length
  && geojsonText(l.geojson) === geojsonText(s.geojson);

// `saved` (only after a failed save): a layer edited since then is in no stored
// text, so it stays, listed after the stored version of its file.
function applyStoredLayers(stored: StoredLayer[], allLayers: boolean, saved: StoredLayer[] | null) {
  const left = state.userLayers;
  state.userLayers = [];
  for (const s of stored) {
    const i = left.findIndex(l => sameLayer(l, s));
    if (i === -1) { restoreLayer(s); continue; }
    const [layer] = left.splice(i, 1);
    state.userLayers.push(layer);
    _stored.add(layer);
    if (layer.visible !== s.visible) applyLayerVisibility(layer, s.visible);
  }
  for (const layer of left) {
    const edited = saved && !saved.some(s => sameLayer(layer, s));
    if (allLayers && _stored.has(layer) && !edited) { unmountLayer(layer.id); continue; }
    state.userLayers.push(layer);
    if (edited) _storageQuotaAlertShown = false;   // the list may have grown: the next failed save says so again
  }
}

const drawingText = (f?: GeoJSON.Feature) =>
  f && JSON.stringify([f.geometry?.type, f.geometry && (f.geometry as GeoJSON.Point).coordinates, f.properties ?? {}]);

const byId = (fc: GeoJSON.FeatureCollection) =>
  new Map(fc.features.filter(f => f?.id != null).map(f => [String(f.id), f]));

// Three-way, by id: a drawing this tab has changed since `before` stays as it is.
function applyStoredDrawings(now: GeoJSON.FeatureCollection, before: GeoJSON.FeatureCollection) {
  const draw = state.draw!;
  const was = byId(before), is = byId(now);
  const editing = draw.getMode() === 'direct_select' ? draw.getSelectedIds().map(String) : [];
  for (const id of new Set([...was.keys(), ...is.keys()])) {
    const old = drawingText(was.get(id)), next = is.get(id);
    if (drawingText(next) === old || drawingText(draw.get(id)) !== old || editing.includes(id)) continue;
    try {
      if (next) draw.add(next); else draw.delete(id);
    } catch (e) {
      console.warn('[TransmissionMap] skipped a stored drawing', e);
    }
  }
}

// Called by initDraw() (user-data-draw.ts) once MapboxDraw and its listeners
// are attached, to replay any drawn features that were loaded from storage
// before the lazy draw chunk was ready. Adds them one at a time: a feature
// MapboxDraw rejects is skipped with a warning and the rest are restored.
export function restoreDrawnFeatures() {
  const drawn = _store.drawn();
  if (state.draw && drawn.features.length) {
    for (const f of drawn.features) {
      try {
        state.draw.add(f);
      } catch (e) {
        console.warn('[TransmissionMap] restoreDrawnFeatures: skipped a stored drawing', e);
      }
    }
    renderWhenIdle();
  }
}
