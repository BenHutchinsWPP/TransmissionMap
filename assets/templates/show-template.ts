// ─── showTemplate: one page-owned template over one layer ────────────────────
// Role: the one path a template takes onto the screen, for the chat (the
//       showTemplate tool), the gallery and a restored chat card alike.
//         showTemplate(args, host)    validate (template-accepts.ts) →
//                    dataset-query.ts shapeRows →
//                    the TemplatePayload (payload.ts), then host.render. Payload
//                    ≤ 8 MB of JSON (capPayload: features cut first, then rows,
//                    each cut `truncated` + named). A vega template's spec is
//                    built here by its catalogue builder; an html template is
//                    kit.js + its own repo script (`?raw`), with the payload as
//                    TM_INPUT: model text reaches it only as a checked param.
//                    An archetype's own rows, labels, title and figures come
//                    from its page half (catalogue `page`), merged here.
//                    RenderExtra.onAction is the frame's action handler
//                    (template-actions.ts); a vega template's signals (catalogue
//                    `picks`) bridge its selections to `where` actions. A
//                    point-in-region template
//                    paints the main map through county-overlay.ts (session
//                    only); its card flies to a region code, never selects it.
//                    The model gets only `summary`: the page's own figures,
//                    ≤ 1 KB; nearest numbers only, no names (chat trust model). A
//                    refusal is an argument's reason, shapeRows' reason or a
//                    bare frame category (nothing the frame said).
//         fieldLabel / measureLabel   a field's or a measure's words for a
//                    title, an axis or a form option.
//
// Deps: template-accepts.ts (validateTemplateArgs, renderParams,
//       coverageArea, DERIVED_UNIT),
//       groups.ts (topGroups, NEUTRAL), payload.ts, summary.ts (capSummary,
//       groupFigures, round2), page-half.ts (types only; the halves load from
//       the catalogue), catalogue.ts (types only: VegaPick),
//       dataset-query.ts (shapeRows), field-roles.ts (types only), registry (layerById),
//       transmission.ts (OSM_TL_TIERS: the hidden tiers' names and kV ranges),
//       area-filter.ts (AREA_KINDS), facets.ts (facet), fuel.ts
//       (fuelFold), vega-spec.ts (rowsCsv), chart-spec.ts (humanise), src/units.ts (getUnits), i18n (t,
//       getLocale, getLocaleDef), agent/tools.ts (types only: DispatchOpts,
//       RenderExtra, TemplateRender), template-actions.ts (templateActions),
//       canvas-host.ts (types only: SignalAction),
//       vega/common.ts (binLabels, monthText: the bins' and months' words),
//       county-overlay.ts (paintCountyOverlay, clearCountyOverlay), area-labels.ts
//       (loadAreaLabels, areaLabel); html/kit.js and the templates' own
//       code on demand.

import { topGroups, NEUTRAL } from './groups.js';
import { capSummary, groupFigures, round2, type Figures, type TemplateSummary } from './summary.js';
import type { PageHalf, PageInput, PageOverlay, PageParts } from './page-half.js';
import { TEMPLATE_PAYLOAD_VERSION, type TemplatePayload, type TemplateParam } from './payload.js';
import { shapeRows, type ShapeRow, type ShapeKey } from '../query/dataset-query.js';
import type { Outcome } from '../../src/outcome.js';
import type { RoleField } from '../../src/registry/field-roles.js';
import { layerById } from '../../src/registry/index.js';
import { OSM_TL_TIERS } from '../../src/registry/transmission.js';
import { facet } from '../../src/colors/facets.js';
import { fuelFold } from '../../src/colors/fuel.js';
import { rowsCsv, type Row } from '../vega-spec.js';
import { getUnits } from '../../src/units.js';
import { humanise } from '../chart-spec.js';
import { t, getLocale, getLocaleDef } from '../../src/i18n/index.js';
import type { DispatchOpts, RenderExtra, TemplateRender } from '../agent/tools.js';
import type { SignalAction } from '../sandbox/canvas-host.js';
import { templateActions, conditionForBin } from './template-actions.js';
import type { VegaPick } from './catalogue.js';
import { binLabels, monthText } from './vega/common.js';
import { paintCountyOverlay, clearCountyOverlay } from '../county-overlay.js';
import { loadAreaLabels, areaLabel } from '../area-labels.js';
import { AREA_KINDS, type AreaKind } from '../../src/registry/area-filter.js';
import { validateTemplateArgs, renderParams, coverageArea, DERIVED_UNIT, type ResolvedArgs } from './template-accepts.js';

