// @vitest-environment jsdom
// The label a field is shown under: the Wildfire table's readable headers, selects, Columns panel, fold line,
// sort text and filter title, in the language of the page, while the CSV, a sort, a filter and the snapshot keep
// the field names; every other layer (mines) shows the field names.
// Deps: drawer-test-names.js over ui-table.js, over the real dataset-query.js and state.sourcesData,
//       scripts/fixtures/wildfire_board.geojson, test-drawer-env.js, layers/layer-source.js,
//       user-data-export.js (downloadFile mocked), map-api.js (setWhere mocked), i18n/locales/fr.js (one label changed).
import { describe, it, expect, vi, beforeAll, afterAll, afterEach, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

const downloads: string[] = [];
vi.mock('../user-data/user-data-export.js', async (orig) => ({
  ...(await orig<typeof import('../user-data/user-data-export.js')>()),
  downloadFile: (text: string) => { downloads.push(text); },
}));

vi.mock('../map-api.js', () => ({ setWhere: vi.fn(() => ({ ok: true, result: {} })) }));

// jsdom has no CSS.escape.
(globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s.replace(/["\\]/g, '\\$&') };

import { showTable, closeTable, prepareRestore, startRestore } from './ui-table.js';
import { TABLE_LOOKS, labelOf } from './wildfire-cells.js';
import { installDrawerEnv, resetDrawerEnv } from './test-drawer-env.js';
import { layerSourceId } from '../layers/layer-source.js';
import { setWhere } from '../map-api.js';
import { state } from '../state.js';
import { emit } from '../state-bus.js';
import { loadDictionary, setLocale, t } from '../../src/i18n/index.js';
import fr from '../../src/i18n/locales/fr.js';

const WILDFIRE = 'wildfire-board';
const FIXTURE: GeoJSON.Feature[] = JSON.parse(readFileSync('scripts/fixtures/wildfire_board.geojson', 'utf8')).features;
const MINES: GeoJSON.Feature[] = [1, 2, 3].map(i => ({
  type: 'Feature', id: i, geometry: { type: 'Point', coordinates: [-100, 40] },
  properties: { id: i, fid: i, name: `Mine ${i}`, status: i > 1 ? 'Active' : 'Closed', state: 'NV' },
}));
const LABELS: Record<string, string> = {
  status: 'Status', quiet: 'Contained or not updated', small: 'Small fire', fire: 'Fire', nearest_mi: 'Distance (mi)', earlier_mi: 'Earlier (mi)',
  earlier_utc: 'Earlier data date', nearest_kv: 'Nearest line (kV)', owner: 'Line owner / balancing area',
  measured_from: 'Measured from', data_utc: 'Fire data date', band: 'Distance band', acres: 'Size (acres)',
  contained_pct: 'Contained (%)', state: 'US state', order: 'List order', fire_id: 'Fire id', near_key: 'Line link',
};

const q = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const all = <T extends HTMLElement = HTMLElement>(sel: string) => [...document.querySelectorAll<T>(sel)];
const heads = () => all('.td-sort').map(b => [b.dataset.sort, b.textContent]);
const options = (sel: string) => all<HTMLOptionElement>(`${sel} option`).map(o => [o.value, o.text]);
const columns = () => all('.td-colpanel .td-col').map(l => [l.querySelector('input')!.dataset.col, l.textContent]);
const head = (field: string) => q(`.td-sort[data-sort="${field}"]`);
const named = (field: string) => [field, LABELS[field] ?? field];
const first = () => all('.td-row').find(r => r.dataset.i === '0')!.textContent;

function load(layerId: string, features: GeoJSON.Feature[]) {
  const src = layerSourceId(layerId);
  state.sourcesData[src] = features;
  state.sourcesLoaded[src] = true;
}
async function open(layerId: string, n: number) {
  await showTable({ layerId });
  await vi.waitFor(() => expect(all('.td-row')).toHaveLength(n));
}
function openColumns() {
  q('.td-cols').click();
  expect(q('.td-colpanel').hidden).toBe(false);
}

describe('table labels', () => {
  beforeAll(async () => {
    const env = installDrawerEnv();
    Object.defineProperty(env.container, 'clientHeight', { value: 800, configurable: true });
    await loadDictionary('fr');
  });
  afterAll(resetDrawerEnv);
  beforeEach(() => { state.where = {}; load(WILDFIRE, FIXTURE); load('mines', MINES); downloads.length = 0; });
  afterEach(() => { setLocale('en'); closeTable(); });

  it('has one label per field, none used twice', () => {
    const labels = TABLE_LOOKS[WILDFIRE].labels!;
    expect(Object.fromEntries(Object.keys(labels).map(f => [f, labelOf(WILDFIRE, f)]))).toEqual(LABELS);
    expect(new Set(Object.values(LABELS)).size).toBe(Object.keys(LABELS).length);
    expect(labelOf(WILDFIRE, 'nerc')).toBe('nerc');
    expect(labelOf('mines', 'status')).toBe('status');
  });

  it('shows the labels in the headers, both selects and the Columns panel', async () => {
    await open(WILDFIRE, 17);
    expect(heads()).toEqual(['status', 'fire', 'nearest_mi', 'earlier_mi', 'earlier_utc', 'nearest_kv', 'owner', 'measured_from', 'data_utc'].map(named));
    const by = options('.td-groupby');
    expect(by.map(([field]) => field)).toEqual(expect.arrayContaining(['status', 'measured_from', 'band']));
    expect(by).toEqual(by.map(([field]) => named(field)));
    expect(options('.td-sum')[0]).toEqual(['', t('table.count')]);
    openColumns();
    expect(columns().length).toBeGreaterThan(16);
    expect(columns()).toEqual(columns().map(([field]) => named(field!)));
    expect(q('.td-filter-btn[data-filter="nearest_mi"]').getAttribute('aria-label')).toBe('Filter Distance (mi)');
  });

  it('gives a long label room, and keeps the width of a column without one', async () => {
    await open(WILDFIRE, 17);
    const width = (field: string) => parseInt(head(field).closest<HTMLElement>('.tabulator-col')!.style.width, 10);
    expect(width('owner')).toBeGreaterThan(200);
    expect(width('nearest_kv')).toBeGreaterThan(140);
    closeTable();
    await open('mines', 3);
    expect(width('status')).toBe(130);
  });

  it('sorts and filters by the field behind a label', async () => {
    await open(WILDFIRE, 17);
    head('nearest_mi').click();
    await vi.waitFor(() => expect(q('.td-fold-sort').textContent).toBe('▼ Distance (mi)'));
    await vi.waitFor(() => expect(first()).toContain('Willow Spring Fire, CA'));   // 22 mi, the farthest
    await vi.waitFor(() => expect(q('.td-range').textContent).toContain('sorted by Distance (mi)'));
    expect(q('.td-fold-by').textContent).toContain('by Status');
    all('.td-bar')[0].click();
    await vi.waitFor(() => expect(q('.td-fold-filter').textContent).toBe('Status: Line now inside'));

    q('.td-filter-btn[data-filter="nearest_mi"]').click();
    expect(q('.td-fp-title').textContent).toBe('Distance (mi)');
    const [low] = all<HTMLInputElement>('.td-filterpop .td-fp-num');
    low.value = '5';
    q('.td-fp-apply').click();
    expect(setWhere).toHaveBeenLastCalledWith(WILDFIRE, [{ field: 'nearest_mi', op: '>=', value: 5 }]);
  });

  it('groups by the field behind a label', async () => {
    await open(WILDFIRE, 17);
    const by = q<HTMLSelectElement>('.td-groupby');
    by.selectedIndex = [...by.options].findIndex(o => o.text === 'Measured from');
    by.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect(all('.td-bar-name').map(b => b.textContent)).toContain('Reported point'));
    expect(q('.td-fold-by').textContent).toContain('by Measured from');
  });

  it('follows the language', async () => {
    (fr as Record<string, string>)['wf.col.status'] = 'État';
    await open(WILDFIRE, 17);
    openColumns();
    setLocale('fr');
    emit('lang:changed', { locale: 'fr' });
    expect(head('status').textContent).toBe('État');
    expect(options('.td-groupby')).toContainEqual(['status', 'État']);
    expect(options('.td-sum')[0]).toEqual(['', t('table.count')]);
    expect(columns()).toContainEqual(['status', 'État']);
    expect(q('.td-fold-by').textContent).toContain('État');
  });

  it('names the fields in the CSV', async () => {
    await open(WILDFIRE, 17);
    q('.td-csv').click();
    expect(downloads[0]).toMatch(/status,fire,nearest_mi,earlier_mi,earlier_utc,nearest_kv,owner,measured_from,data_utc/);
    expect(downloads[0]).not.toContain('Distance (mi)');
  });

  it('restores a snapshot by field name', async () => {
    const snapshot = {
      req: { layerId: WILDFIRE }, sort: { field: 'acres', desc: false }, groupBy: 'measured_from', sumField: '',
      barFilter: null, shown: ['fire', 'acres'], checked: [], active: null, scrollTop: 0,
    };
    expect(await prepareRestore(snapshot)).toBe(true);
    await startRestore(snapshot);
    await vi.waitFor(() => expect(heads()).toEqual([['fire', 'Fire'], ['acres', 'Size (acres)']]));
    expect(q<HTMLSelectElement>('.td-groupby').value).toBe('measured_from');
    expect(q('.td-fold-sort').textContent).toBe('▲ Size (acres)');
  });

  it('shows another layer by its field names', async () => {
    await open(WILDFIRE, 17);
    closeTable();
    await open('mines', 3);
    openColumns();
    for (const shown of [heads(), options('.td-groupby'), options('.td-sum').slice(1), columns()]) {
      expect(shown.length).toBeGreaterThan(0);
      expect(shown.every(([field, text]) => field === text)).toBe(true);
    }
    q('.td-filter-btn[data-filter="status"]').click();
    expect(q('.td-fp-title').textContent).toBe('status');
  });
});
