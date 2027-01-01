// ─── URL State Codec ──────────────────────────────────────────────────────────
// Pure functions for serializing/deserializing app state to/from URL params,
// the camera segment in front of them (splitHash, parseCameraSegment,
// formatCameraSegment), plus defaultView(): the value of every view field when
// a link omits it.
// formatUrlState() drops a field that equals its default, and view-state.ts
// resolves a parsed link over the same defaults, so the two can't disagree.
// Every code → value lookup is a Map, so only the codes listed resolve; a
// retired bucket code resolves through LEGACY_BUCKET_CODES.
// The view's `where`, `style`, `sel` and `sv` (linked services) sections travel in
// one compact param, `vx` (encodeVx/decodeVx below): a trust boundary — every entry
// is validated with src/registry/view-validate.ts's validateWhere(),
// validateStyleOverride(), selectionIdsError() (plus the MAX_SELECTION_IDS cap)
// and serviceFromLinkEntry() (plus the MAX_SERVICES / MAX_SERVICES_JSON-byte caps, per entry),
// and parseUrlState() reports what it dropped instead of throwing.
// The map-wide Area filter travels as `af=<kind char>.<code>[.<code>…]`
// (AREA_KIND_CODES), checked with validateArea(); a bad one is dropped whole.
// Touches no app state or location/history. Module-level side effects:
// encodeVx() keeps a one-entry cache of its last result (vxCache) and writes a
// diag-log.ts event when a vx passes the link cap (VX_LINK_MAX_CHARS);
// formatUrlState() builds the default view once, on first use, and compares
// against it read-only.
// Deps: fflate (deflate for vx), view-validate.ts, services/service-spec.ts (caps, LinkedService), diag-log.ts, the registry
// (incl. displayModes, area-filter.ts, and view-settings.ts: the type, default,
// param, parsing and formatting of each plain view setting, `mw` through `region`),
// src/colors/facets.ts (FACETS: the legend group codes and buckets),
// src/i18n (isValidLocale). fflate deflates synchronously, as parse/format run
// synchronously on cold boot; it is in the boot bundle via pmtiles.
// CompressionStream's deflate-raw needs Safari 16.4+.

import { LAYERS, displayModes } from '../src/registry/index.js';
import {
  defaultViewSettings, parseViewSettings, formatViewSettings, viewSettingValues, type ViewSettings,
} from '../src/registry/view-settings.js';
import { FACETS, facetAllIds } from '../src/colors/facets.js';
import { isValidLocale } from '../src/i18n/index.js';
import type { Selection, StyleOverride } from '../src/types.js';
import type { Condition } from '../src/registry/condition-compile.js';
import { Inflate, deflateSync, strToU8, strFromU8 } from 'fflate';
import {
  validateWhere, validateStyleOverride, validateArea, selectionIdsError, normalizeSelection, selectionSize, MAX_SELECTION_IDS,
  serviceLinkEntry, serviceFromLinkEntry, servicesLinkBytes,
} from '../src/registry/view-validate.js';
import { MAX_SERVICES, MAX_SERVICES_JSON, type LinkedService } from './services/service-spec.js';
import { AREA_KIND_CODES, normalizeArea, type AreaFilter, type AreaKind } from '../src/registry/area-filter.js';
import { recordDiagEvent } from './diag-log.js';

const invert = (m: Map<string, string>) => new Map([...m].map(([k, v]) => [v, k]));

const _URLCODE_TO_ID = new Map(LAYERS.filter(l => l.urlCode).map(l => [l.urlCode!, l.id]));
const _GENMODECODE_TO_LAYER = new Map(LAYERS.filter(l => l.genModeCode).map(l => [l.genModeCode!, l]));

