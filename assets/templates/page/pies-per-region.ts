// ─── pies-per-region, page half ──────────────────────────────────────────────
// Role: a pie for each of the MAX_PIES largest regions (the Area's, a where's
//       or the whole layer's): the rows cut to them, the regions named and
//       their outlines and centres sent (the frame draws no region it has no
//       outline for), the title and the summary figures.
//
// Deps: page-half.ts (types), regions.ts (the shared region step),
//       per-region.ts (regionFeatures, regionCentre), summary.ts (round2),
//       i18n (t).

import type { PageHalf, PageInput, PageParts } from '../page-half.js';
import { largestRegions, overlaps, regionFigures } from './regions.js';
import { regionFeatures, regionCentre } from '../per-region.js';
import { round2 } from '../summary.js';
import { t } from '../../../src/i18n/index.js';
import type { Outcome } from '../../../src/outcome.js';

/** At most this many pies (the regions with the largest totals). */
export const MAX_PIES = 250;

async function parts({ r, shaped: s, rows, regionNames }: PageInput): Promise<Outcome<PageParts>> {
  const sp = r.split!;
  const top = largestRegions(rows, sp, MAX_PIES, { absolute: true });
  const labels: Record<string, string> = {};
  const out: PageParts = { rows: top.rows, labels, totalOnce: s.totals };
  if (top.of > MAX_PIES) labels['pie.more'] = t('template.cmp.more', { n: MAX_PIES, total: top.of });
  Object.assign(labels, await regionNames(sp, top.keep));
  if (overlaps(rows, s.totals)) labels['pie.overlap'] = t('template.overlay.overlap');
  const outlines = await regionFeatures(sp, top.keep);
  if (!outlines?.length) labels['pie.noMap'] = t('template.overlay.noMap');
  else {
    const centres: Record<string, [number, number]> = {};
    for (const f of outlines) { const c = regionCentre(f.geometry); if (c && typeof f.id === 'string') centres[f.id] = c; }
    out.features = outlines;
    out.centres = centres;
    Object.assign(labels, { 'field.longitude': t('template.longitude'), 'field.latitude': t('template.latitude') });
  }
  Object.assign(labels, { 'pie.size': t('template.pies.size'), 'pie.only': t('template.flow.only'), noData: t('template.noData') });
  return { ok: true, result: out };
}

export const page: PageHalf = {
  parts,
  title: (_r, n) => t('template.titlePies', { layer: n.layer, value: n.value, field: n.fields[0], region: n.fields[1] }),
  // The five largest regions and the three largest groups, so a world of regions fits in 1 KB.
  figures: p => {
    const { all, regions } = regionFigures(p);
    const sum = all.reduce((n, g) => n + g.value, 0) || 1;
    return {
      groups: all.length, regionCount: regions.length,
      top: all.slice(0, 3).map(g => ({ key: g.label, value: round2(g.value), share: round2(g.value / sum) })),
      regions: regions.slice(0, 5),
    };
  },
};
