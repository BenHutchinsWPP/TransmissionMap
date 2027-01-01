// ─── Past fire outlines that follow the rows ────────────────────────────────
// Role: while the Past layer's rows ("fire-history-lines") are narrowed, by a condition, the Area or an isolating
// selection, the outline layers ("fire-history-fires") draw only the fires that have a row left, by `fire_id`,
// within their planned filters; else the planned filters alone, which is also the answer when the rows cannot
// be read. The rows are asked with explicit options, so the stretch layer may be off; their file is read only
// when something narrows. Nothing is read while the outlines are off, and nothing runs when the registry does
// not hold the layers (production builds).
// While one line's fires are in view (followLine), the outline layers hold exactly its fires and the rows are not
// asked; followedLine() tells the legend which.
// Imported by: add-all-layers.ts, ui/line-fires-map.ts, ui/wildfire-legend.ts.
// Deps: state.ts, state-bus.ts, src/registry (layerById), area-filter.ts (areaCondition), base-filters.ts
// (BASE_LAYER_FILTERS), query/dataset-query.ts (dynamic).

import type { FilterSpecification } from 'maplibre-gl';
import { state } from '../state.js';
import { on } from '../state-bus.js';
import { layerById } from '../../src/registry/index.js';
import { areaCondition } from '../../src/registry/area-filter.js';
import { BASE_LAYER_FILTERS } from './base-filters.js';

const ROWS = 'fire-history-lines';
const FIRES = 'fire-history-fires';

/** The fires with a row left, or null when nothing narrows the rows or they cannot be read. */
async function firesLeft(): Promise<string[] | null> {
  const where = state.where[ROWS] ?? [];
  const reach = state.area && areaCondition(layerById(ROWS)!.dataset, state.area);
  const area = reach && reach !== 'all' && !('unfiltered' in reach) ? state.area : null;
  const selected = state.sel?.ids[ROWS];
  const isolated = state.sel?.mode === 'isolate' && !!selected?.length;
  if (!where.length && !area && !isolated) return null;
  const asks = [{ where, area, ids: isolated ? selected : undefined }];
  // A kept selection's rows are drawn whatever the conditions say, so their fires are too.
  if (!isolated && selected?.length) asks.push({ where: [], area: null, ids: selected });
  const { aggregate } = await import('../query/dataset-query.js');
  const fires = new Set<string>();
  for (const opts of asks) {
    const r = await aggregate(ROWS, { ...opts, groupBy: 'fire_id', sum: [] });
    if (!r.ok) return null;
    for (const g of r.result.groups) if (g.key !== null) fires.add(String(g.key));
  }
  return [...fires].sort();
}

/** Limits each outline layer to `fires` within its planned filter; null: the planned filter alone. */
function limit(fires: string[] | null) {
  for (const id of layerById(FIRES)?.mapLayerIds ?? []) {
    if (!state.map?.getLayer(id)) continue;
    const planned = BASE_LAYER_FILTERS[id] ?? null;
    const only = fires && ['in', ['get', 'fire_id'], ['literal', fires]];
    const next = (!only ? planned : planned ? ['all', planned, only] : only) as FilterSpecification | null;
    // Against the layer's own filter: a layer added anew, or refiltered elsewhere, gets it again.
    if (JSON.stringify(state.map.getFilter(id) ?? null) !== JSON.stringify(next)) state.map.setFilter(id, next);
  }
}

let line: string[] | null = null;   // the fires of the line in view
let asked = 0;
async function follow() {
  if (line) return limit(line);
  if (!state.layerVisibility[FIRES]) return;
  const turn = ++asked;
  const fires = await firesLeft();
  if (turn === asked) limit(fires);
}

/** The fires of the line in view: the outlines hold exactly these, whatever narrows the rows. Null: they follow the rows again. */
export function followLine(ids: string[] | null): void {
  if (!ids && !line) return;
  line = ids;
  asked++;
  // Outlines that are off are not asked about: they get their planned filter, and the rows' answer when switched on.
  if (!ids && !state.layerVisibility[FIRES]) limit(null);
  void follow();
}

export const followedLine = (): string[] | null => line;

let started = false;
/** Keeps the outlines in step with the rows; called once the map has its layers. */
export function startFireHistoryOutlines() {
  if (started || !layerById(FIRES)) return;
  started = true;
  const again = () => void follow();
  const ofEither = ({ id }: { id: string }) => { if (id === ROWS || id === FIRES) again(); };
  on('layer:data', ofEither);
  on('layer:visibility', ofEither);
  on('url:write', again);
  on('view:applied', again);
  again();
}