// One entry per bucket-filter param: legend filters (`groupCode`, into
// legendFilters by filter key), then per-layer bucket filters
// (`filterGroupCode`, into layerFilters by layer id). Parse and format walk
// this list in this order.
interface BucketParam {
  code: string;
  target: 'legendFilters' | 'layerFilters';
  key: string;
  buckets: { id: string; urlCode?: string }[];
  codeToId: Map<string, string>;
}
// Retired bucket codes still found in shared links, per param: code → the
// bucket id it now reads as. Parse-only; format writes each bucket's urlCode.
export const LEGACY_BUCKET_CODES: Record<string, Record<string, string>> = {
  g: { N: 'planning' }, // OGF "conceptual", merged into planning (`L`)
};
const bucketParam = (code: string, target: BucketParam['target'], key: string, buckets: BucketParam['buckets']): BucketParam =>
  ({ code, target, key, buckets, codeToId: new Map([
    ...Object.entries(LEGACY_BUCKET_CODES[code] ?? {}),
    ...buckets.filter(b => b.urlCode).map(b => [b.urlCode!, b.id] as [string, string]),
  ]) });
const BUCKET_PARAMS: BucketParam[] = [
  ...FACETS.filter(c => c.groupCode).map(c => bucketParam(c.groupCode, 'legendFilters', c.key, c.buckets)),
  ...LAYERS.filter(e => e.filterGroupCode && e.filterBuckets)
    .map(e => bucketParam(e.filterGroupCode!, 'layerFilters', e.id, e.filterBuckets!)),
];

