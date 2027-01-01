// @vitest-environment jsdom
// The Select card's result part: the rows state.sel gives, Copy IDs, Show in table, Copy to My Data (done, too big,
// refused, partly in view, unavailable, overtaken), Show only these, Zoom, Clear, repaints and where focus goes.
// Deps: ./select-tool.js, ./panel-mirror.js, ../undo.js, copy-fit.js, all real; query, pickableLayers, area-pick.js,
//       captureMapDrag, table-open.js, copyAvailable / copyRows, downloadFile, basemap.js and terrain.js mocked;
//       test-drawer-env.js.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../basemap.js', () => ({ switchBasemap: vi.fn(), switchProjection: vi.fn(), setBasemapLabels: vi.fn() }));
vi.mock('../terrain.js', () => ({ setTerrain3d: vi.fn(), setBuildings3d: vi.fn(), setHillshade: vi.fn() }));
vi.mock('../query/area-pick.js', () => ({ pickInRings: vi.fn() }));
vi.mock('../map-input.js', async (original) => ({ ...await original<typeof import('../map-input.js')>(), captureMapDrag: vi.fn() }));
vi.mock('../query/dataset-query.js', async (original) => ({
  ...await original<typeof import('../query/dataset-query.js')>(), pickableLayers: vi.fn(), query: vi.fn(),
}));
vi.mock('../user-data/copy-rows.js', async (original) => ({
  ...await original<typeof import('../user-data/copy-rows.js')>(), copyAvailable: vi.fn(), copyRows: vi.fn(),
}));
vi.mock('../user-data/user-data-export.js', async (original) => ({
  ...await original<typeof import('../user-data/user-data-export.js')>(), downloadFile: vi.fn(),
}));
vi.mock('./table-open.js', () => ({ openTable: vi.fn(async () => {}), zoomToSelection: vi.fn(async () => {}) }));

import { toggleSelectTool } from './select-tool.js';
import { commitSelection } from './panel-mirror.js';
import { openTable, zoomToSelection } from './table-open.js';
import { installDrawerEnv, resetDrawerEnv } from './test-drawer-env.js';
import { captureMapDrag, type MapDragHandlers } from '../map-input.js';
import { pickInRings } from '../query/area-pick.js';
import { pickableLayers, query, type QueryRow } from '../query/dataset-query.js';
import { copyAvailable, copyRows } from '../user-data/copy-rows.js';
import { downloadFile } from '../user-data/user-data-export.js';
import type { CopyResult } from '../user-data/copy-fit.js';
import { undo, resetHistory } from '../undo.js';
import { state } from '../state.js';
import { emit } from '../state-bus.js';
import { layerById } from '../../src/registry/index.js';
import { t } from '../../src/i18n/index.js';

const OSM = 'osm-substations-points';   // tiled
const EIA = 'eia-generators';           // GeoJSON
const OSM_IDS = [451, 1232], EIA_IDS = ['1232', '7:1', '8:1'];   // in the order a commit stores them
const title = (id: string) => t(layerById(id)!.titleKey);
const rowsOf = (ids: readonly unknown[]) => ids.map(id => ({ id }) as QueryRow);
const answer = (rows: QueryRow[]) => ({ ok: true as const, result: { rows } as never });
const COPIED: CopyResult = { kind: 'copied', n: 2, simplified: 0 };
const DOWNLOAD: CopyResult = { kind: 'download', n: 2, chars: 2e6, filename: 'x.geojson', fc: { type: 'FeatureCollection', features: [] } };

let drag: MapDragHandlers;
const writeText = vi.fn<(text: string) => Promise<void>>();
const clipboard = (value: unknown) => Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
const settle = () => new Promise(resolve => setTimeout(resolve));

const card = () => document.querySelector<HTMLElement>('.select-tool')!;
const part = () => card().querySelector<HTMLElement>('.stl-results')!;
const count = () => part().querySelector('.stl-count')!;
const rows = () => [...part().querySelectorAll<HTMLElement>('.stl-row')];
const rowOf = (id: string) => rows().find(r => r.querySelector('.stl-row-title')!.textContent === title(id))!;
const buttonIn = (el: Element, key: string) => [...el.querySelectorAll('button')].find(b => b.textContent === t(key))!;
const note = (id: string) => rowOf(id).querySelector('.stl-note')!.textContent;
const shape = () => card().querySelector<HTMLElement>('.stl-shape')!;

/** The row's Copy to My Data button, once copyAvailable has answered. */
const copyButton = (id: string) => vi.waitFor(() => {
  const b = buttonIn(rowOf(id), 'popup.copyToMyData');
  expect(b).toBeDefined();
  return b;
});

