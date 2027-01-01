// ─── NWS zone-alert feature-state join (phase 2) ───────────────────────────────
// Role: join the `zone_alerts` sidecar emitted by scripts/fetch_nws_alerts.py
//       (null-geometry curated US alerts, keyed by NWS zone (type,ugc) and/or
//       county FIPS) onto TWO vector sources via MapLibre feature-state under
//       the namespaced keys `nws_group`/`nws_sev`:
//         - `nws_zones` pmtiles (own source, lazy-added here; fill+line layers
//           `nws-zone-fill`/`nws-zone-line`, gated visible only when the
//           `nws-alerts` registry layer is on) — promoteId "key", where `key`
//           is a tile property computed in scripts/extract_nws_zones.py as
//           "z"+ugc (type=forecast) / "f"+ugc (type=fire) / "m"+ugc (type=marine). Bare ugc collides
//           across the two zone sets (3016 codes shared, different geometry),
//           so the join key is (type,ugc) via that single-char-prefixed
//           `key` string — a load-bearing contract with extract_nws_zones.py
//           and tile_manifest.yaml's nws_zones `select`.
//         - the SHARED `county_boundaries` source (owned by layers/layer-init.ts,
//           ensureCountyBoundaries(), promoteId=GEOID) — for `/zones/county/`
//           alerts whose `fips` join county GEOID; rendered here via
//           `nws-county-fill`/`nws-county-line` (same paint pattern as the
//           zone pair, source-layer COUNTY_SRC_LAYER).
//       Several alerts can hit one zone/county; precedence = severity rank
//       (Extreme>Severe>Moderate>Minor>unknown), tie-break earliest `ends`.
//       The popup lookup index is keyed by exact (type,ugc), same
//       as the feature-state join, so a click on one polygon lists only the
//       alerts that actually named that zone type.
//       Legend-chip gating: property filters can't see feature-state,
//       so the nwsGroup legend chips (assets/filters.ts applyNwsGroupFilter)
//       call setZoneGroupFilter() here, which recomputes the winner among
//       ONLY the alerts matching the active groups and repaints feature-state
//       (a county with Flood+RedFlag recolors to fire under the fire chip,
//       never disappears); features with no matching alert are unpainted.
//       `nws_multi` feature-state flags >1 matching alert and thickens the
//       outline.
// Deps: state-bus (on 'layer:visibility', on 'layer:data', emit 'nws-zones:settled'), state (map, layerVisibility), constants (DATA),
//       layers/layer-init.ts (ensureCountyBoundaries), layers/layer-source.ts
//       (pmtilesUrl), layers/layer-plan.ts (setMapLayerVisibility), src/colors/buckets.ts (NWS_GROUP_BUCKETS — same
//       palette map-layers-conditions.ts's NWS_GROUP_COLOR paints the storm
//       polygons with; reused here, not duplicated), diag-log.ts (recordDiagEvent),
//       live/feed-age.ts (pullAgeMs), live/live-poll.ts (pollWhileVisible),
//       live/freshness-gate.ts (the FreshnessGate type).
// Exports: initNwsZoneJoin, judgeZonesBy, refetchZoneAlerts, clearZoneAlerts,
//       pruneExpiredZoneAlerts, setZoneGroupFilter, zoneFeatureLit, lookupByZone,
//       lookupByFips, compareZoneAlerts, zoneAlertsDown (ui/ui-legends.ts: the
//       alert chip's "US down", read again on each 'nws-zones:settled'),
//       ZoneAlertEntry.
// Wired from ui/ui.ts init() via initNwsZoneJoin(), which listens for the
//       'layer:data' bus event (id "nws-alerts") emitted by the
//       layers/layer-data.ts loader and nws-staleness.ts's refresh factory, and does its OWN fetch of
//       DATA.nws_alerts to read the top-level `zone_alerts` sidecar (that
//       field is stripped off before the polygon features are cached into
//       state.sourcesData, so it isn't available from that path). This is a
//       small redundant fetch on the same ~5 min cadence; the shared
//       live-staleness.ts/layers/layer-data.ts fetch paths are left untouched.
//       Zone visibility follows the nws-alerts layer through the
//       'layer:visibility' bus event visibility.ts's setLayerVisibility() emits.
// Staleness wiring: nws-staleness.ts hands the polygon feed's freshness gate
//       and cutoff to judgeZonesBy(), which also starts the retry of a failed
//       zone fetch (every 5 min while the nws-alerts layer is on; a request
//       without an answer is aborted after 2 min; failures are logged). A zone
//       or county is painted only while the gate allows drawing and either the
//       zone pull's own `generated_utc` is inside the cutoff, or the reader
//       accepted the held polygon pull and the zone pull is as new (or both
//       times are unreadable). The gate's clear hook calls clearZoneAlerts(),
//       which unpaints and keeps the alerts; its draw hook calls
//       pruneExpiredZoneAlerts() and refetchZoneAlerts(). Expiry pruning reuses
//       the polygon prune tick: nws-staleness.ts's pruneExpiredAlerts() calls
//       pruneExpiredZoneAlerts() at every prune point (post-refetch, initial
//       'layer:data' load, 60 s tick), which also re-runs the freshness rule.