function _setsEqual(a: Set<unknown>, b: Set<unknown>) {
  if (a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

/** Every basemap a link can name. */
export const BASEMAPS: readonly string[] = viewSettingValues('basemap')!;
const GM_CHAR_TO_MODE = new Map(Object.entries({ i: "icons", h: "heat", b: "both", c: "clusters" }));
const GM_MODE_TO_CHAR = invert(GM_CHAR_TO_MODE);
const AF_CHAR_TO_KIND = new Map(Object.entries(AREA_KIND_CODES).map(([k, c]) => [c, k as AreaKind]));

// The plain view settings, one field each, come from view-settings.ts.
export interface UrlStateData extends ViewSettings {
  layerVisibility: Record<string, boolean>;
  legendFilters: Record<string, Set<string>>;
  layerFilters: Record<string, Set<string>>;
  genMode: Record<string, string>;
  // Both keyed by registry id (LayerDef.id); in the link as the `vx` param.
  where?: Record<string, Condition[]>;
  style?: Record<string, StyleOverride>;
  // The map-wide Area filter (src/registry/area-filter.ts); in the link as `af`.
  area?: AreaFilter | null;
  // Selected features (src/types.ts Selection); in the link's `vx` as `sel`.
  sel?: Selection | null;
  // Linked GIS services (assets/services/service-spec.ts); in the link's `vx` as `sv`.
  services?: LinkedService[];
  lang?: string;
  // Active Map Experience (assets/experiences.ts). The caller resolves the
  // pristine/edited question first: an edited view passes null so the link
  // stops claiming to be the curated one.
  experienceId?: string | null;
}

// ─── Hash layout ──────────────────────────────────────────────────────────────
// A link's hash is `#<camera>?<params>`: the camera segment first, then the
// URLSearchParams that parseUrlState()/formatUrlState() read and write.
export function splitHash(hash: string): { camera: string; params: URLSearchParams } {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  const q = raw.indexOf('?');
  return q >= 0
    ? { camera: raw.slice(0, q), params: new URLSearchParams(raw.slice(q + 1)) }
    : { camera: raw, params: new URLSearchParams() };
}

export interface CameraView {
  center: [number, number];   // [lng, lat]
  zoom: number;
  bearing: number;
  pitch: number;
}

// Camera segment is "zoom/lat/lng" or, when the view is rotated/tilted,
// "zoom/lat/lng/bearing/pitch" (same field order as MapLibre's own `hash: true`
// control). bearing/pitch are appended only when either is non-zero, so a
// 3-segment hash means "flat, north-up" — callers must treat it as bearing and
// pitch 0, not "leave whatever the map currently has". Returns null for an
// empty or malformed segment.
export function parseCameraSegment(segment: string): CameraView | null {
  const parts = segment.split('/');
  if (parts.length !== 3 && parts.length !== 5) return null;
  const nums = parts.map(p => p.trim() === '' ? NaN : Number(p));
  if (!nums.every(Number.isFinite)) return null;
  const [zoom, lat, lng, bearing = 0, pitch = 0] = nums;
  if (zoom < 0 || zoom > 22)   return null;
  if (lat < -90 || lat > 90)   return null;
  if (lng < -180 || lng > 180) return null;
  if (pitch < 0 || pitch > 85) return null;
  return { center: [lng, lat], zoom, bearing, pitch };
}

// Longitude is wrapped into [-180, 180): MapLibre's getCenter() is unwrapped
// after panning across the antimeridian.
export function formatCameraSegment(v: CameraView): string {
  const lng = ((v.center[0] + 180) % 360 + 360) % 360 - 180;
  const lat = v.center[1];
  const segment = v.zoom.toFixed(2) + '/' + lat.toFixed(4) + '/' + lng.toFixed(4);
  const bearing = v.bearing.toFixed(1);
  const pitch = v.pitch.toFixed(1);
  return Number(bearing) !== 0 || Number(pitch) !== 0
    ? segment + '/' + bearing + '/' + pitch
    : segment;
}

// The view a link with no params shows — also what the Reset button restores.
// Returns fresh objects each call, so callers may mutate the result.
export function defaultView(): UrlStateData {
  const layerVisibility: Record<string, boolean> = {};
  const layerFilters: Record<string, Set<string>> = {};
  const genMode: Record<string, string> = {};
  for (const entry of LAYERS) {
    layerVisibility[entry.id] = !!entry.defaultOn;
    if (entry.filterBuckets) {
      layerFilters[entry.id] = new Set(entry.filterBuckets.filter(b => b.default !== false).map(b => b.id));
    }
    if (entry.heatLayerId || entry.modes) genMode[entry.id] = entry.defaultMode || 'icons';
  }
  const legendFilters: Record<string, Set<string>> = {};
  for (const f of FACETS) legendFilters[f.key] = new Set(f.defaultActive ?? facetAllIds(f));
  return {
    layerVisibility,
    legendFilters,
    layerFilters,
    genMode,
    ...defaultViewSettings(),
    where: {},
    style: {},
    area: null,
    sel: null,
    services: [],
    lang: 'en',
  };
}

// ─── `vx`: the view's where, style, selection and services sections ─────────
// Value = marker + base64url (no padding) of the UTF-8 JSON
// {"v":1,"w":{…where},"s":{…style},"sel":{"m":"i"|"k","ids":{…}},"sv":[…]} — keys
// sorted at every level, each section omitted when empty, the whole param
// omitted when all are. `sel.m` is the mode (i isolate, k keep); its ids are
// deduplicated and sorted. `sv` lists the linked services in view order, each
// in view-validate.ts's link form (serviceLinkEntry). Marker `j`: the JSON as
// is; `z`: raw deflate (fflate), used only when it is shorter. `v` stays 1 with
// `sel` and `sv`: a decoder that predates one drops the unknown section and keeps the rest.
const VX_VERSION = 1;
const VX_RAW = 'j';
const VX_DEFLATE = 'z';
export const VX_LINK_MAX_CHARS = 8192;  // param length a link reopens with, checked before any decoding
const VX_MAX_BYTES = 64 * 1024;  // decoded JSON, enforced while inflating
// Compressed bytes per Inflate push. Deflate tops out near 1032:1, so one push
// yields at most ~66 KB and the cap trips before a bomb gets any further.
const VX_CHUNK = 64;
const B64URL = /^[A-Za-z0-9_-]*$/;
const SEL_CHAR_TO_MODE = new Map(Object.entries({ i: 'isolate', k: 'keep' } as const));
const SEL_MODE_TO_CHAR = invert(SEL_CHAR_TO_MODE);

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return Object.fromEntries(Object.keys(o).sort().map(k => [k, sortKeys(o[k])]));
  }
  return v;
}

function toB64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}

// Inflates in VX_CHUNK pushes and stops as soon as the output passes the cap.
// Returns the bytes, or why there are none.
function inflateCapped(bytes: Uint8Array): Uint8Array | string {
  const out: Uint8Array[] = [];
  let size = 0;
  let done = false;
  const inf = new Inflate((chunk, final) => { out.push(chunk); size += chunk.length; done = final; });
  const broken = 'deflate stream is truncated or corrupt';
  try {
    for (let i = 0; i < bytes.length && size <= VX_MAX_BYTES; i += VX_CHUNK) {
      inf.push(bytes.subarray(i, i + VX_CHUNK), i + VX_CHUNK >= bytes.length);
    }
  } catch {
    return broken;
  }
  if (size > VX_MAX_BYTES) return `does not inflate within ${VX_MAX_BYTES} bytes`;
  if (!done) return broken;
  const joined = new Uint8Array(size);
  let at = 0;
  for (const c of out) { joined.set(c, at); at += c.length; }
  return joined;
}