function select(mode: 'keep' | 'isolate' = 'keep') {
  expect(commitSelection({ mode, ids: { [OSM]: OSM_IDS, [EIA]: EIA_IDS } })).toBeNull();
}

beforeAll(() => {
  const env = installDrawerEnv();
  const map: Record<string | symbol, unknown> = {
    ...env.map,
    getCenter: () => ({ lng: -98, lat: 39 }), getBearing: () => 0, getPitch: () => 0, getZoom: () => 6,
    unproject: ([x, y]: [number, number]) => ({ lng: x / 10, lat: y / 10 }),
    areTilesLoaded: () => true,
    loaded: () => true,
  };
  state.map = new Proxy(map, { get: (m, k) => m[k] ?? (() => undefined) }) as unknown as typeof state.map;
  state.mapReady = true;
});
afterAll(() => { state.mapReady = false; resetDrawerEnv(); });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(captureMapDrag).mockImplementation((h) => {
    drag = h;
    return { overlay: document.createElement('div'), release() {} };
  });
  vi.mocked(pickableLayers).mockReturnValue([OSM, EIA]);
  vi.mocked(copyAvailable).mockReset().mockResolvedValue(true);
  vi.mocked(copyRows).mockReset().mockResolvedValue(COPIED);
  vi.mocked(query).mockReset().mockImplementation(async (_, opts) => answer(rowsOf(opts!.ids!)));
  writeText.mockReset().mockResolvedValue();
  clipboard({ writeText });
  state.sel = null;
  resetHistory();
  toggleSelectTool();
});
afterEach(() => { if (card()) toggleSelectTool(); });

describe('what the part shows', () => {
  it('a live region that is there, and empty, without a selection', () => {
    expect(count().getAttribute('role')).toBe('status');
    expect(part().textContent).toBe('');
    expect(part().querySelector('button')).toBeNull();
  });

  it('the total and a row per layer, in the selection\'s order', () => {
    const region = count();
    select();
    expect(count()).toBe(region);
    expect(region.textContent).toBe(t('sel.count', { n: 5 }));
    expect(rows().map(r => r.querySelector('.stl-row-head')!.textContent)).toEqual(
      Object.keys(state.sel!.ids).map(id => `${title(id)}${id === OSM ? 2 : 3}`));
  });

  it('no row for a layer without ids', () => {
    state.sel = { mode: 'keep', ids: { [OSM]: [], [EIA]: ['7:1'] } };
    emit('view:applied');
    expect(rows()).toHaveLength(1);
    expect(rowOf(EIA)).toBeDefined();
  });

  it('a selection that was there when the card opened', async () => {
    toggleSelectTool();
    select();
    toggleSelectTool();
    expect(rows()).toHaveLength(2);
    await copyButton(EIA);
    expect(rowOf(EIA).querySelectorAll('button')).toHaveLength(3);
  });

  it('after a drag: the count once, the unread layers in the status line, scrolled into view', async () => {
    vi.mocked(pickInRings).mockResolvedValue({ ids: { [EIA]: ['7:1'] }, total: 1, failed: [OSM] });
    Object.defineProperty(card(), 'scrollTop', { value: 0, writable: true });
    Object.defineProperty(part(), 'offsetTop', { value: 77 });
    drag.start([100, 100]);
    drag.end([200, 200]);
    await settle();
    expect(card().querySelector('.stl-status')!.textContent).toBe(t('sel.notRead', { layers: title(OSM) }));
    expect(count().textContent).toBe(t('sel.count', { n: 1 }));
    expect(card().scrollTop).toBe(77);
  });

  it('an applied view\'s selection', () => {
    state.sel = { mode: 'keep', ids: { [EIA]: ['7:1'] } };
    emit('view:applied');
    expect(rows()).toHaveLength(1);
  });

  it('nothing after Undo', () => {
    select();
    undo();
    expect(part().textContent).toBe('');
  });
});