import type { ExpressionSpecification, LayerSpecification } from 'maplibre-gl';
import { state } from '../state.js';
import { DATA, COUNTY_SRC, COUNTY_SRC_LAYER } from '../constants.js';
import { ensureCountyBoundaries } from '../layers/layer-init.js';
import { pmtilesUrl } from '../layers/layer-source.js';
import { setMapLayerVisibility } from '../layers/layer-plan.js';
import { NWS_GROUP_BUCKETS } from '../../src/colors/buckets.js';
import { emit, on } from '../state-bus.js';
import { recordDiagEvent } from '../diag-log.js';
import { pullAgeMs } from './feed-age.js';
import { pollWhileVisible } from './live-poll.js';
import type { FreshnessGate } from './freshness-gate.js';

// A zone fetch without an answer is aborted after ABORT_MS; a failed one is retried every RETRY_MS.
const ABORT_MS = 2 * 60_000;
const RETRY_MS = 5 * 60_000;

const ZONE_SRC = "nws_zones";
const ZONE_SRC_LAYER = "nws_zones";

export interface ZoneAlertEntry {
  zones: [string, string][];   // [type, ugc] (e.g., "forecast", "fire", "marine")
  fips: string[];
  event: string;
  severity?: string;
  certainty?: string;
  urgency?: string;
  headline?: string;
  onset?: string;
  ends?: string;
  expires?: string;
  areaDesc?: string;
  senderName?: string;
  id: string;
  _group: string;
}

// ── Severity precedence ────────────────────────────────────────────────────
const SEV_RANK: Record<string, number> = { Extreme: 4, Severe: 3, Moderate: 2, Minor: 1 };
function sevRank(sev?: string): number {
  return sev ? (SEV_RANK[sev] ?? 0) : 0;
}
function endsMs(e: ZoneAlertEntry): number {
  const t = e.ends ? Date.parse(e.ends) : NaN;
  return Number.isNaN(t) ? Infinity : t;
}
// Highest severity first; ties broken by earliest `ends`. The popup lists a
// zone's alerts in this order, so its first entry is the painted winner.
export function compareZoneAlerts(a: ZoneAlertEntry, b: ZoneAlertEntry): number {
  return sevRank(b.severity) - sevRank(a.severity) || endsMs(a) - endsMs(b);
}
function pickWinner(entries: ZoneAlertEntry[]): ZoneAlertEntry {
  return entries.reduce((best, e) => (compareZoneAlerts(e, best) < 0 ? e : best));
}

// ── Colors, reused from the same palette map-layers-conditions.ts paints the
//    storm-polygon layer with (do not hand-roll hex values here). ──────────
const OTHER_COLOR = NWS_GROUP_BUCKETS.find(b => b.id === "other")?.color ?? "#9ca3af";

