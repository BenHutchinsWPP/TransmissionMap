// ─── The Near-term view's map labels ─────────────────────────────────────────
// Role: one label per alert, "wildfire-ahead-label", on a point source of its own, "wildfire-ahead-labels": a
// polygon in several parts would repeat its label, and a style expression cannot write Pacific time. Each alert
// with a shape gives a point at the centre of its largest part, carrying the row's properties (so the layer's
// conditions and the Area filter reach it) and `label`: product and office, then the times. A missing office or
// time is left out. The points are rebuilt when the layer's rows land, when it is switched on, when the language
// changes and, as the times say "today", when the Pacific day changes. The list is empty while the feed's freshness
// gate, handed over through judgeLabelsBy(), refuses the pull.
// Nothing here runs when the registry does not hold the layer (production builds).
// Imported by: add-all-layers.ts (plan and start), live/wildfire-ahead-staleness.ts (the gate and the redraw).
// Deps: state.ts, state-bus.ts, src/registry (layerById), src/i18n (t), constants.ts (EMPTY_FC),
// utils/pacific-time.ts (fmtPacific), templates/per-region.ts (regionCentre), layer-plan.ts (type),
// live/freshness-gate.ts (type).

import type { GeoJSONSource, LayerSpecification } from 'maplibre-gl';
import { state } from '../state.js';
import { on } from '../state-bus.js';
import { EMPTY_FC } from '../constants.js';
import { fmtPacific } from '../utils/pacific-time.js';
import { regionCentre } from '../templates/per-region.js';
import { layerById } from '../../src/registry/index.js';
import { t } from '../../src/i18n/index.js';
import type { LayerPlan } from './layer-plan.js';
import type { FreshnessGate } from '../live/freshness-gate.js';

const AHEAD = 'wildfire-ahead';
const SOURCE = 'wildfire-ahead-labels';

export function planWildfireAheadLabels(): LayerPlan {
  const credit = layerById(AHEAD)?.data?.credit;
  if (!credit) return [];
  return [{ source: SOURCE, spec: { type: 'geojson', data: EMPTY_FC, attribution: credit } }, { layer: {
    id: 'wildfire-ahead-label',
    type: 'symbol',
    source: SOURCE,
    layout: {
      'text-field': ['get', 'label'],
      'text-font': ['Noto Sans Regular'],
      'text-size': ['interpolate', ['linear'], ['zoom'], 4, 10, 10, 13],
      'text-variable-anchor': ['left', 'right', 'top', 'bottom'],
      'text-radial-offset': 1,
      'text-max-width': 24,
    },
    paint: { 'text-color': '#1a1a2e', 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 },
  } as LayerSpecification }];
}

function labelText(p: Record<string, unknown>, now: Date): string {
  const when = (v: unknown) => v ? fmtPacific(String(v), now, { zone: true }) : '';
  const from = when(p.starts_utc), to = when(p.ends_utc);
  const times = from && to ? t('wf.ahead.span', { from, to })
    : from ? `${t('wf.col.starts')} ${from}` : to ? `${t('wf.col.ends')} ${to}` : '';
  return [[p.product, p.office].filter(Boolean).join(', '), times].filter(Boolean).join('\n');
}

/** One labelled point for each row that has a shape. */
export function labelPoints(rows: readonly GeoJSON.Feature[], now = new Date()): GeoJSON.Feature<GeoJSON.Point>[] {
  return rows.flatMap(row => {
    const centre = regionCentre(row.geometry);
    if (!centre) return [];
    const p = row.properties ?? {};
    return [{ type: 'Feature', geometry: { type: 'Point', coordinates: centre },
      properties: { ...p, label: labelText(p, now) } } as GeoJSON.Feature<GeoJSON.Point>];
  });
}

const pacificDay = () => new Date().toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles' });
let drawnDay = '';
let gate: Pick<FreshnessGate, 'mayDraw'> = { mayDraw: () => true };

export function judgeLabelsBy(feedGate: Pick<FreshnessGate, 'mayDraw'>) { gate = feedGate; }

function draw() {
  drawnDay = pacificDay();
  const source = state.map?.getSource(SOURCE) as GeoJSONSource | undefined;
  if (typeof source?.setData !== 'function') return;
  const rows = gate.mayDraw() ? (state.sourcesData[AHEAD] ?? []) as GeoJSON.Feature[] : [];
  source.setData({ type: 'FeatureCollection', features: labelPoints(rows) });
}
export { draw as redrawAheadLabels };

let started = false;
/** Keeps the labels in step with the rows; called once the map has its layers. */
export function startWildfireAheadLabels() {
  if (!layerById(AHEAD)) return;
  draw();
  if (started) return;
  started = true;
  on('layer:data', ({ id }) => { if (id === AHEAD) draw(); });
  on('layer:visibility', ({ id, visible }) => { if (id === AHEAD && visible) draw(); });
  on('lang:changed', draw);
  setInterval(() => { if (pacificDay() !== drawnDay) draw(); }, 60_000);
}
