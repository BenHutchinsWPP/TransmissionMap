// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { rampLegendHtml } from './ui-legends.js';
import { wireLangChanged } from './ui.js';
import { setUnits, DEFAULT_UNITS, fmtTemp, fmtSpeed } from '../../src/units.js';

beforeEach(() => setUnits(DEFAULT_UNITS));

const STOPS: [number, string][] = [[0, '1,2,3'], [10, '4,5,6']];
const ends = (html: string) => {
  const m = html.match(/ramp-min">([^<]*)<[\s\S]*ramp-max">([^<]*)</);
  return m ? [m[1], m[2]] : [];
};

describe('rampLegendHtml', () => {
  it('renders nothing without a ramp', () => {
    expect(rampLegendHtml({ id: 'x' })).toBe('');
  });

  it('derives both ends from max + unit when no labels are given', () => {
    expect(ends(rampLegendHtml({ id: 'x', ramp: { stops: STOPS, max: 10, unit: 'g' } })))
      .toEqual(['0', '10+ g']);
  });

  it('prefers static minLabel/maxLabel over the derived form', () => {
    expect(ends(rampLegendHtml({ id: 'x', ramp: { stops: STOPS, max: 10, unit: 'g', minLabel: 'low', maxLabel: 'high' } })))
      .toEqual(['low', 'high']);
  });

  // The "+" must reach the label through fmt's mark parameter. If fmt is ever
  // called with one argument the clamp marker vanishes silently — typecheck
  // can't see it, because both arities are mutually assignable.
  it('formats both ends through fmt and marks the top end as clamped', () => {
    expect(ends(rampLegendHtml({ id: 'x', ramp: { stops: STOPS, min: -30, max: 45, fmt: fmtTemp } })))
      .toEqual(['-22°F', '113+°F']);
  });

  it('lets minLabel win at the bottom end while fmt still drives the top', () => {
    expect(ends(rampLegendHtml({ id: 'x', ramp: { stops: STOPS, max: 12, minLabel: '0.0', fmt: fmtSpeed } })))
      .toEqual(['0.0', '26.8+ mph']);
  });

  it('follows the display-unit preference on both ends', () => {
    setUnits({ temp: 'C' });
    expect(ends(rampLegendHtml({ id: 'x', ramp: { stops: STOPS, min: -30, max: 45, fmt: fmtTemp } })))
      .toEqual(['-30°C', '45+°C']);
  });
});

import { buildLegends, updateLegends } from './ui-legends.js';
import { WILDFIRE_LIVE } from '../live/wildfire-staleness.js';
import { NWS_LIVE } from '../live/nws-staleness.js';
import { refetchZoneAlerts } from '../live/nws-zone-join.js';
import { setLocale, loadDictionary } from '../../src/i18n/index.js';
import { emit } from '../state-bus.js';
import { state } from '../state.js';
import type { GridShown } from '../grid-ops/grid-ops.js';

describe('buildLegends i18n', () => {
  wireLangChanged();
  beforeEach(() => {
    setLocale('en');
    document.body.innerHTML = `
      <div id="voltageLegend">
        <div class="legend-title"><span class="legend-title-label"></span></div>
        <div id="voltageLegendItems"></div>
      </div>
      <div id="fuelLegend">
        <div class="legend-title"><span class="legend-title-label"></span></div>
        <div id="fuelLegendItems"></div>
      </div>
    `;
    state.legendFilters.kv = new Set(['500', '345', '230']);
    state.legendFilters.fuel = new Set(['solar', 'wind', 'coal']);
  });

  it('renders translated title in English by default', () => {
    buildLegends();
    const kvTitle = document.querySelector('#voltageLegend .legend-title-label');
    expect(kvTitle?.textContent?.trim()).toBe('Voltage (kV)');
  });

  it('re-renders translated titles on lang:changed event', async () => {
    buildLegends();
    await loadDictionary('es');
    setLocale('es');
    emit('lang:changed', { locale: 'es' });

    const kvTitle = document.querySelector('#voltageLegend .legend-title-label');
    expect(kvTitle?.textContent?.trim()).toBe('Voltaje (kV)');

    const fuelTitle = document.querySelector('#fuelLegend .legend-title-label');
    expect(fuelTitle?.textContent?.trim()).toBe('Tipo de combustible');
  });
});

