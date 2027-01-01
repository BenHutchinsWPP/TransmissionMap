// @vitest-environment jsdom
// featureName() against the hand-written rows of assets/feature-names.cases.json,
// the popup titles of popup-format.ts and the fields a query row may carry.
// Deps: feature-name.js, index.js (LAYERS), popup.js (CLICKABLE_LAYERS),
// popup-format.js, dataset-core.js (allowedFields), nws-zone-join.js (lookups mocked).
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../assets/live/nws-zone-join.js', async original => {
  const entry = { id: 'a1', event: 'Flood Warning', zones: [], fips: [], _group: 'flood' };
  return { ...await original<object>(), lookupByZone: () => [entry], lookupByFips: () => [entry] };
});

import { featureName } from './feature-name.js';
import { LAYERS } from './index.js';
import { CLICKABLE_LAYERS } from '../../assets/popup.js';
import { buildPopupHtml } from '../../assets/popup-format.js';
import { allowedFields } from '../../assets/query/dataset-core.js';
import { escapeHtml } from '../../assets/utils/utils.js';
import cases from '../../assets/feature-names.cases.json';

interface Row { layer: string; case: string; properties: Record<string, unknown>; state?: Record<string, unknown>; nameless: boolean }
const rows = cases.picker as unknown as Row[];

const titleOf = (layer: string, props: Record<string, unknown>) =>
  /<div class="popup-title truncate">(.*?)<\/div>/.exec(buildPopupHtml(layer, props) ?? '')?.[1];

/** Properties where every field holds its own name. */
const ownNames = () => new Proxy({} as Record<string, unknown>, { get: (_, k) => String(k) });

describe('featureName over the hand-written rows', () => {
  for (const row of rows.filter(r => !r.layer.startsWith('svc-'))) {
    it(`${row.layer}: ${row.case}`, () => {
      const name = featureName(row.layer, row.properties);
      expect(name === null).toBe(row.nameless);
      if (name !== null) expect(titleOf(row.layer, { ...row.properties, ...row.state })).toContain(escapeHtml(name));
    });
  }

  it('has no name for a linked service feature', () => {
    expect(featureName('svc-s1-fill', { NAME: 'Zone 7' })).toBeNull();
  });
});

describe('featureName rules', () => {
  it('give every clickable layer the field its popup is titled by, except the kinds without a name', () => {
    const differ = CLICKABLE_LAYERS.filter(id => {
      const name = featureName(id, ownNames());
      return name === null || !titleOf(id, ownNames())?.includes(name);
    });
    expect(differ.sort()).toEqual([
      'wildfire-hotspots-circle', 'wildfire-smoke-fill',
    ]);
  });

  it('read only fields a query row carries', () => {
    const queryable = LAYERS.filter(l => allowedFields(l.id).length);
    expect(queryable.length).toBeGreaterThan(0);
    for (const { id } of queryable) {
      const asked = new Set<string>();
      for (const filled of [true, false]) {
        featureName(id, new Proxy({}, { get: (_, k) => { asked.add(String(k)); return filled ? String(k) : undefined; } }));
      }
      const allowed = allowedFields(id);
      expect([...asked].filter(k => !allowed.includes(k)), id).toEqual([]);
    }
  });

  it('answer alike for a registry id and its map layers', () => {
    expect(featureName('nerc-regions', { sub_nm: 'CA-MX US', code: 'WECC' })).toBe('CA-MX US');
    expect(featureName('nerc-fill', { sub_nm: 'CA-MX US', code: 'WECC' })).toBe('CA-MX US');
  });

  it('give a railroad of unknown owner no name', () => {
    expect(featureName('railroads', { RROWNER1: 'XXXX', SUBDIV: 'Glidden' })).toBeNull();
  });

  it('turn a number into text', () => {
    expect(featureName('wecc-paths-circles', { name: '', number: 66 })).toBe('66');
  });
});