describe('the buttons below the rows', () => {
  it('Show only these switches the mode and back, keeping the ids, the rows and focus', async () => {
    select();
    const copy = await copyButton(OSM);
    copy.click();
    await vi.waitFor(() => expect(copy.textContent).toBe(t('line.copied', { n: 2 })));
    const only = buttonIn(part(), 'sel.showOnly');
    only.focus();
    expect(only.getAttribute('aria-pressed')).toBe('false');
    only.click();
    expect(state.sel).toEqual({ mode: 'isolate', ids: { [OSM]: OSM_IDS, [EIA]: EIA_IDS } });
    expect(only.getAttribute('aria-pressed')).toBe('true');
    only.click();
    expect(state.sel).toEqual({ mode: 'keep', ids: { [OSM]: OSM_IDS, [EIA]: EIA_IDS } });
    expect(only.getAttribute('aria-pressed')).toBe('false');
    expect(document.activeElement).toBe(only);
    expect(copy.isConnected).toBe(true);
    expect(copy.textContent).toBe(t('line.copied', { n: 2 }));
  });

  it('Zoom to selection zooms', () => {
    select();
    buttonIn(part(), 'sel.zoom').click();
    expect(zoomToSelection).toHaveBeenCalled();
  });

  it('Clear selection empties the part and keeps focus in the card', () => {
    select();
    const clear = buttonIn(part(), 'sel.clearSelection');
    clear.focus();
    clear.click();
    expect(state.sel).toBeNull();
    expect(part().textContent).toBe('');
    expect(document.activeElement).toBe(shape());
  });

  it('a rebuild that drops the focused button keeps focus in the card', () => {
    select();
    buttonIn(rowOf(EIA), 'sel.copyIds').focus();
    emit('lang:changed', { locale: 'en' });
    expect(document.activeElement).toBe(shape());
  });

  it('a clear from elsewhere leaves focus where it is', () => {
    select();
    const other = document.createElement('input');
    document.body.append(other);
    other.focus();
    commitSelection(null);
    expect(document.activeElement).toBe(other);
    other.remove();
  });
});

describe('a row', () => {
  it('opens the table and copies with its own layer and ids', async () => {
    select();
    buttonIn(rowOf(EIA), 'sel.showInTable').click();
    expect(openTable).toHaveBeenLastCalledWith({ layerId: EIA, ids: EIA_IDS });
    (await copyButton(EIA)).click();
    await vi.waitFor(() => expect(copyRows).toHaveBeenCalled());
    expect(vi.mocked(query).mock.calls[0]).toEqual([EIA, expect.objectContaining({ ids: EIA_IDS, scope: 'view' })]);
    expect(vi.mocked(copyRows).mock.calls[0].slice(0, 4)).toEqual(
      [EIA, rowsOf(EIA_IDS), t('table.copyLayer', { layer: title(EIA), n: '3' }), 6]);
  });

  it('copies OSM ids as type/id, one a line, and other ids as stored', async () => {
    select();
    const osm = buttonIn(rowOf(OSM), 'sel.copyIds');
    osm.click();
    await settle();
    expect(writeText).toHaveBeenLastCalledWith('node/45\nway/123');
    expect(osm.textContent).toBe(t('line.copiedCoords'));
    buttonIn(rowOf(EIA), 'sel.copyIds').click();
    expect(writeText).toHaveBeenLastCalledWith('1232\n7:1\n8:1');
  });

  it.each<[string, () => void]>([
    ['is missing', () => clipboard(undefined)],
    ['refuses', () => writeText.mockRejectedValueOnce(new Error('denied'))],
  ])('says so when the clipboard %s, and can be pressed again', async (_, broken) => {
    broken();
    select();
    const b = buttonIn(rowOf(OSM), 'sel.copyIds');
    b.click();
    await settle();
    expect(b.textContent).toBe(t('sel.copyIdsFailed'));
    clipboard({ writeText });
    b.click();
    await settle();
    expect(b.textContent).toBe(t('line.copiedCoords'));
  });
});

