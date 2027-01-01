// @vitest-environment jsdom
// The strip above the wildfire tables: its sentences for every state of the data, never "no listed fire" beside a
// source that failed, is late or could not be measured, nor "No Red Flag Warning" of late, undated or uncounted data;
// and in the real table its counts under an Area and a filter, a list that did not load (Retry), a restored table,
// what a screen reader hears, an ended warning leaving the Near-term table, what the Past record holds and may
// lack, and no strip for another layer or in a production build. Which sentences fold on a narrow screen, and the
// button that opens them.
// Deps: ./wildfire-strip.js, ./ui-table.js over the real dataset-query.js, layers/layer-data.js (ensureLayerData),
//       ../live/wildfire-ahead-staleness.js, scripts/fixtures/wildfire_board.geojson and wildfire_ahead.geojson,
//       test-drawer-env.js.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { gzipSync, strToU8 } from 'fflate';

// jsdom has no CSS.escape.
(globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s.replace(/["\\]/g, '\\$&') };

import { stripFor, paintStrip, STRIP_FAILED, type StripInput } from './wildfire-strip.js';
import { showTable, closeTable, prepareRestore, startRestore } from './ui-table.js';
import { installDrawerEnv, resetDrawerEnv } from './test-drawer-env.js';
import { initAheadStaleness } from '../live/wildfire-ahead-staleness.js';
import { layerSourceId } from '../layers/layer-source.js';
import { state } from '../state.js';

const BOARD = 'wildfire-board';
const NOW = new Date('2026-07-14T21:20:00Z');   // Tue 14:20 PDT
const MADE = '2026-07-14T21:07:00Z';
const OK = { perimeters_us: 'ok', perimeters_ca: 'ok', incidents: 'ok', smoke: 'ok', lines: 'ok' };
const LAST = Object.fromEntries(Object.keys(OK).map(k => [k, MADE]));
const COUNTS = { mark_utc: '2026-07-14T13:00:00Z', not_worked_out: 0, heat_places: null };
type Meta = NonNullable<StripInput['meta']>;
const meta = (over: Partial<Meta> = {}): Meta => ({ generated_utc: MADE, feed_status: OK, feed_last_ok: LAST, board: COUNTS, ...over });
const down = (source: string, last: string | null = '2026-07-14T18:07:00Z') =>
  ({ feed_status: { ...OK, [source]: 'degraded' }, feed_last_ok: { ...LAST, [source]: last } });

const all17 = { shown: 17, inArea: 17, inFile: 17, area: null };
const none = { shown: 0, inArea: 0, inFile: 0, area: null };
const said = (over: Partial<StripInput> = {}, m: Partial<Meta> = {}, now = NOW) => stripFor(BOARD, { ...all17, meta: meta(m), ...over }, now)!;

const SINCE = 'Compared with the list of today 06:00 PDT';
const NOT_EVERY = 'Not every fire is listed.';
const BOTH = 'US and Canadian fire data updated today 14:07 PDT';
const AT_HAND = 'No fire to show from the data at hand.';

describe('the strip in words', () => {
  it('says when the data was updated when all is well', () => {
    expect(said()).toEqual({ level: 'plain', parts: [BOTH, SINCE, NOT_EVERY], ids: ['updated', 'compared', 'notEvery'] });
  });

  it('names the list the states are compared with, or says that they are not compared', () => {
    const at = (mark_utc: string | null) => said({}, { board: { ...COUNTS, mark_utc } });
    expect(at('2026-07-14T12:40:00Z').parts).toEqual([BOTH, 'Compared with the list of today 05:40 PDT', NOT_EVERY]);
    expect(at('2026-07-14T01:00:00Z').parts).toContain('Compared with the list of Mon 18:00 PDT');
    expect(at(null)).toEqual({ level: 'plain', ids: ['updated', 'notCompared', 'notEvery'],
      parts: [BOTH, 'Not compared with an earlier list.', NOT_EVERY] });
  });

  it('starts with the sample note for an invented file', () => {
    const strip = said({}, { sample: true });
    expect(strip.parts).toEqual(['Sample: invented fires and figures.', BOTH, SINCE, NOT_EVERY]);
    expect(strip.ids[0]).toBe('sample');
  });

  it('is out of date past 3 h, not at 3 h, and says so once', () => {
    expect(said({}, {}, new Date('2026-07-15T00:07:00Z')).level).toBe('plain');
    const strip = said({}, down('perimeters_us'), new Date('2026-07-15T00:20:00Z'));
    expect(strip.level).toBe('old');
    expect(strip.parts).toEqual([
      'Out of date. Fire data last updated today 14:07 PDT (3 h 13 min ago). This is what was known then.', SINCE, NOT_EVERY]);
    expect(said({}, {}, new Date('2026-07-16T00:20:00Z')).parts[0]).toContain('last updated Tue 14:07 PDT (27 h ago)');
  });

  it('does not take a file without a readable time for a current one', () => {
    expect(said(none, { generated_utc: '2026-07-14T21:24:00Z' }).level).toBe('plain');   // clocks differ by minutes
    for (const generated_utc of [undefined, 'soon', '2026-07-14T21:26:00Z']) {
      const strip = said(none, { generated_utc });
      expect(strip.level).toBe('old');
      expect(strip.parts).toEqual(['The age of this fire data is not known. It may be out of date.', AT_HAND, SINCE, NOT_EVERY]);
    }
    expect(stripFor(BOARD, { ...none, meta: undefined }, NOW)!.parts).toContain(AT_HAND);
  });

  it('names each source that is not ok, with its own last good time', () => {
    expect(said({}, down('perimeters_ca'))).toEqual({
      level: 'warn', ids: ['perimeters_ca', 'updated', 'compared', 'notEvery'],
      parts: ['Canadian fire data last updated today 11:07 PDT (3 h 13 min ago).', 'US fire data updated today 14:07 PDT', SINCE, NOT_EVERY],
    });
    expect(said({}, down('incidents')).parts).toEqual(['US incident reports last updated today 11:07 PDT (3 h 13 min ago).', SINCE, NOT_EVERY]);
    expect(said({}, down('perimeters_us', null)).parts).toEqual(['US fire perimeters: time of the last update not known.', SINCE, NOT_EVERY]);
    expect(said({}, down('smoke')).parts).toEqual([BOTH, SINCE, NOT_EVERY]);
  });

  it('says for how many fires no distance could be worked out', () => {
    const parts = (n: number | null, lines = 'ok') => said({}, { board: { ...COUNTS, not_worked_out: n }, feed_status: { ...OK, lines } });
    expect(parts(4).parts[0]).toBe('Distances to lines could not be worked out for 4 fires.');
    expect(parts(4).level).toBe('warn');
    expect(parts(1).parts[0]).toBe('Distances to lines could not be worked out for 1 fire.');
    expect(parts(0, 'failed').parts[0]).toBe('Distances to lines could not be worked out in this update.');
    expect(parts(null).parts[0]).toBe('Distances to lines could not be worked out in this update.');
  });

  it('says that no listed fire is near a line, in the Area and under the filter in use', () => {
    const first = (over: Partial<StripInput>) => said({ ...none, ...over }).parts[0];
    expect(first({})).toBe('No listed fire within 30 mi of a mapped line of recorded voltage (100 kV and up).');
    expect(first({ area: 'WECC' })).toBe('No listed fire within 30 mi of a mapped line of recorded voltage (100 kV and up) in WECC.');
    expect(first({ inArea: 5, inFile: 5 })).toBe('No listed fire within 30 mi of a mapped line of recorded voltage (100 kV and up) matches this filter.');
    expect(first({ inArea: 5, inFile: 8, area: 'WECC' })).toBe('No listed fire within 30 mi of a mapped line of recorded voltage (100 kV and up) in WECC matches this filter.');
    expect(said().ids).not.toContain('none');
  });

  it.each<[string, Partial<Meta>, Date?]>([
    ['the file is out of date', {}, new Date('2026-07-15T00:20:00Z')],
    ['the US perimeters failed', down('perimeters_us')],
    ['the US incidents failed', down('incidents')],
    ['the Canadian source failed', down('perimeters_ca')],
    ['the line distances failed', { feed_status: { ...OK, lines: 'failed' } }],
    ['one fire could not be measured', { board: { ...COUNTS, not_worked_out: 1 } }],
    ['the file has no counts', { board: undefined }],
    ['the file has no source states', { feed_status: undefined }],
  ])('never says "no listed fire" when %s', (_, m, now) => {
    for (const over of [none, { ...none, area: 'WECC' }, { ...none, inArea: 3, inFile: 9, area: 'WECC' }]) {
      const strip = said(over, m, now ?? NOW);
      expect(strip.ids).toContain('atHand');
      expect(strip.parts.join(' ')).not.toMatch(/No listed fire/);
      expect(strip.level).not.toBe('plain');
    }
  });

  it('says that a filter hides the fires at hand, not that there are none', () => {
    const { parts } = said({ ...none, inArea: 17, inFile: 17 }, { board: { ...COUNTS, not_worked_out: 1 } });
    expect(parts).toContain('No fire in the data at hand matches this filter.');
    expect(parts).not.toContain(AT_HAND);
  });

  it('says how many of the rows are contained or not updated, after the comparison, and nothing of none', () => {
    expect(said({ quiet: 2 })).toEqual({ level: 'plain', ids: ['updated', 'compared', 'quiet', 'notEvery'],
      parts: [BOTH, SINCE, '2 contained, nearly contained or not updated in 14 days, listed last.', NOT_EVERY] });
    expect(said({ quiet: 0 }).ids).not.toContain('quiet');
  });

  // Catches hidden fires going uncounted, and "no listed fire" standing alone over fires that are only hidden.
  it('counts the small fires not shown before the quiet ones, one of them in the singular, beside "none" too', () => {
    expect(said({ small: 2, quiet: 1 }).ids).toEqual(['updated', 'compared', 'small', 'quiet', 'notEvery']);
    expect(said({ small: 2 }).parts).toContain('2 fires under 10 acres not shown.');
    expect(said({ small: 1 }).parts).toContain('1 fire under 10 acres not shown.');
    expect(said({ small: 1 }).level).toBe('plain');
    expect(said({ small: 0 }).ids).not.toContain('small');
    expect(said({ ...none, inArea: 3, inFile: 3, small: 3 }).ids).toEqual(expect.arrayContaining(['none', 'small']));
  });

  it('counts satellite heat and the fires outside the Area, in the plan\'s order', () => {
    const heat = (n: number | null) => said({}, { board: { ...COUNTS, heat_places: n } }).parts;
    expect(heat(2)).toContain('Satellite heat, no fire report: 2 places');
    expect(heat(1)).toContain('Satellite heat, no fire report: 1 place');
    expect(heat(0)).toEqual([BOTH, SINCE, NOT_EVERY]);
    expect(said({ shown: 2, inArea: 14, area: 'WECC' }).parts).toContain('3 more fires outside WECC');
    expect(said({ shown: 16, inArea: 16, area: 'WECC' }).parts).toContain('1 more fire outside WECC');
    expect(said({ ...none, inFile: 3, area: 'WECC' },
      { sample: true, ...down('perimeters_ca'), board: { ...COUNTS, not_worked_out: 2, heat_places: 2 } }).ids)
      .toEqual(['sample', 'perimeters_ca', 'lines', 'atHand', 'updated', 'compared', 'heat', 'outside', 'notEvery']);
  });

  it('is there for a wildfire view only', () => {
    expect(stripFor('mines', { ...none, meta: meta() }, NOW)).toBeNull();
    expect(stripFor('constructor', { ...none, meta: meta() }, NOW)).toBeNull();
  });
});

const q = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const line = () => q('.td-strip-line');
const parts = () => [...line().querySelectorAll('strong, span:not([aria-hidden])')].map(e => e.textContent);
const heard = () => q('.td-strip-said').textContent!;
const rowCount = () => document.querySelectorAll('.td-row').length;
const text = (file: string) => JSON.parse(readFileSync(file, 'utf8'));

const FILE = text('scripts/fixtures/wildfire_board.geojson') as GeoJSON.FeatureCollection & Meta;
const SRC = layerSourceId(BOARD);
/** The sample's own 17 rows, `n` of them in ERCOT, read a few minutes ago. */
function load(over: Partial<Meta> = {}, n = 3) {
  state.sourcesData[SRC] = FILE.features.map((f, i) => i < n ? { ...f, properties: { ...f.properties, nerc: '|ERCOT|' } } : f);
  state.sourcesLoaded[SRC] = true;
  const at = new Date(Date.now() - 13 * 60_000).toISOString();
  state.liveFcMeta[SRC] = { generated_utc: at, feed_status: OK, feed_last_ok: LAST, board: COUNTS, ...over };
}
const WECC = { kind: 'nerc', codes: ['WECC'] } as NonNullable<typeof state.area>;

describe('the strip in the table', () => {
  beforeAll(() => {
    const env = installDrawerEnv();
    Object.defineProperty(env.container, 'clientHeight', { value: 800, configurable: true });
  });
  afterAll(resetDrawerEnv);
  beforeEach(() => { state.where = {}; state.area = null; load(); });
  afterEach(() => {
    vi.useRealTimers();
    closeTable();
    vi.unstubAllGlobals();
    installDrawerEnv();
    state.area = null;
    state.where = {};
  });

  it('counts the fires outside the Area, and the same under a filter as well', async () => {
    state.area = WECC;
    await showTable({ layerId: BOARD });
    await vi.waitFor(() => expect(rowCount()).toBe(14));
    expect(line().hidden).toBe(false);
    expect(line().dataset.level).toBe('plain');
    expect(parts()).toContain('3 more fires outside WECC');

    state.where = { [BOARD]: [{ field: 'nearest_mi', op: '>=', value: 20 }] };
    await showTable({ layerId: BOARD });
    await vi.waitFor(() => expect(rowCount()).toBe(1));
    expect(parts()).toContain('3 more fires outside WECC');

    state.where = { [BOARD]: [{ field: 'nearest_mi', op: '>=', value: 29 }] };
    await showTable({ layerId: BOARD });
    expect(parts()[0]).toBe('No listed fire within 30 mi of a mapped line of recorded voltage (100 kV and up) in WECC matches this filter.');
    expect(q('.td-status').hidden).toBe(true);
  });

  it('counts the quiet fires among the rows shown, under an Area and a filter', async () => {
    const ONE = '1 contained, nearly contained or not updated in 14 days, listed last.';
    state.area = WECC;   // the one quiet fire of the sample is in it
    await showTable({ layerId: BOARD });
    await vi.waitFor(() => expect(rowCount()).toBe(14));
    expect(parts()).toContain(ONE);

    state.where = { [BOARD]: [{ field: 'nearest_mi', op: '>=', value: 20 }] };
    await showTable({ layerId: BOARD });
    await vi.waitFor(() => expect(rowCount()).toBe(1));
    expect(line().textContent).not.toContain('nearly contained or not updated');
  });

  const HIDE = { [BOARD]: [{ field: 'small', op: '!=', value: true }] } as typeof state.where;
  const ONE_SMALL = '1 fire under 10 acres not shown.';

  // Catches a count of the whole file under an Area, and a sentence left after the fires are back.
  it('counts the small fires of the Area that the condition hides, until all rows are shown', async () => {
    state.area = WECC;   // the one small fire of the sample is in it
    state.where = HIDE;
    await showTable({ layerId: BOARD });
    await vi.waitFor(() => expect(rowCount()).toBe(13));
    expect(parts()).toContain(ONE_SMALL);
    const said = [...line().querySelectorAll('span')].find(e => e.textContent === ONE_SMALL)!;
    expect(said.classList.contains('td-strip-note')).toBe(false);   // never folded

    load({}, 14);   // the small fire, the 14th row, is outside WECC
    await showTable({ layerId: BOARD });
    await vi.waitFor(() => expect(rowCount()).toBe(3));
    expect(line().textContent).not.toContain('under 10 acres');

    load();
    await showTable({ layerId: BOARD });
    await vi.waitFor(() => expect(parts()).toContain(ONE_SMALL));
    state.mapReady = true;   // the button writes the view's conditions, and with them the address
    Object.assign(state.map as object, { getCenter: () => ({ lng: -98, lat: 39 }), getZoom: () => 4, getBearing: () => 0, getPitch: () => 0 });
    onTestFinished(() => { state.mapReady = false; });
    q('.td-unfilter').click();
    await vi.waitFor(() => expect(rowCount()).toBe(14));
    expect(line().textContent).not.toContain('under 10 acres');
  });

  // Catches an older file emptied by the opening filter.
  it('shows every row of a file written before `small`, with no sentence', async () => {
    state.sourcesData[SRC] = FILE.features.map(f => {
      const properties = { ...f.properties };
      delete properties.small;
      return { ...f, properties };
    });
    state.where = HIDE;
    await showTable({ layerId: BOARD });
    await vi.waitFor(() => expect(rowCount()).toBe(17));
    expect(parts()).toContain(NOT_EVERY);
    expect(line().textContent).not.toContain('under 10 acres');
  });

  it('says "listed last" only while the table is in the order of the file', async () => {
    await showTable({ layerId: BOARD });
    await vi.waitFor(() => expect(rowCount()).toBe(17));
    expect(parts()).toContain('1 contained, nearly contained or not updated in 14 days, listed last.');
    document.querySelector<HTMLElement>('.td-sort[data-sort="nearest_mi"]')!.click();
    await vi.waitFor(() => expect(parts()).toContain('1 contained, nearly contained or not updated in 14 days.'));
    expect(line().textContent).not.toContain('listed last');
  });

  it('shows a file written before `quiet` without the sentence', async () => {
    state.sourcesData[SRC] = FILE.features.map(f => {
      const properties = { ...f.properties };
      delete properties.quiet;
      return { ...f, properties };
    });
    await showTable({ layerId: BOARD });
    await vi.waitFor(() => expect(rowCount()).toBe(17));
    expect(parts()).toContain(NOT_EVERY);
    expect(line().textContent).not.toContain('nearly contained or not updated');
  });

  it('says no listed fire only of a file whose sources all answered', async () => {
    load();
    state.sourcesData[SRC] = [];
    await showTable({ layerId: BOARD });
    expect(parts()[0]).toBe('No listed fire within 30 mi of a mapped line of recorded voltage (100 kV and up).');

    state.liveFcMeta[SRC] = { ...state.liveFcMeta[SRC], feed_status: { ...OK, perimeters_us: 'failed' } };
    await showTable({ layerId: BOARD });
    expect(parts()).toContain(AT_HAND);
    expect(line().textContent).not.toContain('No listed fire');
    expect(line().querySelector('[aria-hidden]')!.textContent).toBe('⚠');
  });

  it('goes out of date while the table stays open, and greys the rows', async () => {
    await showTable({ layerId: BOARD });
    await vi.waitFor(() => expect(rowCount()).toBe(17));
    const drawer = q('.table-drawer');
    expect(drawer.classList.contains('td--rows-old')).toBe(false);
    closeTable();

    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    load();
    await showTable({ layerId: BOARD });
    const first = heard();
    expect(first).toContain('US and Canadian fire data updated');
    vi.advanceTimersByTime(60 * 60_000);
    expect(heard()).toBe(first);
    vi.advanceTimersByTime(110 * 60_000);   // 13 min + 2 h 50 min
    expect(parts()[0]).toContain('(3 h 3 min ago)');
    expect(drawer.classList.contains('td--rows-old')).toBe(true);
    const old = heard();
    expect(old).toContain('Out of date.');
    vi.advanceTimersByTime(30 * 60_000);
    expect(parts()[0]).toContain('(3 h 33 min ago)');
    expect(heard()).toBe(old);

    // A newer file does not date the rows that are still on screen.
    state.liveFcMeta[SRC] = { ...state.liveFcMeta[SRC], generated_utc: new Date().toISOString() };
    vi.advanceTimersByTime(60_000);
    expect(line().dataset.level).toBe('old');
    q('.td-refresh').click();
    await vi.waitFor(() => expect(line().dataset.level).toBe('plain'));
    expect(drawer.classList.contains('td--rows-old')).toBe(false);

    closeTable();
    expect(line().hidden).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('says the list did not load, and loads it on Retry by keyboard', async () => {
    state.sourcesLoaded[SRC] = false;
    state.sourcesData[SRC] = [];
    delete state.liveFcMeta[SRC];
    let answer = () => new Response(null, { status: 503 });
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => init?.method === 'HEAD' ? new Response(null) : answer()));
    await showTable({ layerId: BOARD });
    expect(parts()).toEqual(['The fire list did not load.']);
    expect(line().dataset.level).toBe('warn');
    expect(q('.td-status').hidden).toBe(true);
    const retry = line().querySelector<HTMLButtonElement>('.td-strip-retry')!;
    expect([retry.textContent, retry.type, retry.tabIndex]).toEqual(['Retry', 'button', 0]);

    retry.focus();
    retry.click();   // what Enter and Space do on a button
    expect(heard()).toBe('');
    await vi.waitFor(() => expect(heard()).toBe('The fire list did not load.'));
    expect(document.activeElement).toBe(retry);

    const fresh = { ...FILE, generated_utc: new Date().toISOString() };
    answer = () => new Response(gzipSync(strToU8(JSON.stringify(fresh))));
    retry.click();
    await vi.waitFor(() => expect(rowCount()).toBe(17));
    expect(parts().slice(0, 2)).toEqual(['Sample: invented fires and figures.', 'Distances to lines could not be worked out for 1 fire.']);
    expect(line().querySelector('.td-strip-retry')).toBeNull();
    expect(q('.td-grid').contains(document.activeElement)).toBe(true);
  });

  it('comes back with a restored table', async () => {
    const snapshot = {
      req: { layerId: BOARD }, sort: null, groupBy: 'band', sumField: '', barFilter: null,
      shown: ['fire', 'acres'], checked: [], active: null, scrollTop: 0,
    };
    state.area = WECC;
    expect(await prepareRestore(snapshot)).toBe(true);
    await startRestore(snapshot);
    expect(parts()).toContain('3 more fires outside WECC');
  });

  it('is empty for another layer', async () => {
    const mines = layerSourceId('mines');
    state.sourcesData[mines] = [1, 2].map(i => ({
      type: 'Feature', id: i, geometry: { type: 'Point', coordinates: [-100, 40] }, properties: { id: i, fid: i, name: `Mine ${i}` },
    }));
    state.sourcesLoaded[mines] = true;
    await showTable({ layerId: BOARD });
    expect(line().hidden).toBe(false);
    await showTable({ layerId: 'mines' });
    await vi.waitFor(() => expect(rowCount()).toBe(2));
    expect(line().hidden).toBe(true);
    expect(line().childElementCount).toBe(0);
    expect(heard()).toBe('');
    state.where = { mines: [{ field: 'name', op: 'contains', value: 'zzz' }] as never };
    await showTable({ layerId: 'mines' });
    expect(line().hidden).toBe(true);
  });

  it('writes names as text', () => {
    const el = document.createElement('div');
    paintStrip(el, BOARD, { shown: 1, inArea: 1, inFile: 2, area: '<img src=x>', meta: meta() });
    expect(el.querySelector('img')).toBeNull();
    expect(el.textContent).toContain('outside <img src=x>');
    paintStrip(el, BOARD, null);
  });
});

const AHEAD = 'wildfire-ahead';
const three = { shown: 3, inArea: 3, inFile: 3, area: null, uncounted: 0 };
const noRows = { shown: 0, inArea: 0, inFile: 0, area: null, uncounted: 0 };
const fresh = (over: Partial<StripInput> = {}, m: Partial<Meta> = {}, now = NOW) =>
  stripFor(AHEAD, { ...three, meta: { generated_utc: MADE, ...m }, ...over }, now)!;
const after = (ms: number) => new Date(Date.parse(MADE) + ms);
const UPDATED = 'Warnings and watches updated today 14:07 PDT';
const US_ONLY = 'US only: Canada is not covered.';
const NOTHING = 'Nothing to show from the data at hand.';
const NONE = /No Red Flag Warning/;

describe('the Near-term strip in words', () => {
  it('says when the list was updated when all is well', () => {
    expect(fresh()).toEqual({ level: 'plain', parts: [UPDATED, US_ONLY], ids: ['updated', 'usOnly'] });
  });

  it('is late past 1 h, not at 1 h', () => {
    expect(fresh({}, {}, after(3_600_000)).level).toBe('plain');
    expect(fresh({}, {}, after(3_600_001))).toEqual({
      level: 'warn', ids: ['old', 'usOnly'],
      parts: ['Warnings and watches last updated today 14:07 PDT (1 h 0 min ago). Newer ones may be missing.', US_ONLY],
    });
  });

  it('greys the rows past 3 h, not at 3 h', () => {
    expect(fresh({}, {}, after(3 * 3_600_000)).level).toBe('warn');
    const strip = fresh({}, {}, after(3 * 3_600_000 + 1));
    expect(strip.level).toBe('old');
    expect(strip.ids).toEqual(['old', 'usOnly']);
  });

  it('does not take a list without a readable time for a current one', () => {
    expect(fresh({}, { generated_utc: '2026-07-14T21:25:00Z' }).level).toBe('plain');
    for (const generated_utc of [undefined, 'soon', '2026-07-14T21:26:00Z']) {
      expect(fresh(noRows, { generated_utc })).toEqual({
        level: 'old', ids: ['undated', 'atHand', 'usOnly'],
        parts: ['The age of this list is not known. It may be out of date.', NOTHING, US_ONLY],
      });
    }
    expect(stripFor(AHEAD, { ...noRows, meta: undefined }, NOW)!.ids).toEqual(['undated', 'atHand', 'usOnly']);
  });

  it('counts the alerts without line miles, and says what an Area does with them', () => {
    const first = (uncounted: number, area: string | null = null) => fresh({ uncounted, area }).parts[0];
    expect(first(4)).toBe('Line miles could not be counted for 4 warnings or watches.');
    expect(first(1)).toBe('Line miles could not be counted for 1 warning or watch.');
    expect(first(4, 'WECC')).toBe('Line miles could not be counted for 4 warnings or watches, so an Area can leave them out.');
    expect(first(1, 'WECC')).toBe('Line miles could not be counted for 1 warning or watch, so an Area can leave it out.');
    expect(fresh({ uncounted: 1 })).toMatchObject({ level: 'warn', ids: ['uncounted', 'updated', 'usOnly'] });
    expect(fresh({ uncounted: 1 }, {}, after(4 * 3_600_000)).level).toBe('old');
  });

  it('says there is no warning or watch, in the Area and under the filter in use', () => {
    const none = (over: Partial<StripInput>) => fresh({ ...noRows, ...over });
    const at = 'in the data of today 14:07 PDT';
    expect(none({})).toEqual({ level: 'plain', ids: ['none', 'updated', 'usOnly'],
      parts: [`No Red Flag Warning or Fire Weather Watch ${at}.`, UPDATED, US_ONLY] });
    const inWecc = `No Red Flag Warning or Fire Weather Watch ${at} covers a mapped line of 200 kV and up in WECC`;
    expect(none({ area: 'WECC' }).parts[0]).toBe(`${inWecc}.`);
    expect(none({ inArea: 5, inFile: 5 }).parts[0]).toBe(`No Red Flag Warning or Fire Weather Watch ${at} matches this filter.`);
    expect(none({ inArea: 5, inFile: 8, area: 'WECC' }).parts[0]).toBe(`${inWecc} and matches this filter.`);
  });

  it('speaks of lines of 200 kV and up under an Area, so a warning over lower ones is not denied', () => {
    const strip = fresh({ ...noRows, inFile: 1, area: 'BPAT', uncounted: 0 });
    expect(strip.parts[0]).toBe('No Red Flag Warning or Fire Weather Watch in the data of today 14:07 PDT covers a mapped line of 200 kV and up in BPAT.');
    expect(strip.parts.indexOf('1 more not matched to BPAT')).toBeGreaterThan(0);
    expect(strip.parts.join(' ')).not.toContain('Watch in BPAT');
  });

  it.each<[string, Partial<StripInput>, Partial<Meta>, Date?]>([
    ['the list is late', {}, {}, after(3_600_001)],
    ['the list is out of date', {}, {}, after(4 * 3_600_000)],
    ['the list has no time', {}, { generated_utc: undefined }],
    ['an alert has no line miles', { uncounted: 1 }, {}],
  ])('never says "no warning" when %s', (_, over, m, now) => {
    const wheres = [noRows, { ...noRows, area: 'WECC' }, { ...noRows, inArea: 3, inFile: 9 },
      { ...noRows, inArea: 3, inFile: 9, area: 'WECC' }];
    for (const where of wheres) {
      const strip = fresh({ ...where, ...over }, m, now ?? NOW);
      expect(strip.ids).toContain('atHand');
      expect(strip.ids).not.toContain('none');
      expect(strip.parts.join(' ')).not.toMatch(NONE);
      expect(strip.level).not.toBe('plain');
      expect(strip.parts).toContain(where.inArea ? 'Nothing in the data at hand matches this filter.' : NOTHING);
    }
  });

  it('counts the alerts not matched to the Area, in order', () => {
    expect(fresh({ shown: 2, inArea: 2, inFile: 5, area: 'WECC' }).parts).toContain('3 more not matched to WECC');
    expect(fresh({ shown: 2, inArea: 2, inFile: 3, area: 'WECC' }).parts).toContain('1 more not matched to WECC');
    expect(fresh({ inArea: 3, inFile: 3, area: 'WECC' }).ids).not.toContain('outside');
    expect(fresh({ ...noRows, inFile: 2, area: 'WECC', uncounted: 2 }, { sample: true }, after(2 * 3_600_000)).ids)
      .toEqual(['sample', 'old', 'uncounted', 'atHand', 'outside', 'usOnly']);
  });
});

const AHEAD_FILE = text('scripts/fixtures/wildfire_ahead.geojson') as GeoJSON.FeatureCollection;
const AHEAD_SRC = layerSourceId(AHEAD);
const inMin = (min: number) => new Date(Date.now() + min * 60_000).toISOString();
const openEnded = (): GeoJSON.Feature[] =>
  AHEAD_FILE.features.map(f => ({ ...f, properties: { ...f.properties, ends_utc: inMin(600) } }));
function loadAhead(features: GeoJSON.Feature[] = openEnded()) {
  state.sourcesData[AHEAD_SRC] = features;
  state.sourcesLoaded[AHEAD_SRC] = true;
  state.liveFcMeta[AHEAD_SRC] = { generated_utc: inMin(-5) };
}
const uncountedRow = (): GeoJSON.Feature => {
  const f = openEnded()[0];
  return { ...f, properties: { ...f.properties, alert_id: 'uncounted', mi_200: null, mi_500: null, ba: null, nerc: null } };
};

describe('the Near-term strip in the table', () => {
  beforeAll(() => {
    const env = installDrawerEnv();
    Object.defineProperty(env.container, 'clientHeight', { value: 800, configurable: true });
  });
  afterAll(resetDrawerEnv);
  beforeEach(() => {
    state.where = {};
    state.area = null;
    Object.assign(installDrawerEnv().map, { getSource: () => ({ setData: vi.fn() }) });
    loadAhead();
  });
  afterEach(() => {
    vi.useRealTimers();
    closeTable();
    vi.unstubAllGlobals();
    installDrawerEnv();
    state.area = null;
    state.where = {};
  });

  it('counts an alert without line miles, and never says there is none under an Area that misses it', async () => {
    const sentence = 'Line miles could not be counted for 1 warning or watch, so an Area can leave it out.';
    loadAhead([...openEnded(), uncountedRow()]);
    state.area = WECC;
    await showTable({ layerId: AHEAD });
    await vi.waitFor(() => expect(rowCount()).toBe(3));
    expect(parts()[0]).toBe(sentence);
    expect(parts()).toContain('1 more not matched to WECC');

    loadAhead([uncountedRow()]);
    await showTable({ layerId: AHEAD });
    expect(parts().slice(0, 2)).toEqual([sentence, NOTHING]);
    expect(line().textContent).not.toMatch(NONE);
    expect(line().dataset.level).toBe('warn');
  });

  it('says its own list did not load', async () => {
    state.sourcesLoaded[AHEAD_SRC] = false;
    state.sourcesData[AHEAD_SRC] = [];
    delete state.liveFcMeta[AHEAD_SRC];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) =>
      new Response(null, { status: init?.method === 'HEAD' ? 200 : 503 })));
    await showTable({ layerId: AHEAD });
    expect(parts()).toEqual(['The list of warnings and watches did not load.']);
  });

  it('drops an ended warning from the open table without a new file', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    initAheadStaleness();
    const [first, ...rest] = openEnded();
    loadAhead([{ ...first, properties: { ...first.properties, ends_utc: inMin(1.5) } }, ...rest]);
    await showTable({ layerId: AHEAD });
    await vi.waitFor(() => expect(rowCount()).toBe(3));
    vi.advanceTimersByTime(2 * 60_000);
    await vi.waitFor(() => expect(rowCount()).toBe(2));
    expect(state.sourcesData[AHEAD_SRC]).toHaveLength(2);
    expect(fetched).not.toHaveBeenCalled();
  });
});

