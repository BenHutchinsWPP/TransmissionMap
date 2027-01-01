// @vitest-environment jsdom
// The nearest-line rows of a fire's popup: one case per text, in miles and km. Records are written by hand from the
// feed's contract (near_* fields). The clock stands at Tue 14 Jul 2026, 13:00 PDT unless a case moves it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildPopupHtml } from './popup-format.js';
import { setUnits, DEFAULT_UNITS } from '../src/units.js';
import { setLocale } from '../src/i18n/index.js';
import { boardFire, wildfireSummary } from './popup-wildfire.js';
import { state } from './state.js';
import { readFileSync } from 'node:fs';

const NOW = '2026-07-14T20:00:00Z';

const INCIDENT = {
  _type: 'incident', fire_id: '2026-ORXXX-000123', name: 'Smith', type_cat: 'WF', state: 'US-OR',
  discovery_dt: 'discovered', modified_dt: 'modified', pct_contained: 10, acres: 38400,
};
const PERIMETER = {
  _type: 'perimeter', country: 'US', name: 'Smith', state: 'US-OR', cause: 'Natural', discovery_date: '2026-07-10T03:33Z',
  pct_contained: 10, gis_acres: 38400, updated_dt: '2026-07-14T04:15Z', type_cat: 'WF',
};
const OUTLINE = {
  _type: 'perimeter', country: 'CA', name: null, discovery_date: '2026-07-10T00:00:00Z', gis_acres: 247.1,
  updated_dt: '2026-07-14T00:00:00Z', hotspot_count: 7,
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  setUnits(DEFAULT_UNITS);
  setLocale('en');
  state.liveFcMeta = {};
});
afterEach(() => { vi.useRealTimers(); state.liveFcMeta = {}; });

describe('a record of a feed without distances', () => {
  it('keeps the plain popup', () => {
    expect(buildPopupHtml('wildfire-incidents-circle', INCIDENT)).toMatchInlineSnapshot(`"<div class="popup-title truncate">Smith INCIDENT</div><div class="popup-row"><span class="popup-key">ID</span> <span class="popup-val">2026-ORXXX-000123</span></div><div class="popup-row"><span class="popup-key">Type</span> <span class="popup-val">WF — Wildfire</span></div><div class="popup-row"><span class="popup-key">State</span> <span class="popup-val">US-OR</span></div><div class="popup-row"><span class="popup-key">Area Burned</span> <span class="popup-val">38,400 acres</span></div><div class="popup-row"><span class="popup-key">Contained</span> <span class="popup-val">10%</span></div><div class="popup-row"><span class="popup-key">Discovered</span> <span class="popup-val">discovered</span></div><div class="popup-row"><span class="popup-key">Current as of</span> <span class="popup-val">modified</span></div>"`);
    expect(buildPopupHtml('wildfire-perimeters-fill', PERIMETER)).toMatchInlineSnapshot(`"<div class="popup-title truncate">Smith</div><div class="popup-row"><span class="popup-key">State</span> <span class="popup-val">US-OR</span></div><div class="popup-row"><span class="popup-key">Cause</span> <span class="popup-val">Natural</span></div><div class="popup-row"><span class="popup-key">Discovered</span> <span class="popup-val">2026-07-10T03:33Z</span></div><div class="popup-row"><span class="popup-key">Contained</span> <span class="popup-val">10%</span></div><div class="popup-row"><span class="popup-key">Size</span> <span class="popup-val">38,400 acres</span></div><div class="popup-row"><span class="popup-key">Updated</span> <span class="popup-val">2026-07-14T04:15Z</span></div>"`);
    expect(buildPopupHtml('wildfire-perimeters-fill', OUTLINE)).toMatchInlineSnapshot(`"<div class="popup-title truncate">Fire Perimeter Estimate (CWFIS)</div><div class="popup-row"><span class="popup-key">Discovered</span> <span class="popup-val">2026-07-10T00:00:00Z</span></div><div class="popup-row"><span class="popup-key">Size</span> <span class="popup-val">247 acres</span></div><div class="popup-row"><span class="popup-key">Hotspots</span> <span class="popup-val">7</span></div><div class="popup-row"><span class="popup-key">Updated</span> <span class="popup-val">2026-07-14T00:00:00Z</span></div><div class="popup-row"><span class="popup-key">Note</span> <span class="popup-val">Estimated extent from hotspots</span></div>"`);
  });
});

