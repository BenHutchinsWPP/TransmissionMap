// ─── Live-layer staleness safety (shared factory) ─────────────────────────────
// Role: shared factory for live GeoJSON feeds.
//       Auto-refreshes a shared live GeoJSON source on an interval, on
//       return-to-page (live-poll.ts) and on switch-on, and aborts a request
//       without an answer after 2 min. When the page wakes, the held pull is
//       pruned and its age judged. Each feed has a freshness gate
//       (freshness-gate.ts): a pull past the hard cutoff, or without a readable
//       time, is taken off the source and the feed is asked; without a fresh
//       answer within 10 s every layer sharing the source is switched off and
//       the feed's dialog opens, whose "I understand the risk" button gives them
//       back. A pull that lands that old, with the feed not being asked,
//       switches them off at once. A fresh pull brings back the layers the gate
//       switched off (freshness-gate.ts says which), and the feed stays polled
//       while one is still off. The held features stay in state.sourcesData.
//       A pull without a readable time never replaces a dated one.
//       Optionally prunes expired features (e.g. NWS alerts past their
//       `ends`/`expires` time) before every setData.
// Source of truth for age = the `generated_utc` property on the first
//       feature of state.sourcesData[cfg.sourceKey], falling back to the
//       FeatureCollection-level `generated_utc` stashed in
//       state.liveFcMeta[cfg.sourceKey] (needed when `features` is empty).
// Exports: initLiveStaleness (returns the feed's gate), LiveStalenessConfig, and
//       liveAgeMs, the reader of a live source's pull age (over
//       layer-data.ts's liveGeneratedUtc), used by diagnostics.ts.
// Deps: state (DATA via cfg.dataUrl, sourcesData), freshness-gate.ts (the safety rule),
//       diag-log.ts (recordDiagEvent — records refetch failures for the diagnostics panel),
//       layers/layer-data.ts (fetchGeojson, keepFcMeta, liveGeneratedUtc), live-poll.ts (pollWhileVisible),
//       feed-age.ts (pullAgeMs),
//       state-bus.ts (on 'layer:visibility' — refetches a layer as it switches on;
//       on/emit 'layer:data' — re-checks on fresh data, announces each refetch). Modal DOM ids come from cfg; the modal itself is built by stale-dialog.ts.
// Instantiated per live layer: wildfire-staleness.ts, wildfire-board-staleness.ts, wildfire-ahead-staleness.ts,
//       nws-staleness.ts.

import type { GeoJSONSource } from 'maplibre-gl';
import { state } from '../state.js';
import { on, emit } from '../state-bus.js';
import { recordDiagEvent } from '../diag-log.js';
import { fetchGeojson, keepFcMeta, liveGeneratedUtc } from '../layers/layer-data.js';
import { pollWhileVisible } from './live-poll.js';
import { pullAgeMs } from './feed-age.js';
import { freshnessGate, type FreshnessGate } from './freshness-gate.js';

// A request without an answer is aborted after this, so the next poll can run.
const ABORT_MS = 2 * 60_000;

// Pull age in ms, or null if missing or unreadable.
export function liveAgeMs(sourceKey: string): number | null {
  return pullAgeMs(liveGeneratedUtc(sourceKey));
}

export interface LiveStalenessConfig {
  sourceKey: string;            // registry id = sourcesData key = MapLibre source id
  layerIds: string[];           // registry layer ids sharing the source (checkbox/visibility ids)
  dataUrl: () => string;        // feed URL getter (reads DATA at call time)
  refreshMs: number;
  maxAgeMs: number;
  dialogId: string;
  ageElId: string;
  reenableId: string;
  dismissId: string;
  // Optional: filter out expired features. Applied before every setData
  // (post-refetch and on the 60s tick) and on the initial
  // 'layer:data' lazy-load path.
  pruneExpired?: (features: GeoJSON.Feature[]) => GeoJSON.Feature[];
  // Optional: for what else draws the pull. Called after the factory has
  // emptied (clear) or filled (draw) the source.
  clear?: () => void;
  draw?: () => void;
}