const HISTORY = 'fire-history-lines';
const HISTORY_SRC = layerSourceId(HISTORY);
const HISTORY_FILE = text('scripts/fixtures/fire_history_sample.geojson') as GeoJSON.FeatureCollection & Meta;
const RECORD = [
  'Planning reference, not a risk rating.',
  'Recorded large fires, 1984 to 2026 (over 1,000 acres in the West, 500 in the East).',
  '2023 and 2024 may still gain fires.',
  '2025 and 2026 are preliminary: outlines can still change, and some fires have none.',
  'Small and older fires may be missing from the record.',
  'US overhead lines of 100 kV and up.',
  'Lines as mapped in Nov 2026; a line may be newer than the fire.',
  'A mile counts once for each year it lay inside a perimeter.',
];

describe('the Past strip in words', () => {
  const past = (over: Partial<StripInput> = {}, now = NOW) =>
    stripFor(HISTORY, { shown: 29, inArea: 29, inFile: 29, area: null, linesDate: '2026-11-30', ...over }, now)!;

  it('says what the record, the lines and the sums hold, at any age', () => {
    const strip = { level: 'plain', parts: RECORD, ids: ['planning', 'span', 'gain', 'preliminary', 'missing', 'scope', 'linesDate', 'once'] };
    expect(past()).toEqual(strip);
    expect(past({}, new Date('2028-01-01T00:00:00Z'))).toEqual(strip);
  });

  it('names no month where the date of the lines is not known', () => {
    for (const linesDate of [undefined, null, 'soon']) {
      expect(past({ linesDate }).parts[6]).toBe('Lines as mapped, date not known; a line may be newer than the fire.');
    }
  });

  it('never takes no rows for no fires', () => {
    expect(past({ shown: 0, inArea: 0, area: 'WECC' }).parts).toEqual(['Nothing to show from the data at hand.', ...RECORD]);
    expect(past({ shown: 0 }).parts).toEqual(['Nothing in the data at hand matches this filter.', ...RECORD]);
  });

  it('starts with the sample note for an invented file', () => {
    expect(past({ meta: { sample: true } }).parts).toEqual(['Sample: invented fires and figures.', ...RECORD]);
  });
});