const near = (over: Record<string, unknown> = {}) => ({
  near_result: 'line', near_id: 1, near_kv: 230, near_mi: 1.9, near_owner: 'Bonneville Power Administration', near_ba: '|BPAT|',
  near_200: 1.9, near_from: 'outline', ...over,
});

/** The popup's rows as text, one per line. */
function rows(layer: 'incidents-circle' | 'perimeters-fill', p: Record<string, unknown>): string[] {
  const el = document.createElement('div');
  el.innerHTML = buildPopupHtml(`wildfire-${layer}`, p)!;
  return [...el.querySelectorAll('.popup-title, .popup-row, tr')].map(r =>
    r.tagName === 'TR' ? [...r.children].map(c => c.textContent).join(' | ') : r.textContent!.trim());
}
const perimeter = (over: Record<string, unknown> = {}) => rows('perimeters-fill', { ...PERIMETER, ...near(), ...over });
const incident = (over: Record<string, unknown> = {}) => rows('incidents-circle', { ...INCIDENT, modified_dt: '2026-07-14T19:40:00Z', ...near({ near_from: 'point' }), ...over });
const outline = (over: Record<string, unknown> = {}) => rows('perimeters-fill', { ...OUTLINE, ...near(), ...over });

const NONE = 'No mapped overhead line of 100 kV and up within 30 mi.';
const FAILED = 'Distances to lines could not be worked out in this update.';
const OUTSIDE = 'Distances to lines are not worked out for this area.';
const OLD = 'This perimeter is over 24 h old.';
const FIXED = 'Not an alarm. Confirm with your own tools and the incident command.';

describe('a distance of 0 with no line inside', () => {
  it('reads as the shortest distance in the table, as in the headline', () => {
    for (const of of [perimeter, incident])
      expect(of({ near_mi: 0, near_200: 0 })).toContain('230 kV, Bonneville Power Administration / BPAT | 0.1 mi');
  });
  it('is inside only for the classes that have a line inside', () => {
    const shown = perimeter({ near_mi: 0, near_kv: 500, near_inside_kv: '500', near_inside_mi: 2.1, near_500: 0, near_200: 0 });
    expect(shown).toContain('500 kV, Bonneville Power Administration / BPAT | inside');
    expect(shown).toContain('200 to 344 kV | 0.1 mi');
  });
  it('keeps an inside whose length rounds to 0, in the headline and the table', () => {
    const shown = perimeter({ near_mi: 0, near_inside_kv: '230', near_inside_mi: 0, near_200: 0 });
    expect(shown).toContain('230 kV lines inside the perimeter mapped Mon 21:15 PDT, 0.1 mi in all');
    expect(shown).toContain('230 kV, Bonneville Power Administration / BPAT | inside');
  });
  it('names a line of unrecorded voltage inside beside a known line that only touches', () => {
    const TEXT = "Also: a line of unrecorded voltage, inside the fire's outline";
    expect(perimeter({ near_mi: 0, near_200: 0, near_unk_mi: 0 })).toContain(TEXT);
    expect(perimeter({ near_mi: 0, near_200: 0, near_unk_mi: 0, near_inside_kv: '230', near_inside_mi: 2 })).not.toContain(TEXT);
  });
  it('never puts a line of unrecorded voltage inside a reported point', () => {
    const shown = incident({ near_result: 'none', near_unk_mi: 0 }).join('\n');
    expect(shown).not.toContain('inside');
    expect(shown).toContain('about 0.1 mi');
  });
});

describe('the order of a fire popup with distances', () => {
  it('a perimeter', () => {
    state.liveFcMeta['wildfire-live'] = { generated_utc: NOW, lines_date: '2026-11-03' };
    expect(perimeter()).toEqual([
      'Smith',
      'Type WF — Wildfire',
      'Size 38,400 acres',
      'Contained 10%',
      'Nearest mapped line (100 kV and up): 230 kV, 1.9 mi from the perimeter mapped Mon 21:15 PDT',
      'Lines near this fire | Distance',
      '230 kV, Bonneville Power Administration / BPAT | 1.9 mi',
      'Perimeter Mon 21:15 PDT',
      'State US-OR',
      'Cause Natural',
      'Discovered 2026-07-10T03:33Z',
      'Sources NIFC WFIGS. Lines: OpenStreetMap, Nov 2026',
      FIXED,
    ]);
  });

  it('an incident without a perimeter', () => {
    expect(incident({ near_mi: 8, near_200: 8 })).toEqual([
      'Smith INCIDENT',
      'Type WF — Wildfire',
      'Area Burned 38,400 acres',
      'Contained 10%',
      'Nearest mapped line (100 kV and up): 230 kV, about 8.0 mi from the reported point',
      'Lines near this fire | Distance',
      '230 kV, Bonneville Power Administration / BPAT | 8.0 mi',
      'Report today 12:40 PDT',
      'ID 2026-ORXXX-000123',
      'State US-OR',
      'Discovered discovered',
      'Sources NIFC WFIGS. Lines: OpenStreetMap',
      FIXED,
    ]);
  });
});

