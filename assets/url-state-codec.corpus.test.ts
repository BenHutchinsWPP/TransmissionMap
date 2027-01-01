// Characterisation corpus for the 19 plain view settings in the link codec:
// named views with the link each formats to, and named params with the view
// each decodes to (every formatted link is decoded too). The rows live here,
// the expected outputs in url-state-codec.corpus.json, keyed by row name.
// Rewrite the JSON with:
//   UPDATE_LINK_CORPUS=1 npm test -- assets/url-state-codec.corpus.test.ts
// The links and decoded views typed out below check the capture itself.
import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { defaultView, formatUrlState, parseUrlState, BASEMAPS, type UrlStateData } from './url-state-codec.js';
import { experienceUrlState } from './experiences.js';
import { EXPERIENCES } from '../src/registry/experiences.js';
import { WEATHER_VARIABLES, NRI_HAZARDS } from '../src/registry/conditions.js';
import { CONCERNS } from '../src/colors/route-constraints.js';
import { GROUP_BYS, GRID_GLYPHS } from './grid-ops/ba-graph.js';

// Takes off-list values too, which UrlStateData's types rule out.
const view = (patch: Record<string, unknown> = {}) => ({ ...defaultView(), ...patch }) as UrlStateData;

// Code → the settings it carries.
const CODES: Record<string, (keyof UrlStateData)[]> = {
  mw: ['mwFilter'], y: ['yearFilter'], oc: ['ogfColorBy'], wc: ['westtecColorBy'], wv: ['weatherVar'],
  nr: ['nriHazard'], rc: ['routeConcern'], gt: ['gridHour'], gg: ['gridGroup'], gd: ['gridGlyph'], gn: ['gridNumbers'],
  so: ['smokeOpacity'], bm: ['basemap'], pj: ['projection'], '3d': ['terrain3d', 'buildings3d'], hs: ['hillshade'],
  lb: ['basemapLabels'], region: ['region'],
};

const BOOLS = [false, true];
// Setting → every value of its closed set.
const CLOSED: Record<string, readonly unknown[]> = {
  ogfColorBy: ['region', 'status'],
  westtecColorBy: ['scenario', 'dataset'],
  weatherVar: WEATHER_VARIABLES.map(v => v.id),
  nriHazard: NRI_HAZARDS.map(h => h.id),
  routeConcern: CONCERNS.map(c => c.id),
  gridGroup: GROUP_BYS,
  gridGlyph: GRID_GLYPHS,
  gridNumbers: [null, true, false],
  basemap: BASEMAPS,
  projection: ['mercator', 'globe'],
  terrain3d: BOOLS,
  buildings3d: BOOLS,
  hillshade: BOOLS,
  basemapLabels: BOOLS,
  region: ['usa', 'global'],
};
// Values no param spells: a link leaves them out.
const UNWRITTEN: Record<string, unknown[]> = {
  gridGroup: ['ba'], gridGlyph: ['bubble'], gridNumbers: [null], projection: ['mercator'],
  terrain3d: [false], buildings3d: [false], hillshade: [false], basemapLabels: [true],
};

const ALL_PLAIN = {
  mwFilter: { min: 2, max: 3000 }, yearFilter: { enabled: true, year: 1999 },
  ogfColorBy: 'status', westtecColorBy: 'dataset', weatherVar: 'gust', nriHazard: 'HAIL', routeConcern: 'tribal',
  gridHour: Date.UTC(2024, 2, 1, 12), gridGroup: 'interconnect', gridGlyph: 'disc', gridNumbers: true,
  smokeOpacity: 0.4, basemap: 'dark', projection: 'globe', terrain3d: true, buildings3d: true, hillshade: true,
  basemapLabels: false, region: 'global',
};

function allNineteen(): UrlStateData {
  const v = view(ALL_PLAIN);
  v.layerVisibility.railroads = true;
  v.layerVisibility['osm-transmission-lines'] = false;
  v.legendFilters.kv = new Set(['550+']);
  v.genMode['eia-generators'] = 'heat';
  v.lang = 'de';
  v.area = { kind: 'states', codes: ['TX', 'NM'] };
  v.where = { 'osm-substations-points': [{ field: 'nominal_kv', op: '>=', value: 345 }] };
  v.experienceId = 'ercot-island-grid';
  return v;
}

type ViewRow = { name: string; view: UrlStateData };
type ParamRow = { name: string; params: string };

