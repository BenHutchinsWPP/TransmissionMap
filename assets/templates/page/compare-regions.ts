// ─── compare-regions, page half ──────────────────────────────────────────────
// Role: the regions the panels show — the Area's own codes, else a `where` on
//       the split field, else the largest — at most MAX_REGIONS; the rows cut
//       to them, the regions named, and the per-region summary figures.
//
// Deps: page-half.ts (types), regions.ts (the shared region step),
//       i18n (t).

import type { PageHalf, PageInput, PageParts } from '../page-half.js';
import { largestRegions, overlaps, regionFigures } from './regions.js';
import { t } from '../../../src/i18n/index.js';
import type { Outcome } from '../../../src/outcome.js';

/** At most this many region panels. */
export const MAX_REGIONS = 6;

async function parts({ r, shaped: s, rows, labels: kept, regionNames }: PageInput): Promise<Outcome<PageParts>> {
  const sp = r.split!;
  const asked = r.area && (r.area.kind === sp || r.areaField === sp) ? r.area.codes.map(String)
    : r.where.find(c => c.field === sp && (c.op === 'contains_any' || c.op === 'in' || c.op === '='))?.value;
  const named = (Array.isArray(asked) ? asked : asked !== undefined ? [asked] : []).map(String);
  const top = largestRegions(rows, sp, MAX_REGIONS, { named });
  const labels: Record<string, string> = {};
  if (top.of > MAX_REGIONS) labels['cmp.more'] = t('template.cmp.more', { n: MAX_REGIONS, total: top.of });
  if (s.scope === 'view') labels['cmp.view'] = t('template.cmp.view');
  if (overlaps(rows, s.totals)) labels['cmp.overlap'] = t('template.overlay.overlap');
  // The legend's own name for a value wins.
  Object.assign(labels, await regionNames(sp, top.keep), kept);
  return { ok: true, result: { rows: top.rows, labels } };
}

export const page: PageHalf = {
  parts,
  figures: p => {
    const { all, regions } = regionFigures(p);
    return { groups: all.length, regions };
  },
};