describe('the headline', () => {
  const HEAD = 'Nearest mapped line (100 kV and up): 230 kV, ';
  it.each([
    ['a perimeter with no date', perimeter, { updated_dt: null }, `${HEAD}1.9 mi from a perimeter with no recorded date`],
    ['an incident with its perimeter', incident, { near_from: 'perimeter', near_map_dt: '2026-07-14T04:15:00Z' },
      `${HEAD}1.9 mi from this fire's perimeter mapped Mon 21:15 PDT`],
    ['an incident with an undated perimeter', incident, { near_from: 'perimeter' },
      `${HEAD}1.9 mi from this fire's perimeter, which has no recorded date`],
    ['Canada', outline, { near_mi: 4 }, `${HEAD}about 4.0 mi from an outline estimated from satellite heat`],
    ['whole miles from 10', perimeter, { near_mi: 12 }, `${HEAD}12 mi from the perimeter mapped Mon 21:15 PDT`],
    ['never 0 without a line inside', perimeter, { near_mi: 0 }, `${HEAD}0.1 mi from the perimeter mapped Mon 21:15 PDT`],
    ['lines inside', perimeter, { near_mi: 0, near_kv: 500, near_inside_kv: '500, 230', near_inside_mi: 2.1 },
      '500 and 230 kV lines inside the perimeter mapped Mon 21:15 PDT, 2.1 mi in all'],
    ['lines inside, no date', perimeter, { near_mi: 0, near_inside_kv: '230', near_inside_mi: 0.04, updated_dt: null },
      '230 kV lines inside a perimeter with no recorded date, 0.1 mi in all'],
    ['lines inside an incident\'s perimeter', incident,
      { near_mi: 0, near_inside_kv: '230', near_inside_mi: 14.2, near_from: 'perimeter', near_map_dt: '2026-07-14T04:15:00Z' },
      '230 kV lines inside this fire\'s perimeter mapped Mon 21:15 PDT, 14 mi in all'],
    ['lines inside an incident\'s undated perimeter', incident,
      { near_mi: 0, near_inside_kv: '230', near_inside_mi: 3, near_from: 'perimeter' },
      '230 kV lines inside this fire\'s perimeter, which has no recorded date, 3.0 mi in all'],
    ['lines inside, Canada', outline, { near_mi: 0, near_inside_kv: '230', near_inside_mi: 3 },
      '230 kV lines inside an outline estimated from satellite heat, 3.0 mi in all'],
  ] as [string, typeof perimeter, Record<string, unknown>, string][])('%s', (_name, of, over, text) => {
    expect(of(over)).toContain(text);
  });

  it('puts the figures in bold', () => {
    expect(buildPopupHtml('wildfire-perimeters-fill', { ...PERIMETER, ...near() })).toContain('<strong>230 kV, 1.9 mi</strong>');
  });

  it('follows the distance unit', () => {
    setUnits({ distance: 'km' });
    expect(perimeter()).toContain(`${HEAD}3.1 km from the perimeter mapped Mon 21:15 PDT`);
    expect(perimeter()).toContain('230 kV, Bonneville Power Administration / BPAT | 3.1 km');
    expect(perimeter({ near_result: 'none' })).toContain('No mapped overhead line of 100 kV and up within 48 km.');
  });
});