// feature-state-driven color expression (vs. NWS_GROUP_COLOR's `["get","_group"]`
// used by the storm-polygon layer — this reads the joined feature-state instead).
const ZONE_GROUP_COLOR: ExpressionSpecification = [
  "match", ["feature-state", "nws_group"],
  ...NWS_GROUP_BUCKETS.flatMap(b => [b.id, b.color]),
  OTHER_COLOR,
] as unknown as ExpressionSpecification;

// ── Indexes ─────────────────────────────────────────────────────────────────
// Tile `key` ("z"/"f"/"m"+ugc, i.e. exact (type,ugc)) -> entries that named
// that zone: drives both the feature-state winner and the popup lookup. Its
// keys (and fipsIndex's) are exactly the feature ids we hold feature-state on,
// so a refresh (or clear) unpaints exactly what was painted last time — never
// a bare removeFeatureState (the county source's state bag is shared with
// odin-outages.ts).
let keyGroups = new Map<string, ZoneAlertEntry[]>();
// fips -> entries.
let fipsIndex = new Map<string, ZoneAlertEntry[]>();
// The current snapshot, so an expiry prune can rebuild the indexes from it.
let allEntries: ZoneAlertEntry[] = [];
// The held zone pull's `generated_utc`, as it came.
let zoneUtc: string | undefined;
// A zone fetch has ended, and whether the last one failed.
let settled = false;
let failed = false;

// ── Freshness rule ──────────────────────────────────────────────────────────
let polygons: Pick<FreshnessGate, 'mayDraw' | 'accepted'> = { mayDraw: () => true, accepted: () => null };
let maxAge = Infinity;

// The polygon feed's gate and cutoff, which the zone pull is judged against.
// Also starts the retry of a failed zone fetch.
export function judgeZonesBy(gate: Pick<FreshnessGate, 'mayDraw' | 'accepted'>, maxAgeMs: number): void {
  polygons = gate;
  maxAge = maxAgeMs;
  pollWhileVisible({
    intervalMs: RETRY_MS,
    active: () => failed && !!state.layerVisibility["nws-alerts"],
    run: refetchZoneAlerts,
  });
}

function zonesMayDraw(): boolean {
  const age = pullAgeMs(zoneUtc), pull = polygons.accepted();
  if (!polygons.mayDraw()) return false;
  if (age !== null && age <= maxAge) return true;                       // (i) its own time
  if (!pull) return false;                                                // (ii) the reader accepted the held polygons
  if (age === null || pullAgeMs(pull.utc) === null) return age === null && pullAgeMs(pull.utc) === null;
  return Date.parse(zoneUtc!) >= Date.parse(pull.utc!);
}

// For the legend chip: the last zone fetch failed, or the held zone pull is past
// the cutoff or has no readable time. False until a first fetch has ended.
export function zoneAlertsDown(): boolean {
  const age = pullAgeMs(zoneUtc);
  return settled && (failed || age === null || age > maxAge);
}

// The tile `key` property extract_nws_zones.py computes: single-char type
// prefix + ugc. Load-bearing contract — keep in sync with that script.
function tileKey(type: string, ugc: string): string {
  return `${type === "fire" ? "f" : type === "marine" ? "m" : "z"}${ugc}`;
}

export function lookupByZone(type: string, ugc: string): ZoneAlertEntry[] {
  return keyGroups.get(tileKey(type, ugc)) ?? [];
}
export function lookupByFips(fips: string): ZoneAlertEntry[] {
  return fipsIndex.get(fips) ?? [];
}

