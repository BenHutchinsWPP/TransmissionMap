// ─── What a page-owned template accepts ──────────────────────────────────────
// Role: a template's arguments checked against the catalogue, the layer's field
//       roles and the view, for showTemplate, the Visualize pane, the local
//       commands and a restored chat card. No data is read.
//         validateTemplateArgs(args)  the arguments checked and resolved: own
//                    keys only; `template` a ready catalogue id; `layer` a layer
//                    whose field roles fit the template's signature; each field
//                    param of the role its slot takes (a refusal lists what the
//                    slot takes); `area` / `where` through the link validators.
//                    An area is refused where the template reads the view only
//                    (a tiled layer without a columns file).
//         formChoices(def, layerId)   what a form may offer for each param on
//                    that layer, the same lists validateTemplateArgs accepts.
//         viewOnly(layerId, def)      whether the template reads the view only.
//         coverageArea(layer, layer2) the US Area read beside a US-only layer2.
//         renderParams(resolved)      the params a card keeps.
//         DERIVED_UNIT        the units of the length and area measures.
//
// Deps: catalogue.ts (CATALOGUE, templateById, templatesFor, queryableRoles,
//       TEMPLATE_IDS), template-params.ts (param names, limits, defaults,
//       modes), dataset-core.ts (shapeSlots, hasColumns), state.ts (area,
//       where), src/outcome.ts (types only), registry (layerById),
//       field-roles.ts (rolesOf, aliasFields), template-signatures.ts (fit,
//       slotFields), view-validate.ts (validateWhere, validateArea),
//       area-filter.ts (areaCondition), condition-compile.ts (types only).

import { CATALOGUE, templateById, templatesFor, queryableRoles, TEMPLATE_IDS, type TemplateDef } from './catalogue.js';
import {
  TEMPLATE_ARGS, MODES, BUCKETS_MIN, BUCKETS_MAX, TOP_MIN, TOP_MAX, TOP_DEFAULT, MAX_TITLE,
  WITHIN_MIN, WITHIN_MAX, WITHIN_DEFAULT, type TemplateArg, type TimelineMode,
} from './template-params.js';
import { shapeSlots, hasColumns } from '../query/dataset-core.js';
import { state } from '../state.js';
import type { Outcome } from '../../src/outcome.js';
import { layerById } from '../../src/registry/index.js';
import { rolesOf, aliasFields, type RoleField, type Roles } from '../../src/registry/field-roles.js';
import { fit, slotFields, type Slot } from '../../src/registry/template-signatures.js';
import { validateWhere, validateArea } from '../../src/registry/view-validate.js';
import { areaCondition, type AreaFilter } from '../../src/registry/area-filter.js';
import type { Condition } from '../../src/registry/condition-compile.js';

/** `layer2`'s default where the template takes one. */
const LAYER2_DEFAULT = 'hifld-substations';
export const DERIVED_UNIT: Record<string, string> = { length_km: 'km', area_km2: 'km²' };

type ShowTemplateArgs = Partial<Record<TemplateArg, unknown>>;

export interface ResolvedArgs {
  def: TemplateDef;
  layer: string;
  roles: Roles;
  by?: string;
  /** A second grouping field (compare-regions, flow), ≠ by. */
  split?: string;
  measure: string;
  time?: string;
  top: number;
  /** distribution: about this many bins (BUCKETS_MIN–BUCKETS_MAX); absent = auto. */
  buckets?: number;
  title?: string;
  mode?: TimelineMode;
  area: AreaFilter | null;
  /** The conditions actually used ([] for none), resolved from the args or the layer's current ones. */
  where: Condition[];
  /** A second, GeoJSON point layer (nearest) and its conditions (resolved as `where`). */
  layer2?: string;
  where2?: Condition[];
  /** A distance threshold in km (nearest). */
  within?: number;
  /** The fields a template may bind to on `layer`: the readable ones that are no id or label, plus the states alias. */
  fields: RoleField[];
  /** What each row sums: `measure`, or 'count' when it is a binned field that is no amount. */
  amount: string;
  /** mode net: the retirement-year field subtracted from `time`. */
  retireAt?: string;
  /** The field `area` filters the layer by, when that is a condition on one field. */
  areaField?: string;
}

// ─── Roles and fit ───────────────────────────────────────────────────────────
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** The fields a template may bind to: the readable ones that are not ids or labels, plus the states alias on a world layer. */
const live = (r: Roles) => [...r.fields.filter(f => f.role !== 'id' && f.role !== 'label'), ...aliasFields(r)];