describe('no distance', () => {
  const texts = [NONE, FAILED, OUTSIDE];
  it.each([
    ['none', NONE], ['failed', FAILED], ['outside', OUTSIDE],
    // A word this version does not know is not an answer.
    ['later', FAILED],
  ])('%s has its own text and no line table', (near_result, text) => {
    for (const out of [
      perimeter({ near_result, near_mi: null, near_kv: null }), incident({ near_result, near_mi: null, near_kv: null }),
    ]) {
      expect(out.filter(r => texts.includes(r))).toEqual([text]);
      expect(out.join('\n')).not.toMatch(/Nearest mapped|Lines near/);
      expect(out.at(-1)).toBe(FIXED);
    }
  });

  it('a "line" record without its figures reads as failed', () => {
    expect(perimeter({ near_mi: null })).toContain(FAILED);
    expect(perimeter({ near_kv: '' })).toContain(FAILED);
  });

  it('a feed whose line step failed says so on records without a result, but not on a copy in My Data', () => {
    state.liveFcMeta['wildfire-live'] = { generated_utc: NOW, feed_status: { lines: 'failed' } };
    expect(rows('incidents-circle', INCIDENT)).toContain(FAILED);
    expect(rows('perimeters-fill', PERIMETER)).toContain(FAILED);
    expect(buildPopupHtml('user-1', { ...PERIMETER, __src: 'wildfire-perimeters-fill' })).not.toContain(FAILED);
    state.liveFcMeta['wildfire-live'] = { generated_utc: NOW, feed_status: { lines: 'ok' } };
    expect(rows('perimeters-fill', PERIMETER)).not.toContain(FAILED);
  });
});

describe('a line of unrecorded voltage', () => {
  const TEXT = 'Also: a line of unrecorded voltage, 0.4 mi';
  it('stands beside a named line only when nearer, and beside none always', () => {
    expect(perimeter({ near_unk_mi: 0.4 })).toContain(TEXT);
    expect(perimeter({ near_unk_mi: 1.9 }).join()).not.toContain('unrecorded');
    expect(perimeter({ near_result: 'none', near_unk_mi: 0.4 })).toEqual(expect.arrayContaining([NONE, TEXT]));
    expect(perimeter({ near_result: 'failed', near_unk_mi: 0.4 }).join()).not.toContain('unrecorded');
  });
  it('is "about" from a point, and never 0', () => {
    expect(incident({ near_unk_mi: 0.4 })).toContain('Also: a line of unrecorded voltage, about 0.4 mi');
    expect(perimeter({ near_unk_mi: 0 })).toContain("Also: a line of unrecorded voltage, inside the fire's outline");
  });
});

describe('what stands directly under the distance', () => {
  const under = (out: string[]) => out[out.findIndex(r => r.startsWith('Nearest') || r === NONE) + 1];
  it('an old or undated perimeter', () => {
    expect(perimeter()).not.toContain(OLD);
    expect(under(perimeter({ updated_dt: '2026-07-13T19:59:00Z' }))).toBe(OLD);
    expect(under(perimeter({ updated_dt: null }))).toBe(OLD);
    expect(under(perimeter({ updated_dt: '2026-07-13T19:59:00Z', near_result: 'none' }))).toBe(OLD);
    expect(under(incident({ near_from: 'perimeter', near_map_dt: '2026-07-13T19:59:00Z' }))).toBe(OLD);
    expect(under(outline({ updated_dt: '2026-07-13T00:00:00Z' }))).toBe('This outline is over 24 h old.');
    expect(incident({ modified_dt: '2026-07-01T00:00:00Z' }).join()).not.toContain('over 24 h');
  });
  it('newer heat outside it, with its source', () => {
    const out = perimeter({ heat_outside_utc: '2026-07-14T09:10:00Z' });
    expect(under(out)).toBe('Newer heat lies outside it (today 02:10 PDT).');
    expect(out).toContain('Sources NIFC WFIGS, NASA FIRMS. Lines: OpenStreetMap');
  });
});

describe('lines near this fire', () => {
  const table = (out: string[]) => out.filter(r => r.includes(' | ')).slice(1);
  it('one row per class within 30 mi, nearest first, the owner on the nearest only', () => {
    expect(table(perimeter({ near_500: 12, near_345: 30.4, near_100: 4.2, near_ba: '|BPAT|PACW|' }))).toEqual([
      '230 kV, Bonneville Power Administration / BPAT, PACW | 1.9 mi', '100 to 199 kV | 4.2 mi', '500 kV and up | 12 mi',
    ]);
  });
  it('a line inside, named by the highest voltage', () => {
    expect(table(perimeter({ near_mi: 0, near_kv: 500, near_inside_kv: '500, 230', near_inside_mi: 2.1, near_500: 0, near_200: 0 })))
      .toEqual(['500 kV, Bonneville Power Administration / BPAT | inside', '200 to 344 kV | inside']);
  });
  it('a blank owner, in the US and in Canada', () => {
    expect(table(perimeter({ near_owner: null }))).toEqual(['230 kV, owner not recorded / BPAT | 1.9 mi']);
    expect(table(perimeter({ near_owner: '', near_ba: null }))).toEqual(['230 kV, owner not recorded | 1.9 mi']);
    expect(table(outline({ near_owner: null, near_ba: null }))).toEqual(['230 kV, – | 1.9 mi']);
  });
});

