// @vitest-environment jsdom
// The shared table with a layer's own look: the Wildfire table's state cells,
// Pacific time cells, bars in the schema's order, grey numbers on a fire no
// longer listed, raw values (ISO times among them) in a copy and the CSV; every
// other layer (mines, which has a `status` field too) keeps plain cells, colour
// squares and count order. The CSV of a table with a strip holds its sentences.
// Deps: ui-table.js over the real dataset-query.js and state.sourcesData,
//       scripts/fixtures/wildfire_board.geojson and wildfire_ahead.geojson, test-drawer-env.js,
//       layers/layer-source.js, user-data-export.js (downloadFile mocked).
import { describe, it, expect, vi, beforeAll, afterAll, afterEach, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { Tabulator } from 'tabulator-tables';

const downloads: string[] = [];
vi.mock('../user-data/user-data-export.js', async (orig) => ({
  ...(await orig<typeof import('../user-data/user-data-export.js')>()),
  downloadFile: (text: string) => { downloads.push(text); },
}));

// jsdom has no CSS.escape.
(globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s.replace(/["\\]/g, '\\$&') };

import { showTable, closeTable, prepareRestore, startRestore } from './ui-table.js';
import { installDrawerEnv, resetDrawerEnv } from './test-drawer-env.js';
import { layerSourceId } from '../layers/layer-source.js';
import { state } from '../state.js';
import { emit } from '../state-bus.js';

const WILDFIRE = 'wildfire-board';
const STATUS = ['Line now inside', 'Nearer', 'New on the list', 'No longer listed', 'Farther', 'No change', 'No newer data', 'Cannot compare'];
const FIXTURE: GeoJSON.Feature[] =
  JSON.parse(readFileSync('scripts/fixtures/wildfire_board.geojson', 'utf8')).features;
const fire = (status: string, i: number): GeoJSON.Feature => ({
  type: 'Feature', geometry: { type: 'Point', coordinates: [-110, 40] },
  properties: { fire_id: `extra-${status}-${i}`, status, fire: `Extra ${i}` },
});
const mine = (status: string, i: number): GeoJSON.Feature => ({
  type: 'Feature', id: i, geometry: { type: 'Point', coordinates: [-100, 40] },
  properties: { id: i, fid: i, name: `Mine ${i}`, status },
});
const MINES = ['No longer listed', 'Changed', 'Changed', 'New on the list', 'Changed', 'New on the list'].map(mine);

const q = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const all = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)];
const rows = () => all('.td-row');
const barNames = () => all('.td-bar-name').map(e => e.textContent);
const barCounts = () => all('.td-bar-val').map(e => e.textContent);
const cells = (field: string) => rows()
  .sort((a, b) => Number(a.dataset.i) - Number(b.dataset.i))
  .map(r => r.querySelectorAll<HTMLElement>('.tabulator-cell')[column(field)]);
const column = (field: string) => all('.tabulator-col').findIndex(c => c.querySelector(`.td-sort[data-sort="${field}"]`));
const gone = () => rows().filter(r => r.classList.contains('td-row--gone')).map(r => r.dataset.i);

function load(layerId: string, features: GeoJSON.Feature[]) {
  const src = layerSourceId(layerId);
  state.sourcesData[src] = features;
  state.sourcesLoaded[src] = true;
}
async function open(layerId: string, n: number) {
  await showTable({ layerId });
  await vi.waitFor(() => expect(rows()).toHaveLength(n));
}

describe('table looks', () => {
  beforeAll(() => {
    const env = installDrawerEnv();
    Object.defineProperty(env.container, 'clientHeight', { value: 800, configurable: true });
  });
  afterAll(resetDrawerEnv);
  beforeEach(() => { state.where = {}; load(WILDFIRE, FIXTURE); load('mines', MINES); downloads.length = 0; });
  afterEach(() => { vi.useRealTimers(); closeTable(); });

  it('draws each state as a flame and its words', async () => {
    await open(WILDFIRE, 17);
    const state = cells('status');
    expect(state[0].textContent).toBe('Line now inside');
    expect(state[5].textContent).toBe('No longer listed');
    expect(state.every(c => c.querySelectorAll('svg[aria-hidden="true"]').length === 1)).toBe(true);
    expect(all('.tabulator-col')[column('status')].style.width).toBe('140px');
    expect(q('.table-drawer').dataset.layer).toBe('wildfire-board');
  });

  it('keeps a credit that ends in the fixed line whole', async () => {
    const css = readFileSync('assets/style.css', 'utf8');
    const style = document.createElement('style');
    style.textContent = css.slice(css.indexOf('.td-credit { overflow: hidden'), css.indexOf('.td--min .td-status'));
    document.head.append(style);
    load('wildfire-ahead', JSON.parse(readFileSync('scripts/fixtures/wildfire_ahead.geojson', 'utf8')).features);
    try {
      for (const [id, whole] of [[WILDFIRE, true], ['wildfire-ahead', true], ['mines', false]] as const) {
        await showTable({ layerId: id });
        expect(q('.td-credit').textContent!.includes('Not an alarm'), id).toBe(whole);
        expect(getComputedStyle(q('.td-credit')).whiteSpace === 'normal', id).toBe(whole);
      }
    } finally { style.remove(); }
    // In both compact layouts too, where it has a row of its own.
    expect(css.match(/\[data-layer\^="wildfire-"\] \{\n\s+grid-template-rows/g)).toHaveLength(2);
    expect(css).toContain('[data-layer^="wildfire-"] .td-credit { display: block; max-width: none; }');
  });

  it('shows the times in Pacific time with their zone', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-14T21:20:00Z') });
    await open(WILDFIRE, 17);
    expect(cells('data_utc')[1].textContent).toBe('today 12:40 PDT');
    expect(cells('earlier_utc')[1].textContent).toBe('Mon 21:15 PDT');
    expect(cells('earlier_utc')[3].textContent).toBe('');
    for (const field of ['data_utc', 'earlier_utc'])
      expect(all('.tabulator-col')[column(field)].style.width).toBe('150px');
  });

  it('draws a quiet fire last, with the dashed ring and its own status words', async () => {
    await open(WILDFIRE, 17);
    const state = cells('status');
    expect(state[16].textContent).toBe('No change');
    // Rows 10 and 8 are a "No newer data" (dashed ring) and a "No change" (thin ring) fire.
    const drawn = (i: number) => state[i].querySelector('svg')!.innerHTML;
    expect(state[7].textContent).toBe('No newer data');
    expect(state[8].textContent).toBe('No change');
    expect(drawn(16)).toBe(drawn(7));
    expect(drawn(16)).not.toBe(drawn(8));
  });

  it('stands the bars in the schema order, each led by a flame', async () => {
    await open(WILDFIRE, 17);
    expect(barNames()).toEqual(STATUS);
    expect(barCounts()).toEqual(['1', '2', '2', '1', '1', '4', '4', '2']);
    expect(all('.td-bar .td-bar-sw--icon svg')).toHaveLength(8);
    expect(all('.td-bar-sw').every(s => !s.style.background)).toBe(true);
  });

  it('adds the bars up to the rows, under an Area too', async () => {
    const sum = () => barCounts().reduce((n, c) => n + Number(c), 0);
    load(WILDFIRE, FIXTURE.map((f, i) => i % 4 ? f : { ...f, properties: { ...f.properties, nerc: '|ERCOT|' } }));
    await open(WILDFIRE, 17);
    expect(sum()).toBe(17);
    state.area = { kind: 'nerc', codes: ['WECC'] } as NonNullable<typeof state.area>;
    try {
      await open(WILDFIRE, 12);
      await vi.waitFor(() => expect(sum()).toBe(12));
    } finally {
      state.area = null;
    }
  });

  it('shows a state the list does not know as its own words beside the bare flame', async () => {
    load(WILDFIRE, [fire('Odd', 0), fire('Cannot compare', 1)]);
    await open(WILDFIRE, 2);
    const [odd, plain] = cells('status');
    expect(odd.textContent).toBe('Odd');
    expect(odd.querySelector('svg')!.innerHTML).toBe(plain.querySelector('svg')!.innerHTML);
  });

  it('puts a state the list does not know last, by count', async () => {
    load(WILDFIRE, [...FIXTURE,
      ...[0, 1, 2, 3, 4].map(i => fire('Odd', i)), ...[0, 1, 2, 3, 4, 5].map(i => fire('Other', i))]);
    await showTable({ layerId: WILDFIRE });
    await vi.waitFor(() => expect(barNames()).toHaveLength(10));
    expect(barNames()).toEqual([...STATUS, 'Other', 'Odd']);
  });

  it('filters the rows to the state of a clicked bar', async () => {
    await open(WILDFIRE, 17);
    all('.td-bar')[1].click();
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    expect(cells('status').map(c => c.textContent)).toEqual(['Nearer', 'Nearer']);
    expect(gone()).toEqual([]);
  });

  it('greys only the fire no longer listed, and drops the class when the row shows another', async () => {
    await open(WILDFIRE, 17);
    expect(gone()).toEqual(['5']);
    const table = Tabulator.findTable('.td-grid')[0];
    const row = table.getRows()[5];
    const el = row.getElement();
    await row.update({ _i: 0 });
    expect(table.getRows()[5].getElement()).toBe(el);
    expect(el.dataset.i).toBe('0');
    expect(el.classList.contains('td-row--gone')).toBe(false);
  });

  it('copies and downloads the raw values', async () => {
    await open(WILDFIRE, 17);
    const mouse = (el: Element, type: string) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
    const drag = (from: HTMLElement, to: HTMLElement) => {
      mouse(from, 'mousedown');
      mouse(to, 'mousemove');
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    };
    let copied = '';
    (document as { execCommand?: unknown }).execCommand = () => {
      const ev = new Event('copy', { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
      ev.clipboardData = { setData: (type: string, v: string) => { if (type === 'text/plain') copied = v; } };
      q('.td-grid').dispatchEvent(ev);
      return true;
    };
    const copy = () => q('.td-grid .tabulator-tableholder')
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true }));
    drag(cells('status')[13], cells('nearest_mi')[14]);
    copy();
    expect(copied).toBe('status\tfire\tnearest_mi\nNo change\tMesa Fire, AZ\t8\nNo newer data\tPinyon Fire, UT\t11');
    drag(cells('data_utc')[13], cells('data_utc')[14]);
    copy();
    expect(copied).toBe('data_utc\n2026-07-14T16:20:00Z\n2026-07-14T07:20:00Z');
    q('.td-csv').click();
    expect(downloads).toHaveLength(1);
    expect(downloads[0]).toContain('No longer listed');
    expect(downloads[0]).toContain('Juniper Flat Fire, OR');
    expect(downloads[0]).toContain('2026-07-14T19:40:00Z');
    expect(downloads[0]).not.toMatch(/PDT|<svg|<span/);
    expect(downloads[0]).toContain('1 contained, nearly contained or not updated in 14 days, listed last.');
    const src = layerSourceId(WILDFIRE), held = state.liveFcMeta[src];
    closeTable();
    state.liveFcMeta[src] = { ...held, sample: true };
    await open(WILDFIRE, 17);
    q('.td-csv').click();
    state.liveFcMeta[src] = held;
    const NOTE = 'Sample: invented fires and figures.';
    expect(downloads.map(csv => csv.includes(NOTE))).toEqual([false, true]);
  });

  it('writes the strip\'s sentences into the CSV of a table that has one, a note row each', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-14T21:20:00Z') });
    const ahead: GeoJSON.Feature[] = JSON.parse(readFileSync('scripts/fixtures/wildfire_ahead.geojson', 'utf8')).features;
    const uncounted = { ...ahead[0], properties: { ...ahead[0].properties, alert_id: 'u', mi_200: null, mi_500: null, ba: null, nerc: null } };
    load('wildfire-ahead', [...ahead, uncounted]);
    state.liveFcMeta[layerSourceId('wildfire-ahead')] = { generated_utc: '2026-07-14T19:20:00Z' };
    state.area = { kind: 'nerc', codes: ['WECC'] } as NonNullable<typeof state.area>;
    try {
      await open('wildfire-ahead', 3);
      q('.td-csv').click();
    } finally {
      state.area = null;
      delete state.liveFcMeta[layerSourceId('wildfire-ahead')];
    }
    const csv = downloads[0].split('\r\n');
    expect(csv).toEqual(expect.arrayContaining([
      'Warnings and watches last updated today 12:20 PDT (2 h 0 min ago). Newer ones may be missing.',
      '"Line miles could not be counted for 1 warning or watch, so an Area can leave it out."',
      '1 more not matched to WECC',
      'US only: Canada is not covered.',
    ]));
    closeTable();
    await open('mines', 6);
    q('.td-csv').click();
    expect(downloads[1]).not.toMatch(/US only|Warnings and watches/);
  });

  // Catches the Near-term map hiding fires with nothing said, a sentence that stays once they are back, and the
  // sentence about the map leaving in a file of warnings.
  it('says on the Near-term table that small fires are off the map, while the board\'s condition hides them', async () => {
    const SENTENCE = 'Some fires under 10 acres are not shown on the map.';
    const strip = () => q('.td-strip-line').textContent!;
    load('wildfire-ahead', JSON.parse(readFileSync('scripts/fixtures/wildfire_ahead.geojson', 'utf8')).features);
    state.where = { [WILDFIRE]: [{ field: 'small', op: '!=', value: true }] } as typeof state.where;
    await showTable({ layerId: 'wildfire-ahead' });
    await vi.waitFor(() => expect(strip()).toContain(SENTENCE));
    q('.td-csv').click();
    expect(downloads[0]).not.toContain(SENTENCE);
    expect(downloads[0]).toContain('US only');
    state.where = {};   // the chip's × on the board's row
    emit('url:write');
    expect(strip()).not.toContain(SENTENCE);
    state.where = { [WILDFIRE]: [{ field: 'small', op: '=', value: false }] } as typeof state.where;
    emit('view:applied');
    expect(strip()).toContain(SENTENCE);
  });

  // Catches the opening filter shown as a sign the reader has to decode.
  it('names the hidden small fires "not small" in the pill', async () => {
    state.where = { [WILDFIRE]: [{ field: 'small', op: '!=', value: true }] } as typeof state.where;
    await open(WILDFIRE, 16);
    expect(all('.td-pill').map(p => p.textContent)).toContain('not small');
  });

  it('keeps markup in a state or a time as text', async () => {
    const bad = '<img src=x onerror=alert(1)>';
    const feature = fire(bad, 0);
    feature.properties!.data_utc = bad;
    load(WILDFIRE, [feature]);
    await open(WILDFIRE, 1);
    expect(cells('status')[0].textContent).toBe(bad);
    expect(cells('data_utc')[0].textContent).toBe(bad);
    expect(q('.table-drawer').querySelector('img')).toBeNull();
    expect(barNames()).toEqual([bad]);
  });

  it('leaves another layer with a status field as it was', async () => {
    await open(WILDFIRE, 17);
    closeTable();
    expect(q('.table-drawer').dataset.layer).toBeUndefined();   // a closed table is nobody's
    await open('mines', 6);
    expect(q('.table-drawer').dataset.layer).toBe('mines');
    const by = q<HTMLSelectElement>('.td-groupby');
    by.value = 'status';
    q<HTMLSelectElement>('.td-sum').value = '';   // count, not mines' summed employees
    by.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect(barNames()).toEqual(['Changed', 'New on the list', 'No longer listed']));
    await vi.waitFor(() => expect(rows()).toHaveLength(6));
    expect(barCounts()).toEqual(['3', '2', '1']);
    expect(cells('status').map(c => c.textContent))
      .toEqual(['No longer listed', 'Changed', 'Changed', 'New on the list', 'Changed', 'New on the list']);
    expect(cells('status').every(c => !c.querySelector('svg') && !c.firstElementChild)).toBe(true);
    expect(all('.td-bar-sw').map(s => s.style.background)).toEqual(Array(3).fill('rgb(148, 163, 184)'));
    expect(all('.td-bar svg')).toHaveLength(0);
    expect(gone()).toEqual([]);
  });

  // Catches a blank cell for a size nobody reported, and words in the file. Last: the columns it restores are kept.
  it('says "size unknown" for a size not reported, and leaves the CSV cell empty', async () => {
    const sized = fire('No change', 1);
    load(WILDFIRE, [fire('No change', 0), { ...sized, properties: { ...sized.properties, acres: 91000 } }]);
    const snapshot = { req: { layerId: WILDFIRE }, sort: null, groupBy: '', sumField: '', barFilter: null,
      shown: ['fire', 'acres'], checked: [], active: null, scrollTop: 0 };
    expect(await prepareRestore(snapshot)).toBe(true);
    await startRestore(snapshot);
    await vi.waitFor(() => expect(cells('acres').map(c => c.textContent)).toEqual(['size unknown', '91,000']));
    q('.td-csv').click();
    expect(downloads[0]).not.toContain('size unknown');
  });
});