/** The cap on a template's inputs (the payload as JSON): features, then rows, are cut past it. */
export const MAX_TEMPLATE_INPUT_BYTES = 8 * 1024 * 1024;
/** The canvas frame's cap on an html payload (sandbox/canvas-runner.js). */
export const MAX_TEMPLATE_HTML = 60_000;
/** The payload field a pick stands for, or none when the payload has no such pick (a year timeline's months, a bin with no filter). */
function pickField(p: TemplatePayload, of: VegaPick['of']): string | undefined {
  if (of === 'by') return p.roles.by[0]?.field;
  if (of === 'split') return p.roles.by[1]?.field;
  if (of === 'time') return p.roles.time?.bin === 'month' ? p.roles.time.field : undefined;
  return p.roles.bins?.filter ? p.roles.bins.field : undefined;
}
/** A timeline over a date field bins by month when ≥ 90 % of its dated features fall in its last this many years. */
export const MONTHS_UP_TO_YEARS = 6;
/** What a model may be told when the frame fails: a category only. */
const TOLD = ['syntax', 'runtime', 'timeout', 'too-large', 'unavailable', 'library', 'invalid-data'] as const;

/** A voltage tier's name for the visitor, its range from the tier's own kV bounds. */
export function tierLabel(id: string): string {
  const kv = OSM_TL_TIERS.find(x => x.id === id)?.kv;
  if (id === 'unknown') return t('template.tier.unknown');
  if (!kv) return id;
  const n = (v: number) => v.toLocaleString(getLocale());
  const range = kv[0] <= 1 ? `< ${n(kv[1])} kV` : kv[1] === Infinity ? `≥ ${n(kv[0])} kV` : `${n(kv[0])}–${n(kv[1])} kV`;
  return t(`template.tier.${id}`, { range });
}

export interface ShowTemplateResult {
  shown: true;
  template: string;
  layer: string;
  scope: 'area' | 'view';
  complete: boolean;
  partial?: true;
  truncated?: string;
  tiersHidden?: string[];
  summary: TemplateSummary;
}

/** What renders a template: the chat's card host, or the gallery's. */
export interface TemplateHost { render?: DispatchOpts['render'] }

/** The drive-app scenario columns.mjs imports formChoices from this module. */
export { formChoices } from './template-accepts.js';

// ─── Colours, labels, credit ─────────────────────────────────────────────────
interface Fold { key: (k: ShapeKey) => ShapeKey; colour: Record<string, string>; label: Record<string, string> }

const bucketLabel = (b: { label: string }) => {
  const key = (b as { labelKey?: string }).labelKey;
  return key ? t(key) : b.label;
};

/** A facet-linked field's fold of row keys into the legend's buckets, with their colours and labels; null for any other field. */
function foldOf(f: RoleField): Fold | null {
  if (!f.facet) return null;
  let rec;
  try { rec = facet(f.facet); } catch { return null; }
  const colour: Record<string, string> = {}, label: Record<string, string> = {};
  for (const b of rec.buckets) { colour[b.id] = b.color; label[b.id] = bucketLabel(b); }
  const fuel = f.facet === 'fuel' ? fuelFold(f.name) : null;
  if (fuel) return { key: k => k === null ? null : fuel(k).id, colour, label };
  // kV: shapeRows already bins the value into a bucket id.
  if (f.facet === 'kv') return { key: k => k, colour, label };
  const byValue = new Map<string, string>();
  for (const b of rec.buckets) for (const v of b.values ?? []) if (!byValue.has(v)) byValue.set(v, b.id);
  if (!byValue.size) return { key: k => k, colour, label };
  const other = rec.buckets.find(b => b.id === 'other' && !b.values?.length)?.id;
  return { key: k => k === null ? null : byValue.get(String(k)) ?? other ?? k, colour, label };
}