let vxCache = { json: '', value: '' };

function encodeVx(
  where: UrlStateData['where'], style: UrlStateData['style'], sel: UrlStateData['sel'], services: UrlStateData['services'],
): string {
  const w = Object.fromEntries(Object.entries(where ?? {}).filter(([, cs]) => cs.length));
  const s = Object.fromEntries(Object.entries(style ?? {})
    .filter(([, o]) => Object.values(o).some(v => v !== undefined)));
  const ids = sel ? normalizeSelection(sel).ids : {};
  const hasW = Object.keys(w).length > 0;
  const hasS = Object.keys(s).length > 0;
  const hasSel = Object.values(ids).some(l => l.length);
  const hasSv = !!services?.length;
  if (!hasW && !hasS && !hasSel && !hasSv) return '';
  const json = JSON.stringify(sortKeys({
    v: VX_VERSION, ...(hasW && { w }), ...(hasS && { s }),
    ...(hasSel && { sel: { m: SEL_MODE_TO_CHAR.get(sel!.mode), ids } }),
    ...(hasSv && { sv: services!.map(serviceLinkEntry) }),
  }));
  if (json === vxCache.json) return vxCache.value;
  const raw = strToU8(json);
  const packed = deflateSync(raw, { level: 9 });
  const value = packed.length < raw.length ? VX_DEFLATE + toB64url(packed) : VX_RAW + toB64url(raw);
  // Still written: the view file is the way to share a view this large.
  if (value.length > VX_LINK_MAX_CHARS) {
    recordDiagEvent('link', `vx is ${value.length} chars, over the ${VX_LINK_MAX_CHARS} a link reopens with`);
  }
  vxCache = { json, value };
  return value;
}

const isRecord = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === 'object' && !Array.isArray(x);

// Every problem is pushed onto `dropped`; a bad entry drops only itself, a bad
// payload only the param.
// A `sel` section: a bad layer entry drops only itself; a bad mode, an unknown
// key or more than MAX_SELECTION_IDS ids drops the whole selection.
function decodeSel(section: Record<string, unknown>, dropped: string[]): Selection | undefined {
  const fail = (why: string) => { dropped.push('vx.sel: ' + why); return undefined; };
  const { m, ids, ...rest } = section;
  if (Object.keys(rest).length) return fail(`unknown key "${Object.keys(rest)[0]}"`);
  const mode = typeof m === 'string' ? SEL_CHAR_TO_MODE.get(m) : undefined;
  if (!mode) return fail(`unknown mode ${JSON.stringify(m)}`);
  if (!isRecord(ids)) return fail('ids is not an object');
  const kept: Selection['ids'] = {};
  for (const id of Object.keys(ids)) {
    const err = selectionIdsError(id, ids[id]);
    if (err) { dropped.push(`vx.sel.${id}: ${err}`); continue; }
    kept[id] = ids[id] as (string | number)[];
  }
  const total = selectionSize(kept);
  if (total > MAX_SELECTION_IDS) return fail(`takes at most ${MAX_SELECTION_IDS} ids (this one has ${total})`);
  return Object.keys(kept).length ? normalizeSelection({ mode, ids: kept }) : undefined;
}