const fieldText = (f: RoleField) => `${f.name} (${[f.role, f.unit, f.facet && `legend ${f.facet}`].filter(Boolean).join(', ')})`;
const listOr = (xs: string[]) => xs.length ? xs.join(', ') : 'none on this layer';

/** The layer's retirement-year field when `time` is its opening year (a net timeline subtracts it). */
function retireField(roles: Roles, time?: string): string | undefined {
  if (!time || /retire/i.test(time)) return undefined;
  const ok = new Set(shapeSlots(roles.layerId)?.time);
  return roles.fields.find(f => f.role === 'time' && /retire/i.test(f.name) && ok.has(f.name))?.name;
}

/** The fields a field param can take on `roles`: its slot's fields that shapeRows can group or read. */
function choices(param: 'by' | 'split' | 'time', slot: Slot, roles: Roles, def?: TemplateDef): RoleField[] {
  const slots = shapeSlots(roles.layerId);
  const ok = new Set(param === 'time' ? slots?.time : slots?.by);
  // A signature that names its region fields (pies-per-region) offers no other region list as split.
  const kinds = param === 'split' ? def?.signature.regions : undefined;
  const fields = slotFields(slot, live(roles)).filter(f => ok.has(f.name) && (!kinds || kinds.includes(f.name)));
  if (param === 'time') return fields;
  const rank = (f: RoleField) => f.facet ? 0 : f.role === 'category' ? 1 : 2;
  return fields.map((f, i) => [f, i] as const).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(x => x[0]);
}

/** What `measure` takes: amounts to sum (count, length / area, additive measures), or — on a template
 *  that bins it (distribution) — the fields shapeRows can bin (levels, length / area, years; never count). */
function measureChoices(roles: Roles, def?: TemplateDef): string[] {
  const slots = shapeSlots(roles.layerId);
  if (def?.params.measure?.binned) return slots?.bins ?? [];
  return slots?.measure ?? ['count'];
}

function defaultMeasure(roles: Roles, def?: TemplateDef): string | undefined {
  const m = measureChoices(roles, def);
  if (def?.params.measure?.binned) return m[0];
  return m.find(x => !roles.derived.includes(x as never))
    ?? (m.includes('length_km') ? 'length_km' : m.includes('area_km2') ? 'area_km2' : 'count');
}

const USA: AreaFilter = { kind: 'countries', codes: ['USA'] };
/** nearest: the Area a world layer (`countries` tags) reads beside a US-only `layer2` (one a USA Area
 *  reaches whole): the US, so points outside layer2's coverage are not measured to it. Null otherwise. */
export function coverageArea(layer: string, layer2: string): AreaFilter | null {
  const c = areaCondition(layerById(layer)?.dataset, USA);
  return areaCondition(layerById(layer2)?.dataset, USA) === 'all' && typeof c === 'object' && 'field' in c && c.field === 'countries' ? USA : null;
}

/** The layers `layer2` takes beside `layer`: queryable GeoJSON point layers (a tiled one is cut to the view). */
function layer2Choices(layer: string): string[] {
  return queryableRoles().filter(r => r.geometry === 'point' && r.layerId !== layer && layerById(r.layerId)?.data?.kind === 'geojson').map(r => r.layerId);
}

export interface FormChoices {
  by: RoleField[];
  /** `split`'s fields (the form leaves out the one `by` holds). */
  split: RoleField[];
  time: RoleField[];
  /** `layer2`'s layers. */
  layer2: string[];
  measure: { name: string; unit?: string }[];
  /** Timeline's `net` mode has a retirement year to subtract (with the default time). */
  net: boolean;
  /** The template reads the current view and takes no area (a tiled layer without a columns file, or full geometry). */
  tiled: boolean;
}

/** Whether `def` on `layerId` reads the current view only: a tiled layer without a columns file, or a template that needs full geometry. */
export function viewOnly(layerId: string, def: TemplateDef): boolean {
  return layerById(layerId)!.data!.kind !== 'geojson' && !(hasColumns(layerId) && def.geometry !== 'full');
}

/** What a form may offer for `def`'s params on `layerId` (null when the layer has no roles). */
export function formChoices(def: TemplateDef, layerId: string): FormChoices | null {
  const roles = rolesOf(layerId);
  const entry = layerById(layerId);
  if (!roles || !entry?.data) return null;
  const by = def.params.by?.slot ? choices('by', def.params.by.slot, roles, def) : [];
  const split = def.params.split?.slot ? choices('split', def.params.split.slot, roles, def) : [];
  const time = def.params.time?.slot ? choices('time', def.params.time.slot, roles, def) : [];
  const unit = (m: string) => roles.fields.find(f => f.name === m)?.unit ?? DERIVED_UNIT[m];
  return {
    by, split, time, layer2: def.params.layer2 ? layer2Choices(layerId) : [],
    measure: (def.params.measure ? measureChoices(roles, def) : []).map(name => ({ name, ...(unit(name) && { unit: unit(name) }) })),
    net: !!def.params.mode && !!retireField(roles, time[0]?.name),
    tiled: viewOnly(layerId, def),
  };
}

