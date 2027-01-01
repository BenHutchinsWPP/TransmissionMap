// Each view setting's default is left out of a link and every other value survives
// format then parse; also the record's pick, slot and refusal behaviour.
import { describe, it, expect } from 'vitest';
import {
  VIEW_SETTING_KEYS, viewSettingValues, defaultViewSettings, pickViewSettings,
  parseViewSettings, formatViewSettings, type SettingKey, type ViewSettings,
} from './view-settings.js';

// The settings with an open value set, one non-default sample each.
const OPEN_SAMPLES: { [K in SettingKey]?: ViewSettings[K] } = {
  mwFilter: { min: 2, max: 3000 },
  yearFilter: { enabled: true, year: 1999 },
  gridHour: Date.UTC(2024, 2, 1, 12),
  smokeOpacity: 0.4,
};

const NO_SLOTS = { gm: '', lang: '' };

describe('view settings', () => {
  it('holds 19 keys, of which four have an open value set', () => {
    expect(VIEW_SETTING_KEYS).toHaveLength(19);
    expect(VIEW_SETTING_KEYS.filter(k => viewSettingValues(k) === undefined).sort())
      .toEqual(Object.keys(OPEN_SAMPLES).sort());
  });

  it('leaves the default view out of a link', () => {
    expect(formatViewSettings(defaultViewSettings(), NO_SLOTS)).toEqual([]);
  });

  it.each(VIEW_SETTING_KEYS)('round-trips every non-default %s', key => {
    const fallback = JSON.stringify(defaultViewSettings()[key]);
    const values: readonly unknown[] = viewSettingValues(key) ?? [OPEN_SAMPLES[key]];
    const others = values.filter(v => JSON.stringify(v) !== fallback);
    expect(others.length).toBeGreaterThan(0);
    for (const value of others) {
      const parts = formatViewSettings({ ...defaultViewSettings(), [key]: value }, NO_SLOTS);
      expect(parts).toHaveLength(1);
      const dropped: string[] = [];
      expect(parseViewSettings(new URLSearchParams(parts[0]), dropped)).toStrictEqual({ [key]: value });
      expect(dropped).toEqual([]);
    }
  });

  it('returns fresh default objects', () => {
    const first = defaultViewSettings();
    const before = structuredClone(first);
    first.mwFilter.min = 5;
    first.yearFilter.enabled = true;
    expect(defaultViewSettings()).toEqual(before);
  });

  it('picks the settings held, by reference', () => {
    const mwFilter = { min: 1, max: 2 };
    const from = { mwFilter, gridHour: null, terrain3d: false, smokeOpacity: 0, basemap: undefined, lang: 'es' };
    const picked = pickViewSettings(from);
    expect(picked).toStrictEqual({ mwFilter, gridHour: null, smokeOpacity: 0, terrain3d: false });
    expect(picked.mwFilter).toBe(mwFilter);
  });

  it('puts the slot texts in link order', () => {
    const view: ViewSettings = {
      ...defaultViewSettings(),
      yearFilter: { enabled: true, year: 1999 }, ogfColorBy: 'status', basemapLabels: false, region: 'global',
    };
    expect(formatViewSettings(view, { gm: 'ph', lang: 'es' }))
      .toEqual(['y=1999', 'gm=ph', 'oc=s', 'lb=0', 'lang=es', 'region=global']);
  });

  it('reports an unknown concern and yields no key', () => {
    const dropped: string[] = [];
    expect(parseViewSettings(new URLSearchParams('rc=nope'), dropped)).toStrictEqual({});
    expect(dropped).toEqual(['rc: unknown concern "nope"']);
  });

  it('yields nothing and no reason for an unknown code of a closed set', () => {
    const dropped: string[] = [];
    expect(parseViewSettings(new URLSearchParams('bm=toString&oc=x&region=mars'), dropped)).toStrictEqual({});
    expect(dropped).toEqual([]);
  });
});
