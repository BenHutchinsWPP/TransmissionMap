// ─── View settings: one record per plain view setting ────────────────────────
// Role: what a plain view setting is: its type, default, valid values, link param,
//       and how that param is read (a trust boundary: a link is untrusted input)
//       and written. The link codec and assets/view-state.ts loop over it;
//       assets/ui/layer-controls.ts lists a row control's options from `values`, in order.
// Adding a setting: its type in ViewSettings, its row in VIEW_SETTINGS, its code's
//       place in LINK_ORDER; then a state field of the same name (assets/state.ts)
//       and, if the map must react, a setter in assets/view-state.ts's SETTERS
//       and a paint at map load (see that file's header).
// Not here: layer visibility, bucket filters, gen modes, language, `af`, `vx`, `exp`
//       (assets/url-state-codec.ts).
// Deps: conditions.ts (weather variables, NRI hazards), src/colors/route-constraints.ts
//       (concerns), src/colors/ramps.ts (MW and year bounds). Pure; nothing from assets/.

import { WEATHER_VARIABLES, NRI_HAZARDS, DEFAULT_NRI_HAZARD } from './conditions.js';
import { CONCERNS, DEFAULT_CONCERN, isConcernId } from '../colors/route-constraints.js';
import { MW_SLIDER_MAX, YEAR_FILTER_DEFAULT, YEAR_FILTER_MIN, YEAR_FILTER_MAX } from '../colors/ramps.js';
import type { LayerScope } from '../types.js';

export type GroupBy = "ba" | "region" | "interconnect" | "wecc" | "zone";
export const GROUP_BYS: readonly GroupBy[] = ["ba", "region", "interconnect", "wecc", "zone"];
/** How grid-ops.ts draws a node: a bubble, or a fuel disc in a load ring. */
export type GridGlyph = "bubble" | "disc";
export const GRID_GLYPHS: readonly GridGlyph[] = ["bubble", "disc"];

export interface ViewSettings {
  mwFilter: { min: number; max: number };
  yearFilter: { enabled: boolean; year: number };
  ogfColorBy: string;
  westtecColorBy: string;
  weatherVar: string;
  nriHazard: string;
  // Routing constraints concern: a CONCERNS id.
  routeConcern: string;
  // Grid Operations: hour-ending epoch ms (null = latest), grouping, glyph, numbers on
  // bubbles (null = auto: shown unless grouped by WECC area).
  gridHour: number | null;
  gridGroup: string;
  gridGlyph: string;
  gridNumbers: boolean | null;
  smokeOpacity: number;
  basemap: string;
  projection: string;
  terrain3d: boolean;
  buildings3d: boolean;
  hillshade: boolean;
  basemapLabels: boolean;
  region: LayerScope;
}
export type SettingKey = keyof ViewSettings;

// The params in the order a link lists them. The codec fills `gm` and `lang`.
const LINK_ORDER = [
  'mw', 'y', 'gm', 'oc', 'wc', 'wv', 'nr', 'rc', 'gt', 'gg', 'gd', 'gn', 'so', 'bm', 'pj', '3d', 'hs', 'lb', 'lang', 'region',
] as const;
type Slot = 'gm' | 'lang';

interface Setting<T> {
  code: Exclude<(typeof LINK_ORDER)[number], Slot>;
  /** A new object each call when T is one. */
  default: () => T;
  /** Every valid value, the default included; absent when the set is open. */
  values?: readonly T[];
  /** The param's text → value; undefined refuses it. A reason pushed onto `dropped` reaches the visitor. */
  parse: (raw: string, dropped: string[]) => T | undefined;
  /** Value → the param's text; '' leaves it out. Settings sharing a code are joined in table order. */
  format: (value: T) => string;
}

// A closed set spelled by codes. A default missing from `codes` cannot be named in
// a link. Maps, so a prototype name such as `toString` finds nothing.
function coded<T extends string>(code: Setting<T>['code'], fallback: T, codes: Record<string, T>): Setting<T> {
  const byCode = new Map(Object.entries(codes));
  const toCode = new Map([...byCode].map(([c, v]) => [v, c]));
  return {
    code,
    default: () => fallback,
    values: [...new Set([fallback, ...byCode.values()])],
    parse: raw => byCode.get(raw),
    format: v => (v === fallback ? '' : toCode.get(v) ?? ''),
  };
}