/** The rows with each facet field's keys folded into buckets (rows that meet are summed). */
function foldRows(rows: readonly ShapeRow[], folds: [string, Fold][], keyFields: string[]): ShapeRow[] {
  if (!folds.length) return [...rows];
  const out = new Map<string, ShapeRow>();
  for (const r of rows) {
    const row: ShapeRow = { ...r };
    for (const [field, f] of folds) row[field] = f.key(r[field] ?? null);
    const k = JSON.stringify(keyFields.map(x => row[x] ?? null));
    const seen = out.get(k);
    if (!seen) { out.set(k, row); continue; }
    seen.count += row.count;
    if (row.sum !== undefined) seen.sum = (seen.sum ?? 0) + row.sum;
  }
  return [...out.values()];
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©' };
/** A registry credit (HTML) as plain text. */
export function creditText(html: string): string {
  return html.replace(/<[^>]*>/g, '')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e: string) => e[0] === '#'
      ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)))
      : ENTITIES[e.toLowerCase()] ?? m)
    .replace(/\s+/g, ' ').trim();
}

const cap = (x: string) => x.charAt(0).toLocaleUpperCase(getLocale()) + x.slice(1);
const layerTitle = (id: string) => { const l = layerById(id); return l ? t(l.titleKey) : id; };

export function measureLabel(measure: string, unit?: string): string {
  if (measure === 'count') return cap(t('chart.count'));
  if (measure === 'length_km') return t('template.lengthKm');
  if (measure === 'area_km2') return t('template.areaKm2');
  const h = humanise(measure);
  return unit && !h.includes(`(${unit})`) && !h.toLowerCase().endsWith(unit.toLowerCase()) ? `${h} (${unit})` : h;
}

/** A field's name for a title or axis: its legend's title when it has a facet ("Fuel Type"), else the words of its name. */
export function fieldLabel(f: Pick<RoleField, 'name' | 'facet'>): string {
  if (f.facet) {
    try {
      const rec = facet(f.facet);
      const k = t(rec.titleKey);
      return k !== rec.titleKey ? k : rec.title;
    } catch { /* an unknown facet: the name's words */ }
  }
  return humanise(f.name);
}

/** The page's own figures for the model: total, group count and the top 3 groups with their share, ≤ 1 KB.
 *  Groups rank as the chart ranks them (topGroups): on a net timeline by additions + retirements,
 *  which `rankedBy` then says, with each value that sum. */
export function summarise(p: TemplatePayload, total: { count: number; sum?: number }, measure: string, unit?: string, usOnly?: boolean, own?: PageHalf['figures']): TemplateSummary {
  const net = p.rows.some(x => x.side === 'retire');
  const base: TemplateSummary = { measure, ...(unit && { unit }), ...(net && { rankedBy: 'additions + retirements' as const }), total, ...(usOnly && { usOnly: true as const }), scope: p.scope, complete: p.complete };
  const st = p.roles.bins?.stats;
  const figures: Figures = own ? own(p)
    : p.roles.bins ? { ...(st && { stats: { n: st.n, p10: round2(st.p10), median: round2(st.median), p90: round2(st.p90) } }) }
    : groupFigures(p);
  return capSummary({ ...base, ...figures });
}

// ─── Payload ─────────────────────────────────────────────────────────────────
const regionNames: PageInput['regionNames'] = async (field, codes) => {
  if (!(AREA_KINDS as readonly string[]).includes(field)) return {};
  const table = await loadAreaLabels();
  return Object.fromEntries([...codes].map(k => [`value.${field}.${k}`, areaLabel(table, field as AreaKind, k)]));
};