describe('legend refresh on a layer switch', () => {
  it('shows and hides a layer\'s legend on the layer:visibility event', () => {
    document.body.innerHTML = `<div id="legendContainer" hidden></div><div id="femaNriLegend" hidden></div>`;
    state.layerVisibility['fema-nri'] = true;
    emit('layer:visibility', { id: 'fema-nri', visible: true });
    expect(document.getElementById('femaNriLegend')?.hidden).toBe(false);
    expect(document.getElementById('legendContainer')?.hidden).toBe(false);

    state.layerVisibility['fema-nri'] = false;
    emit('layer:visibility', { id: 'fema-nri', visible: false });
    expect(document.getElementById('femaNriLegend')?.hidden).toBe(true);
  });
});

describe('colour-by legend dimming', () => {
  it('dims the swatches of the legend that is not the active colour key', () => {
    document.body.innerHTML = `<div id="ogfRegionLegend"></div><div id="ogfStatusLegend"></div>
      <div id="westtecScenarioLegend"></div><div id="westtecDatasetLegend"></div>`;
    const dimmed = (id: string) => document.getElementById(id)!.classList.contains('legend--not-color-key');
    state.ogfColorBy = 'status';
    state.westtecColorBy = 'scenario';
    updateLegends();
    expect([dimmed('ogfRegionLegend'), dimmed('ogfStatusLegend')]).toEqual([true, false]);
    expect([dimmed('westtecScenarioLegend'), dimmed('westtecDatasetLegend')]).toEqual([false, true]);
    state.ogfColorBy = 'region';
    updateLegends();
    expect([dimmed('ogfRegionLegend'), dimmed('ogfStatusLegend')]).toEqual([false, true]);
    state.westtecColorBy = 'scenario';
  });
});

// The chip turns stale exactly where the feed's kill switch fires.
describe('live age chip stale edge', () => {
  const chip = (sourceKey: string, elId: string, ageMs: number) => {
    document.body.innerHTML = `<span id="${elId}"></span>`;
    const iso = new Date(Date.now() - ageMs).toISOString();
    state.sourcesData[sourceKey] = [{ type: 'Feature', geometry: null, properties: { generated_utc: iso } }];
    emit('layer:data', { id: sourceKey });
    return document.getElementById(elId)!.className;
  };
  for (const [cfg, elId] of [[WILDFIRE_LIVE, 'wildfireAge'], [NWS_LIVE, 'nwsAge']] as const) {
    it(`${cfg.sourceKey}: stale just past maxAgeMs, not just under`, () => {
      expect(chip(cfg.sourceKey, elId, cfg.maxAgeMs - 2 * 60_000)).toBe('legend-age legend-age--aging');
      expect(chip(cfg.sourceKey, elId, cfg.maxAgeMs + 2 * 60_000)).toBe('legend-age legend-age--stale');
    });
    it(`${cfg.sourceKey}: stale 10 s past maxAgeMs`, () => {
      expect(chip(cfg.sourceKey, elId, cfg.maxAgeMs + 10_000)).toBe('legend-age legend-age--stale');
    });
  }
});

