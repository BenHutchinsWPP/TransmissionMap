// ─── points-per-polygon, page half ───────────────────────────────────────────
// Role: region names as labels, each region's colour by its quantile class (the
//       same in the frame and on the map) and the class rows (colours.class,
//       value.class.<i>); by counties the overlay the main map paints, by any
//       other region its simplified boundaries for the frame. Regions may
//       overlap, so the totals go with the rows and the summary says so.
//
// Deps: page-half.ts (types), regions.ts (overlaps), per-region.ts (classes,
//       outlines), summary.ts (groupFigures), county-overlay.ts (types only),
//       i18n (t, getLocale).

import type { PageHalf, PageInput, PageParts } from '../page-half.js';
import { overlaps } from './regions.js';
import { classBreaks, classOf, classLabels, rampColours, regionFeatures } from '../per-region.js';
import { groupFigures } from '../summary.js';
import type { CountyLegend } from '../../county-overlay.js';
import { t, getLocale } from '../../../src/i18n/index.js';
import type { Outcome } from '../../../src/outcome.js';

async function parts({ shaped: s, rows, byFields, regionNames, title }: PageInput): Promise<Outcome<PageParts>> {
  const field = byFields[0].name;
  const values = new Map<string, number>();
  for (const x of rows) {
    const k = x[field];
    if (k === null || k === undefined || k === 'none') continue;
    values.set(String(k), (values.get(String(k)) ?? 0) + (x.sum ?? x.count));
  }
  const labels = await regionNames(field, values.keys());
  labels[`value.${field}.none`] = t('template.overlay.outside');
  const out: PageParts = { labels, totalOnce: s.totals };
  // Nothing to rank or colour: no classes, no overlay, a neutral line in the card.
  if (!values.size) { labels['ppp.noValues'] = t('template.overlay.noValues'); return { ok: true, result: out }; }
  const overlap = overlaps(rows, s.totals);
  if (overlap) labels['ppp.overlap'] = t('template.overlay.overlap');
  const vs = [...values.values()];
  const breaks = classBreaks(vs);
  const ramp = rampColours(breaks.length);
  const whole = s.measure === 'count' || vs.every(Number.isInteger);
  const min = Math.min(...vs);
  const ranges = () => classLabels(breaks, min, whole, getLocale());
  const colours = Object.fromEntries([...values].map(([k, v]) => [k, ramp[classOf(v, breaks)]]));
  out.colours = { [field]: colours, class: Object.fromEntries(ramp.map((c, i) => [String(i), c])) };
  ranges().forEach((x, i) => { labels[`value.class.${i}`] = x; });
  if (field === 'counties') {
    labels['ppp.onMap'] = t('template.overlay.onMap');
    // A function, so the legend card follows a language change (county-overlay.ts calls it again).
    const legend = (): CountyLegend => {
      const rs = ranges();
      return {
        title: title(), classes: ramp.map((colour, i) => ({ colour, label: rs[i] })),
        note: [t('template.overlay.unshaded'), ...(overlap ? [t('template.overlay.overlap')] : [])].join(' '),
      };
    };
    out.overlay = { colours, legend };
    return { ok: true, result: out };
  }
  const outlines = await regionFeatures(field, new Set(values.keys()));
  if (outlines?.length) out.features = outlines;
  else labels['ppp.noMap'] = t('template.overlay.noMap');
  return { ok: true, result: out };
}

export const page: PageHalf = {
  parts,
  figures: p => ({ ...(p.labels['ppp.overlap'] && { overlap: true as const }), ...groupFigures(p) }),
};
