// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { LAYERS, LAYER_SOURCES, layerById } from './index.js';
import { FIELD_SCHEMA } from './field-schema.js';
import { COLUMNS_DATASETS } from './columns.js';
import { draftConditionLayers } from './conditions.js';
import { CLICKABLE_LAYERS, UNOWNED_CLICKABLE } from '../../assets/popup.js';

describe('layerById', () => {
  it('finds an existing layer by id', () => {
    const layer = layerById('osm-transmission-lines');
    expect(layer).not.toBeNull();
    expect(layer?.id).toBe('osm-transmission-lines');
  });

  it('returns null for unknown id', () => {
    expect(layerById('does-not-exist')).toBeNull();
  });
});

describe('LAYERS registry structure', () => {
  const required = ['id', 'urlCode', 'label', 'group', 'sourceId', 'swatch', 'defaultOn', 'mapLayerIds'] as const;

  it('every layer has required fields', () => {
    for (const layer of LAYERS) {
      for (const field of required) {
        expect(layer[field], `layer "${layer.id}" missing field "${field}"`).toBeDefined();
      }
    }
  });

  it('every layer sourceId exists in LAYER_SOURCES', () => {
    for (const layer of LAYERS) {
      expect(LAYER_SOURCES[layer.sourceId], `layer "${layer.id}" has unregistered sourceId "${layer.sourceId}"`).toBeDefined();
    }
  });

  it('mapLayerIds is a non-empty array on every layer', () => {
    for (const layer of LAYERS) {
      expect(Array.isArray(layer.mapLayerIds), `layer "${layer.id}".mapLayerIds not array`).toBe(true);
      expect(layer.mapLayerIds.length, `layer "${layer.id}" has empty mapLayerIds`).toBeGreaterThan(0);
    }
  });

  it('all layer id values are unique', () => {
    const ids = LAYERS.map(l => l.id);
    const unique = new Set(ids);
    expect(unique.size).toBe(ids.length);
  });

  it('all urlCode values are unique (URL state breaks on collision)', () => {
    const codes = LAYERS.map(l => l.urlCode);
    const unique = new Set(codes);
    expect(unique.size).toBe(codes.length);
  });

  it('all mapLayerIds are unique across the entire registry', () => {
    const all = LAYERS.flatMap(l => l.mapLayerIds);
    const unique = new Set(all);
    expect(unique.size).toBe(all.length);
  });
});

describe('CLICKABLE_LAYERS click hit-test priority', () => {
  // The order queryRenderedFeatures used before priority became a declared,
  // per-layer number — the first entry is the feature a click resolves to,
  // and the whole order is the disambiguation picker's row order. A silent
  // reordering here changes which feature a click opens, so this checks
  // element-for-element equality, not set equality.
  const EXPECTED = [
    "ogf-planned-lines",
    "westtec-lines",
    "osm-substations-points-hv", "osm-substations-points-lv",
    "hifld-substations-hv", "hifld-substations-lv",
    "osm-substations-polygons-fill",
    "osm-plants-polygons-fill",
    "osm-plant-icons",
    "wecc-paths-circles",
    "eia-gen-circles",
    "osm-gen-circles",
    "hifld-natgas-points",
    "osm-pipelines-points",
    "nrel-hydrothermal-points",
    "dcm-points",
    "mines-icons",
    "osm-dc-circles",
    "osm-dc-points",
    "osm-dc-heat-points",
    "osm-transmission-lines-hv", "osm-transmission-lines-mv",
    "osm-transmission-lines-lv",
    "osm-transmission-lines-unknown",
    "hifld-transmission-lines-hv", "hifld-transmission-lines-mv", "hifld-transmission-lines-lv", "hifld-transmission-lines-unknown",
    "hifld-natgas-interstate", "hifld-natgas-intrastate",
    "hifld-natgas-hgl", "hifld-natgas-gathering",
    "osm-pipelines-lines",
    "railroads",
    "nws-alerts-fill",
    "nws-zone-fill", "bai-bubbles", "bai-arrows", "nws-county-fill",
    "wildfire-smoke-fill",
    "wildfire-incidents-circle",
    "wildfire-hotspots-circle",
    "wildfire-perimeters-fill",
    "tribal-fill", "bia-tribal-fill", "padus-fill", "crithab-fill",
    "nerc-fill", "ba-fill", "eiaba-fill", "retail-fill",
    "odin-outages-fill",
    "dcm-county-fill",
    "fema-nri-fill",
    "boem-wind-leases-fill",
    "dcm-state-fill",
    "dcm-utility-fill",
    "us-zcta-fill", "us-counties-fill", "us-states-fill", "admin1-fill", "countries-fill",
  ];

  // A draft layer's place in the order is pinned by its own test.
  it('derived CLICKABLE_LAYERS matches the original hand-ordered array, element for element', () => {
    const draft = new Set(draftConditionLayers.flatMap(l => l.mapLayerIds));
    expect(CLICKABLE_LAYERS.filter(id => !draft.has(id))).toEqual(EXPECTED);
  });

  it('every clickable id is unique', () => {
    const unique = new Set(CLICKABLE_LAYERS);
    expect(unique.size).toBe(CLICKABLE_LAYERS.length);
  });

  it('every clickable id has a distinct priority', () => {
    const priorities = [
      ...LAYERS.flatMap(l => Object.values(l.clickPriority ?? {})),
      ...Object.values(UNOWNED_CLICKABLE),
    ];
    const unique = new Set(priorities);
    expect(unique.size).toBe(priorities.length);
  });
});