describe('the Past strip in the table', () => {
  beforeAll(() => {
    const env = installDrawerEnv();
    Object.defineProperty(env.container, 'clientHeight', { value: 2000, configurable: true });
  });
  afterAll(resetDrawerEnv);
  beforeEach(() => {
    state.where = {};
    state.area = null;
    state.sourcesData[HISTORY_SRC] = HISTORY_FILE.features;
    state.sourcesLoaded[HISTORY_SRC] = true;
    delete state.liveFcMeta[HISTORY_SRC];   // a built file has nothing at its top
  });
  afterEach(() => { closeTable(); state.area = null; });

  const CLICK = 'Click a line for its fire history.';

  it('dates the lines from the rows and draws the planning sentence bold', async () => {
    await showTable({ layerId: HISTORY });
    await vi.waitFor(() => expect(rowCount()).toBe(HISTORY_FILE.features.length));
    expect(parts()).toEqual([CLICK, ...RECORD]);
    expect([...line().querySelectorAll('strong')].map(e => e.textContent)).toEqual([RECORD[0]]);
    expect(line().dataset.level).toBe('plain');
    expect(heard()).toBe([CLICK, ...RECORD].join(' '));
  });

  it('keeps its sentences over an Area without rows', async () => {
    state.area = { kind: 'states', codes: ['TX'] };
    await showTable({ layerId: HISTORY, asDrawn: true });
    await vi.waitFor(() => expect(parts()).toEqual(['Nothing to show from the data at hand.', CLICK, ...RECORD]));
    expect(rowCount()).toBe(0);
  });
});

