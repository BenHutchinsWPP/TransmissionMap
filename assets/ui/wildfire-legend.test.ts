// @vitest-environment jsdom
// The wildfire views' legend cards: the board's card shows and goes with its
// layer and names every state once beside its flame, its texts follow the
// language, its chip gives the file's age and the sources that are down, and a
// production build has no card. The card of a line's recorded fires, with and without outlines.
// Deps: ./ui-legends.js (updateLegends), ./ui.js (wireLangChanged), assets/icons.ts,
// src/registry/field-schema.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { updateLegends } from './ui-legends.js';
import { wireLangChanged } from './ui.js';
import { ICON_SVG } from '../icons.js';
import { state } from '../state.js';
import { emit } from '../state-bus.js';
import { followLine } from '../layers/fire-history-outlines.js';
import { FIELD_SCHEMA } from '../../src/registry/field-schema.js';
import { DICTIONARIES, loadDictionary, setLocale } from '../../src/i18n/index.js';

const BOARD = 'wildfire-board';
const card = () => document.getElementById(`${BOARD}-legend`);
const container = () => document.getElementById('legendContainer')!;
const rows = () => [...card()!.querySelectorAll('.legend-item')];
const turn = (visible: boolean) => {
  state.layerVisibility[BOARD] = visible;
  emit('layer:visibility', { id: BOARD, visible });
};

wireLangChanged();
beforeEach(() => {
  setLocale('en');
  state.layerVisibility = {};
  document.body.innerHTML = '<div id="legendContainer" hidden></div>';
});
afterEach(() => { state.layerVisibility = {}; });

describe('wildfire legend card', () => {
  it('shows and goes with its layer, one card, folded as the reader left it', () => {
    updateLegends();
    expect(card()).toBeNull();
    expect(container().hidden).toBe(true);

    turn(true);
    expect(card()!.hidden).toBe(false);
    expect(container().hidden).toBe(false);
    expect(card()!.matches('[data-collapsible].collapsed')).toBe(true);
    card()!.classList.remove('collapsed');

    turn(false);
    expect(card()!.hidden).toBe(true);
    expect(container().hidden).toBe(true);

    turn(true);
    expect(container().querySelectorAll('.legend')).toHaveLength(1);
    expect(card()!.hidden).toBe(false);
    expect(card()!.classList.contains('collapsed')).toBe(false);
  });

  it('names the states beside their flames, those with the heavy ring together', () => {
    turn(true);
    expect(card()!.querySelector('.legend-title-label')!.textContent).toBe('Wildfire');
    expect(rows().map(r => r.textContent)).toEqual([
      'Line now inside, Nearer, New on the list, Farther',
      'No longer listed', 'No change', 'No newer data', 'Cannot compare',
      'Contained, nearly contained, or not updated in 14 days', 'Line named in the table',
    ]);
    const icons = ['wildfire-changed', 'wildfire-gone', 'wildfire-same', 'wildfire-nodata', 'wildfire-plain', 'wildfire-nodata'];
    icons.forEach((icon, i) => {
      const drawn = document.createElement('div');
      drawn.innerHTML = `<svg>${ICON_SVG[icon]}</svg>`;
      expect(rows()[i].querySelector('svg')!.innerHTML).toBe(drawn.querySelector('svg')!.innerHTML);
    });
    expect(rows()[6].querySelector('.legend-swatch')).not.toBeNull();
  });

  it('names every state of the schema once', () => {
    turn(true);
    const named = rows().slice(0, -2).flatMap(r => r.textContent!.split(', '));
    expect(named.sort()).toEqual([...FIELD_SCHEMA.wildfire_board.status.values!].sort());
  });

  it('follows a language change', async () => {
    turn(true);
    await loadDictionary('de');
    setLocale('de');
    emit('lang:changed', { locale: 'de' });
    const { default: de } = await import('../../src/i18n/locales/de.js');
    expect(card()!.querySelector('.legend-title-label')!.textContent).toBe(de['layer.wildfireBoard']);
    expect(card()!.querySelector('.collapse-btn')!.getAttribute('aria-label')).toBe(de['legend.toggle']);
  });

  it('keeps the years of the Past row after a language change', async () => {
    const past = 'fire-history-lines';
    state.layerVisibility[past] = true;
    updateLegends();
    const row = () => document.querySelector(`#${past}-legend .legend-item`)!.textContent;
    expect(row()).toBe('Inside a recorded fire perimeter, 1984–2026');
    await loadDictionary('de');
    const dict = DICTIONARIES.de!;
    const english = dict['wf.legend.history'];
    dict['wf.legend.history'] = 'Im Brandumriss';
    try {
      setLocale('de');
      emit('lang:changed', { locale: 'de' });
      expect(row()).toBe('Im Brandumriss, 1984–2026');
    } finally {
      dict['wf.legend.history'] = english;
    }
  });
});