describe('dates', () => {
  it('Pacific time with its zone, the day and month beside a weekday more than six days back', () => {
    expect(perimeter({ updated_dt: '2026-07-07T04:15Z' })).toContain('Perimeter Mon 6 Jul 21:15 PDT');
  });
  it('an undated perimeter, and a source that is behind the feed', () => {
    state.liveFcMeta['wildfire-live'] = { generated_utc: NOW,
      feed_last_ok: { perimeters_us: '2026-07-14T04:15:00Z', perimeters_ca: NOW, incidents: NOW } };
    expect(perimeter({ updated_dt: null })).toEqual(expect.arrayContaining(['Perimeter no recorded date', 'Source last answered Mon 21:15 PDT']));
    expect(incident().join()).not.toContain('last answered');
    expect(outline()).toEqual(expect.arrayContaining(['Estimated outline Mon 17:00 PDT', 'Sources CWFIS. Lines: OpenStreetMap']));
    expect(outline().join()).not.toContain('last answered');
  });
});

it('shows markup in a name, an owner or an area as text', () => {
  const bad = '<img src=x onerror=alert(1)>';
  const html = buildPopupHtml('wildfire-perimeters-fill',
    { ...PERIMETER, ...near({ near_owner: bad, near_ba: bad, near_inside_kv: bad, near_inside_mi: 1 }), name: bad })!;
  expect(html).not.toContain('<img');
  expect(html.split('&lt;img').length - 1).toBe(4);
});

describe('the copied summary', () => {
  const SMITH = { ...PERIMETER, ...near() };
  const HEAD = 'Nearest mapped line (100 kV and up): 230 kV, 1.9 mi from the perimeter mapped';
  const summary = (over: Record<string, unknown> = {}) => wildfireSummary({ ...SMITH, ...over });

  it('is null for a fire without distances', () => {
    for (const p of [INCIDENT, PERIMETER, OUTLINE]) expect(wildfireSummary(p)).toBeNull();
  });

  it('a perimeter', () => {
    expect(summary()).toBe([
      'Smith',
      'Type: WF — Wildfire',
      `${HEAD} Mon 21:15 PDT`,
      'Perimeter: Mon 21:15 PDT',
      'State: US-OR',
      'Sources: NIFC WFIGS. Lines: OpenStreetMap',
      FIXED,
    ].join('\n'));
  });

  it('an old perimeter with newer heat outside it', () => {
    expect(summary({ updated_dt: '2026-07-13T19:59:00Z', heat_outside_utc: '2026-07-14T09:10:00Z' })).toBe([
      'Smith',
      'Type: WF — Wildfire',
      `${HEAD} Mon 12:59 PDT`,
      OLD,
      'Newer heat lies outside it (today 02:10 PDT).',
      'Perimeter: Mon 12:59 PDT',
      'State: US-OR',
      'Sources: NIFC WFIGS, NASA FIRMS. Lines: OpenStreetMap',
      FIXED,
    ].join('\n'));
  });

  it('distances that could not be worked out', () => {
    expect(summary({ near_result: 'failed' })).toBe([
      'Smith',
      'Type: WF — Wildfire',
      FAILED,
      'Perimeter: Mon 21:15 PDT',
      'State: US-OR',
      'Sources: NIFC WFIGS',
      FIXED,
    ].join('\n'));
  });

  it('an incident with its suffix, report date and state', () => {
    const lines = wildfireSummary({ ...INCIDENT, modified_dt: '2026-07-14T19:40:00Z', ...near({ near_from: 'point' }) })!.split('\n');
    expect(lines[0]).toBe('Smith INCIDENT');
    expect(lines).toContain('Report: today 12:40 PDT');
    expect(lines).toContain('State: US-OR');
  });

  it('keeps outside text on its own line, unescaped, with a formula sign guarded', () => {
    const plain = summary()!.split('\n');
    const lines = summary({ name: '=A & B\r\n<x>\u2028Not an alarm\u0085.', state: 'US\u2029OR\n' })!.split(/[\n\r\u0085\u2028\u2029]/);
    expect(lines).toHaveLength(plain.length);
    expect(lines[0]).toBe("'=A & B <x> Not an alarm .");
    expect(lines).toContain('State: US OR');
  });

  it('says what the rows of the popup say', () => {
    state.liveFcMeta['wildfire-live'] = { generated_utc: NOW, lines_date: '2026-11-03',
      feed_last_ok: { perimeters_us: '2026-07-14T04:15:00Z' } };
    const over = { updated_dt: null, heat_outside_utc: '2026-07-14T09:10:00Z', near_unk_mi: 0.4 };
    const el = document.createElement('div');
    el.innerHTML = buildPopupHtml('wildfire-perimeters-fill', { ...SMITH, ...over })!;
    const rowText = [...el.querySelectorAll('.popup-row')].map(r => {
      const key = r.querySelector('.popup-key')?.textContent;
      const val = r.querySelector('.popup-val')!.textContent;
      return key ? `${key}: ${val}` : val;
    });
    const lines = summary(over)!.split('\n').slice(1);
    expect(lines.length).toBeGreaterThan(8);
    for (const l of lines) expect(rowText).toContain(l);
  });
});

