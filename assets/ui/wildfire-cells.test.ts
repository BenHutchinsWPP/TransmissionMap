// @vitest-environment jsdom
// The Wildfire table's look: its status icons equal the map layer's, its state
// cell holds one flame and the words as text, its time cells read in Pacific
// time, and its row class marks only a fire no longer listed.
// Deps: ./wildfire-cells.js, assets/layers/map-layers-conditions.ts, assets/icons.ts.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createExpression } from '@maplibre/maplibre-gl-style-spec';
import { TABLE_LOOKS, statusIcon } from './wildfire-cells.js';
import { planWildfireBoard } from '../layers/map-layers-conditions.js';
import { ICON_SVG } from '../icons.js';

// In the order of the status list, each with its flame.
const ICONS: [status: string, icon: string][] = [
  ['Line now inside', 'wildfire-changed'],
  ['Nearer', 'wildfire-changed'],
  ['New on the list', 'wildfire-changed'],
  ['No longer listed', 'wildfire-gone'],
  ['Farther', 'wildfire-changed'],
  ['No change', 'wildfire-same'],
  ['No newer data', 'wildfire-nodata'],
  ['Cannot compare', 'wildfire-plain'],
];
const STATUS = ICONS.map(([status]) => status);
const look = TABLE_LOOKS['wildfire-board'];
const render = (v: unknown, props: Record<string, unknown> = {}) => look.cells!.status.render(v, props)!;

afterEach(() => { vi.useRealTimers(); });

describe('wildfire table look', () => {
  it('gives each state the icon the map draws', () => {
    const step = planWildfireBoard()[1];
    if (!step || !('layer' in step)) throw new Error('no style layer');
    const made = createExpression((step.layer as { layout: Record<string, unknown> }).layout['icon-image'], 'layers[0].layout.icon-image');
    if (made.result !== 'success') throw new Error('icon-image does not parse');
    expect(Object.entries(statusIcon)).toEqual(ICONS);
    for (const [status, icon] of ICONS) {
      expect(String(made.value.evaluate({ zoom: 5 }, { type: 'Point', properties: { status } } as never))).toBe(icon);
    }
  });

  it('draws a state as one decorative flame and the exact words', () => {
    for (const status of STATUS) {
      const cell = render(status);
      expect(cell.querySelectorAll('svg')).toHaveLength(1);
      expect(cell.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
      expect(cell.textContent).toBe(status);
    }
  });

  it('gives the cell and the bar of a state its own flame', () => {
    for (const [status, icon] of ICONS) {
      const drawn = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      drawn.innerHTML = ICON_SVG[icon];
      expect(render(status).querySelector('svg')!.innerHTML).toBe(drawn.innerHTML);
      expect(look.bars!.icon!(status)).toBe(ICON_SVG[icon]);
    }
  });

  it('keeps an unknown state as text, with the plain flame', () => {
    const cell = render('<img src=x onerror=alert(1)>');
    expect(cell.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(cell.querySelector('img')).toBeNull();
    const plain = render('Cannot compare').querySelector('svg')!.innerHTML;
    expect(cell.querySelector('svg')!.innerHTML).toBe(plain);
    expect(look.bars!.icon!('<img src=x onerror=alert(1)>')).toBeUndefined();
    expect(look.bars!.icon!('constructor')).toBeUndefined();
  });

  it('leaves a missing state empty', () => {
    for (const v of [null, undefined, '']) {
      const cell = render(v);
      expect(cell.childNodes).toHaveLength(0);
    }
  });

  it('shows both times in Pacific time with the zone, and leaves a missing one empty', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-14T21:20:00Z') });
    for (const field of ['data_utc', 'earlier_utc']) {
      const cell = (v: unknown) => look.cells![field].render(v, {})!;
      expect(cell('2026-07-14T19:40:00Z').textContent).toBe('today 12:40 PDT');
      expect(cell('2026-07-14T04:15:00Z').textContent).toBe('Mon 21:15 PDT');
      expect(cell('2026-07-07T04:15:00Z').textContent).toBe('Mon 6 Jul 21:15 PDT');
      for (const v of [null, undefined, '']) expect(cell(v).childNodes).toHaveLength(0);
      const odd = cell('<img src=x onerror=alert(1)>');
      expect(odd.textContent).toBe('<img src=x onerror=alert(1)>');
      expect(odd.children).toHaveLength(0);
    }
  });

  it('draws the dashed ring for a quiet row and keeps its status words', () => {
    const dashed = render('No newer data').querySelector('svg')!.innerHTML;
    const cell = render('No change', { quiet: true });
    expect(cell.querySelector('svg')!.innerHTML).toBe(dashed);
    expect(cell.textContent).toBe('No change');
    expect(render('No change', { quiet: false }).querySelector('svg')!.innerHTML).not.toBe(dashed);
  });

  // Catches a blank size read as a small one, and a given size drawn another way.
  it('says a size not reported is unknown, and leaves a given size to the table', () => {
    const size = (v: unknown) => look.cells!.acres.render(v, {});
    for (const v of [null, undefined, '']) expect(size(v)!.textContent).toBe('size unknown');
    for (const v of [0, 3.2, 91000]) expect(size(v)).toBeNull();
  });

  it('marks only the row of a fire no longer listed', () => {
    expect(STATUS.map(status => look.rowClass!({ status })))
      .toEqual(STATUS.map(status => status === 'No longer listed' ? 'td-row--gone' : ''));
    expect(look.rowClass!({})).toBe('');
  });

  it('names only icons that exist', () => {
    for (const name of Object.values(statusIcon)) expect(Object.keys(ICON_SVG)).toContain(name);
  });
});