// Fill/line opacity expressions — the null-guard so unlit features (no joined
// alert passing the active legend filter) stay invisible. Filtering is done in
// JS at repaint time (winner recomputed among matching alerts, non-matching
// features unpainted), so these expressions never change.
const DEFAULT_FILL_OPACITY: ExpressionSpecification = [
  "case", ["==", ["feature-state", "nws_group"], null], 0, 0.12,
] as unknown as ExpressionSpecification;
const DEFAULT_LINE_OPACITY: ExpressionSpecification = [
  "case", ["==", ["feature-state", "nws_group"], null], 0, 0.6,
] as unknown as ExpressionSpecification;
// >1 matching alert on the polygon → thicker outline cue.
const MULTI_LINE_WIDTH: ExpressionSpecification = [
  "case", ["to-boolean", ["feature-state", "nws_multi"]], 2.5, 1,
] as unknown as ExpressionSpecification;

const ZONE_FILL_LAYERS = ["nws-zone-fill", "nws-county-fill"];
const ZONE_LINE_LAYERS = ["nws-zone-line", "nws-county-line"];

// The zone/county layers follow the nws-alerts switch but are not its
// mapLayerIds (visibility.ts never toggles them), so they read it here.
const alertsVisibility = () => state.layerVisibility["nws-alerts"] ? "visible" : "none";

// ── Lazy source/layer creation (idempotent — safe to call on every apply) ──
function ensureZoneLayers() {
  if (!state.map) return;
  if (!state.map.getSource(ZONE_SRC)) {
    state.map.addSource(ZONE_SRC, {
      type: "vector",
      url: pmtilesUrl("nws_zones"),
      promoteId: { [ZONE_SRC_LAYER]: "key" },
    });
  }
  ensureCountyBoundaries();
  // These layers lazy-add on first data load, which would land them on top of
  // the whole stack — anchor below the storm-polygon layer instead so all
  // area fills stay under infra lines/points (z-order design rule).
  const before = state.map.getLayer("nws-alerts-fill") ? "nws-alerts-fill" : undefined;
  // Fill opacity is lower than the storm-polygon layer's 0.25 — these are
  // approximate zone-area fills, not storm-drawn polygons.
  const fillPaint = { "fill-color": ZONE_GROUP_COLOR, "fill-opacity": DEFAULT_FILL_OPACITY };
  const linePaint = { "line-color": ZONE_GROUP_COLOR, "line-width": MULTI_LINE_WIDTH,
                      "line-opacity": DEFAULT_LINE_OPACITY };
  const specs = [
    { id: "nws-zone-fill",   type: "fill", source: ZONE_SRC,   srcLayer: ZONE_SRC_LAYER,   paint: fillPaint },
    { id: "nws-zone-line",   type: "line", source: ZONE_SRC,   srcLayer: ZONE_SRC_LAYER,   paint: linePaint },
    { id: "nws-county-fill", type: "fill", source: COUNTY_SRC, srcLayer: COUNTY_SRC_LAYER, paint: fillPaint },
    { id: "nws-county-line", type: "line", source: COUNTY_SRC, srcLayer: COUNTY_SRC_LAYER, paint: linePaint },
  ];
  for (const s of specs) {
    if (state.map.getLayer(s.id)) continue;
    state.map.addLayer({
      id: s.id,
      type: s.type,
      source: s.source,
      "source-layer": s.srcLayer,
      layout: { visibility: "none" },  // shown by syncZoneVisibility()
      paint: s.paint,
    } as LayerSpecification, before);
  }
}

function syncZoneVisibility() {
  if (!state.map) return;
  const vis = alertsVisibility();
  for (const id of [...ZONE_FILL_LAYERS, ...ZONE_LINE_LAYERS]) {
    if (state.map.getLayer(id)) setMapLayerVisibility(state.map, id, vis);
  }
}

// ── Legend-chip gating ──────────────────────────────────────────────────────
// null = all groups on. A list = only those groups count: the winner is
// recomputed among matching alerts and non-matching features are unpainted,
// so the paint expressions themselves never change.
let activeGroupFilter: string[] | null = null;

function matchesFilter(e: ZoneAlertEntry): boolean {
  return activeGroupFilter === null || activeGroupFilter.includes(e._group);
}

