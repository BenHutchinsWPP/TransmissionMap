// ─── What a feature is called ────────────────────────────────────────────────
// Role: `featureName(layerId, props)` — one feature's name as plain text, or
//       null when it has none: the layer's FIELD_ROLES label (`name` where it
//       has none), then its FALLBACK_FIELD; a RULES entry replaces both.
//       Escaping, the words for a feature without a name and every decoration
//       ("Path …", "(120 MW)") are the caller's.
//       A layer whose label is its name needs no edit here.
// Deps: index.ts (LAYERS), field-roles.ts (FIELD_ROLES),
//       assets/grid-ops/ba-graph.ts (nodeLabel). Pure.

import { LAYERS } from './index.js';
import { FIELD_ROLES } from './field-roles.js';
import { nodeLabel } from '../../assets/grid-ops/ba-graph.js';

type Props = Record<string, unknown>;

/** Registry id → the field read when the label is empty. */
const FALLBACK_FIELD: Record<string, string> = {
  'hifld-natgas-lines': 'operator',
  'wecc-paths': 'number',
  'nerc-regions': 'code',
  'crithab': 'sciname',
};

/** HIFLD's words for an end or an owner it does not name: TAP140567, DEADEND, NOT AVAILABLE, N/A, a bare number. A name such as TAPPAN is none of them. */
const HIFLD_PLACEHOLDER = /^\s*(UNKNOWN|TAP|DEAD ?END|RISER|NOT AVAILABLE|N\/A)?\s*\d*\s*$/i;
const hifldNamed = (v: unknown) => !!v && !HIFLD_PLACEHOLDER.test(String(v));

const county = (p: Props) => p.NAME && p.STATE_NAME ? `${p.NAME}, ${p.STATE_NAME}` : p.NAME;

/** Registry or map-layer id → its name, where the label is not the name. */
const RULES = new Map<string, (p: Props) => unknown>([
  ['hifld-transmission-lines', p => hifldNamed(p.SUB_1) && hifldNamed(p.SUB_2) ? `${p.SUB_1} → ${p.SUB_2}`
    : hifldNamed(p.OWNER) ? p.OWNER : null],
  ['railroads', p => p.RROWNER1 === 'XXXX' ? null : p.RROWNER1],   // XXXX: NARN's unknown owner
  ['osm-pipelines-points', p => p.pipeline],
  ['boem-wind-leases', p => p.project || p.company],
  ['nws-alerts', p => p.event],
  ['us-counties', county],
  ['odin-outages', county],
  ['fema-nri', county],
  ['nws-county-fill', county],
  ['wildfire-ahead', p => [p.product, p.office].filter(Boolean).join(', ')],
  ['fire-history-lines', p => p.fire ? [p.fire, p.year].filter(Boolean).join(', ') : null],
  ['bai-arrows', p => p.from && p.to ? `${nodeLabel(String(p.from))} → ${nodeLabel(String(p.to))}` : null],
]);

/** The name of a feature of `layerId` (a map-layer id or a registry id). */
export function featureName(layerId: string, props: Props): string | null {
  const id = LAYERS.find(l => l.mapLayerIds.includes(layerId))?.id ?? layerId;
  const rule = RULES.get(layerId) ?? RULES.get(id);
  const label = FIELD_ROLES[id]?.label ?? 'name';
  const name = rule ? rule(props) : props[label] || props[FALLBACK_FIELD[id] ?? label];
  return name ? String(name) : null;
}
