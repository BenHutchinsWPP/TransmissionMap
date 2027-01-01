// ─── Region step: what the two region-panel archetypes share ─────────────────
// Role: the rows cut to the largest regions, the overlap test and the
//       per-region summary figures (compare-regions.ts, pies-per-region.ts).
//
// Deps: groups.ts (topGroups), summary.ts (round2, TemplateSummary),
//       payload.ts and dataset-core.ts (types).

import { topGroups, type Group } from '../groups.js';
import { round2, type TemplateSummary } from '../summary.js';
import type { ShapeRow } from '../../query/dataset-core.js';
import type { TemplatePayload } from '../payload.js';

/** The `max` largest values of `field` among the rows: those of `named` that have rows, else all. `of`: how many there were to choose from. */
export function largestRegions(rows: readonly ShapeRow[], field: string, max: number, o: { absolute?: true; named?: readonly string[] } = {}):
  { rows: ShapeRow[]; keep: Set<string>; of: number } {
  const totals = new Map<string, number>();
  for (const x of rows) {
    const k = x[field];
    if (k === null || k === undefined || k === 'none') continue;
    const v = x.sum ?? x.count;
    totals.set(String(k), (totals.get(String(k)) ?? 0) + (o.absolute ? Math.abs(v) : v));
  }
  const named = (o.named ?? []).filter(k => totals.has(k));
  const ranked = (named.length ? named : [...totals.keys()]).sort((a, b) => totals.get(b)! - totals.get(a)!);
  const keep = new Set(ranked.slice(0, max));
  return { rows: rows.filter(x => { const k = x[field]; return k !== null && k !== undefined && keep.has(String(k)); }), keep, of: ranked.length };
}

/** A feature tagged with several regions counts in each: more tagged counts than features. */
export const overlaps = (rows: readonly ShapeRow[], totals: { count: number }): boolean =>
  rows.reduce((n, x) => n + x.count, 0) > totals.count;

/** Per region its value and largest group (largest first), and all groups. */
export function regionFigures(p: TemplatePayload): { all: Group[]; regions: NonNullable<TemplateSummary['regions']> } {
  const by = p.roles.by[0].field, split = p.roles.by[1].field;
  const all = topGroups(p, by, Number.MAX_SAFE_INTEGER);
  const nameOf = new Map(all.map(g => [g.key, g.label]));
  const per = new Map<string, Map<string, number>>();
  for (const x of p.rows) {
    const rk = String(x[split]);
    const m = per.get(rk) ?? new Map<string, number>();
    const g = nameOf.get(x[by] ?? null) ?? String(x[by]);
    m.set(g, (m.get(g) ?? 0) + (x.sum ?? x.count));
    per.set(rk, m);
  }
  const regions = [...per].map(([rk, m]) => {
    const value = [...m.values()].reduce((a, b) => a + b, 0);
    const [gk, gv] = [...m].sort((a, b) => b[1] - a[1])[0];
    return { key: p.labels[`value.${split}.${rk}`] ?? rk, value: round2(value), ...(value > 0 && { top: { key: gk, share: round2(gv / value) } }) };
  }).sort((a, b) => b.value - a.value);
  return { all, regions };
}