// A narrow screen hides the elements classed td-strip-note until the button opens the strip.
describe('the notes that fold', () => {
  const PLANNING = 'Planning reference, not a risk rating.';
  const OLD = 'Out of date. Fire data last updated today 14:07 PDT (3 h 13 min ago). This is what was known then.';
  const NO_FIRE = 'No listed fire within 30 mi of a mapped line of recorded voltage (100 kV and up).';
  const LATE = (age: string) => `Warnings and watches last updated today 14:07 PDT (${age} ago). Newer ones may be missing.`;
  const SOURCE = (name: string) => `${name} last updated today 11:07 PDT (3 h 13 min ago).`;
  const later = after(3 * 3_600_000 + 13 * 60_000);
  const board = (m: Partial<Meta> = {}, over: Partial<StripInput> = {}): StripInput => ({ ...all17, meta: meta(m), ...over });
  const near = (over: Partial<StripInput> = {}, m: Partial<Meta> = {}): StripInput =>
    ({ ...three, meta: { generated_utc: MADE, ...m }, ...over });
  const record = (over: Partial<StripInput> = {}): StripInput => ({ shown: 2, inArea: 2, inFile: 2, area: null, ...over });

  let el: HTMLElement;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW });
    el = document.body.appendChild(document.createElement('div'));
  });
  afterEach(() => {
    paintStrip(el, '', null);
    el.remove();
    vi.useRealTimers();
  });

  const lineEl = () => el.querySelector<HTMLElement>('.td-strip-line')!;
  const sentencesOf = () => [...lineEl().querySelectorAll<HTMLElement>('strong, span:not([aria-hidden])')];
  const out = () => sentencesOf().filter(e => !e.classList.contains('td-strip-note')).map(e => e.textContent);
  const more = () => lineEl().querySelector<HTMLButtonElement>('.td-strip-more');
  const isOpen = () => lineEl().classList.contains('td-strip--open');
  const spoken = () => el.querySelector('.td-strip-said')!.textContent;

  it.each<[string, string, StripInput | typeof STRIP_FAILED, string[], Date?]>([
    ['present, all well', BOARD, board(), [BOTH]],
    ['present, sample', BOARD, board({ sample: true }), ['Sample: invented fires and figures.', BOTH]],
    ['present, old', BOARD, board(), [OLD], later],
    ['present, undated', BOARD, board({ generated_utc: undefined }), ['The age of this fire data is not known. It may be out of date.']],
    ['present, US perimeters failed', BOARD, board(down('perimeters_us')), [SOURCE('US fire perimeters')]],
    ['present, US incidents failed', BOARD, board(down('incidents')), [SOURCE('US incident reports')]],
    ['present, Canada failed', BOARD, board(down('perimeters_ca')), [SOURCE('Canadian fire data'), 'US fire data updated today 14:07 PDT']],
    ['present, distances not worked out', BOARD, board({ board: { ...COUNTS, not_worked_out: 4 } }),
      ['Distances to lines could not be worked out for 4 fires.', BOTH]],
    ['present, no fire', BOARD, board({}, none), [NO_FIRE, BOTH]],
    ['present, nothing at hand', BOARD, board(down('perimeters_ca'), none),
      [SOURCE('Canadian fire data'), AT_HAND, 'US fire data updated today 14:07 PDT']],
    ['present, did not load', BOARD, STRIP_FAILED, ['The fire list did not load.']],
    ['near-term, all well', AHEAD, near(), [UPDATED]],
    ['near-term, late', AHEAD, near(), [LATE('1 h 30 min')], after(90 * 60_000)],
    ['near-term, old', AHEAD, near(), [LATE('3 h 13 min')], later],
    ['near-term, undated', AHEAD, near(noRows, { generated_utc: undefined }),
      ['The age of this list is not known. It may be out of date.', NOTHING]],
    ['near-term, uncounted miles', AHEAD, near({ uncounted: 4 }), ['Line miles could not be counted for 4 warnings or watches.', UPDATED]],
    ['near-term, no warning', AHEAD, near(noRows), ['No Red Flag Warning or Fire Weather Watch in the data of today 14:07 PDT.', UPDATED]],
    ['past', 'fire-history-lines', record(), ['Click a line for its fire history.', PLANNING]],
    ['past, no rows', 'fire-history-lines', record({ shown: 0, inArea: 0 }),
      [NOTHING, 'Click a line for its fire history.', PLANNING]],
  ])('%s: what stays out', (_, layerId, input, visible, now) => {
    vi.setSystemTime(now ?? NOW);
    paintStrip(el, layerId, input);
    expect(out()).toEqual(visible);
    const folded = sentencesOf().length - visible.length;
    expect(more()?.textContent ?? null).toBe(folded ? `Notes (${folded})` : null);
    expect(lineEl().querySelector('.td-strip-last')?.textContent ?? null).toBe(folded ? visible.at(-1) : null);
    if (folded) expect(lineEl().lastElementChild).toBe(more());
  });

  it('opens and closes, and stays itself with its focus and state while the same table is repainted', () => {
    paintStrip(el, BOARD, board());
    const btn = more()!;
    expect([btn.type, btn.tabIndex, btn.className, btn.getAttribute('aria-expanded'), isOpen()])
      .toEqual(['button', 0, 'td-strip-more', 'false', false]);
    btn.focus();
    btn.click();
    expect([btn.getAttribute('aria-expanded'), isOpen()]).toEqual(['true', true]);
    expect(spoken()).toBe([BOTH, SINCE, NOT_EVERY].join(' '));

    const unchanged = () => {
      expect(more()).toBe(btn);
      expect(lineEl().lastElementChild).toBe(btn);
      expect(document.activeElement).toBe(btn);
      expect([btn.getAttribute('aria-expanded'), isOpen()]).toEqual(['true', true]);
    };
    vi.advanceTimersByTime(60_000);
    unchanged();
    paintStrip(el, BOARD, board({ board: { ...COUNTS, heat_places: 2 } }));
    unchanged();
    expect(btn.textContent).toBe('Notes (3)');
    expect(spoken()).toBe([BOTH, SINCE, 'Satellite heat, no fire report: 2 places', NOT_EVERY].join(' '));

    btn.click();
    expect([btn.getAttribute('aria-expanded'), isOpen()]).toEqual(['false', false]);
  });

  it('starts closed on another table, and is not there without notes to show', () => {
    paintStrip(el, BOARD, board());
    const btn = more()!;
    btn.click();
    paintStrip(el, AHEAD, near());
    expect(more()).not.toBe(btn);
    expect([more()!.textContent, more()!.getAttribute('aria-expanded'), isOpen()]).toEqual(['Notes (1)', 'false', false]);
    expect(spoken()).toBe([UPDATED, US_ONLY].join(' '));

    for (const [layerId, input] of [[BOARD, STRIP_FAILED], [BOARD, null], ['mines', board()]] as const) {
      paintStrip(el, BOARD, board());
      more()!.click();
      paintStrip(el, layerId, input);
      expect([more(), isOpen()]).toEqual([null, false]);
    }
  });
});

describe('the strip in production', () => {
  it('has no table to stand on', async () => {
    vi.stubEnv('DEV', false);
    vi.resetModules();
    try {
      const table = await import('./ui-table.js');
      document.body.innerHTML = '';
      await table.showTable({ layerId: BOARD });
      expect(document.querySelector('.td-strip-line')).toBeNull();
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
