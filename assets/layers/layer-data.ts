// ─── Layer data: lazy GeoJSON loading for GeoJSON-backed layers ──────────────
// Imported by: add-all-layers.ts (ensureLayerData — defaultOn bootstrap),
//              visibility.ts (ensureLayerData), map-layers-wecc.ts (ensureLayerData),
//              live-staleness.ts (fetchGeojson, liveGeneratedUtc),
//              ../query/dataset-query.ts (liveGeneratedUtc),
//              ../query/dataset-view.ts, ../templates/per-region.ts, ../ui/ui-line.ts,
//              ../ui/route/substation-index.ts (loadFeatures),
//              ../popup-earlier-fires.ts, ../ui/line-fires-section.ts (loadSource),
//              ui/ui-legends.ts + ../diagnostics.ts (liveFeed — pull time and
//              subfeed status, one precedence for every display).
// Deps: state.ts, state-bus.ts (emits 'layer:data' after a source's features
//       land), diag-log.ts (recordDiagEvent — records ensureLayerData failures
//       for the diagnostics panel); registry/index.ts (layerById — reads a
//       layer's fromZoom threshold); layer-source.ts (layerDataUrl,
//       layerSourceId — which file, into which source); utils/utils.ts (isGzipUrl);
//       live/feed-age.ts (pullAgeMs).
// A first load never replaces a held live pull with an older one, nor a pull
// with a readable time by one without.
// ensureLayerData's contract: "fetch this if the zoom allows" — a source
// whose LayerDef sets fromZoom is withheld below that zoom (for every registry
// id that shares it, per layerSourceId(), too), so every caller
// (bootstrap defaultOn loops included) can call it unconditionally and rely
// on the gate rather than checking zoom itself. A held id is retried on each
// 'zoomend' (one listener, attached on the first hold), so a layer switched on
// while zoomed out still loads once the map reaches its threshold. A gated
// layer whose fetch fails is held again, so the next zoom settle retries it.
// loadSource is the same fetch without the gate, for a query the user asked
// for: it fills state.sourcesData and the (hidden) map source, and never
// touches visibility or the URL, so a later switch-on reuses the load.
// loadFeatures is loadSource plus its answer: the features, or null.

import type { GeoJSONSource } from 'maplibre-gl';
import { state, type AppState } from '../state.js';
import { emit } from '../state-bus.js';
import { recordDiagEvent } from '../diag-log.js';
import { isGzipUrl } from '../utils/utils.js';
import { pullAgeMs } from '../live/feed-age.js';
import { layerById } from '../../src/registry/index.js';
import { layerDataUrl, layerSourceId } from './layer-source.js';

const _inflight: Partial<Record<string, Promise<void>>> = {};

// Registry ids held back by the fromZoom gate (or whose gated fetch failed),
// retried on each zoom settle.
const _held = new Set<string>();
let _hookedMap: unknown = null;

function retryHeld() {
  const ids = [..._held];
  _held.clear();
  for (const id of ids) if (state.layerVisibility[id]) void ensureLayerData(id);
}

function hold(registryId: string) {
  _held.add(registryId);
  if (state.map && _hookedMap !== state.map) {
    state.map.on('zoomend', retryHeld);
    _hookedMap = state.map;
  }
}

export function ensureLayerData(registryId: string): Promise<void> {
  const sourceId = layerSourceId(registryId);
  // Fetch gate: the source's fromZoom holds the fetch back below that zoom, so
  // a heavy dataset zoomed-out users never render is never downloaded either.
  // The asking id is remembered and retried on zoom settle, so the caller (a
  // visibility toggle or a defaultOn bootstrap loop) never checks zoom itself.
  const fromZoom = layerById(sourceId)?.fromZoom;
  if (fromZoom === undefined) return fetchSource(sourceId);
  if (!state.sourcesLoaded[sourceId] && (state.map?.getZoom() ?? 0) < fromZoom) {
    hold(registryId);
    return Promise.resolve();
  }
  return fetchSource(sourceId).then(() => {
    if (!state.sourcesLoaded[sourceId]) hold(registryId);
  });
}

