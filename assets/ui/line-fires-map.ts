// ─── Line tools: the chosen line's recorded fires on the map (lazy) ──────────
// Role: draws what the Line tab's Recorded fires section shows (LineMarks): the parts of the line inside a
//       perimeter in dark dashes over `lt-line`, their years beside them, the outlines of the line's own fires,
//       and the outline of the fires pointed at.
//   showLineFires(marks)   draw or redraw; null removes every mark and hands the Past outlines back to the rows
//   pointOutline(ids)      bring out those fires' outlines
//   partLabel(part, fires) the text beside one burned part (pure)
//       Outlines: with "fire-history-fires" on, that layer filtered to the line's fires (followLine); off, `lt-`
//       layers of the same look over its source when the file is in memory, else none. The file is never fetched
//       here. Pointing at an outline brings out its bar (pointFires), through map-input.ts.
// Deps: state.ts, state-bus.ts (on: layer:visibility, layer:data), map-input.ts, overlay-layers.ts,
//       lines/along.ts (sliceAt, pointAt), layers/fire-history-outlines.ts (followLine),
//       layers/map-layers-conditions.ts (planFireHistoryFires), line-fires-section.ts (pointFires),
//       ui-legends.ts (updateLegends), i18n (t). Loaded by: ui-line.ts.

import type { FilterSpecification, LayerSpecification } from 'maplibre-gl';
import { state } from '../state.js';
import { on } from '../state-bus.js';
import { onMapPoint, onMapPointLeave, type MapPointerEvent, type Unsubscribe } from '../map-input.js';
import { sliceAt, pointAt } from '../lines/along.js';
import type { FireBar, LineFire } from '../lines/line-fires.js';
import { followLine } from '../layers/fire-history-outlines.js';
import { planFireHistoryFires } from '../layers/map-layers-conditions.js';
import { pointFires, type LineMarks } from './line-fires-section.js';
import { updateLegends } from './ui-legends.js';
import { setGeojson, removeOverlay } from './overlay-layers.js';
import { t } from '../../src/i18n/index.js';

const FIRES = 'fire-history-fires';
const PAST_FILL = 'fire-history-fires-fill';
const OWN_FILL = 'lt-fires-fill';
const OWN = [OWN_FILL, 'lt-fires-preliminary'];
const HOT = 'lt-fire-hot';

let marks: LineMarks | null = null;
let hot: string[] = [];        // the outlines brought out
let atMap: string[] = [];      // the fires last found under the pointer
let unsubscribe: Unsubscribe[] = [];

const same = (a: string[], b: string[]) => a.join('\n') === b.join('\n');
const only = (ids: string[]) => ['in', ['get', 'fire_id'], ['literal', ids]] as unknown as FilterSpecification;
const fc = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features });

/** The distinct years of the fires whose bars touch `part`; past four, their number and span. */
export function partLabel(part: FireBar, fires: Pick<LineFire, 'year' | 'bars'>[]): string {
  const there = fires.filter(f => f.bars.some(b => b.from <= part.to && b.to >= part.from));
  const years = [...new Set(there.map(f => f.year))].sort();
  return years.length > 4 ? t('wf.line.cluster', { n: there.length, first: years[0], last: years[years.length - 1] })
    : years.join(', ');
}

export function showLineFires(next: LineMarks | null): void {
  if (!next) {
    if (!marks) return;
    marks = null;
    hot = [];
    atMap = [];
    for (const off of unsubscribe) off();
    unsubscribe = [];
    removeOverlay(['lt-burned-label', 'lt-burned', HOT, ...OWN], ['lt-burned', 'lt-burned-label']);
    pointFires([]);
    followLine(null);
    updateLegends();
    return;
  }
  if (!marks) unsubscribe = [onMapPoint(atPointer), onMapPointLeave(() => fromMap([]))];
  marks = next;
  const own = (ids: string[]) => ids.filter(id => next.fireIds.includes(id));
  atMap = own(atMap);
  if (atMap.length) pointFires(atMap);   // the section's rows are new
  pointOutline(own(hot));
  subscribe();
  followLine(marks.fireIds);
  drawBurned();
  drawOutlines();
  updateLegends();
}