// The zone and county alerts come from a request of their own.
describe('alert age chip without the zone alerts', () => {
  const FRESH = 'legend-age legend-age--fresh', AGING = 'legend-age legend-age--aging';
  const chip = () => document.getElementById('nwsAge')!;
  const polygons = (ageMs: number, feed_status?: Record<string, string>) => {
    document.body.innerHTML = '<span id="nwsAge"></span>';
    const generated_utc = new Date(Date.now() - ageMs).toISOString();
    state.sourcesData['nws-alerts'] = [{ type: 'Feature', geometry: null, properties: { generated_utc, feed_status } }];
    emit('layer:data', { id: 'nws-alerts' });
  };
  const serve = (ok: boolean) => vi.stubGlobal('fetch', vi.fn(async () => {
    if (!ok) throw new TypeError('Failed to fetch');
    return { ok, json: async () => ({ generated_utc: new Date().toISOString(), zone_alerts: [] }) };
  }));
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    setLocale('en');
    state.map = {} as typeof state.map;
  });
  // The module keeps the last answer: end on a good one.
  afterEach(async () => {
    serve(true);
    await refetchZoneAlerts();
    state.map = null;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // Catches missing US alerts under a green chip, and a warning that stays after they are back.
  it('is amber and says "US down" as the zone fetch fails, and green again after a good one', async () => {
    polygons(0);
    expect(chip().className).toBe(FRESH);
    serve(true);
    await refetchZoneAlerts();   // a fresh zone pull is held as the next fetch fails
    serve(false);
    await refetchZoneAlerts();
    expect([chip().textContent, chip().className]).toEqual([expect.stringContaining('US down'), AGING]);
    serve(true);
    await refetchZoneAlerts();
    expect([chip().textContent, chip().className]).toEqual([expect.not.stringContaining('down'), FRESH]);
  });

  // Catches the same words standing twice when the feed reports its US part as down too.
  it('says it once when the feed itself reports the US part as down', async () => {
    polygons(0, { nws: 'failed' });
    serve(false);
    await refetchZoneAlerts();
    expect(chip().textContent!.match(/US down/g)).toHaveLength(1);
  });

  // Catches "US down" beside a pull that is old as a whole.
  it('leaves it out once the whole pull is past the cutoff', async () => {
    polygons(NWS_LIVE.maxAgeMs + 60_000);
    serve(false);
    await refetchZoneAlerts();
    expect(chip().textContent).not.toContain('US down');
  });
});

describe('Grid Operations legend', () => {
  it('shows with the layer and lists the fuel colours EIA-930 reports', () => {
    document.body.innerHTML = `<div id="legendContainer" hidden></div><div id="gridOpsLegend" hidden><div id="gridOpsFuelItems"></div></div>`;
    buildLegends();
    const labels = [...document.querySelectorAll('#gridOpsFuelItems .legend-item span:last-child')].map(e => e.textContent);
    expect(labels).toEqual(expect.arrayContaining(['Wind', 'Solar', 'Hydro', 'Nuclear', 'Coal', 'Gas']));
    expect(document.querySelectorAll('#gridOpsFuelItems input')).toHaveLength(0);
    state.layerVisibility['ba-interchange'] = true;
    emit('layer:visibility', { id: 'ba-interchange', visible: true });
    expect(document.getElementById('gridOpsLegend')?.hidden).toBe(false);
    state.layerVisibility['ba-interchange'] = false;
    emit('layer:visibility', { id: 'ba-interchange', visible: false });
    expect(document.getElementById('gridOpsLegend')?.hidden).toBe(true);
  });
});

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import { LAYERS } from '../../src/registry/index.js';

// Layer id → the legend cards shown when only that layer is on, written by hand
// from the registry, facet records and index.html. An unlisted layer shows none.
const CARDS: Record<string, string[]> = {
  'osm-substations-points': ['voltageLegend'],
  'osm-substations-polygons': ['voltageLegend'],
  'hifld-substations': ['voltageLegend'],
  'osm-transmission-lines': ['voltageLegend', 'linePlacementLegend'],
  'hifld-transmission-lines': ['voltageLegend', 'linePlacementLegend'],
  'westtec-10yr': ['westtecScenarioLegend', 'westtecDatasetLegend'],
  'ogf-planned-transmission': ['ogfRegionLegend', 'ogfStatusLegend', 'ogfWorkLegend'],
  'osm-plants-points': ['fuelLegend'],
  'osm-plants-polygons': ['fuelLegend'],
  'osm-generators': ['fuelLegend'],
  'eia-generators': ['fuelLegend', 'sectorLegend'],
  'hifld-natgas-lines': ['natgasLineLegend'],
  'hifld-natgas-points': ['natgasPtsLegend'],
  'osm-pipelines-lines': ['substanceLegend'],
  'osm-pipelines-points': ['pipelineLegend'],
  'padus': ['padusLegend'],
  'tribal-lands': ['tribalLegend'],
  'mines': ['minesLegend', 'minesStatusLegend'],
  'crithab': ['crithabLegend'],
  'route-constraints': ['routeConstraintsLegend'],
  'dc-moratoriums': ['dcMoratoriumLegend'],
  'nerc-regions': ['nercLegend'],
  'retail-territories': ['retailLegend'],
  'wildfire-live': ['wildfireLiveLegend'],
  'wildfire-smoke': ['smokeLiveLegend'],
  'wildfire-incidents': ['incidentLegend'],
  'usfs-wildfire-potential': ['whpLegend'],
  'nws-alerts': ['nwsGroupLegend'],
  'odin-outages': ['odinLegend'],
  'fema-nri': ['femaNriLegend'],
  'nexrad-radar': ['radarLegend'],
  'weather-live': ['weatherLegend'],
  'ba-interchange': ['gridOpsLegend'],
  'wildfire-board': ['wildfire-board-legend'],
  'wildfire-ahead': ['wildfire-ahead-legend'],
  'fire-history-lines': ['fire-history-lines-legend'],
  'fire-history-fires': ['fire-history-fires-legend'],
};
// Built from script on first use (wildfire-legend.ts), so not in index.html.
const BUILT = ['wildfire-board-legend', 'wildfire-ahead-legend', 'fire-history-lines-legend', 'fire-history-fires-legend'];