const BOOLS = [false, true];
const p2 = (n: number) => String(n).padStart(2, '0');

const VIEW_SETTINGS: { readonly [K in SettingKey]: Setting<ViewSettings[K]> } = {
  // Two plain numbers, min ≤ max, clamped to MW_SLIDER_MAX as the slider clamps them
  mwFilter: {
    code: 'mw',
    default: () => ({ min: 0, max: MW_SLIDER_MAX }),
    parse: raw => {
      const m = /^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/.exec(raw);
      if (!m) return undefined;
      const [min, max] = [Number(m[1]), Number(m[2])].map(n => Math.min(n, MW_SLIDER_MAX));
      return min <= max ? { min, max } : undefined;
    },
    format: ({ min, max }) => (min !== 0 || max !== MW_SLIDER_MAX ? `${min}-${max}` : ''),
  },
  // A whole year within the filter's bounds; written whenever the filter is on
  yearFilter: {
    code: 'y',
    default: () => ({ enabled: false, year: YEAR_FILTER_DEFAULT }),
    parse: raw => {
      const year = /^\d{4}$/.test(raw) ? Number(raw) : NaN;
      return year >= YEAR_FILTER_MIN && year <= YEAR_FILTER_MAX ? { enabled: true, year } : undefined;
    },
    format: v => (v?.enabled ? String(v.year) : ''),
  },
  ogfColorBy: coded<string>('oc', 'region', { r: 'region', s: 'status' }),
  westtecColorBy: coded<string>('wc', 'scenario', { s: 'scenario', d: 'dataset' }),
  weatherVar: coded('wv', WEATHER_VARIABLES[0].id, Object.fromEntries(WEATHER_VARIABLES.map(v => [v.urlCode, v.id]))),
  // The NRI field prefix, written lowercase and read in any case
  nriHazard: {
    code: 'nr',
    default: () => DEFAULT_NRI_HAZARD,
    values: NRI_HAZARDS.map(h => h.id),
    parse: raw => NRI_HAZARDS.find(h => h.id === raw.toUpperCase())?.id,
    format: v => (v && v !== DEFAULT_NRI_HAZARD ? v.toLowerCase() : ''),
  },
  routeConcern: {
    code: 'rc',
    default: () => DEFAULT_CONCERN,
    values: CONCERNS.map(c => c.id),
    parse: (raw, dropped) => {
      if (isConcernId(raw as unknown)) return raw;
      dropped.push(`rc: unknown concern "${raw.slice(0, 64)}"`);
      return undefined;
    },
    format: v => (v && v !== DEFAULT_CONCERN ? v : ''),
  },
  // UTC hour-ending, YYYYMMDDHH
  gridHour: {
    code: 'gt',
    default: () => null,
    parse: raw => {
      const m = /^(\d{4})(\d{2})(\d{2})(\d{2})$/.exec(raw);
      if (!m) return undefined;
      const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4]);
      return new Date(ms).getUTCHours() === +m[4] && +m[1] >= 2015 ? ms : undefined;
    },
    format: v => {
      if (v == null || !Number.isFinite(v)) return '';
      const d = new Date(v);
      return `${d.getUTCFullYear()}${p2(d.getUTCMonth() + 1)}${p2(d.getUTCDate())}${p2(d.getUTCHours())}`;
    },
  },
  // `y` is an older code of `zone`, still read; it stands first so `z` is written.
  gridGroup: coded<string>('gg', 'ba', { r: 'region', i: 'interconnect', w: 'wecc', y: 'zone', z: 'zone' }),
  gridGlyph: coded<string>('gd', 'bubble', { d: 'disc' }),
  gridNumbers: {
    code: 'gn',
    default: () => null,
    values: [null, true, false],
    parse: raw => (raw === '1' ? true : raw === '0' ? false : undefined),
    format: v => (v == null ? '' : v ? '1' : '0'),
  },
  // Integer percent of a 0–1 factor
  smokeOpacity: {
    code: 'so',
    default: () => 1,
    parse: raw => (/^(?:100|[0-9]{1,2})$/.test(raw) ? Number(raw) / 100 : undefined),
    format: v => {
      const percent = Math.round(v * 100);
      return percent !== 100 ? String(percent) : '';
    },
  },
  // An unknown code (such as the retired `v`) falls back to the default
  basemap: coded<string>('bm', 'light', { l: 'light', d: 'dark', s: 'street', t: 'topo', a: 'aerial', h: 'hydro' }),
  projection: {
    code: 'pj',
    default: () => 'mercator',
    values: ['mercator', 'globe'],
    parse: raw => (raw === 'g' ? 'globe' : undefined),
    format: v => (v !== 'mercator' ? 'g' : ''),
  },
  // One param for both: `t` terrain, `b` buildings; the one not named stays absent
  terrain3d: {
    code: '3d', default: () => false, values: BOOLS,
    parse: raw => raw.includes('t') || undefined,
    format: on => (on ? 't' : ''),
  },
  buildings3d: {
    code: '3d', default: () => false, values: BOOLS,
    parse: raw => raw.includes('b') || undefined,
    format: on => (on ? 'b' : ''),
  },
  hillshade: {
    code: 'hs', default: () => false, values: BOOLS,
    parse: raw => raw === '1' || undefined,
    format: on => (on !== false ? '1' : ''),
  },
  basemapLabels: {
    code: 'lb', default: () => true, values: BOOLS,
    parse: raw => (raw === '0' ? false : undefined),
    format: on => (on === false ? '0' : ''),
  },
  // Layer-list scope; download packs are picked per download and never reach the link
  region: coded<LayerScope>('region', 'usa', { usa: 'usa', global: 'global' }),
};