// assets/ui/ui-credits.ts can replace this markup at runtime with entries
// rendered from the generated manifest, but only once a fetched payload
// validates — a failed fetch, offline load, or malformed payload always
// leaves this markup on screen instead. That makes it the credits dialog's
// permanent no-network fallback, not a one-time placeholder, so it still
// needs to name every registered source correctly on its own.
describe('Data Credits dialog fallback markup consistency', () => {
  const html = readFileSync(join(process.cwd(), 'index.html'), 'utf8');
  const creditsDialogMatch = html.match(/<dialog[^>]*id="creditsDialog"[^>]*>([\s\S]*?)<\/dialog>/);

  it('creditsDialog exists in index.html', () => {
    expect(creditsDialogMatch).not.toBeNull();
  });

  it('contains no duplicate data-source-credit entries', () => {
    const creditsHtml = creditsDialogMatch![1];
    const foundCredits = new Map<string, number>();
    const creditMatches = creditsHtml.matchAll(/data-source-credit="([^"]+)"/g);
    for (const match of creditMatches) {
      const id = match[1];
      foundCredits.set(id, (foundCredits.get(id) ?? 0) + 1);
    }
    for (const [id, count] of foundCredits) {
      expect(count, `duplicate data-source-credit="${id}" in creditsDialog`).toBe(1);
    }
  });

  it('every LAYER_SOURCES entry has a credit in creditsDialog', () => {
    const creditsHtml = creditsDialogMatch![1];
    for (const sourceId of Object.keys(LAYER_SOURCES)) {
      expect(creditsHtml.includes(`data-source-credit="${sourceId}"`), `missing data-source-credit for "${sourceId}" in index.html`).toBe(true);
    }
  });

  it('contains no obsolete or unrecognized data-source-credit entries', () => {
    const creditsHtml = creditsDialogMatch![1];
    const allowedExtras = new Set(['im3', 'usgs-terrain', 'usgs-3dep']);
    const creditMatches = creditsHtml.matchAll(/data-source-credit="([^"]+)"/g);
    for (const match of creditMatches) {
      const id = match[1];
      const isValid = id in LAYER_SOURCES || allowedExtras.has(id);
      expect(isValid, `obsolete or unknown data-source-credit="${id}" in creditsDialog`).toBe(true);
    }
  });
});


describe('LayerDef.dataset', () => {
  it('names a FIELD_SCHEMA key', () => {
    for (const layer of LAYERS) {
      if (layer.dataset) expect(FIELD_SCHEMA[layer.dataset], `layer "${layer.id}" names unknown dataset "${layer.dataset}"`).toBeDefined();
    }
  });

  it('every FIELD_SCHEMA key is named by at least one layer', () => {
    const named = new Set(LAYERS.map(l => l.dataset));
    for (const key of Object.keys(FIELD_SCHEMA)) {
      expect(named.has(key), `no registry layer carries dataset "${key}"`).toBe(true);
    }
  });
});

describe('COLUMNS_DATASETS (columns-only Parquet)', () => {
  it('lists the eleven datasets', () => {
    expect(COLUMNS_DATASETS).toHaveLength(11);
  });

  it('every dataset has a pmtiles registry layer with a dataset and a data.id', () => {
    for (const key of COLUMNS_DATASETS) {
      const layers = LAYERS.filter(l => l.dataset === key && l.data?.kind === 'pmtiles' && l.data.id);
      expect(layers.length, `no pmtiles layer with dataset "${key}" and data.id`).toBeGreaterThan(0);
    }
  });
});

describe('Routing constraints layer', () => {
  it('is registered as a raster concern layer', () => {
    const l = layerById('route-constraints');
    expect(l?.routeConcernLayer).toBe(true);
    expect(l?.group).toBe('land');
    expect(l?.data).toMatchObject({ kind: 'raster', key: 'route_constraints' });
  });

  it('is in a production registry', async () => {
    vi.resetModules();
    vi.stubEnv('DEV', false);
    try {
      const { LAYERS: prod } = await import('./index.js');
      const draft = new Set(draftConditionLayers.map(l => l.id));
      expect(prod.map(l => l.id)).toEqual(LAYERS.map(l => l.id).filter(id => !draft.has(id)));
      expect(prod.some(l => l.id === 'route-constraints')).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