const row = (name: string, patch: Record<string, unknown>): ViewRow => ({ name, view: view(patch) });
const each = (key: string, values: readonly unknown[]) => values.map(v => row(`${key}=${String(v)}`, { [key]: v }));

const VIEWS: ViewRow[] = [
  row('default', {}),
  ...Object.entries(CLOSED).flatMap(([key, values]) => each(key, values)),
  ...[[0, 0], [2500, 7500.5], [10000, 10000]].map(([min, max]) => row(`mw ${min}-${max}`, { mwFilter: { min, max } })),
  ...[1900, 1965, 2031].map(year => row(`year ${year}`, { yearFilter: { enabled: true, year } })),
  ...each('smokeOpacity', [0, 0.5, 1]),
  row('gridHour=null', { gridHour: null }),
  ...[Date.UTC(2015, 0, 1, 0), Date.UTC(2024, 5, 15, 13), Date.UTC(2031, 11, 31, 23)]
    .map(ms => row(`gridHour=${new Date(ms).toISOString()}`, { gridHour: ms })),
  ...BOOLS.flatMap(t => BOOLS.map(b => row(`3d terrain=${t} buildings=${b}`, { terrain3d: t, buildings3d: b }))),
  ...EXPERIENCES.map(e => ({ name: `story ${e.id}`, view: experienceUrlState(e.state) })),
  { name: 'all 19 and the other params', view: allNineteen() },
  row('off: year disabled, other year', { yearFilter: { enabled: false, year: 1980 } }),
  row('off: year enabled at the default', { yearFilter: { enabled: true, year: 2025 } }),
  row('off: smoke 0.335', { smokeOpacity: 0.335 }),
  row('off: smoke 0.999', { smokeOpacity: 0.999 }),
  row('off: smoke 1.5', { smokeOpacity: 1.5 }),
  row('off: smoke NaN', { smokeOpacity: NaN }),
  row('off: gridHour NaN', { gridHour: NaN }),
  row('off: mw max 20000', { mwFilter: { min: 0, max: 20000 } }),
  ...['ogfColorBy', 'westtecColorBy', 'weatherVar', 'gridGroup', 'gridGlyph', 'basemap', 'region', 'projection']
    .map(key => row(`off: unknown ${key}`, { [key]: 'nope' })),
  row('off: empty nriHazard', { nriHazard: '' }),
  row('off: unknown nriHazard', { nriHazard: 'NOPE' }),
  row('off: empty routeConcern', { routeConcern: '' }),
  row('off: unknown routeConcern', { routeConcern: 'nope' }),
];

const params = (list: string[]): ParamRow[] => list.map(p => ({ name: `params ${p}`, params: p }));

const ACCEPTED = params([
  'gt=2024023012', 'gt=2024133123', 'so=00', 'so=07', 'so=100', '3d=xtb', '3d=bt', '3d=t', 'nr=WfIr', 'nr=risk',
  'mw=0.5-10.25', 'mw=0-99999', 'mw=5-5', 'y=1900', 'y=2031', 'bm=l', 'bm=d&bm=s', 'oc=r', 'wc=s', 'wv=tw',
  'rc=what-constrains', 'gn=0', 'region=usa',
]);

const PROTOTYPE_NAMES = ['toString', 'constructor', '__proto__', 'hasOwnProperty'];
const REFUSED = params([
  ...Object.keys(CODES).map(code => `${code}=`),
  'mw=5-1', 'mw=-1-5', 'mw=1e3-2e3', 'y=1899', 'y=2032', 'y=02024', 'so=101', 'so=5.5', 'so=-1',
  'gt=2024023099', 'gt=2014010100', 'gt=20240230', 'gn=2', 'hs=0', 'hs=true', 'lb=1', 'pj=m', 'gd=x', '3d=x',
  'region=na', 'rc=nope', 'bm=D', 'pj=G', 'gg=W', 'gd=D', 'oc=R', 'wc=S', 'wv=TW', '3d=T', 'region=USA',
  ...['bm', 'gg', 'oc', 'wc', 'wv', 'nr', 'rc', 'region'].flatMap(code => PROTOTYPE_NAMES.map(n => `${code}=${n}`)),
]);

const DROPPED: ParamRow = { name: 'bad af, rc and vx', params: 'vx=qqq&rc=nope&af=zz.TX' };