// Called by assets/filters.ts applyNwsGroupFilter() with the active nwsGroup
// bucket ids (or null for "all groups on"). Property filters (setFilter)
// can't see feature-state, so this re-runs the feature-state join with the
// filter applied instead.
export function setZoneGroupFilter(active: string[] | null): void {
  activeGroupFilter = active;
  repaint();
}

// True when a zone/county feature is actually painted (non-zero opacity):
// repaint() only writes nws_group for features with a filter-matching alert,
// so a null check suffices. Used by click-resolve.ts to drop hit-test matches on
// transparent features.
export function zoneFeatureLit(featureState: Record<string, unknown> | undefined): boolean {
  return featureState?.nws_group != null;
}

// ── Feature-state clear (namespaced — NEVER a bare removeFeatureState) ─────
const ZONE_TGT   = { source: ZONE_SRC,   sourceLayer: ZONE_SRC_LAYER };
const COUNTY_TGT = { source: COUNTY_SRC, sourceLayer: COUNTY_SRC_LAYER };

function clearFeature(tgt: typeof ZONE_TGT, id: string) {
  if (!state.map) return;
  const target = { ...tgt, id };
  state.map.removeFeatureState(target, "nws_group");
  state.map.removeFeatureState(target, "nws_sev");
  state.map.removeFeatureState(target, "nws_multi");
}

// Unpaints every held zone and county, removing ONLY this module's feature-state
// keys from both sources. The alerts stay held.
export function clearZoneAlerts() {
  for (const key of keyGroups.keys()) clearFeature(ZONE_TGT, key);
  for (const fips of fipsIndex.keys()) clearFeature(COUNTY_TGT, fips);
}

// Unpaints and drops the held alerts.
function forgetZoneAlerts() {
  clearZoneAlerts();
  keyGroups = new Map();
  fipsIndex = new Map();
  allEntries = [];
}

// ── Expiry pruning ──────────────────────────────────────────────────────────
// Mirrors nws-staleness.ts's polygon pruneExpiredAlerts EXACTLY, including
// key order — `ends` (fallback `expires`) — so a zone never outlives its
// storm polygon; entries with no parseable time are kept (fail open, same
// as the polygon path). Called on the same prune tick as the polygon layer
// so a joined zone/county never lags up to a full poll cycle stale.
function isExpired(entry: ZoneAlertEntry, now: number): boolean {
  const end = entry.ends ?? entry.expires;
  if (!end) return false;
  const t = Date.parse(end);
  return !Number.isNaN(t) && t < now;
}

export function pruneExpiredZoneAlerts(nowMs: number = Date.now()): void {
  const kept = allEntries.filter(e => !isExpired(e, nowMs));
  if (kept.length !== allEntries.length) rebuild(kept);
  else repaint();
}

// Re-index `entries`, unpaint the keys/fips that dropped out (else they'd stay
// painted forever, same trap odin-outages.ts guards against), and repaint.
function rebuild(entries: ZoneAlertEntry[]) {
  const nextKeyGroups = new Map<string, ZoneAlertEntry[]>();
  const nextFipsIndex = new Map<string, ZoneAlertEntry[]>();
  const add = (m: Map<string, ZoneAlertEntry[]>, k: string, e: ZoneAlertEntry) =>
    (m.get(k) ?? m.set(k, []).get(k)!).push(e);
  for (const entry of entries) {
    for (const [type, ugc] of entry.zones ?? []) add(nextKeyGroups, tileKey(type, ugc), entry);
    for (const fips of entry.fips ?? []) add(nextFipsIndex, fips, entry);
  }
  for (const key of keyGroups.keys()) if (!nextKeyGroups.has(key)) clearFeature(ZONE_TGT, key);
  for (const fips of fipsIndex.keys()) if (!nextFipsIndex.has(fips)) clearFeature(COUNTY_TGT, fips);
  keyGroups = nextKeyGroups;
  fipsIndex = nextFipsIndex;
  allEntries = entries;
  repaint();
}