// An `sv` section: each entry is checked on its own and a bad one drops only
// itself (`vx.sv.<n>`, n its index in the link), as does one past MAX_SERVICES,
// a repeated id, or one that takes the kept entries' link form past MAX_SERVICES_JSON
// UTF-8 bytes.
function decodeServices(section: unknown[], dropped: string[]): LinkedService[] {
  const kept: LinkedService[] = [];
  section.forEach((e, n) => {
    const why = (reason: string) => dropped.push(`vx.sv.${n}: ${reason}`);
    if (kept.length >= MAX_SERVICES) return why(`a view links at most ${MAX_SERVICES} services`);
    const r = serviceFromLinkEntry(e);
    if (!r.ok) return why(r.reason);
    if (kept.some(k => k.id === r.result.id)) return why(`repeats the id "${r.result.id}"`);
    if (servicesLinkBytes([...kept, r.result]) > MAX_SERVICES_JSON) return why(`the services pass ${MAX_SERVICES_JSON} bytes`);
    kept.push(r.result);
  });
  return kept;
}

type VxSections = Pick<UrlStateData, 'where' | 'style' | 'sel' | 'services'>;

function decodeVx(param: string, dropped: string[], maxChars: number): VxSections {
  const fail = (why: string) => { dropped.push('vx: ' + why); return {}; };
  if (param.length > maxChars) return fail(`longer than ${maxChars} characters`);
  const marker = param[0];
  const body = param.slice(1);
  if ((marker !== VX_RAW && marker !== VX_DEFLATE) || !B64URL.test(body)) return fail('not a recognised encoding');
  let payload: unknown;
  try {
    const bytes = fromB64url(body);
    const json = marker === VX_RAW ? bytes : inflateCapped(bytes);
    if (typeof json === 'string') return fail(json);
    payload = JSON.parse(strFromU8(json));
  } catch {
    return fail('could not be decoded');
  }
  if (!isRecord(payload)) return fail('not an object');
  if (payload.v !== VX_VERSION) return fail(`unknown version ${JSON.stringify(payload.v)}`);

  const out: VxSections = {};
  for (const key of Object.keys(payload)) {
    if (key === 'v') continue;
    const section = payload[key];
    if (key === 'sv') {
      if (Array.isArray(section)) out.services = decodeServices(section, dropped);
      else dropped.push('vx.sv: not a list');
      continue;
    }
    if (key !== 'w' && key !== 's' && key !== 'sel') { dropped.push(`vx.${key}: unknown section`); continue; }
    if (!isRecord(section)) { dropped.push(`vx.${key}: not an object`); continue; }
    if (key === 'sel') {
      const sel = decodeSel(section, dropped);
      if (sel) out.sel = sel;
    } else if (key === 'w') {
      const where: Record<string, Condition[]> = {};
      for (const id of Object.keys(section)) {
        const err = validateWhere(id, section[id]);
        if (err) dropped.push(`vx.w.${id}: ${err}`);
        else where[id] = section[id] as Condition[];
      }
      out.where = where;
    } else {
      const style: Record<string, StyleOverride> = {};
      for (const id of Object.keys(section)) {
        const err = validateStyleOverride(id, section[id]);
        if (err) dropped.push(`vx.s.${id}: ${err}`);
        else style[id] = section[id] as StyleOverride;
      }
      out.style = style;
    }
  }
  return out;
}

// A parsed link, plus what it carried that was dropped (`vx` entries and `af`),
// one human-readable reason per dropped setting; absent when nothing was.
export type ParsedUrlState = Partial<UrlStateData> & { dropped?: string[] };

