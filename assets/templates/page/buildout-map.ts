// ─── buildout-map, page half ─────────────────────────────────────────────────
// Role: the player's words and the undated note (a date field's or a year
//       field's), the title, and the summary figures: the span of dated rows
//       (first, last and peak year or month), then the group figures.
//
// Deps: page-half.ts (types), summary.ts (groupFigures, Figures), payload.ts
//       (types), i18n (t).

import type { PageHalf, PageInput, PageParts } from '../page-half.js';
import { groupFigures, type Figures } from '../summary.js';
import type { TemplatePayload } from '../payload.js';
import { t } from '../../../src/i18n/index.js';
import type { Outcome } from '../../../src/outcome.js';

async function parts({ r, shaped: s }: PageInput): Promise<Outcome<PageParts>> {
  const date = s.timeBin === 'month' || r.fields.find(f => f.name === r.time)?.time === 'date';
  return { ok: true, result: { labels: {
    'bo.play': t('template.bo.play'), 'bo.pause': t('template.bo.pause'), 'bo.total': t('template.bo.total'), 'bo.added': t('template.bo.added'),
    undated: t(date ? 'template.undatedDate' : 'template.undated'),
  } } };
}

function figures(p: TemplatePayload): Figures {
  const tf = p.roles.time!.field, per = new Map<string | number, number>();
  for (const x of p.rows) { const k = x[tf]; if (k !== null && k !== undefined) per.set(k, (per.get(k) ?? 0) + (x.sum ?? x.count)); }
  const ks = [...per.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const span = ks.length ? { first: ks[0], last: ks[ks.length - 1], peak: [...per].sort((a, b) => b[1] - a[1])[0][0] } : undefined;
  return { ...(span && { span }), ...groupFigures(p) };
}

export const page: PageHalf = {
  parts,
  title: (r, n) => t('template.titleNoBy', { layer: n.layer, template: t(r.def.nameKey) }),
  figures,
};