export function pointOutline(ids: string[]): void {
  if (same(ids, hot)) return;
  hot = ids;
  if (state.map?.getLayer(HOT)) state.map.setFilter(HOT, only(hot));
}

let subscribed = false;
function subscribe() {
  if (subscribed) return;
  subscribed = true;
  const again = ({ id }: { id: string }) => {
    if (id !== FIRES || !marks) return;
    drawOutlines();
    updateLegends();
  };
  on('layer:visibility', again);
  on('layer:data', again);
}

/** Adds a layer under `before`, or on top while that layer is not there. */
function add(spec: LayerSpecification, before?: string) {
  const map = state.map!;
  if (!map.getLayer(spec.id)) map.addLayer(spec, before && map.getLayer(before) ? before : undefined);
}

function drawBurned() {
  if (!state.map || !marks) return;
  const { line, parts, fires } = marks;
  setGeojson('lt-burned', fc(parts.map(p => ({ type: 'Feature', properties: {},
    geometry: { type: 'LineString', coordinates: sliceAt(line, p.from, p.to) } }))));
  setGeojson('lt-burned-label', fc(parts.map(p => ({ type: 'Feature', properties: { label: partLabel(p, fires) },
    geometry: { type: 'Point', coordinates: pointAt(line, (p.from + p.to) / 2) } }))));
  add({ id: 'lt-burned', type: 'line', source: 'lt-burned', layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': '#0f172a', 'line-width': 3, 'line-dasharray': [2, 1.5] } }, 'lt-span');
  add({ id: 'lt-burned-label', type: 'symbol', source: 'lt-burned-label',
    layout: { 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Regular'], 'text-size': 12,
      'text-variable-anchor': ['left', 'right'], 'text-radial-offset': 0.8 },
    paint: { 'text-color': '#7c2d12', 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 } });
}

function drawOutlines() {
  const map = state.map;
  if (!map || !marks) return;
  const ids = marks.fireIds;
  const held = ids.length > 0 && !!state.sourcesLoaded[FIRES] && !!map.getSource(FIRES);
  if (!held) { removeOverlay([HOT, ...OWN], []); return; }
  if (state.layerVisibility[FIRES]) removeOverlay(OWN, []);
  else {
    const plans = planFireHistoryFires().flatMap(step => 'layer' in step ? [step.layer] : []);
    plans.forEach((plan, i) => {
      const planned = (plan as { filter?: FilterSpecification }).filter;
      const filter = (planned ? ['all', planned, only(ids)] : only(ids)) as FilterSpecification;
      if (map.getLayer(OWN[i])) map.setFilter(OWN[i], filter);
      else add({ ...plan, id: OWN[i], filter } as LayerSpecification, map.getLayer(HOT) ? HOT : 'lt-line-casing');
    });
  }
  add({ id: HOT, type: 'line', source: FIRES, filter: only(hot),
    paint: { 'line-color': '#7c2d12', 'line-width': 3 } } as LayerSpecification, 'lt-line-casing');
}

function atPointer(e: MapPointerEvent) {
  const map = state.map;
  if (!map) return;
  const layer = map.getLayer(OWN_FILL) ? OWN_FILL
    : state.layerVisibility[FIRES] && map.getLayer(PAST_FILL) ? PAST_FILL : null;
  const found = layer ? map.queryRenderedFeatures(e.point, { layers: [layer] }) : [];
  fromMap([...new Set(found.map(f => String(f.properties.fire_id)))].sort());
}

function fromMap(ids: string[]) {
  if (same(ids, atMap)) return;
  atMap = ids;
  pointFires(ids);
  pointOutline(ids);
}