// In the order their boxes are listed.
const RAMPS: Record<string, string> = {
  'nlr-wind-100m': 'Wind Resource (100 m)',
  'gsa-solar-pvout': 'Solar Resource (PVOUT)',
  'ihfc-geo-heatflow': 'Geothermal Heat Flow',
  'worldpop-pop-density': 'Population Density',
  'usgs-seismic-pga': 'Seismic Hazard (PGA, 2% in 50yr)',
};

describe('legend cards per layer', () => {
  const container = new DOMParser()
    .parseFromString(readFileSync(join(process.cwd(), 'index.html'), 'utf8'), 'text/html')
    .getElementById('legendContainer')!;
  const cardIds = [...container.querySelectorAll(':scope > .legend')].map(el => el.id);
  const shown = () => [...document.querySelectorAll<HTMLElement>('#legendContainer > .legend')]
    .filter(el => !el.hidden).map(el => el.id).sort();
  const containerHidden = () => document.getElementById('legendContainer')!.hidden;
  const turnOn = (...ids: string[]) => {
    state.layerVisibility = Object.fromEntries(LAYERS.map(l => [l.id, ids.includes(l.id)]));
    updateLegends();
  };

  let saved: Pick<typeof state, 'layerVisibility' | 'ogfColorBy' | 'westtecColorBy'>;
  beforeEach(() => {
    const { layerVisibility, ogfColorBy, westtecColorBy } = state;
    saved = { layerVisibility: { ...layerVisibility }, ogfColorBy, westtecColorBy };
    setLocale('en');
    document.body.innerHTML = container.outerHTML;
  });
  afterEach(() => { Object.assign(state, saved); });

  it('names only cards and layers that exist, and reaches every card', () => {
    expect(cardIds.length).toBeGreaterThan(0);
    expect([...new Set(Object.values(CARDS).flat())].sort()).toEqual([...cardIds, ...BUILT].sort());
    const layerIds = LAYERS.map(l => l.id);
    expect([...Object.keys(CARDS), ...Object.keys(RAMPS)].filter(id => !layerIds.includes(id))).toEqual([]);
  });

  it.each(LAYERS.map(l => l.id))('%s alone', id => {
    turnOn(id);
    const cards = [...(CARDS[id] ?? [])].sort();
    const ramps = id in RAMPS ? 1 : 0;
    expect(shown()).toEqual(cards);
    expect(document.querySelectorAll('#rasterRampLegends > .legend')).toHaveLength(ramps);
    expect(containerHidden()).toBe(cards.length + ramps === 0);
  });

  it('hides the container with no layer on', () => {
    turnOn('fema-nri');
    turnOn();
    expect(shown()).toEqual([]);
    expect(containerHidden()).toBe(true);
  });

  it('lists the ramp boxes in order', () => {
    turnOn(...Object.keys(RAMPS));
    const titles = [...document.querySelectorAll('#rasterRampLegends .legend-title-label')].map(el => el.textContent);
    expect(titles).toEqual(Object.values(RAMPS));
  });

  it.each([
    ['region', 'scenario', ['ogfStatusLegend', 'westtecDatasetLegend']],
    ['region', 'dataset', ['ogfStatusLegend', 'westtecScenarioLegend']],
    ['status', 'scenario', ['ogfRegionLegend', 'westtecDatasetLegend']],
    ['status', 'dataset', ['ogfRegionLegend', 'westtecScenarioLegend']],
  ] as const)('dims only the inactive colour keys (%s, %s)', (ogf, westtec, dimmed) => {
    state.ogfColorBy = ogf;
    state.westtecColorBy = westtec;
    updateLegends();
    expect([...document.querySelectorAll('.legend--not-color-key')].map(el => el.id).sort()).toEqual([...dimmed]);
  });
});