export const VIEW_SETTING_KEYS = Object.keys(VIEW_SETTINGS) as readonly SettingKey[];

/** Every valid value of a setting, the default included; undefined when the set is open. */
export function viewSettingValues<K extends SettingKey>(key: K): readonly ViewSettings[K][] | undefined {
  return VIEW_SETTINGS[key].values;
}

/** All settings at their defaults; fresh objects each call. */
export function defaultViewSettings(): ViewSettings {
  const out = {} as ViewSettings;
  VIEW_SETTING_KEYS.forEach(<K extends SettingKey>(key: K) => { out[key] = VIEW_SETTINGS[key].default(); });
  return out;
}

/** The settings `from` holds (undefined counts as absent), by reference; its other fields are left out. */
export function pickViewSettings<T extends Partial<ViewSettings>>(from: T): Pick<T, SettingKey & keyof T> {
  return Object.fromEntries(
    VIEW_SETTING_KEYS.filter(key => from[key] !== undefined).map(key => [key, from[key]]),
  ) as unknown as Pick<T, SettingKey & keyof T>;
}

/** The settings a link carries; an absent or refused one is left out. Reasons go onto `dropped`. */
export function parseViewSettings(params: URLSearchParams, dropped: string[]): Partial<ViewSettings> {
  const out: Partial<ViewSettings> = {};
  VIEW_SETTING_KEYS.forEach(<K extends SettingKey>(key: K) => {
    const raw = params.get(VIEW_SETTINGS[key].code);
    const value = raw === null ? undefined : VIEW_SETTINGS[key].parse(raw, dropped);
    if (value !== undefined) out[key] = value;
  });
  return out;
}

/** `code=text` per param in link order, defaults left out. `slots`: the text of the two
 *  params the codec formats itself, '' to leave one out. */
export function formatViewSettings(view: ViewSettings, slots: Record<Slot, string>): string[] {
  const text = new Map<string, string>(Object.entries(slots));
  VIEW_SETTING_KEYS.forEach(<K extends SettingKey>(key: K) => {
    const { code, format } = VIEW_SETTINGS[key];
    text.set(code, (text.get(code) ?? '') + format(view[key]));
  });
  return LINK_ORDER.filter(code => text.get(code)).map(code => `${code}=${text.get(code)}`);
}