describe('the age chip of the wildfire legend card', () => {
  const chip = () => card()!.querySelector<HTMLElement>('.legend-age')!;
  const land = (minutes: number, down: Record<string, string> = {}, over: object = {}) => {
    const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    state.liveFcMeta[BOARD] = {
      generated_utc: at(minutes),
      feed_status: { perimeters_us: 'ok', perimeters_ca: 'ok', incidents: 'ok', smoke: 'failed', lines: 'ok', ...down },
      feed_last_ok: Object.fromEntries(Object.keys(down).map(k => [k, at(300)])),
      board: { not_worked_out: 0 },
      ...over,
    };
    emit('layer:data', { id: BOARD });
  };
  afterEach(() => { delete state.liveFcMeta[BOARD]; });

  it('is empty before the file lands, and turns with its age at the strip\'s 3 h and the kill switch\'s 6 h', () => {
    turn(true);
    expect(chip().textContent).toBe('');
    const seen = [12, 178, 182, 358, 362].map(min => { land(min); return [chip().textContent, chip().className.split('--')[1]]; });
    expect(seen).toEqual([['12m', 'fresh'], ['3h', 'fresh'], ['3h', 'aging'], ['6h', 'aging'], ['6h', 'stale']]);
    expect(chip().title).toMatch(/^Pulled .+ — when the fire sources were last read/);
  });

  it('names a fire source or the line distances when they are down, and is never green then', () => {
    turn(true);
    land(12, { perimeters_us: 'failed', lines: 'failed' });
    expect(chip().textContent).toBe('12m · US perim down 5h, lines down 5h');
    expect(chip().className).toBe('legend-age legend-age--aging');
  });

  it('is never green for a file without its source states or counts, or with a fire not measured', () => {
    turn(true);
    for (const over of [{ feed_status: undefined }, { board: undefined }, { board: { not_worked_out: 4 } }]) {
      land(12, {}, over);
      expect(chip().className).toBe('legend-age legend-age--aging');
      expect(chip().textContent).toMatch(/^12m/);
    }
  });

  it('says that the age is not known when the file has no time, or one still to come', () => {
    turn(true);
    state.sourcesLoaded[BOARD] = true;
    for (const generated_utc of [undefined, 'soon', new Date(Date.now() + 3_600_000).toISOString()]) {
      land(12);
      land(12, {}, { generated_utc });
      expect([chip().textContent, chip().className]).toEqual(['age not known', 'legend-age legend-age--aging']);
    }
    delete state.sourcesLoaded[BOARD];
    land(-3);   // clocks differ by minutes
    expect(chip().className).toBe('legend-age legend-age--fresh');
  });

  it('has the age of a file that landed before the card was drawn', () => {
    land(12);
    turn(true);
    expect(chip().textContent).toBe('12m');
  });
});

describe('the age chip of the Near-term legend card', () => {
  const AHEAD = 'wildfire-ahead';
  const chip = () => document.querySelector<HTMLElement>(`#${AHEAD}-legend .legend-age`)!;
  const land = (minutes: number) => {
    state.liveFcMeta[AHEAD] = { generated_utc: new Date(Date.now() - minutes * 60_000).toISOString() };
    emit('layer:data', { id: AHEAD });
  };
  afterEach(() => { delete state.liveFcMeta[AHEAD]; });

  it('is empty before the file, then fresh to 1 h, aging to 3 h and stale past it', () => {
    state.layerVisibility[AHEAD] = true;
    updateLegends();
    expect(chip().textContent).toBe('');
    const seen = [59, 62, 178, 182].map(min => { land(min); return [chip().textContent, chip().className.split('--')[1]]; });
    expect(seen).toEqual([['59m', 'fresh'], ['1h', 'aging'], ['3h', 'aging'], ['3h', 'stale']]);
    expect(chip().title).toMatch(/^Pulled .+ — when the weather alerts were last read$/);
  });

  it('counts the rows not on the map or without line miles, and is not green then', () => {
    const row = (mi_200: number | null, geometry: object | null = {}) => ({ type: 'Feature', geometry, properties: { mi_200 } });
    state.layerVisibility[AHEAD] = true;
    updateLegends();
    const seen = [[row(5)], [row(null, null)], [row(5), row(null), row(null, null), row(0, null)]].map(rows => {
      state.sourcesData[AHEAD] = rows;
      land(12);
      return [chip().textContent, chip().className.split('--')[1]];
    });
    delete state.sourcesData[AHEAD];
    expect(seen).toEqual([['12m', 'fresh'], ['12m · 1 not on the map', 'aging'],
      ['12m · 2 not on the map, 1 without line miles', 'aging']]);
    expect(chip().title).toMatch(/last read$/);
  });
});

describe('wildfire legend card in production', () => {
  it('is not built, also when a link names the layer', async () => {
    vi.stubEnv('DEV', false);
    vi.resetModules();
    try {
      const legends = await import('./ui-legends.js');
      const { state: prod } = await import('../state.js');
      prod.layerVisibility[BOARD] = true;
      legends.updateLegends();
      expect(card()).toBeNull();
      expect(container().hidden).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});

describe('the card of a line\'s recorded fires', () => {
  const lineCard = () => document.getElementById('line-fires-legend');
  const shown = () => [...lineCard()!.querySelectorAll<HTMLElement>('.legend-item')].filter(r => !r.hidden).map(r => r.textContent);
  afterEach(() => { followLine(null); state.map = null; });

  it('stands while a line with a fire is shown, with the perimeter row only while outlines are drawn', () => {
    followLine([]);
    updateLegends();
    expect(lineCard()).toBeNull();
    followLine(['a']);
    updateLegends();
    expect(container().hidden).toBe(false);
    expect(lineCard()!.querySelector('.legend-title-label')!.textContent).toBe('Recorded fires');
    expect(shown()).toEqual(['Line chosen', 'Part inside a perimeter']);
    state.layerVisibility['fire-history-fires'] = true;
    updateLegends();
    expect(shown()).toEqual(['Recorded fire perimeter', 'Line chosen', 'Part inside a perimeter']);
    delete state.layerVisibility['fire-history-fires'];
    state.map = { getLayer: (id: string) => id === 'lt-fires-fill' ? { id } : undefined } as unknown as typeof state.map;
    updateLegends();
    expect(shown()[0]).toBe('Recorded fire perimeter');
    state.map = null;
    followLine(null);
    updateLegends();
    expect(lineCard()!.hidden).toBe(true);
    expect(container().hidden).toBe(true);
  });
});