async function buildPayload(r: ResolvedArgs): Promise<Outcome<{ payload: TemplatePayload; total: { count: number; sum?: number }; unit?: string; tiersHidden?: string[]; overlay?: PageOverlay; usOnly?: true; figures?: PageHalf['figures'] }>> {
  // A binned measure (distribution): rows per bin of it, each summing it when it is an amount, else counting.
  const binned = r.def.params.measure?.binned;
  const amount = r.amount;
  const retireAt = r.retireAt;
  const shape = (bin: 'year' | 'month') => shapeRows(r.layer, {
    ...(r.area && { area: r.area }), ...(r.where.length > 0 && { where: r.where }),
    by: [r.by, r.split].filter((x): x is string => !!x), measure: amount,
    ...(r.time && { time: { field: r.time, bin } }),
    ...(binned && { bins: { field: r.measure, ...(r.buckets && { buckets: r.buckets }) } }),
    geometry: r.def.geometry,
  });
  let shaped = await shape('year');
  if (!shaped.ok) return shaped;
  // A template that needs a time, over a date field whose dated features fall ≥ 90 % within its last
  // MONTHS_UP_TO_YEARS years: read again by month (the timeline draws those years' months and counts the older
  // ones apart; no net mode: its retirement years are years).
  if (r.def.params.time?.required && r.time && !retireAt && r.fields.find(f => f.name === r.time)?.time === 'date' && monthly(shaped.result.rows, r.time)) {
    shaped = await shape('month');
    if (!shaped.ok) return shaped;
  }
  const s = shaped.result;
  let shapedRows = s.rows;
  let truncated = s.truncated, truncation = s.truncation, complete = s.complete;
  const retire = retireAt;
  if (retire && r.time) {
    // Retirements: the same shape on the retirement year, keyed by the opening year's field and marked, so the timeline draws them below zero.
    const second = await shapeRows(r.layer, {
      ...(r.area && { area: r.area }), ...(r.where.length > 0 && { where: r.where }),
      by: r.by ? [r.by] : [], measure: r.measure, time: { field: retire, bin: 'year' as const }, geometry: 'none',
    });
    if (!second.ok) return second;
    const q = second.result;
    shapedRows = [
      ...s.rows.map(x => ({ ...x, side: 'add' })),
      ...q.rows.filter(x => x[retire] !== null && x[retire] !== undefined)
        .map(x => { const row: ShapeRow = { ...x, [r.time!]: x[retire], side: 'retire' }; delete row[retire]; return row; }),
    ];
    if (q.truncated) { truncated = true; truncation = [truncation, q.truncation].filter(Boolean).join('; '); }
    complete = complete && q.complete;
  }
  const byFields = s.by.map(name => r.fields.find(f => f.name === name)!);
  const folds = byFields.flatMap(f => { const fo = foldOf(f); return fo ? [[f.name, fo] as [string, Fold]] : []; });
  const rows = foldRows(shapedRows, folds, [...s.by, ...(s.time ? [s.time] : []), ...(retire ? ['side'] : []), ...(s.bins ? ['bin'] : [])]);
  let features = s.features && folds.length
    ? s.features.map(f => ({ ...f, properties: Object.fromEntries(Object.entries(f.properties ?? {}).map(([k, v]) => {
      const fo = folds.find(x => x[0] === k)?.[1];
      return [k, fo && (typeof v === 'string' || typeof v === 'number' || v === null) ? fo.key(v) : v];
    })) }))
    : s.features;
  // Points to 1 m (5 decimals): the frame needs no more, and the payload stays well within its cap.
  if (features && r.def.geometry === 'point') features = features.map(roundPoint);

  const colours: Record<string, Record<string, string>> = {};
  const labels: Record<string, string> = {};
  for (const f of byFields) {
    const fo = folds.find(x => x[0] === f.name)?.[1];
    const present = new Set(rows.map(x => x[f.name]).filter((k): k is string | number => k !== null && k !== undefined).map(String));
    if (fo) {
      colours[f.name] = Object.fromEntries(Object.entries(fo.colour).filter(([k]) => present.has(k)));
      for (const k of present) if (fo.label[k]) labels[`value.${f.name}.${k}`] = fo.label[k];
    } else {
      const ranked = topGroups({ rows, labels: {}, colours: {} }, f.name, NEUTRAL.length).filter(g => g.key !== null && !g.other);
      colours[f.name] = Object.fromEntries(ranked.map((g, i) => [String(g.key), NEUTRAL[i]]));
    }
  }

  let page: PageHalf | undefined;
  try { page = await r.def.page?.(); } catch { return { ok: false, reason: 'unavailable' }; }
  const binUnit = s.bins && (r.roles.fields.find(f => f.name === s.bins!.field)?.unit ?? DERIVED_UNIT[s.bins.field]);
  const binLabel = s.bins ? measureLabel(s.bins.field, binUnit) : '';
  // A timeline reads "… by <year field>"; its groups are the legend's. A function, so the county legend can say it again in a new language.
  const titleOf = () => {
    if (r.title) return r.title;
    const layerName = layerTitle(r.layer), value = measureLabel(s.measure, s.unit);
    if (page?.title) return page.title(r, { layer: layerName, value, fields: byFields.map(f => fieldLabel(f)) });
    if (binned) return t('template.titleDist', { layer: layerName, value: binLabel });
    const titleField = r.def.params.time?.required && r.time ? humanise(r.time) : byFields[0] ? fieldLabel(byFields[0]) : '';
    return titleField ? t('chart.title', { layer: layerName, value, field: titleField }) : t('template.titleNoBy', { layer: layerName, template: t(r.def.nameKey) });
  };
  const own = page ? await page.parts({ r, shaped: s, rows, features, byFields, labels, regionNames, shapeRows, coverageArea, title: titleOf }) : undefined;
  if (own && !own.ok) return own;
  const parts: PageParts = own?.result ?? {};
  const sent = parts.features ?? features;
  const panelRows = parts.rows ?? rows;
  const second: TemplatePayload['second'] = parts.second && { layer: parts.second.layer, credit: creditText(layerById(parts.second.layer)!.data!.credit), features: parts.second.features.map(roundPoint) };
  const { totalOnce, overlay, coverage } = parts;
  const usOnly = !!s.usOnly || !!parts.usOnly;
  Object.assign(labels, parts.labels);
  Object.assign(colours, parts.colours);
  const mLabel = measureLabel(s.measure, s.unit);
  const title = titleOf();
  const locale = getLocale();
  for (const f of byFields) labels[`field.${f.name}`] = fieldLabel(f);
  if (s.time) labels[`field.${s.time}`] = humanise(s.time);
  if (s.measure !== 'count') labels[`field.${s.measure}`] = mLabel;
  if (s.bins) {
    labels[`field.${s.bins.field}`] = binLabel;
    // Each bin's and month's words, for the action's toast and the card's table.
    binLabels(s.bins.edges, locale).forEach((x, i) => { const v = binUnit ? `${x} ${binUnit}` : x; labels[`value.${s.bins!.field}.${i}`] = v; labels[`value.bin.${i}`] = v; });
  }
  if (s.time && s.timeBin === 'month') {
    for (const k of new Set(rows.map(x => x[s.time!]).filter((v): v is string => typeof v === 'string'))) labels[`value.${s.time}.${k}`] = monthText(k, locale);
  }
  for (const id of s.tiersHidden ?? []) labels[`tier.${id}`] = tierLabel(id);
  if (features) {
    Object.assign(labels, { 'field.longitude': t('template.longitude'), 'field.latitude': t('template.latitude') });
    for (const k of Object.keys(features[0]?.properties ?? {})) labels[`field.${k}`] ??= humanise(k);
  }
  if (retire) Object.assign(labels, { 'field.side': t('template.side'), 'value.side.add': t('template.modeAdded'), 'value.side.retire': t('template.modeRetired') });
  Object.assign(labels, {
    title, summary: title, locale, dir: getLocaleDef(locale).dir,
    scopeView: t('template.scopeView'), scopeArea: coverage ?? t(r.area ? 'template.scopeArea' : 'template.scopeAll'),
    partial: t('chart.partial'), truncated: t('template.truncated'), tiersHidden: t('template.tiersHidden'),
    table: t('template.table'), download: t('template.download'), csv: t('chart.csv'), png: t('chart.png'),
    unavailable: t('template.unavailable'), measure: mLabel, count: cap(t('chart.count')), other: t('chart.other'),
    none: t('template.none'),
    'density.hex': t('template.density.hex'), 'density.heat': t('template.density.heat'), 'density.orbit': t('template.density.orbit'),
    'density.low': t('template.density.low'), 'density.high': t('template.density.high'), 'density.largest': t('template.density.largest'),
    'act.where': t('template.act.where'), 'act.select': t('template.act.select'), 'act.fly': t('template.act.fly'), 'act.table': t('template.act.table'), 'density.top': t('template.density.top'),
  });
  labels.summary = second ? title : summaryText({ rows: panelRows, labels, colours, roles: { by: byFields.map(f => ({ field: f.name, role: f.role })) } }, title);

  const params: Record<string, TemplateParam> = {
    ...(r.by && { by: r.by }), ...(r.split && { split: r.split }), measure: r.measure, ...(r.time && { time: r.time }), ...(r.def.params.top && { top: r.top }), ...(r.buckets && { buckets: r.buckets }),
    ...(r.title && { title: r.title }), ...(r.mode && { mode: r.mode }), ...(r.layer2 && { layer2: r.layer2 }), ...(r.within !== undefined && { within: r.within }),
  };
  const payload: TemplatePayload = {
    v: TEMPLATE_PAYLOAD_VERSION, template: r.def.id, params, scope: s.scope, rows: panelRows,
    ...(sent && { features: sent }), ...(parts.centres && { centres: parts.centres }), ...(second && { second }), ...(totalOnce && { totalOnce }),
    roles: {
      by: byFields.map(f => ({ field: f.name, role: f.role })),
      measure: { name: s.measure, ...((s.unit ?? DERIVED_UNIT[s.measure]) && { unit: s.unit ?? DERIVED_UNIT[s.measure] }) },
      ...(s.time && { time: { field: s.time, bin: s.timeBin ?? 'year' } }),
      ...(s.bins && { bins: {
        field: s.bins.field, scale: s.bins.scale, edges: s.bins.edges, ...(s.bins.stats && { stats: s.bins.stats }),
        filter: binFilters(r.layer, s.bins.field, s.bins.edges),
      } }),
    },
    colours, labels, credit: [creditText(layerById(r.layer)!.data!.credit), ...(second ? [second.credit] : [])].join(' · '), units: { ...getUnits() },
    complete, truncated, ...(truncation && { truncation }),
    ...(s.tiersHidden && { tiersHidden: s.tiersHidden }), theme: 'light',
  };
  return { ok: true, result: { payload: capPayload(payload), total: s.totals, ...(s.unit && { unit: s.unit }), ...(s.tiersHidden && { tiersHidden: s.tiersHidden }), ...(overlay && { overlay }), ...(usOnly && { usOnly: true }), figures: page?.figures } };
}