// `vxMaxChars` is the longest `vx` accepted: a link's cap by default, a view
// file passes its larger one.
export function parseUrlState(
  params: URLSearchParams,
  { vxMaxChars = VX_LINK_MAX_CHARS }: { vxMaxChars?: number } = {},
): ParsedUrlState {
  const data: ParsedUrlState = {};

  // Layer visibility
  const lParam = params.get('l');
  if (lParam) {
    data.layerVisibility = {};
    for (const token of lParam.split('.').map(s => s.trim()).filter(Boolean)) {
      const id = _URLCODE_TO_ID.get(token[0] === '-' ? token.slice(1) : token);
      if (id) data.layerVisibility[id] = token[0] !== '-';
    }
  }

  // Legend filters, then layer bucket filters
  for (const p of BUCKET_PARAMS) {
    const raw = params.get(p.code);
    if (raw === null) continue;
    const ids = new Set<string>();
    for (const ch of raw) {
      const id = p.codeToId.get(ch);
      if (id) ids.add(id);
    }
    (data[p.target] ??= {})[p.key] = ids;
  }

  // Gen mode: each token is a layer's genModeCode + a mode that layer offers
  const gm = params.get('gm');
  if (gm) {
    data.genMode = {};
    for (const tok of gm.split('.')) {
      if (tok.length < 2) continue;
      const entry = _GENMODECODE_TO_LAYER.get(tok[0]), mode = GM_CHAR_TO_MODE.get(tok[1]);
      if (entry && mode && displayModes(entry).includes(mode)) data.genMode[entry.id] = mode;
    }
  }

  // Language
  const lang = params.get('lang');
  if (lang && isValidLocale(lang)) data.lang = lang;

  // Map Experience — checked by shape only; assets/experiences.ts drops a slug
  // that names no story once the map is up. The pattern is a trust boundary:
  // the value is written back into the link and used as a lookup key.
  const exp = params.get('exp');
  if (exp && /^[a-z0-9-]{1,64}$/.test(exp)) data.experienceId = exp;

  const dropped: string[] = [];

  // Area filter: a kind char, then its codes, `.`-separated (codes are [0-9A-Za-z_])
  const af = params.get('af');
  if (af !== null) {
    const [kc, ...codes] = af.split('.');
    const area = { kind: AF_CHAR_TO_KIND.get(kc), codes };
    const err = area.kind ? validateArea(area) : `unknown area kind "${kc}"`;
    if (err) dropped.push('af: ' + err);
    else data.area = normalizeArea(area as AreaFilter);
  }

  // The view settings (view-settings.ts)
  Object.assign(data, parseViewSettings(params, dropped));

  // where + style + sel + services (see decodeVx)
  const vx = params.get('vx');
  if (vx !== null) Object.assign(data, decodeVx(vx, dropped, vxMaxChars));
  if (dropped.length) data.dropped = dropped;

  return data;
}

// defaultView(), built on first use and only ever read.
let _defaults: UrlStateData | undefined;

export function formatUrlState(data: UrlStateData): string[] {
  const parts: string[] = [];
  const dv = _defaults ??= defaultView();

  // Layer visibility
  const lDelta: string[] = [];
  for (const entry of LAYERS) {
    if (!entry.urlCode) continue;
    const cur = !!data.layerVisibility[entry.id];
    if (cur !== dv.layerVisibility[entry.id]) lDelta.push((cur ? '' : '-') + entry.urlCode);
  }
  if (lDelta.length) parts.push('l=' + lDelta.join('.'));

  // Legend filters, then layer bucket filters
  for (const p of BUCKET_PARAMS) {
    const cur = data[p.target][p.key];
    if (!cur || _setsEqual(cur, dv[p.target][p.key])) continue;
    parts.push(p.code + '=' + p.buckets.filter(b => b.urlCode && cur.has(b.id)).map(b => b.urlCode).join(''));
  }

  // Gen mode
  const gmTokens: string[] = [];
  for (const e of LAYERS) {
    if (!e.genModeCode) continue;
    const def = dv.genMode[e.id] || 'icons';
    const mode = data.genMode[e.id] || def;
    const ch = GM_MODE_TO_CHAR.get(mode);
    if (mode !== def && ch) gmTokens.push(e.genModeCode + ch);
  }

  // The view settings (view-settings.ts), with `gm` and `lang` in their places
  parts.push(...formatViewSettings(data, {
    gm: gmTokens.join('.'), lang: data.lang && data.lang !== dv.lang ? encodeURIComponent(data.lang) : '',
  }));
  // Area filter (default — none — omitted); codes sorted, so equal views give
  // equal links. Before `exp`, so the story-dirty compare sees it.
  if (data.area) {
    const a = normalizeArea(data.area);
    parts.push('af=' + [AREA_KIND_CODES[a.kind], ...a.codes].join('.'));
  }

  // where + style + sel + services (default — all empty — omitted). Before
  // `exp`, so the story-dirty string compare sees it.
  const vx = encodeVx(data.where, data.style, data.sel, data.services);
  if (vx) parts.push('vx=' + vx);

  // Map Experience — always last, so url-state.ts can diff the parts above it
  // against the snapshot the experience left behind.
  if (data.experienceId) parts.push('exp=' + data.experienceId);

  return parts;
}