/** Fetch registry layer `registryId`'s GeoJSON source now, whatever the zoom. */
export function loadSource(registryId: string): Promise<void> {
  return fetchSource(layerSourceId(registryId));
}

/** Load registry layer `registryId`'s GeoJSON file, whatever the zoom, and give its features; null when it could not
 *  be loaded. Never rejects. The array is the map's own data: a caller does not change a feature in place. */
export async function loadFeatures(registryId: string): Promise<GeoJSON.Feature[] | null> {
  await loadSource(registryId);
  const src = layerSourceId(registryId);
  return state.sourcesLoaded[src] ? (state.sourcesData[src] ?? []) as GeoJSON.Feature[] : null;
}

// A live source's pull time and per-subfeed status: the first feature's
// properties, falling back to the FeatureCollection-level values stashed in
// state.liveFcMeta (needed when `features` is empty). `feedLastOk` is written
// at FeatureCollection level only.
export interface LiveFeed {
  generatedUtc?: string;
  feedStatus?: Record<string, string>;
  feedLastOk?: Record<string, string | null>;
}
export function liveFeed(sourceKey: string): LiveFeed {
  const first = (state.sourcesData[sourceKey]?.[0] as GeoJSON.Feature | undefined)?.properties;
  const meta = state.liveFcMeta[sourceKey];
  return {
    generatedUtc: (first?.generated_utc as string | undefined) ?? meta?.generated_utc,
    feedStatus: (first?.feed_status as Record<string, string> | undefined) ?? meta?.feed_status,
    feedLastOk: meta?.feed_last_ok,
  };
}

export function liveGeneratedUtc(sourceKey: string): string | undefined {
  return liveFeed(sourceKey).generatedUtc;
}

/** Stash a file's FeatureCollection-level metadata: the fallback for a live layer whose `features` is empty, and
 *  what the wildfire strip reads. A no-op for a file without it. The first load and the poll (live-staleness.ts)
 *  both go through here, so they keep the same keys. */
export function keepFcMeta(sourceKey: string, geojson: AppState['liveFcMeta'][string]): void {
  if (geojson.generated_utc === undefined && geojson.feed_status === undefined) return;
  const { generated_utc, feed_status, feed_last_ok, lines_date, sample, board } = geojson;
  state.liveFcMeta[sourceKey] = { generated_utc, feed_status, feed_last_ok, lines_date, sample, board };
}

function fetchSource(registryId: string): Promise<void> {
  const url = layerDataUrl(registryId);
  if (!url || state.sourcesLoaded[registryId]) return Promise.resolve();
  const existing = _inflight[registryId];
  if (existing) return existing;
  _inflight[registryId] = (async () => {
    try {
      const geojson = await fetchGeojson(url);
      // A live feed's poll may have landed a newer pull while this one was in flight.
      const incoming = (geojson.features?.[0]?.properties?.generated_utc ?? geojson.generated_utc) as string | undefined;
      const current = liveGeneratedUtc(registryId);
      state.sourcesLoaded[registryId] = true;
      if (current && incoming && incoming < current) return;
      if (pullAgeMs(incoming) === null && pullAgeMs(current) !== null) return;
      state.sourcesData[registryId] = geojson.features || [];
      keepFcMeta(registryId, geojson);
      const src = state.map?.getSource(registryId) as GeoJSONSource | undefined;
      if (src && typeof src.setData === 'function') {
        src.setData(geojson);
      }
      emit('layer:data', { id: registryId });
    } catch (err) {
      console.warn('[TransmissionMap] ensureLayerData failed for', registryId, err);
      recordDiagEvent('layer', `${registryId}: ${err}`);
    } finally {
      delete _inflight[registryId];
    }
  })();
  return _inflight[registryId];
}


export async function fetchGeojson(url: string, init?: RequestInit) {
  const resp = await fetch(url, init);
  if (!resp.ok) throw new Error(`${resp.status} ${resp.statusText} for ${url}`);
  if (isGzipUrl(url)) {
    const stream = resp.body!.pipeThrough(new DecompressionStream("gzip"));
    return new Response(stream).json();
  }
  return resp.json();
}