const round5 = (v: number) => Math.round(v * 1e5) / 1e5;
/** A point feature with its coordinates to 5 decimals (≈ 1 m); any other geometry as it is. */
function roundPoint(f: GeoJSON.Feature): GeoJSON.Feature {
  const g = f.geometry;
  return g?.type === 'Point' ? { ...f, geometry: { type: 'Point', coordinates: [round5(g.coordinates[0]), round5(g.coordinates[1])] } } : f;
}

/** Whether year rows of `time` are recent enough to read by month: ≥ 90 % of the dated features in the last MONTHS_UP_TO_YEARS years. */
export function monthly(rows: readonly ShapeRow[], time: string): boolean {
  const dated = rows.filter(x => typeof x[time] === 'number');
  if (!dated.length) return false;
  const last = Math.max(...dated.map(x => x[time] as number));
  const all = dated.reduce((n, x) => n + x.count, 0);
  const recent = dated.filter(x => (x[time] as number) > last - MONTHS_UP_TO_YEARS).reduce((n, x) => n + x.count, 0);
  return recent >= 0.9 * all;
}

/** Whether a bin of `field` takes a map filter (a number field of the layer's schema; not length / area or a year in text). */
function binFilters(layer: string, field: string, edges: readonly number[]): boolean {
  return edges.length >= 2 && conditionForBin(layer, field, 0, { lo: edges[0], hi: edges[1] }).ok;
}

const jsonBytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;

/** The longest prefix length n of `list` with `size(n)` ≤ max (0 when none fits), from a proportional guess down. */
function fitCount(list: readonly unknown[], max: number, size: (n: number) => number): number {
  const all = size(list.length), none = size(0);
  if (all <= max) return list.length;
  let n = Math.floor(list.length * Math.max(0, max - none) / Math.max(1, all - none));
  while (n > 0 && size(n) > max) n = Math.floor(n * 0.9);
  return n;
}

/** `p` within `max` bytes of JSON: its features cut first, then its rows, each cut
 *  marked `truncated` and named in `truncation` (never silent). */
export function capPayload(p: TemplatePayload, max = MAX_TEMPLATE_INPUT_BYTES): TemplatePayload {
  if (jsonBytes(p) <= max) return p;
  const mb = `${Math.round(max / 1048576 * 10) / 10} MB`;
  const notes: string[] = [];
  let out = p;
  if (p.features?.length) {
    const n = fitCount(p.features, max, k => jsonBytes({ ...out, features: p.features!.slice(0, k) }));
    out = { ...out, features: p.features.slice(0, n) };
    notes.push(`features cut to ${n.toLocaleString('en')} of ${p.features.length.toLocaleString('en')} to stay within ${mb}`);
  }
  if (jsonBytes(out) > max && p.rows.length) {
    const n = fitCount(p.rows, max, k => jsonBytes({ ...out, rows: p.rows.slice(0, k) }));
    out = { ...out, rows: p.rows.slice(0, n) };
    notes.push(`rows cut to ${n.toLocaleString('en')} of ${p.rows.length.toLocaleString('en')} to stay within ${mb}`);
  }
  return { ...out, truncated: true, truncation: [p.truncation, ...notes].filter(Boolean).join('; ') };
}

