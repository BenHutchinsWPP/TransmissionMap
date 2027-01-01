// ─── NEXRAD live radar: frame poll ────────────────────────────────────────────
// Role: keep the radar on one consistent, current scan. IEM's "-0" latest-frame
//       alias resolves per tile inside their cache, so during a frame rollover
//       adjacent tiles can come from different volume scans (visible seams).
//       tms.json names the current frame atomically (ridge::USCOMP-N0Q-
//       YYYYMMDDHHMM); polling it and swapping in the timestamped layer name
//       keeps every tile on the same scan. New frames land ~5 min apart; the 60s
//       poll of the tiny JSON keeps swap lag low, and setTiles only fires on a
//       frame change. Polls only while the layer is on, refreshes at once when
//       it is switched on and when the page is shown again.
//       The radar legend's age chip (#radarAge in index.html) shows the age of
//       that US scan, redrawn on every poll whether or not it is answered; the
//       first failure of a run goes to the diagnostics log.
//       Also owns the Canada GeoMet source table (GEOMET_RADAR, geometTiles),
//       which layers/map-layers-conditions.ts (planNexradRadar) builds from.
// Deps: state (map, layerVisibility), constants (radar URLs), live-poll.ts
//       (pollWhileVisible), state-bus.ts (on 'layer:visibility' — switch-on refresh),
//       diag-log.ts (recordDiagEvent), src/i18n (t — the age chip's words).
// Started from layers/add-all-layers.ts via startNexradRadar(), once the
// radar sources and layers exist.

import type { RasterTileSource } from 'maplibre-gl';
import { state } from '../state.js';
import { RADAR_TILE_TEMPLATE, RADAR_TMS_JSON_URL, GEOMET_RADAR_TILE_TEMPLATE } from '../constants.js';
import { pollWhileVisible } from './live-poll.js';
import { on } from '../state-bus.js';
import { recordDiagEvent } from '../diag-log.js';
import { t } from '../../src/i18n/index.js';

const REGISTRY_ID = "nexrad-radar";
let started = false;
let radarFrame = "";   // last applied timestamped layer name
let failing = false;   // the last request gave no scan name

// Canada: ECCC GeoMet WMS, one source per product (GeoMet rejects multi-layer
// GetMap). Both toggle with the nexrad-radar row via the registry mapLayerIds.
export const GEOMET_RADAR = [
  ["geomet-radar-rain", "RADAR_1KM_RRAI"],
  ["geomet-radar-snow", "RADAR_1KM_RSNO"],
] as const;

export const geometTiles = (wmsLayer: string, bust: string) =>
  [GEOMET_RADAR_TILE_TEMPLATE.replace("{layer}", wmsLayer).replace("{bust}", bust)];

// Scans arrive about every 5 min and are 5-10 min old by then.
function renderRadarAge() {
  const el = document.getElementById("radarAge");
  if (!el) return;
  const [, y, mo, d, h, mi] = (/(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)$/.exec(radarFrame) ?? []).map(Number);
  const scan = Date.UTC(y, mo - 1, d, h, mi);
  if (Number.isNaN(scan)) {
    el.textContent = failing ? t("age.feedDown", { name: t("legend.radarIntensity"), age: "" }) : "";
    el.className = "legend-age legend-age--aging";
    return;
  }
  const min = Math.max(0, Math.floor((Date.now() - scan) / 60_000));
  el.textContent = t("age.old", { age: min < 60 ? `${min}m` : `${Math.floor(min / 60)}h` });
  el.title = new Date(scan).toLocaleString(undefined,
    { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  el.className = "legend-age legend-age--" + (min <= 20 ? "fresh" : min <= 60 ? "aging" : "stale");
}

async function refreshRadarFrame() {
  const map = state.map;
  if (!map?.getLayer(REGISTRY_ID)) return;
  if (map.getLayoutProperty(REGISTRY_ID, "visibility") !== "visible") return;
  renderRadarAge();
  try {
    const res = await fetch(RADAR_TMS_JSON_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const tms = await res.json() as { services?: { id: string; layername: string }[] };
    const layername = tms.services?.find(s => s.id === "ridge_uscomp_n0q")?.layername;
    if (!layername) throw new Error("no ridge_uscomp_n0q layer in the answer");
    failing = false;
    if (layername <= radarFrame || !map.getSource(REGISTRY_ID)) return;  // names end in the scan's YYYYMMDDHHMM
    radarFrame = layername;
    renderRadarAge();
    (map.getSource(REGISTRY_ID) as RasterTileSource)
      .setTiles([RADAR_TILE_TEMPLATE.replace("{layer}", layername)]);
    // GeoMet has no frame index we poll; TIME-less GetMap always serves the
    // latest frame, so cache-busting on the IEM frame change (~5 min) is enough.
    for (const [srcId, wmsLayer] of GEOMET_RADAR) {
      const src = map.getSource(srcId) as RasterTileSource | undefined;
      src?.setTiles(geometTiles(wmsLayer, layername));
    }
  } catch (err) {
    // The current frame stays on the map; its age keeps counting on the chip.
    if (!failing) recordDiagEvent('live', `nexrad-radar: ${err}`);
    failing = true;
    renderRadarAge();
  }
}

export function startNexradRadar() {
  void refreshRadarFrame();
  if (started) return;
  started = true;
  pollWhileVisible({
    intervalMs: 60_000,
    active: () => !!state.layerVisibility[REGISTRY_ID],
    run: refreshRadarFrame,
  });
  // Switching the radar on shows the current scan, not whichever frame was
  // last applied before it was switched off.
  on('layer:visibility', ({ id, visible }) => {
    if (visible && id === REGISTRY_ID) void refreshRadarFrame();
  });
}