describe('Copy to My Data', () => {
  it('is disabled while copying and after a complete copy', async () => {
    let done!: (r: CopyResult) => void;
    vi.mocked(copyRows).mockReturnValueOnce(new Promise(resolve => { done = resolve; }));
    select();
    const b = await copyButton(OSM);
    b.click();
    expect(b.disabled).toBe(true);
    await vi.waitFor(() => expect(copyRows).toHaveBeenCalled());
    done(COPIED);
    await settle();
    expect(b.textContent).toBe(t('line.copied', { n: 2 }));
    expect(b.disabled).toBe(true);
    expect(note(OSM)).toBe('');
  });

  it('too big: the next click downloads and copies nothing, then the button is as before', async () => {
    vi.mocked(copyRows).mockResolvedValue(DOWNLOAD);
    select();
    const b = await copyButton(OSM);
    b.click();
    await vi.waitFor(() => expect(b.textContent).toContain('2.0'));
    expect(b.disabled).toBe(false);
    expect(downloadFile).not.toHaveBeenCalled();
    b.click();
    await settle();
    expect(downloadFile).toHaveBeenCalledTimes(1);
    expect(copyRows).toHaveBeenCalledTimes(1);
    expect(b.textContent).toBe(t('popup.copyToMyData'));
    expect(b.title).toBe('');
  });

  it.each<[string, () => void]>([
    ['a refused copy', () => vi.mocked(copyRows).mockResolvedValueOnce({ kind: 'refused', reason: 'empty' })],
    ['a failed copy', () => vi.mocked(copyRows).mockRejectedValueOnce(new Error('offline'))],
  ])('after %s the next click tries again', async (_, fail) => {
    fail();
    select();
    const b = await copyButton(OSM);
    b.click();
    await vi.waitFor(() => expect(b.disabled).toBe(false));
    expect(b.textContent).toContain(t('line.copyFailed', { reason: '' }));
    b.click();
    await vi.waitFor(() => expect(b.textContent).toBe(t('line.copied', { n: 2 })));
  });

  it('a tiled layer partly in view: copies what is there, says how much, and can try again', async () => {
    vi.mocked(query).mockResolvedValueOnce(answer(rowsOf([451])));
    vi.mocked(copyRows).mockResolvedValueOnce({ kind: 'copied', n: 1, simplified: 0 });
    select();
    const b = await copyButton(OSM);
    b.click();
    await vi.waitFor(() => expect(b.textContent).toBe(t('line.copied', { n: 1 })));
    expect(note(OSM)).toBe(t('sel.partInView', { n: 1, total: 2 }));
    expect(b.disabled).toBe(false);
    b.click();
    expect(note(OSM)).toBe('');
  });

  it.each<[string, () => ReturnType<typeof query>]>([
    ['no row', async () => answer([])],
    ['a refusal', async () => ({ ok: false as const, reason: 'off' })],
  ])('a tiled layer with %s: copies nothing and says none is in view', async (_, result) => {
    vi.mocked(query).mockImplementationOnce(result);
    select();
    const b = await copyButton(OSM);
    b.click();
    await vi.waitFor(() => expect(note(OSM)).toBe(t('sel.partInView', { n: 0, total: 2 })));
    expect(b.textContent).toBe(t('popup.copyToMyData'));
    expect(b.disabled).toBe(false);
    expect(copyRows).not.toHaveBeenCalled();
  });

  it('a GeoJSON layer with fewer rows: no word about the view', async () => {
    vi.mocked(query).mockResolvedValueOnce(answer(rowsOf(['7:1'])));
    vi.mocked(copyRows).mockResolvedValueOnce({ kind: 'copied', n: 1, simplified: 0 });
    select();
    const b = await copyButton(EIA);
    b.click();
    await vi.waitFor(() => expect(b.textContent).toBe(t('line.copied', { n: 1 })));
    expect(note(EIA)).toBe('');
    expect(b.disabled).toBe(false);
  });

  it('a GeoJSON layer refused: says the copy failed, not that it is out of view', async () => {
    vi.mocked(query).mockResolvedValueOnce({ ok: false, reason: 'no' });
    select();
    const b = await copyButton(EIA);
    b.click();
    await vi.waitFor(() => expect(b.textContent).toBe(t('line.copyFailed', { reason: t('copy.reason.failed') })));
    expect(note(EIA)).toBe('');
    expect(b.disabled).toBe(false);
  });

  it.each([false, null])('is not offered when copyAvailable answers %s', async (ok) => {
    vi.mocked(copyAvailable).mockResolvedValue(ok);
    select();
    await vi.waitFor(() => expect(copyAvailable).toHaveBeenCalledTimes(2));
    await settle();
    expect(buttonIn(part(), 'popup.copyToMyData')).toBeUndefined();
  });

  // Catches a short network failure that takes the button away for as long as the selection stands.
  it('is offered once a check without an answer gets one, in the same row and once', async () => {
    vi.mocked(copyAvailable).mockResolvedValue(null);
    select();
    await vi.waitFor(() => expect(copyAvailable).toHaveBeenCalledTimes(2));
    await settle();
    const row = rowOf(OSM);
    vi.mocked(copyAvailable).mockResolvedValue(true);
    emit('url:write');
    await copyButton(OSM);
    emit('url:write');
    await settle();
    expect(copyAvailable).toHaveBeenCalledTimes(4);
    expect(rowOf(OSM)).toBe(row);
    expect(row.querySelectorAll('button')).toHaveLength(3);
  });

  it('that ends after its row was replaced changes nothing on screen', async () => {
    let done!: (r: CopyResult) => void;
    vi.mocked(copyRows).mockReturnValueOnce(new Promise(resolve => { done = resolve; }));
    select();
    (await copyButton(OSM)).click();
    await vi.waitFor(() => expect(copyRows).toHaveBeenCalled());
    commitSelection({ mode: 'keep', ids: { [OSM]: [1232] } });
    const b = await copyButton(OSM);
    const before = part().innerHTML;
    done(DOWNLOAD);
    await settle();
    expect(part().innerHTML).toBe(before);
    expect(b.disabled).toBe(false);
  });
});