const suggest = (layer: string) => {
  const fits = templatesFor(layer).map(d => d.id);
  return fits.length ? `templates that fit "${layer}": ${fits.join(', ')}` : `no ready template fits "${layer}" yet`;
};

// ─── Arguments ───────────────────────────────────────────────────────────────
/** The arguments checked and resolved against the catalogue, the layer's
 *  roles and the view (defaults); no data is read. */
export function validateTemplateArgs(args: unknown): Outcome<ResolvedArgs> {
  const no = (reason: string): Outcome<ResolvedArgs> => ({ ok: false, reason });
  if (!isObj(args)) return no('arguments must be an object');
  const extra = Object.keys(args).filter(k => !(TEMPLATE_ARGS as readonly string[]).includes(k));
  if (extra.length) return no(`unknown argument "${extra[0]}": showTemplate takes ${TEMPLATE_ARGS.join(', ')}`);
  const a = args as ShowTemplateArgs;

  if (typeof a.layer !== 'string') return no('layer must be a layer id');
  const layer = a.layer;
  const roles = rolesOf(layer);
  if (!roles) {
    const ok = queryableRoles().map(r => r.layerId);
    return no(`"${layer}" takes no template: templates read ${listOr(ok)}`);
  }
  if (typeof a.template !== 'string') return no(`template must be one of ${TEMPLATE_IDS.join(', ')}`);
  const def = templateById(a.template);
  if (!def) return no(`unknown template "${a.template}": templates are ${TEMPLATE_IDS.join(', ')}; ${suggest(layer)}`);
  if (!def.ready || !def.source) return no(`"${def.id}" is not available yet; ${suggest(layer)}`);
  const fits = fit(def.signature, roles, queryableRoles());
  if (fits !== 'fits') {
    const need = def.signature.geometry && !def.signature.geometry.includes(roles.geometry)
      ? `it draws ${def.signature.geometry.join(' or ')} layers and "${layer}" is a ${roles.geometry} layer`
      : `"${layer}" has no field for its ${def.signature.slots.join(' + ')} slots`;
    return no(`"${def.id}" does not fit "${layer}": ${need}; ${suggest(layer)}`);
  }

  // by / split / time: a field of the role the slot takes.
  const field = (param: 'by' | 'split' | 'time', fallback?: (cs: RoleField[]) => RoleField | undefined, not?: string): Outcome<string | undefined> => {
    const spec = def.params[param];
    const v = a[param];
    if (!spec?.slot) {
      return v === undefined ? { ok: true, result: undefined } : { ok: false, reason: takesNo(def, param, layer) };
    }
    const cs = choices(param, spec.slot, roles, def).filter(f => f.name !== not);
    const takes = `${param} takes ${listOr(cs.map(fieldText))}`;
    if (v === undefined) {
      // An optional time (ranking's race), or an optional by beside a binned measure (distribution's stack), is off unless asked for.
      const off = !spec.required && (param === 'time' || (param === 'by' && !!def.params.measure?.binned));
      if (cs.length && !off) return { ok: true, result: (fallback?.(cs) ?? cs[0]).name };
      return spec.required ? { ok: false, reason: `"${layer}" has no field for ${def.id}'s ${param}; ${suggest(layer)}` } : { ok: true, result: undefined };
    }
    if (typeof v !== 'string') return { ok: false, reason: `${param} must be a field name: ${takes}` };
    if (v === not) return { ok: false, reason: `split must be another field than by ("${v}"): ${takes}` };
    if (!cs.some(f => f.name === v)) {
      const r = roles.fields.find(f => f.name === v);
      const what = r ? `"${v}" is a ${r.role} on "${layer}"` : `"${layer}" has no field "${v}"`;
      return { ok: false, reason: `${what}, which ${def.id} cannot use as ${param}: ${takes}` };
    }
    return { ok: true, result: v };
  };
  const by = field('by');
  if (!by.ok) return by;
  const time = field('time');
  if (!time.ok) return time;
  if (a.where2 !== undefined && !def.params.layer2) return no(takesNo(def, 'where2', layer));
  if (a.within !== undefined && !def.params.within) return no(takesNo(def, 'within', layer));

  const binned = !!def.params.measure?.binned;
  // A template that lists no measure (nearest) counts, and takes none.
  if (!def.params.measure && a.measure !== undefined) return no(takesNo(def, 'measure', layer));
  if (!def.params.top && a.top !== undefined) return no(takesNo(def, 'top', layer));
  let measure = def.params.measure ? defaultMeasure(roles, def) : 'count';
  if (a.measure !== undefined) {
    const ms = measureChoices(roles, def);
    if (typeof a.measure !== 'string' || !ms.includes(a.measure)) {
      const r = typeof a.measure === 'string' ? roles.fields.find(f => f.name === a.measure) : undefined;
      const hint = !binned && r?.additive === false ? ` ("${a.measure}" is a level, not an amount: use it as by instead)` : '';
      return no(`measure ${JSON.stringify(a.measure)} cannot be ${binned ? 'binned' : 'summed'} on "${layer}"${hint}: measure takes ${listOr(ms)}`);
    }
    measure = a.measure;
  }
  if (measure === undefined) return no(`"${layer}" has no field for ${def.id}'s measure; ${suggest(layer)}`);
  if (binned && measure === by.result) return no(`by must be another field than the binned measure ("${measure}")`);

  let top = TOP_DEFAULT;
  if (a.top !== undefined) {
    if (!Number.isInteger(a.top) || (a.top as number) < TOP_MIN || (a.top as number) > TOP_MAX) return no(`top must be a whole number from ${TOP_MIN} to ${TOP_MAX}`);
    top = a.top as number;
  }

  let buckets: number | undefined;
  if (a.buckets !== undefined) {
    if (!def.params.measure?.binned) return no(takesNo(def, 'buckets', layer));
    if (!Number.isInteger(a.buckets) || (a.buckets as number) < BUCKETS_MIN || (a.buckets as number) > BUCKETS_MAX) return no(`buckets must be a whole number from ${BUCKETS_MIN} to ${BUCKETS_MAX}`);
    buckets = a.buckets as number;
  }

  let mode: TimelineMode | undefined;
  if (def.params.mode) {
    const v = a.mode ?? 'additions';
    if (!(MODES as readonly unknown[]).includes(v)) return no(`mode must be one of ${MODES.join(', ')}`);
    if (v === 'net' && !retireField(roles, time.result)) return no(`"${layer}" has no retirement year, so mode "net" has nothing to subtract: leave mode out`);
    mode = v as TimelineMode;
  } else if (a.mode !== undefined) return no(takesNo(def, 'mode', layer));

  let title: string | undefined;
  if (a.title !== undefined) {
    // eslint-disable-next-line no-control-regex
    if (typeof a.title !== 'string' || !a.title.trim() || a.title.length > MAX_TITLE || /[\u0000-\u001f]/.test(a.title)) {
      return no(`title must be one line of 1 to ${MAX_TITLE} characters`);
    }
    title = a.title.trim();
  }

  const tiled = viewOnly(layer, def);
  let area: AreaFilter | null = null;
  if (a.area !== undefined && a.area !== null) {
    if (tiled) return no(`"${layer}" is a tiled layer: ${def.id} covers the current view only, so leave out area and frame the region on the map`);
    const err = validateArea(a.area);
    if (err) return no(err);
    area = a.area as AreaFilter;
  } else if (a.area === undefined && !tiled && state.area) {
    const cond = areaCondition(layerById(layer)!.dataset!, state.area);
    if (cond === 'all' || !('unfiltered' in cond)) area = state.area;
  }

  const where = whereOf(layer, a.where);
  if (typeof where === 'string') return no(where);

  // split: a second grouping field, ≠ by; by default the Area's own field when it takes it, else states
  // (the alias on a world layer too), else the first region field.
  const areaField = area && areaFieldOf(layerById(layer)!.dataset!, area);
  const split = field('split', cs => cs.find(f => f.name === area?.kind) ?? cs.find(f => f.name === areaField) ?? cs.find(f => f.name === 'states') ?? cs.find(f => f.role === 'region'), by.result);
  if (!split.ok) return split;

  // layer2 (+ where2): a queryable GeoJSON point layer other than `layer`.
  let second: { layer2: string; where2: Condition[] } | undefined;
  if (def.params.layer2) {
    const ok2 = layer2Choices(layer);
    const takes = `layer2 takes ${listOr(ok2)}`;
    const v = a.layer2 ?? (ok2.includes(LAYER2_DEFAULT) ? LAYER2_DEFAULT : ok2[0]);
    if (v === undefined) return no(`no layer can be "${def.id}"'s layer2 beside "${layer}"`);
    if (typeof v !== 'string') return no(`layer2 must be a layer id: ${takes}`);
    if (!ok2.includes(v)) {
      const r2 = rolesOf(v);
      const why = v === layer ? 'layer2 must be another layer than layer'
        : !r2 ? `"${v}" takes no template`
        : r2.geometry !== 'point' ? `"${v}" is a ${r2.geometry} layer and layer2 takes point layers`
        : `"${v}" is a tiled layer: it covers the current view only, so distances to it would stop at the loaded tiles`;
      return no(`${why}: ${takes}`);
    }
    const where2 = whereOf(v, a.where2);
    if (typeof where2 === 'string') return no(`where2: ${where2}`);
    second = { layer2: v, where2 };
    // A world layer measured to a US-only one reads the US unless an area was given (null: the whole layer).
    if (area === null && a.area === undefined && !tiled) area = coverageArea(layer, v);
  } else if (a.layer2 !== undefined) return no(takesNo(def, 'layer2', layer));

  let within: number | undefined;
  if (def.params.within) {
    const v = a.within ?? WITHIN_DEFAULT;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < WITHIN_MIN || v > WITHIN_MAX) return no(`within must be a distance in km from ${WITHIN_MIN} to ${WITHIN_MAX}`);
    within = v;
  }

  const amount = binned && !measureChoices(roles).includes(measure) ? 'count' : measure;   // no def: the summable amounts
  const retireAt = mode === 'net' ? retireField(roles, time.result) : undefined;
  const usedField = area && areaFieldOf(layerById(layer)!.dataset!, area);                 // the final area

  return { ok: true, result: {
    def, layer, roles, ...(by.result && { by: by.result }), ...(split.result && { split: split.result }), measure, ...(time.result && { time: time.result }),
    top, ...(buckets && { buckets }), ...(title && { title }), ...(mode && { mode }), area, where, ...second, ...(within !== undefined && { within }),
    fields: live(roles), amount, ...(retireAt && { retireAt }), ...(usedField && { areaField: usedField }),
  } };
}

