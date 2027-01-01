// ─── Template summary: what a model is told about a template ─────────────────
// Role: the summary's shape, its group figures and its one size gate
//       (capSummary): every string ≤ 60 characters, the JSON ≤
//       MAX_SUMMARY_BYTES (flow's `links`: three at most).
//       Used by show-template.ts's summarise and the page halves' figures.
//
// Deps: groups.ts (topGroups), payload.ts (types).

import { topGroups } from './groups.js';
import type { TemplatePayload } from './payload.js';

export interface TemplateSummary {
  measure: string;
  unit?: string;
  total: { count: number; sum?: number };
  groups?: number;
  top?: { key: string; value: number; share: number }[];
  /** A net timeline: groups (and their values) are additions + retirements. */
  rankedBy?: 'additions + retirements';
  /** points-per-polygon: a feature in several regions counts in each (shares are of each feature once). */
  overlap?: true;
  /** by states on a world layer: only features in a US state or territory were read; nearest beside a
   *  US-only layer2 (coverageArea): only the layer's US points were measured. */
  usOnly?: true;
  /** distribution: the binned values' own quantiles (n with a value, p10, median, p90; nearest rank). */
  stats?: { n: number; p10: number; median: number; p90: number };
  /** compare-regions: each panel's region, its value and its largest group's share of it. */
  regions?: { key: string; value: number; top?: { key: string; share: number } }[];
  /** pies-per-region: how many regions are drawn (`regions` lists the largest few). */
  regionCount?: number;
  /** flow: the three largest links (source group → target group), each with its share of all links. */
  links?: { from: string; to: string; value: number; share: number }[];
  /** nearest: numbers only, no feature names (chat trust model). */
  nearest?: NearestFigures;
  /** buildout-map: the first and last year (or month) with a feature, and the one that added the most. */
  span?: { first: string | number; last: string | number; peak: string | number };
  scope: 'area' | 'view';
  complete: boolean;
}

/** nearest: points measured, the median and 90th-percentile distance in km, the threshold, and how many are
 *  within it and beyond it. */
export interface NearestFigures {
  n: number; median_km: number; p90_km: number; within_km: number; within: number; share: number; beyond: number; noTarget?: number;
  /** Points over FAR_KM from every target: the second layer may not cover them (a world layer measured to a US one). */
  over500km?: number;
}

export const MAX_SUMMARY_BYTES = 1024;
const MAX_NAME = 60, SHORT_NAME = 20;
export type Figures = Omit<TemplateSummary, 'measure' | 'unit' | 'rankedBy' | 'total' | 'usOnly' | 'scope' | 'complete'>;
export const round2 = (n: number) => Math.round(n * 100) / 100;

/** The group count and the top 3 groups with their shares; {} without a by field. */
export function groupFigures(p: TemplatePayload): Figures {
  const by = p.roles.by[0]?.field;
  if (!by) return {};
  const groups = topGroups(p, by, Number.MAX_SAFE_INTEGER);
  // Per region: shares of the total with each feature once (payload.totalOnce), not of the overlapping region sums.
  const once = p.totalOnce && (p.roles.measure.name === 'count' ? p.totalOnce.count : p.totalOnce.sum);
  const all = once || groups.reduce((s, g) => s + g.value, 0) || 1;
  const top = groups.slice(0, 3).map(g => ({ key: g.label, value: round2(g.value), share: round2(g.value / all) }));
  return { groups: groups.length, top };
}

const cutNames = <T>(v: T, n: number): T => (typeof v === 'string' ? v.slice(0, n)
  : Array.isArray(v) ? v.map(x => cutNames(x, n))
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cutNames(x, n)]))
  : v) as T;
const sized = (s: TemplateSummary) => new TextEncoder().encode(JSON.stringify(s)).length;
/** The one gate on what a model is told: every string ≤ 60 characters, the JSON ≤ MAX_SUMMARY_BYTES. The smallest regions go first, then the smallest links, then the smallest groups. */
export function capSummary(s: TemplateSummary): TemplateSummary {
  let out = cutNames(s.links ? { ...s, links: s.links.slice(0, 3) } : s, MAX_NAME);
  for (const list of ['regions', 'links', 'top'] as const) {
    while (sized(out) > MAX_SUMMARY_BYTES && out[list]?.length) {
      out = { ...out, [list]: cutNames(out[list]!.slice(0, -1), SHORT_NAME) };
    }
  }
  return out;
}