function paintFeature(tgt: typeof ZONE_TGT, id: string, kept: ZoneAlertEntry[]) {
  if (!state.map) return;
  const winner = pickWinner(kept);
  state.map.setFeatureState(
    { ...tgt, id },
    { nws_group: winner._group, nws_sev: winner.severity ?? null, nws_multi: kept.length > 1 },
  );
}

// Re-paint everything from the current indexes, or unpaint it all when the
// freshness rule refuses. The active legend filter applies: winner picked
// among matching alerts only; features whose alerts all fail the filter are
// unpainted (cleared). MapLibre paints tiles that load later with the state it
// holds (measured 2026-12-24, maplibre-gl 6.14.0).
function repaint() {
  if (!state.map) return;
  if (!zonesMayDraw()) { clearZoneAlerts(); return; }
  for (const [key, entries] of keyGroups) {
    const kept = entries.filter(matchesFilter);
    if (kept.length) paintFeature(ZONE_TGT, key, kept); else clearFeature(ZONE_TGT, key);
  }
  for (const [fips, entries] of fipsIndex) {
    const kept = entries.filter(matchesFilter);
    if (kept.length) paintFeature(COUNTY_TGT, fips, kept); else clearFeature(COUNTY_TGT, fips);
  }
}

// ── Main entry point: apply a freshly-fetched alerts FeatureCollection ─────
function applyZoneAlerts(fc: { generated_utc?: string; zone_alerts?: ZoneAlertEntry[] } | null | undefined) {
  if (!state.map) return;
  const utc = fc?.generated_utc;
  // An undated answer never replaces a dated pull.
  if (pullAgeMs(utc) === null && pullAgeMs(zoneUtc) !== null) throw new Error('no readable generated_utc');
  zoneUtc = utc;
  const entries = fc?.zone_alerts ?? [];
  if (!entries.length) { forgetZoneAlerts(); return; }

  ensureZoneLayers();
  ensureCountyBoundaries();
  rebuild(entries);
  syncZoneVisibility();
}

// ── Wiring: refetch DATA.nws_alerts (for the zone_alerts sidecar) whenever
//    the polygon layer's own refresh factory lands fresh data, and re-paint
//    after a WebGL context restore, which drops all feature-state. ─────────
let inflight = false;
// Exported for nws-staleness.ts, whose gate's draw hook calls it: entries the
// freshness rule refuses are painted once a new enough zone pull lands.
export async function refetchZoneAlerts(): Promise<void> {
  if (inflight) return;
  inflight = true;
  const abort = new AbortController();
  const abortTimer = setTimeout(() => abort.abort(), ABORT_MS);
  try {
    const resp = await fetch(DATA.nws_alerts, { cache: "no-cache", signal: abort.signal });
    if (!resp.ok) throw new Error(`${resp.status} ${resp.statusText}`);
    applyZoneAlerts(await resp.json());
    failed = false;
  } catch (err) {
    failed = true;
    console.warn("[TransmissionMap] NWS zone-alert refresh failed", err);
    recordDiagEvent('live', `nws-alerts zones: ${err}`);
  } finally {
    clearTimeout(abortTimer);
    inflight = false;
    settled = true;
    emit('nws-zones:settled');
  }
}

export function initNwsZoneJoin() {
  if (!state.map) return;

  on('layer:data', ({ id }) => {
    if (id !== "nws-alerts") return;
    void refetchZoneAlerts();
  });

  // The restored style takes feature-state from its first idle on.
  state.map.on("webglcontextrestored", () => { state.map?.once("idle", repaint); });

  // Keep the zone fill/line layers' visibility synced to the nws-alerts layer
  // instantly, rather than waiting on the next data refresh.
  on('layer:visibility', ({ id }) => { if (id === "nws-alerts") syncZoneVisibility(); });
}