/** The accessible one-line summary: the title and the top three groups. */
function summaryText(p: Pick<TemplatePayload, 'rows' | 'labels' | 'colours'> & { roles: Pick<TemplatePayload['roles'], 'by'> }, title: string): string {
  const by = p.roles.by[0]?.field;
  if (!by) return title;
  const top = topGroups(p, by, 3).filter(g => !g.other).map(g => `${g.label} ${Math.round(g.value).toLocaleString(p.labels.locale)}`);
  return top.length ? `${title}: ${top.join(', ')}` : title;
}

/** The rows a vega template injected, as the card's Table shows them: group values by
 *  their legend labels, headings as kit.js's (the field label, Count, the measure). */
export function tableOf(p: TemplatePayload, rows: Row[]): NonNullable<RenderExtra['table']> {
  const keys = [...new Set(rows.flatMap(x => Object.keys(x)))];
  const order = [...keys.filter(k => k !== 'count' && k !== 'sum'), ...keys.filter(k => k === 'count'), ...keys.filter(k => k === 'sum')];
  const unit = p.roles.measure.unit;
  const heading = (k: string) => k === 'count' ? p.labels.count ?? k
    : k === 'sum' ? (unit && !(p.labels.measure ?? '').includes(`(${unit})`) ? `${p.labels.measure} (${unit})` : p.labels.measure ?? k)
    : p.labels[`field.${k}`] ?? humanise(k);
  return {
    columns: order.map(k => [k, heading(k)]),
    rows: rows.map(x => Object.fromEntries(order.map(k => [k, typeof x[k] === 'string' || typeof x[k] === 'number' ? p.labels[`value.${k}.${x[k]}`] ?? x[k] : x[k]]))),
  };
}