const linkOf = (v: UrlStateData) => formatUrlState(v).join('&');
const decode = (p: string) => parseUrlState(new URLSearchParams(p));

const PARSED: ParamRow[] = [
  ...VIEWS.map(r => ({ name: `link: ${r.name}`, params: linkOf(r.view) })),
  ...ACCEPTED, ...REFUSED, DROPPED,
];

// A decoded view as tagged plain data: objects as sorted [key, value] pairs
// (an own `__proto__` key survives), Sets with their members in order, and a tag
// for each value JSON cannot hold.
function tag(v: unknown): unknown {
  if (v === undefined) return { $undefined: true };
  if (typeof v === 'function') return { $function: true };
  if (typeof v === 'number' && !Number.isFinite(v)) return { $nonFinite: String(v) };
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(tag);
  const proto: unknown = Object.getPrototypeOf(v);
  if (v instanceof Set && proto === Set.prototype) return { $set: [...v].map(tag) };
  if (proto !== Object.prototype) return { $foreign: true };
  const keys = Reflect.ownKeys(v).map(String).sort();
  return { $obj: keys.map(k => [k, tag(Object.getOwnPropertyDescriptor(v, k)?.value)]) };
}

const FILE = new URL('./url-state-codec.corpus.json', import.meta.url);
type Corpus = { links: Record<string, string>; decoded: Record<string, unknown> };