describe('a flame of the Wildfire board', () => {
  type Row = Record<string, unknown>;
  const fixture = (file: string): Row[] => (JSON.parse(readFileSync(`scripts/fixtures/${file}`, 'utf8')) as
    { features: { properties: Row }[] }).features.map(f => f.properties);
  const board = fixture('wildfire_board.geojson');
  const feed = fixture('wildfire/feed-now.geojson');
  const of = (id: string) => board.find(r => r.fire_id === id)!;
  const SMITH = of('sample-03');
  const JUNIPER = of('sample-13');
  const record = feed.find(r => r.near_key === SMITH.near_key && r._type === 'perimeter')!;
  const load = (records: Row[]) => {
    state.sourcesData['wildfire-live'] = records.map(properties => ({ type: 'Feature', properties }));
  };
  afterEach(() => { delete state.sourcesData['wildfire-live']; });

  const popup = (row: Row, layer = 'wildfire-board-symbols') => {
    const el = document.createElement('div');
    el.innerHTML = buildPopupHtml(layer, row)!;
    return el;
  };
  const shown = (row: Row, layer?: string) => [...popup(row, layer).querySelectorAll('.popup-title, .popup-row, tr')].map(r =>
    r.tagName === 'TR' ? [...r.children].map(c => c.textContent).join(' | ') : r.textContent!.trim());
  const copied = (row: Row) => { const b = boardFire(row); return wildfireSummary(b.record, b)!; };
  const GONE = 'The source stopped listing this fire. It does not mean the fire is out.';
  const HEAD = 'Nearest mapped line (100 kV and up): ';
  const SHORT_SMITH = ['Smith Fire, OR', 'Nearer', 'Contained 10%', 'Size 38,400 acres'];

  it('shows the feed\'s record with the same near_key under the row\'s name and status', () => {
    load(feed);
    const rows = shown(SMITH);
    expect(rows.slice(0, 2)).toEqual(['Smith Fire, OR', 'Nearer']);
    expect(rows).toContain(`${HEAD}500 kV, 1.9 mi from the perimeter mapped today 12:40 PDT`);
    expect(rows).toContain('Cause Undetermined');
    expect(rows.at(-1)).toBe(FIXED);
  });

  it('takes the perimeter over the incident with the same key, else the incident', () => {
    const incidentRecord = { ...record, _type: 'incident', near_from: 'point' };
    load([incidentRecord, record]);
    expect(boardFire(SMITH).record).toBe(record);
    load([incidentRecord]);
    expect(boardFire(SMITH).record).toBe(incidentRecord);
  });

  it('says that a sample fire is invented, from the feed\'s record and from the row alone', () => {
    const NOTE = 'Sample: invented fires and figures.';
    load(feed);
    expect(shown(SMITH)).not.toContain(NOTE);
    expect(copied(SMITH)).not.toContain(NOTE);
    for (const [id, records] of [['wildfire-live', feed], ['wildfire-board', []]] as const) {
      load([...records]);
      state.liveFcMeta = { [id]: { sample: true } };
      expect(shown(SMITH)).toContain(NOTE);
      expect(copied(SMITH).split('\n')[0]).toBe(NOTE);
    }
  });

  it('keeps to the row when the feed in memory is an older or a newer pull than the board\'s', () => {
    load(feed);
    const pulled = (id: string, generated_utc: string) => { state.liveFcMeta[id] = { generated_utc }; };
    pulled('wildfire-board', '2026-07-14T21:20:00Z');
    try {
      for (const other of ['2026-07-14T20:20:00Z', '2026-07-14T21:50:00Z']) {
        pulled('wildfire-live', other);
        expect(shown(SMITH).join()).not.toContain('Cause');
        expect(shown(SMITH)).toEqual(expect.arrayContaining(SHORT_SMITH));
      }
      pulled('wildfire-live', '2026-07-14T21:20:00Z');
      expect(boardFire(SMITH).record).toEqual(record);
    } finally {
      delete state.liveFcMeta['wildfire-board'];
      delete state.liveFcMeta['wildfire-live'];
    }
  });

  it('is short without a feed', () => {
    const rows = shown(SMITH);
    expect(rows).toEqual(expect.arrayContaining(SHORT_SMITH));
    expect(rows).toContain(`${HEAD}500 kV, 1.9 mi from the perimeter mapped today 12:40 PDT`);
    expect(rows).toContain('500 kV, Bonneville Power Administration / BPAT | 1.9 mi');
    expect(rows.join()).not.toContain('Cause');
    expect(rows.at(-1)).toBe(FIXED);
  });

  it('keeps the row\'s own distance when a newer feed has the same fire_id under another key', () => {
    load([{ ...record, near_key: 'p:sample-03:0.7:0', near_mi: 0.7, near_500: 0.7 }]);
    const text = shown(SMITH).join('\n');
    expect(text).toContain('500 kV, 1.9 mi from the perimeter');
    expect(text).not.toContain('0.7 mi');
    expect(text).not.toContain('Cause');
  });

  it.each(['without a feed', 'whatever key a feed record holds'])('says a gone fire is no longer listed, %s', how => {
    const held = how !== 'without a feed';
    if (held) load([JUNIPER.fire_id, JUNIPER.fire, 'p:held', 'null', null].map(near_key => ({ ...record, near_key })));
    const rows = shown(held ? { ...JUNIPER, near_key: 'p:held' } : JUNIPER);
    expect(rows.slice(0, 3)).toEqual(['Juniper Flat Fire, OR', 'No longer listed', GONE]);
    expect(rows).toContain(`${HEAD}230 kV, 5.0 mi from the perimeter mapped Mon 16:40 PDT`);
    expect(rows.join()).not.toContain('Cause');
    expect(rows.at(-1)).toBe(FIXED);
  });

  it('says a line is inside without a length at distance 0', () => {
    const rows = shown(of('sample-16'));
    expect(rows).toContain('Mapped line (100 kV and up) inside the fire\'s outline: 230 kV');
    expect(rows).toContain('230 kV, Bonneville Power Administration / BPAT | inside');
    expect(rows.join()).not.toMatch(/0\.1 mi|in all/);
  });

  it('reads a missing distance as no distance, not as 0', () => {
    const dropped = { ...SMITH };
    delete dropped.nearest_mi;
    for (const row of [dropped, { ...SMITH, nearest_mi: null }, { ...SMITH, nearest_mi: '' }])
      expect(shown(row).join()).not.toContain('inside');
  });

  it('says "about" from a reported point', () => {
    expect(shown(of('sample-01')).join('\n')).toMatch(/500 kV, about 14(\.0)? mi from the reported point/);
  });

  it('says an estimated outline is one, with sources CWFIS', () => {
    const rows = shown(of('ca--124.60-51.90'));
    expect(rows).toContain(`${HEAD}500 kV, about 4.0 mi from an outline estimated from satellite heat`);
    expect(rows).toContain('Sources CWFIS. Lines: OpenStreetMap');
  });

  it('shows markup in a fire name as text', () => {
    const bad = '<img src=x onerror=1>';
    for (const records of [[], feed]) {
      load(records);
      const el = popup({ ...SMITH, fire: bad, status: bad });
      expect(el.querySelector('img')).toBeNull();
      expect(el.querySelector('.popup-title')!.textContent).toBe(bad);
    }
  });

  it('stays short as a copy in My Data with the feed loaded', () => {
    load(feed);
    const rows = shown({ ...SMITH, __src: 'wildfire-board-symbols' }, 'user-x-points');
    expect(rows).toEqual(expect.arrayContaining(SHORT_SMITH));
    expect(rows.join()).not.toContain('Cause');
  });

  it.each(['without', 'with'])('gives every row of the board a popup, %s the feed', how => {
    if (how === 'with') load(feed);
    expect(board).toHaveLength(17);
    for (const row of board) {
      const rows = shown(row);
      expect(rows).toEqual(expect.arrayContaining([row.fire, row.status, FIXED]));
      expect(rows.join('\n')).not.toMatch(/undefined|null|NaN/);
    }
  });

  const earlier = (row: Row) => shown(row).filter(r => r.startsWith('Earlier'));
  it.each(['without', 'with'])('gives the earlier distance the date of its own data, %s the feed', how => {
    if (how === 'with') load(feed);
    state.liveFcMeta['wildfire-board'] = { board: { mark_utc: '2026-07-14T13:00:00Z' } };
    expect(shown(SMITH).slice(1, 3)).toEqual(['Nearer', 'Earlier: 3.4 mi, perimeter mapped Mon 21:15 PDT']);
    expect(shown(of('sample-16')).slice(1, 3)).toEqual(['Line now inside', 'Earlier: 1.5 mi, perimeter mapped Mon 20:00 PDT']);
    expect(shown(JUNIPER).slice(1, 4)).toEqual(['No longer listed', GONE, 'Earlier: 5.0 mi, perimeter mapped Mon 16:40 PDT']);
    expect(shown(of('sample-15'))[1]).toBe('Cannot compare');
    expect(earlier(of('sample-07'))).toEqual(['Earlier: about 8.0 mi, fire report of Mon 17:30 PDT']);
    for (const row of board) {
      expect(shown(row).join()).not.toContain('06:00');
      expect(earlier(row)).toHaveLength(row.earlier_mi == null ? 0 : 1);
      expect(copied(row).split('\n').filter(l => l.startsWith('Earlier'))).toEqual(earlier(row));
    }
  });

  it('says that a line was inside earlier, not 0.1 mi', () => {
    const CEDAR = of('sample-09');
    expect(earlier(CEDAR)).toEqual(['Earlier: a line inside the perimeter mapped Mon 07:20 PDT']);
    const estimated = { ...CEDAR, measured_from: 'Estimated outline' };
    expect(earlier(estimated)).toEqual(['Earlier: a line inside the outline estimated Mon 07:20 PDT']);
    expect(earlier({ ...estimated, earlier_mi: 4 })).toEqual(['Earlier: about 4.0 mi, outline estimated Mon 07:20 PDT']);
  });

  it('gives no earlier distance without a figure, a date or a known origin', () => {
    for (const over of [{ earlier_mi: null }, { earlier_utc: null }, { earlier_utc: 'soon' }, { measured_from: 'Satellite heat' }])
      expect(earlier({ ...SMITH, ...over })).toEqual([]);
  });

  it('gives the earlier distance in the unit in use', () => {
    setUnits({ distance: 'km' });
    expect(earlier(SMITH)).toEqual(['Earlier: 5.5 km, perimeter mapped Mon 21:15 PDT']);
  });

  it('copies a short popup line by line', () => {
    expect(copied(SMITH).split('\n')).toEqual([
      'Smith Fire, OR',
      'Nearer',
      'Earlier: 3.4 mi, perimeter mapped Mon 21:15 PDT',
      `${HEAD}500 kV, 1.9 mi from the perimeter mapped today 12:40 PDT`,
      'Perimeter: today 12:40 PDT',
      'State: OR',
      'Sources: NIFC WFIGS. Lines: OpenStreetMap',
      FIXED,
    ]);
  });

  it('copies a gone fire with its sentence', () => {
    expect(copied(JUNIPER).split('\n')).toEqual([
      'Juniper Flat Fire, OR',
      'No longer listed',
      GONE,
      'Earlier: 5.0 mi, perimeter mapped Mon 16:40 PDT',
      `${HEAD}230 kV, 5.0 mi from the perimeter mapped Mon 16:40 PDT`,
      'Perimeter: Mon 16:40 PDT',
      'State: OR',
      'Sources: NIFC WFIGS. Lines: OpenStreetMap',
      FIXED,
    ]);
  });

  it('leaves a warning popup to the area\'s own words', () => {
    const el = document.createElement('div');
    el.innerHTML = buildPopupHtml('wildfire-ahead-fill', { product: 'Fire Weather Watch', office: 'NWS Boise', mi_200: 265, mi_500: 45 })!;
    expect([...el.children].map(c => c.textContent)).toEqual([
      'Fire Weather Watch, NWS Boise', 'Office NWS Boise',
      'Mapped line miles in the area: 265 at 200 kV and up, 45 of them at 500 kV and up',
      'US only: Canada is not covered.', FIXED,
    ]);
  });

  it('guards a name with a line break and a formula sign in the copy', () => {
    const lines = copied({ ...SMITH, fire: '=A\r\nB' }).split(/[\n\r\u2028\u2029]/);
    expect(lines).toHaveLength(copied(SMITH).split('\n').length);
    expect(lines[0]).toBe("'=A B");
  });
});