/** A vega template's group labels → the row keys they stand for (null: "Other" or none), from its data. */
export function groupKeys(spec: Record<string, unknown>, read = 'label', keyField = 'key'): Map<string, string | number | null> {
  const out = new Map<string, string | number | null>();
  const values = (spec.data as { values?: unknown } | undefined)?.values;
  for (const v of Array.isArray(values) ? values : []) {
    const d = (v ?? {}) as Record<string, unknown>;
    const label = d[read], key = d[keyField];
    if (typeof label === 'string' && !out.has(label)) out.set(label, typeof key === 'string' || typeof key === 'number' ? key : null);
  }
  return out;
}

/** kit.js and a template's script as one page for the frame. */
export function templateHtml(kit: string, source: string): string {
  if (/<\/script/i.test(kit) || /<\/script/i.test(source)) throw new Error('a template script may not contain </script');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><script>${kit}\n</script><script>${source}\n</script></body></html>`;
}

// ─── Show ────────────────────────────────────────────────────────────────────
export async function showTemplate(args: unknown, host: TemplateHost): Promise<Outcome<ShowTemplateResult>> {
  const v = validateTemplateArgs(args);
  if (!v.ok) return v;
  const r = v.result;
  const built = await buildPayload(r);
  if (!built.ok) return built;
  const { payload, total, unit, tiersHidden, overlay, usOnly, figures } = built.result;
  if (!host.render) return { ok: false, reason: 'unavailable' };
  // Per county: the main map is painted (session only, one at a time) and the card owns it.
  const token = overlay ? paintCountyOverlay(overlay.colours, overlay.legend) : undefined;

  const template: TemplateRender = { kind: 'template', templateId: r.def.id, layer: r.layer, params: renderParams(r) };
  const act = { templateId: r.def.id, layer: r.layer, payload, where: r.where, ...(r.def.regions && { regions: true }) };
  const partial = payload.complete && !payload.truncated ? [] : [layerTitle(r.layer)];
  const title = payload.labels.title;
  const src = r.def.source!;
  let outcome;
  try {
    if (src.kind === 'vega') {
      const spec = (await src.load())(payload);
      const rows = payload.rows.map(x => Object.fromEntries(Object.entries(x).filter(([, val]) => val !== undefined)) as Row);
      const signals: SignalAction[] = [];
      const labels = new Map<string, Map<string, string | number | null>>();
      for (const pk of r.def.picks ?? []) {
        const field = pickField(payload, pk.of);
        if (!field) continue;
        signals.push({ signal: pk.signal, kind: 'where', layer: r.layer, field, read: pk.read });
        if (pk.read !== pk.key) labels.set(field, groupKeys(spec, pk.read, pk.key));
      }
      const onAction = templateActions({ ...act, labels });
      outcome = await host.render('vega', title, spec, undefined, { csv: () => rowsCsv(rows, title, [r.layer]), table: tableOf(payload, rows), partial, template, onAction, signals });
    } else {
      const [kit, code] = await Promise.all([import('./html/kit.js?raw').then(m => m.default), src.load()]);
      const html = templateHtml(kit, code);
      if (html.length > MAX_TEMPLATE_HTML) { if (token !== undefined) clearCountyOverlay(token, { restore: true }); return { ok: false, reason: 'too-large' }; }
      outcome = await host.render('html', title, html, payload, { partial, template, onAction: templateActions(act), ...(token !== undefined && { overlay: token }) });
    }
  } catch {
    if (token !== undefined) clearCountyOverlay(token, { restore: true });
    return { ok: false, reason: 'unavailable' };
  }
  if ('error' in outcome) {
    if (token !== undefined) clearCountyOverlay(token, { restore: true });
    return { ok: false, reason: (TOLD as readonly string[]).includes(outcome.error) ? outcome.error : 'runtime' };
  }
  return { ok: true, result: {
    shown: true, template: r.def.id, layer: r.layer, scope: payload.scope, complete: payload.complete,
    ...(!payload.complete && { partial: true as const }),
    ...(payload.truncated && { truncated: payload.truncation ?? 'rows were cut' }),
    ...(tiersHidden && { tiersHidden }),
    summary: summarise(payload, total, r.measure, unit ?? DERIVED_UNIT[r.measure] ?? r.roles.fields.find(f => f.name === r.measure)?.unit, usOnly, figures),
  } };
}