if (process.env.UPDATE_LINK_CORPUS === '1') {
  const section = (entries: [string, unknown][]) =>
    entries.map(([k, v]) => `    ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n');
  writeFileSync(FILE, '{\n  "links": {\n' + section(VIEWS.map(r => [r.name, linkOf(r.view)]))
    + '\n  },\n  "decoded": {\n' + section(PARSED.map(r => [r.name, tag(decode(r.params))])) + '\n  }\n}\n');
}
const text = readFileSync(FILE, 'utf8');
const corpus = JSON.parse(text) as Corpus;

describe('link corpus', () => {
  it('holds exactly the rows of this file, each name once', () => {
    for (const [stored, rows] of [[corpus.links, VIEWS], [corpus.decoded, PARSED]] as const) {
      const names = rows.map(r => r.name);
      expect(new Set(names).size).toBe(names.length);
      expect(Object.keys(stored).sort()).toEqual([...names].sort());
    }
    expect(text).not.toMatch(/"\$(undefined|function|foreign)":/);
  });

  it.each(VIEWS)('formats $name', ({ name, view: v }) => {
    expect(linkOf(v)).toBe(corpus.links[name]);
  });

  it.each(PARSED)('decodes $name', ({ name, params: p }) => {
    expect(tag(decode(p))).toStrictEqual(corpus.decoded[name]);
  });

  it.each(REFUSED)('refuses $name', ({ params: p }) => {
    const decoded = decode(p);
    for (const code of new URLSearchParams(p).keys()) {
      for (const key of CODES[code]) expect(Object.hasOwn(decoded, key), key).toBe(false);
      if (code === 'rc') expect(decoded.dropped).toEqual([expect.stringMatching(/^rc: /)]);
    }
  });

  it('leaves buildings3d out of 3d=t', () => {
    expect(decode('3d=t')).toStrictEqual({ terrain3d: true });
  });

  it('reports dropped settings as af, rc, vx', () => {
    expect(decode(DROPPED.params).dropped?.map(d => d.split(':')[0])).toEqual(['af', 'rc', 'vx']);
  });

  it('has an accepted and a refused row for each of the 18 codes', () => {
    const has = (rows: ParamRow[], code: string, present: boolean) => rows.some(r =>
      new URLSearchParams(r.params).has(code) && CODES[code].some(k => Object.hasOwn(decode(r.params), k)) === present);
    expect(Object.keys(CODES)).toHaveLength(18);
    for (const code of Object.keys(CODES)) {
      expect(has(PARSED, code, true), `${code} accepted`).toBe(true);
      expect(has(REFUSED, code, false), `${code} refused`).toBe(true);
    }
  });

  it('covers every value of every closed set', () => {
    const decoded = PARSED.map(r => decode(r.params));
    for (const [key, values] of Object.entries(CLOSED)) {
      const formatted = new Set<unknown>(VIEWS.map(r => r.view[key as keyof UrlStateData]));
      const read = new Set<unknown>(decoded.map(d => d[key as keyof UrlStateData]));
      expect(values.filter(v => !formatted.has(v)), `${key} formatted`).toEqual([]);
      expect(values.filter(v => !read.has(v) && !UNWRITTEN[key]?.includes(v)), `${key} decoded`).toEqual([]);
    }
  });
});

describe('links written by hand', () => {
  it.each<[string, Record<string, unknown>]>([
    ['mw=2-3000&y=1999&oc=s&wc=d&wv=g&nr=hail&rc=tribal&gt=2024030112&gg=i&gd=d&gn=1&so=40&bm=d&pj=g&3d=tb&hs=1&lb=0&region=global', ALL_PLAIN],
    ['mw=100.5-500', { mwFilter: { min: 100.5, max: 500 } }],
    ['y=1965', { yearFilter: { enabled: true, year: 1965 } }],
    ['oc=s&wc=d', { ogfColorBy: 'status', westtecColorBy: 'dataset' }],
    ['wv=ws&nr=wfir', { weatherVar: 'windstream', nriHazard: 'WFIR' }],
    ['rc=land-manager', { routeConcern: 'land-manager' }],
    ['gt=2015010100&gg=w&gn=0', { gridHour: Date.UTC(2015, 0, 1, 0), gridGroup: 'wecc', gridNumbers: false }],
    ['so=7&bm=a', { smokeOpacity: 0.07, basemap: 'aerial' }],
    ['pj=g&3d=t', { projection: 'globe', terrain3d: true }],
    ['3d=b&hs=1&lb=0&region=global', { buildings3d: true, hillshade: true, basemapLabels: false, region: 'global' }],
  ])('formats %s', (link, patch) => {
    expect(linkOf(view(patch))).toBe(link);
  });

  it.each<[string, Record<string, unknown>]>([
    ['mw=0-99999', { mwFilter: { min: 0, max: 10000 } }],
    ['y=2031', { yearFilter: { enabled: true, year: 2031 } }],
    ['oc=s&wc=d&wv=ws', { ogfColorBy: 'status', westtecColorBy: 'dataset', weatherVar: 'windstream' }],
    ['nr=WfIr&rc=tribal', { nriHazard: 'WFIR', routeConcern: 'tribal' }],
    ['gt=2024023012', { gridHour: Date.UTC(2024, 2, 1, 12) }],
    ['gg=i&gd=d&gn=0', { gridGroup: 'interconnect', gridGlyph: 'disc', gridNumbers: false }],
    ['so=07&bm=d&bm=s', { smokeOpacity: 0.07, basemap: 'dark' }],
    ['pj=g&3d=t', { projection: 'globe', terrain3d: true }],
    ['3d=xtb&hs=1&lb=0', { terrain3d: true, buildings3d: true, hillshade: true, basemapLabels: false }],
    ['region=global&rc=nope', { region: 'global', dropped: ['rc: unknown concern "nope"'] }],
  ])('decodes %s', (p, expected) => {
    expect(decode(p)).toStrictEqual(expected);
  });
});

// Changes every object, list and Set reachable from a value, in place.
function scramble(v: unknown): void {
  if (v instanceof Set) { v.clear(); v.add('changed'); return; }
  if (!v || typeof v !== 'object') return;
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (o[k] && typeof o[k] === 'object') scramble(o[k]);
    else o[k] = 'changed';
  }
  if (Array.isArray(v)) v.push('changed');
  else o.changed = true;
}

describe('defaultView', () => {
  it('returns fresh objects each call', () => {
    const before = tag(defaultView());
    const link = linkOf(allNineteen());
    scramble(defaultView());
    expect(tag(defaultView())).toStrictEqual(before);
    expect(formatUrlState(defaultView())).toEqual([]);
    expect(linkOf(allNineteen())).toBe(link);
  });

  it('holds the 19 default values', () => {
    expect(defaultView()).toMatchObject({
      mwFilter: { min: 0, max: 10000 }, yearFilter: { enabled: false, year: 2025 },
      ogfColorBy: 'region', westtecColorBy: 'scenario', weatherVar: 'tempwind', nriHazard: 'RISK',
      routeConcern: 'what-constrains', gridHour: null, gridGroup: 'ba', gridGlyph: 'bubble', gridNumbers: null,
      smokeOpacity: 1, basemap: 'light', projection: 'mercator', terrain3d: false, buildings3d: false,
      hillshade: false, basemapLabels: true, region: 'usa',
    });
  });
});
