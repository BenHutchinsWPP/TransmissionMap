// ─── flow, page half ─────────────────────────────────────────────────────────
// Role: the region sides' names (a legend's name wins), the overlap note, the
//       frame's words, the title, and the summary figures: the source groups'
//       count and the links, largest first (capSummary keeps three and cuts
//       their names).
//
// Deps: page-half.ts (types), regions.ts (overlaps), summary.ts (round2),
//       payload.ts and dataset-core.ts (types), i18n (t).

import type { PageHalf, PageInput, PageParts } from '../page-half.js';
import { overlaps } from './regions.js';
import { round2 } from '../summary.js';
import type { TemplatePayload } from '../payload.js';
import type { ShapeKey } from '../../query/dataset-core.js';
import { t } from '../../../src/i18n/index.js';
import type { Outcome } from '../../../src/outcome.js';

async function parts({ shaped: s, rows, byFields, labels: kept, regionNames }: PageInput): Promise<Outcome<PageParts>> {
  const labels: Record<string, string> = {};
  for (const f of byFields) {
    const codes = new Set(rows.map(x => x[f.name]).filter(k => k !== null && k !== undefined && k !== 'none').map(String));
    Object.assign(labels, await regionNames(f.name, codes));
  }
  // The legend's own name for a value wins.
  Object.assign(labels, kept);
  if (overlaps(rows, s.totals)) labels['flow.overlap'] = t('template.overlay.overlap');
  Object.assign(labels, { 'flow.hint': t('template.flow.hint'), 'flow.only': t('template.flow.only'), noData: t('template.noData'), smaller: t('template.smaller') });
  return { ok: true, result: { labels } };
}

/** Each link is named by its two groups' labels, with its share of all links. */
function figures(p: TemplatePayload) {
  const by = p.roles.by[0].field, to = p.roles.by[1].field;
  const name = (f: string, k: ShapeKey | undefined) => k === null || k === undefined ? p.labels.none ?? 'none' : p.labels[`value.${f}.${k}`] ?? String(k);
  const all = p.rows.reduce((n, x) => n + (x.sum ?? x.count), 0) || 1;
  const links = [...p.rows].sort((a, b) => (b.sum ?? b.count) - (a.sum ?? a.count))
    .map(x => ({ from: name(by, x[by]), to: name(to, x[to]), value: round2(x.sum ?? x.count), share: round2((x.sum ?? x.count) / all) }));
  return { groups: new Set(p.rows.map(x => x[by])).size, links };
}

export const page: PageHalf = {
  parts,
  title: (_r, n) => t('template.titleFlow', { layer: n.layer, value: n.value, from: n.fields[0], to: n.fields[1] }),
  figures,
};
