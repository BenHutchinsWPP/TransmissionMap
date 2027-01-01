// ─── The lines named in the Wildfire table, lit on the map ───────────────────
// Role: one casing layer, "wildfire-board-stretches", on the live feed's "wildfire-live" source. It shows the
// `_type: "near_line"` stretches (`near` and `inside`) whose `near_key` belongs to a fire the Wildfire board draws
// now, so the Area, a condition or a selection that hides a flame puts out its stretch too. The key holds the
// stated distance: a feed newer than the board, with another distance, lights nothing. The filter holds keys only,
// so it fits the feed whenever that lands or changes.
// Nothing here runs when the registry does not hold the board (production builds).
// Imported by: add-all-layers.ts (plan and start).
// Deps: state.ts, state-bus.ts, src/registry (layerById), near-stretch.ts (CASING), layer-plan.ts (type),
// query/dataset-query.ts (dynamic: which rows the map draws).

import type { FilterSpecification, LayerSpecification } from 'maplibre-gl';
import { state } from '../state.js';
import { on } from '../state-bus.js';
import { layerById } from '../../src/registry/index.js';
import { CASING } from './near-stretch.js';
import type { LayerPlan } from './layer-plan.js';

const BOARD = 'wildfire-board';
const STRETCHES = 'wildfire-board-stretches';

const stretchesOf = (keys: unknown[]): FilterSpecification => ['all', ['==', ['get', '_type'], 'near_line'],
  ['in', ['get', 'kind'], ['literal', ['near', 'inside']]],
  ['in', ['get', 'near_key'], ['literal', keys]]] as FilterSpecification;

/** The casing, planned with the perimeters, below the transmission lines. */
export const planWildfireStretches = (): LayerPlan => layerById(BOARD)
  ? [{ layer: { id: STRETCHES, source: 'wildfire-live', filter: stretchesOf([]), ...CASING } as LayerSpecification }]
  : [];

let asked = 0;
async function light() {
  if (!state.layerVisibility[BOARD]) return;
  const turn = ++asked;
  const { query } = await import('../query/dataset-query.js');
  const drawn = await query(BOARD, { asDrawn: true, fields: ['near_key'] });
  if (turn !== asked || !state.map?.getLayer(STRETCHES)) return;
  const keys = drawn.ok ? drawn.result.rows.map(r => r.props.near_key).filter(k => typeof k === 'string' && k) : [];
  state.map.setFilter(STRETCHES, stretchesOf(keys));
}

let started = false;
/** Keeps the stretches in step with the flames; called once the map has its layers. */
export function startWildfireStretches() {
  if (started || !layerById(BOARD)) return;
  started = true;
  const relight = () => void light();
  const ofBoard = ({ id }: { id: string }) => { if (id === BOARD) relight(); };
  on('layer:data', ofBoard);
  on('layer:visibility', ofBoard);
  on('url:write', relight);
  on('view:applied', relight);
}
