// ─── nearest, page half ──────────────────────────────────────────────────────
// Role: each point's distance to the nearest feature of `layer2` (read whole:
//       GeoJSON only): rows per point {d_km, to}, rows[i] belonging to
//       features[i]; `second` holds only the targets some point is nearest to,
//       each once, without ids; the frame's words, the title, the scope line
//       beside a US-only layer2, and summary figures that are numbers only, no
//       names (chat trust model; NearestFigures has number fields only).
//
// Deps: page-half.ts (types), nearest.ts (nearest), template-params.ts
//       (WITHIN_DEFAULT), summary.ts (round2, NearestFigures), payload.ts and
//       area-filter.ts (types), registry (layerById), units.ts (getUnits), i18n (t).
//       The row reader and coverageArea come in with PageInput.

import type { PageHalf, PageInput, PageParts } from '../page-half.js';
import { nearest, type LonLat } from '../nearest.js';
import { WITHIN_DEFAULT } from '../template-params.js';
import { round2, type NearestFigures } from '../summary.js';
import type { TemplatePayload } from '../payload.js';
import type { AreaFilter } from '../../../src/registry/area-filter.js';
import { layerById } from '../../../src/registry/index.js';
import { getUnits } from '../../../src/units.js';
import { t } from '../../../src/i18n/index.js';
import type { Outcome } from '../../../src/outcome.js';

/** A point this far from every target is counted apart (summary over500km, the frame's near.far note). */
const FAR_KM = 500;

const layerName = (id: string) => t(layerById(id)!.titleKey);
const sameArea = (a: AreaFilter, b: AreaFilter) => a.kind === b.kind && a.codes.join() === b.codes.join();
const xy = (f: GeoJSON.Feature): LonLat => f.geometry?.type === 'Point' ? [f.geometry.coordinates[0], f.geometry.coordinates[1]] : [NaN, NaN];

async function parts({ r, features: pts = [], shapeRows, coverageArea }: PageInput): Promise<Outcome<PageParts>> {
  const layer2 = r.layer2!;
  const q = await shapeRows(layer2, { ...(r.where2?.length && { where: r.where2 }), geometry: 'point', complete: true });
  if (!q.ok) return { ok: false, reason: `layer2 "${layer2}": ${q.reason}` };
  const targets = q.result.features ?? [];
  if (!targets.length) return { ok: false, reason: `layer2 "${layer2}" has no features${r.where2?.length ? ' that match where2' : ''} to measure to` };
  const near = nearest(pts.map(xy), targets.map(xy));
  const used = new Map<number, number>(), kept: GeoJSON.Feature[] = [];
  const rows = pts.map((_, i) => {
    const k = near.to[i];
    // A target is never an action's id, so it travels without one.
    if (k >= 0 && !used.has(k)) { used.set(k, kept.length); kept.push({ type: 'Feature', geometry: targets[k].geometry, properties: targets[k].properties }); }
    return { d_km: Number.isFinite(near.km[i]) ? round2(near.km[i]) : null, to: k >= 0 ? used.get(k)! : null, count: 1 };
  });
  const layer = layerName(layer2);
  const out: PageParts = { rows, second: { layer: layer2, features: kept }, labels: {
    'near.layer2': layer, 'field.distance': t('template.near.distance', { unit: getUnits().distance }), 'field.nearest': t('template.near.nearest', { layer }),
    'near.within': t('template.near.within'), 'near.beyond': t('template.near.beyond'), 'near.threshold': t('template.near.threshold'),
    'near.selectBeyond': t('template.near.selectBeyond'), 'near.tooMany': t('template.near.tooMany'), 'near.ecdf': t('template.near.ecdf'),
    'near.median': t('template.near.median'), 'near.none': t('template.near.none'), 'near.fly2': t('template.near.fly2'), 'field.id': t('template.near.id'),
    'near.far': t('template.near.far', { layer }),
  } };
  const cov = coverageArea(r.layer, layer2);
  if (cov && r.area && sameArea(r.area, cov)) { out.coverage = t('template.near.usOnly', { layer }); out.usOnly = true; }
  return { ok: true, result: out };
}

function figures(p: TemplatePayload): { nearest: NearestFigures } {
  const d = p.rows.map(x => x.d_km).filter((v): v is number => typeof v === 'number').sort((a, b) => a - b);
  const within = typeof p.params.within === 'number' ? p.params.within : WITHIN_DEFAULT;
  const quantile = (f: number) => d.length ? round2(d[Math.min(d.length - 1, Math.max(0, Math.ceil(f * d.length) - 1))]) : 0;
  const inside = d.filter(v => v <= within).length;
  const noTarget = p.rows.length - d.length, far = d.filter(v => v > FAR_KM).length;
  return { nearest: {
    n: d.length, median_km: quantile(0.5), p90_km: quantile(0.9), within_km: within, within: inside,
    share: d.length ? round2(inside / d.length) : 0, beyond: d.length - inside, ...(noTarget > 0 && { noTarget }), ...(far > 0 && { over500km: far }),
  } };
}

export const page: PageHalf = {
  parts,
  title: (r, n) => t('template.titleNear', { layer: n.layer, layer2: layerName(r.layer2!) }),
  figures,
};
