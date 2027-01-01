// ─── The stretch of power line near a tapped fire ────────────────────────────
// Role: for each fire registry layer that has near-line distances (the two of the live feed, and the Wildfire
// board where the registry holds it), three style layers on the shared "wildfire-live" source (casing along
// the line, dashed link from the fire, distance label), at rest matching nothing. selectNearStretch() points
// one registry layer's three at the `_type: "near_line"` features sharing the tapped record's `near_key`;
// clearNearStretch() puts them all back.
// map-layers-conditions.ts plans the layers, popup.ts selects and clears.
// Deps: state.ts, popup-wildfire.ts (fmtNearAbout), src/registry (layerById), src/i18n (t).

import type { FilterSpecification, LayerSpecification } from 'maplibre-gl';
import { state } from '../state.js';
import { fmtNearAbout } from '../popup-wildfire.js';
import { t } from '../../src/i18n/index.js';
import { layerById } from '../../src/registry/index.js';
import type { LayerPlan } from './layer-plan.js';

const SOURCE = 'wildfire-live';
const REGISTRY_IDS = ['wildfire-live', 'wildfire-incidents', ...(layerById('wildfire-board') ? ['wildfire-board'] : [])];
const PARTS = [
  { suffix: '-near-casing', kinds: ['near', 'inside'] },
  { suffix: '-near-link', kinds: ['link'] },
  { suffix: '-near-label', kinds: ['link'] },
];
const NOTHING: FilterSpecification = ['==', ['get', '_type'], ''];

const layer = (spec: Record<string, unknown>) =>
  ({ layer: { source: SOURCE, filter: NOTHING, ...spec } as LayerSpecification });

/** The look of a lit stretch, shared with wildfire-stretches.ts. */
export const CASING = {
  type: 'line',
  layout: { 'line-cap': 'round', 'line-join': 'round' },
  paint: {
    'line-color': '#fff200',
    'line-width': ['interpolate', ['linear'], ['zoom'], 4, 6, 10, 9, 13, 12],
  },
};

/** The casings, planned below the transmission lines. */
export const planNearCasings = (): LayerPlan => REGISTRY_IDS.map(r => layer({ id: `${r}-near-casing`, ...CASING }));

/** The look of a link and of its label. */
const LINK = {
  type: 'line',
  paint: { 'line-color': '#1a1a2e', 'line-width': 1.5, 'line-dasharray': [3, 2] },
};
const LABEL = {
  type: 'symbol',
  layout: {
    'symbol-placement': 'line-center',
    'text-field': '',
    'text-font': ['Noto Sans Regular'],
    'text-size': 12,
    'text-allow-overlap': false,
  },
  paint: { 'text-color': '#1a1a2e', 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 },
};

/** The links and their labels, planned with the fire points. */
export const planNearLinks = (): LayerPlan => REGISTRY_IDS.flatMap(r => [
  layer({ id: `${r}-near-link`, ...LINK }),
  layer({ id: `${r}-near-label`, ...LABEL }),
]);

function setFilter(id: string, filter: FilterSpecification) {
  if (state.map?.getLayer(id)) state.map.setFilter(id, filter);
}

export function selectNearStretch(registryId: string | undefined, props: Record<string, unknown>) {
  const key = props.near_key;
  if (!registryId || !REGISTRY_IDS.includes(registryId)) return;
  if ((props._type !== 'perimeter' && props._type !== 'incident') || typeof key !== 'string' || !key) return;
  for (const { suffix, kinds } of PARTS) {
    setFilter(registryId + suffix, ['all', ['==', ['get', '_type'], 'near_line'],
      ['in', ['get', 'kind'], ['literal', kinds]], ['==', ['get', 'near_key'], key]]);
  }
  const label = `${registryId}-near-label`;
  if (state.map?.getLayer(label)) {
    state.map.setLayoutProperty(label, 'text-field',
      t('wf.link', { distance: fmtNearAbout(props, Number(props.near_mi)), kv: Number(props.near_kv) }));
  }
}

export function clearNearStretch() {
  for (const r of REGISTRY_IDS) for (const { suffix } of PARTS) setFilter(r + suffix, NOTHING);
}