describe('the WECC region key', () => {
  const painted = (group: string, nodes: [string, string[]][]) => ({
    at: 0, group, nodes: nodes.map(([id, members]) => ({ properties: { id, members: JSON.stringify(members) } })),
  }) as unknown as GridShown;
  const zone = painted('zone', [['Z-AB', ['AESO']], ['Z-CAL', ['BANC', 'CISO', 'TIDC']], ['Z-AZ', ['AZPS', 'SRP']]]);
  const host = () => document.getElementById('gridOpsZoneItems')!;
  const card = () => document.getElementById('gridOpsLegend')!;
  const lines = () => [...host().children].map(e => e.textContent!.trim());

  // A fresh legend module per test: whether the card has opened is its own memory.
  async function setUp(width: number) {
    vi.resetModules();
    Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
    document.body.innerHTML = `<div class="legend collapsed" id="gridOpsLegend" data-collapsible>
      <button class="collapse-btn" aria-expanded="false">▸</button><div id="gridOpsZoneItems" hidden></div></div>`;
    let paint!: (s: GridShown | null) => void;
    vi.doMock('../grid-ops/grid-ops.js', async (orig) => ({
      ...(await orig<typeof import('../grid-ops/grid-ops.js')>()),
      gridShown: () => null,
      onGridPaint: (cb: (s: GridShown | null) => void) => { paint = cb; return () => {}; },
    }));
    const { loadDictionary: load, setLocale: set } = await import('../../src/i18n/index.js');
    set('en');
    await load('en');
    await import('./ui-legends.js');
    return (s: GridShown | null) => paint(s);
  }

  it('names each zone’s BAs under its region, one line for a region that is its own zone', async () => {
    const paint = await setUp(1200);
    paint(zone);
    expect(host().hidden).toBe(false);
    expect(lines()).toEqual(['British Columbia', 'Alberta: AESO', 'Northwest', 'Basin', 'Rocky Mountain',
      'California', 'CAL: BANC, CISO, TIDC', 'Southwest', 'Arizona: AZPS, SRP', 'Mexico', 'Shaded areas are illustrative.']);
  });

  it('is empty in the other groupings and with nothing shown', async () => {
    const paint = await setUp(1200);
    for (const s of [painted('ba', []), painted('region', []), painted('interconnect', []), painted('wecc', []), null]) {
      paint(zone);
      paint(s);
      expect([host().hidden, host().innerHTML], s?.group ?? 'none').toEqual([true, '']);
    }
  });

  it('opens the card once on a wide window, and a fold lasts through the next hour', async () => {
    const paint = await setUp(1200);
    paint(zone);
    const button = card().querySelector('.collapse-btn')!;
    expect([card().classList.contains('collapsed'), button.getAttribute('aria-expanded'), button.textContent]).toEqual([false, 'true', '▾']);
    card().classList.add('collapsed');
    paint(zone);
    paint(painted('zone', []));
    expect(card().classList.contains('collapsed')).toBe(true);
  });

  it('leaves the card folded on a narrow window', async () => {
    const paint = await setUp(640);
    paint(zone);
    expect(card().classList.contains('collapsed')).toBe(true);
  });
});