export function initLiveStaleness(cfg: LiveStalenessConfig): FreshnessGate {
  const { sourceKey, layerIds, dataUrl, refreshMs, pruneExpired } = cfg;
  const generatedUtc = () => liveGeneratedUtc(sourceKey);

  // Every write to the source: the held features, or none while the gate
  // refuses them.
  function paint() {
    const src = state.map?.getSource(sourceKey) as GeoJSONSource | undefined;
    const features = gate.mayDraw() ? state.sourcesData[sourceKey] as GeoJSON.Feature[] : [];
    src?.setData({ type: "FeatureCollection", features });
  }

  // Re-fetch the feed and push it onto the existing source. `no-cache`
  // revalidates against the browser's HTTP cache so we never re-read a stale
  // copy (the service worker never sees data requests — see sw.js).
  let inflight = false;  // concurrent-call guard (poll ticks, return-to-page, switch-ons)

  async function refetchLive(): Promise<void> {
    if (!state.map) return;
    if (!state.map.getSource(sourceKey)) return;   // source not added yet (no layer ever enabled)
    if (inflight) return; // already fetching
    inflight = true;
    const url = dataUrl();
    const abort = new AbortController();
    const abortTimer = setTimeout(() => abort.abort(), ABORT_MS);
    try {
      const geojson = await fetchGeojson(url, { cache: "no-cache", signal: abort.signal });

      // Check if the data has actually changed by comparing generated_utc timestamps
      const currentGenerated = generatedUtc();
      const newGenerated = (geojson.features?.[0]?.properties?.generated_utc as string | undefined)
        ?? (geojson.generated_utc as string | undefined);
      // The file held stays, and ages, when the reply is no feed file or its
      // time cannot be read while the held one's can.
      if (!Array.isArray(geojson.features) || (currentGenerated && !newGenerated)) throw new Error('not a feed file');
      const readable = pullAgeMs(newGenerated) !== null;
      const heldReadable = pullAgeMs(currentGenerated) !== null;
      if (!readable && heldReadable) throw new Error('no readable generated_utc');
      if (currentGenerated && newGenerated === currentGenerated) return;
      // Only a newer pull replaces a held one.
      if (readable && heldReadable && Date.parse(newGenerated!) <= Date.parse(currentGenerated!)) return;

      let features: GeoJSON.Feature[] = geojson.features;
      if (pruneExpired) features = pruneExpired(features);
      state.sourcesData[sourceKey] = features;
      keepFcMeta(sourceKey, geojson);
      paint();
      state.sourcesLoaded[sourceKey] = true;
      // Same event the legend age chip listens for → it (and the gate) refresh.
      emit('layer:data', { id: sourceKey });
    } catch (err) {
      console.warn(`[TransmissionMap] ${sourceKey} auto-refresh failed`, err);
      recordDiagEvent('live', `${sourceKey}: ${err}`);
    } finally {
      clearTimeout(abortTimer);
      inflight = false;
      gate.settled();
    }
  }

  // Prune expired features in place and push the result to the map source.
  // No re-emit of 'layer:data' — avoids a loop.
  const pruneAndSetData = () => {
    if (!pruneExpired || !state.map) return;
    const current = state.sourcesData[sourceKey] as GeoJSON.Feature[] | undefined;
    if (!current) return;
    const pruned = pruneExpired(current);
    if (pruned.length !== current.length) {
      state.sourcesData[sourceKey] = pruned;
      paint();
    }
  };

  // Poll: refetch only while something is on screen — on the interval and on
  // return-to-page. Started before the gate, so that on a minute both timers
  // share, the request goes out before a warning makes the poll inactive.
  // On a wake the held pull is pruned and judged right after the request.
  pollWhileVisible({
    intervalMs: refreshMs, active: () => gate.pollActive(), run: refetchLive,
    onWake: () => { pruneAndSetData(); gate.check(); },
  });

  const gate = freshnessGate({
    ...cfg,
    held: () => (state.sourcesData[sourceKey] ? { utc: generatedUtc() } : undefined),
    ask: () => void refetchLive(),
    clear: () => { paint(); cfg.clear?.(); },
    draw: () => { paint(); cfg.draw?.(); },
  });

  // Fresh feed data — the first load, every auto-refresh — is pruned, then judged.
  on('layer:data', ({ id }) => {
    if (id !== sourceKey) return;
    pruneAndSetData();
    gate.landed();
  });

  // A layer switched on — its checkbox, a link, Undo — asks the feed at once,
  // not up to a poll interval later; the gate judges the held pull in a
  // microtask, after the request has gone out. The first load belongs to
  // ensureLayerData.
  on('layer:visibility', ({ id, visible }) => {
    if (!visible || !layerIds.includes(id)) return;
    if (state.sourcesLoaded[sourceKey]) void refetchLive();
  });

  // Features expiring between refetches self-remove. Started after the gate, so
  // that its check has run before a prune announces a removal.
  setInterval(pruneAndSetData, 60_000);

  return gate;
}