/** A param the template does not take and, for split / layer2 (+ where2, within) / mode, the ready templates
 *  fitting `layer` that take it ("…takes no split; split is for flow, compare-regions"), so a model can switch
 *  templates in one step. */
function takesNo(def: TemplateDef, param: keyof TemplateDef['params'] | 'where2' | 'buckets', layer: string): string {
  const p = param === 'where2' ? 'layer2' : param;
  const fits = new Set(templatesFor(layer).map(d => d.id));
  // by, measure and top fit most templates: only the specialised params name their templates.
  const others = ['split', 'layer2', 'within', 'mode', 'buckets'].includes(p) ? CATALOGUE.filter(d => d.ready && (p === 'buckets' ? d.params.measure?.binned : d.params[p as keyof TemplateDef['params']]) && fits.has(d.id)).map(d => d.id) : [];
  return `"${def.id}" takes no ${param}${others.length ? `; ${param} is for ${others.join(', ')}` : ''}`;
}

/** `v` checked as `layer`'s conditions (the link's validator), or the layer's current ones when absent; a string says why not. */
function whereOf(layer: string, v: unknown): Condition[] | string {
  if (v === undefined) return [...(state.where[layer] ?? [])];
  return validateWhere(layer, v) ?? v as Condition[];
}

/** The field an Area filters `dataset` by (its own kind, or admin1 for states on a world layer), if a condition. */
function areaFieldOf(dataset: string, area: AreaFilter): string | undefined {
  const c = areaCondition(dataset, area);
  return typeof c === 'object' && 'field' in c ? c.field : undefined;
}

/** The params a card keeps to show the same template again (validateTemplateArgs takes them back):
 *  `area` always (null = the whole layer) and the `where` actually used ([] = none), so a
 *  Re-run or a restore reads the same features whatever the view's Area and conditions are by then. */
export function renderParams(r: ResolvedArgs): Record<string, unknown> {
  return {
    ...(r.by && { by: r.by }), ...(r.split && { split: r.split }), ...(r.def.params.measure && { measure: r.measure }), ...(r.time && { time: r.time }),
    ...(r.def.params.top && { top: r.top }), ...(r.buckets && { buckets: r.buckets }),
    ...(r.title && { title: r.title }), ...(r.mode && { mode: r.mode }), area: r.area, where: r.where,
    ...(r.layer2 && { layer2: r.layer2, where2: r.where2 ?? [] }), ...(r.within !== undefined && { within: r.within }),
  };
}
