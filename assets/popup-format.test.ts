import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { OSM_TL_POPUP_IDS } from '../src/registry/transmission.js';
import {
  row, websiteRow, title,
  renderEiaGen, renderOgfPlanned, renderHifldNatgasPts, renderGeoHydroPts,
  renderBa, renderRetail, buildUserFeatureHtml, buildPopupHtml, withRelativeDate,
  buildServiceFeatureHtml, renderGridNode, renderGridEdge,
} from './popup-format.js';
import { setUnits, DEFAULT_UNITS } from '../src/units.js';
import { state } from './state.js';
import { setLocale, loadDictionary, t } from '../src/i18n/index.js';
import cases from './feature-names.cases.json';

beforeEach(() => {
  setUnits(DEFAULT_UNITS);
  setLocale('en');
});

// ─── row() ───────────────────────────────────────────────────────────────────

describe('row', () => {
  it('renders key-value pair with raw key fallback', () => {
    const out = row('Fuel', 'Solar');
    expect(out).toContain('Fuel');
    expect(out).toContain('Solar');
  });

  it('translates i18n key in row()', async () => {
    setLocale('en');
    expect(row('popup.fuel', 'Solar')).toContain('Fuel');

    for (const [code, expected] of [['es', 'Combustible'], ['fr', 'Combustible'], ['de', 'Brennstoff']] as const) {
      await loadDictionary(code);
      setLocale(code);
      expect(row('popup.fuel', 'Solar')).toContain(expected);
    }
  });

  it('returns empty string for null', () => expect(row('X', null)).toBe(''));
  it('returns empty string for undefined', () => expect(row('X', undefined)).toBe(''));
  it('returns empty string for empty string', () => expect(row('X', '')).toBe(''));
  it('returns empty string for string "0"', () => expect(row('X', '0')).toBe(''));
  it('returns empty string for number 0', () => expect(row('X', 0)).toBe(''));

  it('renders number 42', () => expect(row('MW', 42)).toContain('42'));

  it('escapes HTML in value', () => {
    const out = row('Name', '<script>');
    expect(out).not.toContain('<script>');
    expect(out).toContain('&lt;script&gt;');
  });

  it('escapes HTML in key', () => {
    const out = row('<img onerror=x>', 'value');
    expect(out).not.toContain('<img');
    expect(out).toContain('&lt;img');
  });
});

// ─── websiteRow() ─────────────────────────────────────────────────────────────

describe('websiteRow', () => {
  it('returns link for valid URL', () => {
    const out = websiteRow('https://example.com');
    expect(out).toContain('href="https://example.com"');
    expect(out).toContain('Website');
  });

  it('returns empty string for empty URL', () => expect(websiteRow('')).toBe(''));

  it('returns empty string for javascript: URI', () => {
    expect(websiteRow('javascript:alert(1)')).toBe('');
  });

  it('blocks javascript: URIs with embedded control chars (browsers strip them)', () => {
    expect(websiteRow('java\tscript:alert(1)')).toBe('');
    expect(websiteRow('java\nscript:alert(1)')).toBe('');
    expect(websiteRow(' JavaScript:alert(1)')).toBe('');
  });

  it('links only http(s) URLs', () => {
    expect(websiteRow('data:text/html,<script>alert(1)</script>')).toBe('');
    expect(websiteRow('HTTP://example.com')).toContain('href="HTTP://example.com"');
  });

  it('returns empty string for a non-string website, and the OGF popup skips a non-string Link', () => {
    expect(websiteRow(42)).toBe('');
    expect(websiteRow(['https://example.com'])).toBe('');
    expect(buildPopupHtml('ogf-planned-lines', { Project: 'P', Link: 7 })).not.toContain('href');
  });
});

// ─── title() ─────────────────────────────────────────────────────────────────

describe('title', () => {
  it('wraps text in title div', () => {
    const out = title('My Plant');
    expect(out).toContain('My Plant');
    expect(out).toContain('popup-title');
  });

  it('escapes HTML', () => {
    const out = title('<b>bold</b>');
    expect(out).not.toContain('<b>');
    expect(out).toContain('&lt;b&gt;');
  });
});

// ─── renderEiaGen() ───────────────────────────────────────────────────────────

describe('renderEiaGen', () => {
  const base = {
    plant_name: 'Sunny Farm', technology: 'Solar PV', energy_source: 'SUN',
    nameplate_mw: 100, nerc_region: 'WECC', ba_code: 'CISO',
    state: 'CA', gen_status: 'existing', op_year: 2019,
  };

  it('shows plant name as title', () => {
    expect(renderEiaGen(base)).toContain('Sunny Farm');
  });

  it('shows capacity in MW', () => {
    expect(renderEiaGen(base)).toContain('100 MW');
  });

  it('uses "EIA Plant" when no plant_name', () => {
    expect(renderEiaGen({ ...base, plant_name: null })).toContain('EIA Plant');
  });

  it('uses "Online" label for existing status', () => {
    expect(renderEiaGen(base)).toContain('Online');
  });

  it('uses "Est. Online" label for proposed status', () => {
    expect(renderEiaGen({ ...base, gen_status: 'proposed' })).toContain('Est. Online');
  });

  it('shows Retires row when retirement status + year', () => {
    const out = renderEiaGen({ ...base, gen_status: 'retirement', retirement_year: 2030 });
    expect(out).toContain('Retires');
    expect(out).toContain('2030');
  });

  it('shows Retired row when retired status + year', () => {
    const out = renderEiaGen({ ...base, gen_status: 'retired', retirement_year: 2020 });
    expect(out).toContain('Retired');
  });
});

// ─── renderOgfPlanned() ───────────────────────────────────────────────────────

describe('renderOgfPlanned', () => {
  const base: Record<string, unknown> = {
    Project: 'Desert Wind Link', Owner: 'APS', Status: 'Permitted',
    Type: 'AC', MinVolt: 230, MaxVolt: 500,
    CapacityMW: 1200, EstYear: 2028, ACDC: 'AC',
    FromSub: 'Alpha', ToSub: 'Beta', StatesFull: 'AZ, NV',
    ISO_RTO: 'WECC', Length_mi: 185.7, Link: '',
  };

  it('shows project name as title', () => {
    expect(renderOgfPlanned(base)).toContain('Desert Wind Link');
  });

  it('defaults title to "Planned Transmission"', () => {
    expect(renderOgfPlanned({ ...base, Project: null })).toContain('Planned Transmission');
  });

  it('renders voltage range when min ≠ max', () => {
    const out = renderOgfPlanned(base);
    expect(out).toContain('230–500 kV');
  });

  it('renders single voltage when min = max', () => {
    const out = renderOgfPlanned({ ...base, MinVolt: 345, MaxVolt: 345 });
    expect(out).toContain('345 kV');
  });

  it('renders project link when provided', () => {
    const out = renderOgfPlanned({ ...base, Link: 'https://horizonenergy.org/project' });
    expect(out).toContain('Project page');
    expect(out).toContain('horizonenergy.org');
  });

  it('drops a non-http(s) project link', () => {
    const out = renderOgfPlanned({ ...base, Link: 'java\tscript:alert(1)' });
    expect(out).not.toContain('Project page');
    expect(out).not.toContain('alert');
  });

  it('renders OGF attribution footer', () => {
    expect(renderOgfPlanned(base)).toContain('Our Grid Future');
  });

  it('formats length to 1 decimal', () => {
    expect(renderOgfPlanned(base)).toContain('185.7 mi');
  });
});

// ─── westtec-lines renderer ───────────────────────────────────────────────────

describe('westtec-lines renderer', () => {
  const planned: Record<string, unknown> = {
    name: 'Boardman-Hemingway', dataset: 'planned', scenario: 'Base Case',
    upgrade_type: 'New Line', voltage_kv: 500, line_type: 'AC', length_mi: 62.3,
  };
  const identified: Record<string, unknown> = {
    name: 'Path C Uprate', dataset: 'identified', scenario: 'IDA',
    upgrade_type: 'Uprate', voltage_kv: 345, line_type: null, length_mi: 14.1,
  };

  it('shows project name as title', () => {
    expect(buildPopupHtml('westtec-lines', planned)).toContain('Boardman-Hemingway');
  });

  it('maps scenario code to human label', () => {
    expect(buildPopupHtml('westtec-lines', planned)).toContain('Planned Projects');
    expect(buildPopupHtml('westtec-lines', identified)).toContain('Deliverability (IDA)');
  });

  it('maps dataset to project type label', () => {
    expect(buildPopupHtml('westtec-lines', planned)).toContain('Planned project');
    expect(buildPopupHtml('westtec-lines', identified)).toContain('Identified upgrade');
  });

  it('renders voltage and length with units', () => {
    const out = buildPopupHtml('westtec-lines', planned);
    expect(out).toContain('500 kV');
    expect(out).toContain('62.3 mi');
  });

  it('renders length in the preferred distance unit', () => {
    setUnits({ distance: 'km' });
    expect(buildPopupHtml('westtec-lines', planned)).toContain('100.3 km');
  });

  it('renders length when the source value arrives as a string', () => {
    expect(buildPopupHtml('westtec-lines', { ...planned, length_mi: '62.3' })).toContain('62.3 mi');
  });

  it('omits line type row when null (identified rows)', () => {
    expect(buildPopupHtml('westtec-lines', identified)).not.toContain('Line type');
  });

  it('renders line type when present (planned rows)', () => {
    expect(buildPopupHtml('westtec-lines', planned)).toContain('AC');
  });
});

// ─── renderHifldNatgasPts() ───────────────────────────────────────────────────

describe('renderHifldNatgasPts', () => {
  it('shows facility name', () => {
    const out = renderHifldNatgasPts({ name: 'Compressor 1', fac_type: 'compressor_station', state: 'TX', status: 'active', operator: 'Kinder Morgan', detail: null });
    expect(out).toContain('Compressor 1');
  });

  it('falls back to type label when no name', () => {
    const out = renderHifldNatgasPts({ name: null, fac_type: 'lng_terminal', state: 'TX', status: null, operator: null, detail: null });
    expect(out).toContain('LNG Terminal');
  });
});

// ─── renderGeoHydroPts() ─────────────────────────────────────────────────────

describe('renderGeoHydroPts', () => {
  it('shows name and temperature', () => {
    const out = renderGeoHydroPts({ name: 'Hot Spring', temp_c: 180, state: 'NV', county: 'Nye', min_depth_m: null, max_depth_m: null, heat_mwt: null, reference: null });
    expect(out).toContain('Hot Spring');
    expect(out).toContain('356°F');
  });

  it('shows temperature in the source unit when preference is Celsius', () => {
    setUnits({ temp: 'C' });
    const out = renderGeoHydroPts({ name: 'Hot Spring', temp_c: 180, state: 'NV', county: 'Nye', min_depth_m: null, max_depth_m: null, heat_mwt: null, reference: null });
    expect(out).toContain('180°C');
  });

  it('renders depth range when both bounds present', () => {
    const out = renderGeoHydroPts({ name: null, min_depth_m: 200, max_depth_m: 800, temp_c: null, state: null, county: null, heat_mwt: null, reference: null });
    expect(out).toContain('656–2625 ft');
  });

  it('renders depth range in metres when preference is metric', () => {
    setUnits({ elevation: 'm' });
    const out = renderGeoHydroPts({ name: null, min_depth_m: 200, max_depth_m: 800, temp_c: null, state: null, county: null, heat_mwt: null, reference: null });
    expect(out).toContain('200–800 m');
  });

  it('renders single depth when only min present', () => {
    const out = renderGeoHydroPts({ name: null, min_depth_m: 300, max_depth_m: null, temp_c: null, state: null, county: null, heat_mwt: null, reference: null });
    expect(out).toContain('984 ft');
  });

  it('formats heat_mwt to 2 decimals', () => {
    const out = renderGeoHydroPts({ name: null, heat_mwt: 1.5, min_depth_m: null, max_depth_m: null, temp_c: null, state: null, county: null, reference: null });
    expect(out).toContain('1.50 MWt');
  });
});

// ─── renderBa() ──────────────────────────────────────────────────────────────

describe('renderBa', () => {
  it('shows BA name and stats', () => {
    const out = renderBa({ name: 'CAISO', state: 'CA', tot_cap: 50000, peak_ld: 30000, year: 2023, website: '' });
    expect(out).toContain('CAISO');
    expect(out).toContain('50,000 MW');
    expect(out).toContain('30,000 MW');
  });

  it('omits capacity when zero', () => {
    const out = renderBa({ name: 'BA', state: null, tot_cap: 0, peak_ld: 0, year: null, website: '' });
    expect(out).not.toContain('MW');
  });

  it('includes website link', () => {
    const out = renderBa({ name: 'BA', state: null, tot_cap: 0, peak_ld: 0, year: null, website: 'https://caiso.com' });
    expect(out).toContain('Website');
  });
});

// ─── renderRetail() ───────────────────────────────────────────────────────────

describe('renderRetail', () => {
  it('shows territory name and fields', () => {
    const out = renderRetail({ name: 'PG&E', type: 'IOU', state: 'CA', customers: 5000000, retail_mwh: 80000000, sumr_peak: 20000, ctrl_area: 'CAISO', website: '' });
    expect(out).toContain('PG&amp;E');
    expect(out).toContain('5,000,000');
  });
});

// ─── OSM Data Centers (osm-dc-circles) ────────────────────────────────────────

describe('Data Center popup (osm-dc-circles)', () => {
  const base = {
    name: 'Equinix DC5', operator: 'Equinix', website: '', addr_city: 'Ashburn',
    addr_state: 'Virginia', start_date: '2010', osm_type: 'way' as const, osm_id: 123456,
  };

  it('renders IM3 size when im3_sqft present and > 0', () => {
    const out = buildPopupHtml('osm-dc-circles', { ...base, im3_sqft: 158463 });
    expect(out).toContain('158,463 sq ft (IM3)');
  });

  it('renders IM3 size from a string value (CSV-built GeoJSON props are strings)', () => {
    const out = buildPopupHtml('osm-dc-circles', { ...base, im3_sqft: '103663' });
    expect(out).toContain('103,663 sq ft (IM3)');
  });

  it('omits size row when im3_sqft is an empty string', () => {
    const out = buildPopupHtml('osm-dc-circles', { ...base, im3_sqft: '' });
    expect(out).not.toContain('sq ft');
  });

  it('omits size row when im3_sqft is absent', () => {
    const out = buildPopupHtml('osm-dc-circles', { ...base });
    expect(out).not.toContain('sq ft');
  });

  it('omits size row when im3_sqft is 0', () => {
    const out = buildPopupHtml('osm-dc-circles', { ...base, im3_sqft: 0 });
    expect(out).not.toContain('sq ft');
  });

  it('renders site code when im3_ref present', () => {
    const out = buildPopupHtml('osm-dc-circles', { ...base, im3_ref: 'IAD69' });
    expect(out).toContain('Site code');
    expect(out).toContain('IAD69');
  });

  it('omits site code row when im3_ref absent', () => {
    const out = buildPopupHtml('osm-dc-circles', base);
    expect(out).not.toContain('Site code');
  });
});

// ─── OSM ID link ──────────────────────────────────────────────────────────────
// The link comes from the stable fid (osm_id × 10 + type digit): a property on
// GeoJSON layers, the tile feature id on vector archives. Archives built before
// ids carry osm_id and are linked as before.

describe('OSM ID link', () => {
  const href = (html: string | null) => html?.match(/openstreetmap\.org\/([a-z]+\/\d+)/)?.[1];
  const tl = OSM_TL_POPUP_IDS[0]!;

  it('decodes a native fid into the element type and id', () => {
    expect(href(buildPopupHtml('osm-substations-points-hv', { name: 'S' }, 4535892832))).toBe('way/453589283');
    expect(href(buildPopupHtml('osm-substations-polygons-fill', { name: 'S' }, 1233))).toBe('relation/123');
    expect(href(buildPopupHtml(tl, { name: 'L' }, 9872))).toBe('way/987');
  });

  it('prefers a fid property (GeoJSON layers) over the legacy columns', () => {
    const out = buildPopupHtml('osm-dc-circles', { name: 'D', fid: 1234561, osm_type: 'way', osm_id: 999 });
    expect(href(out)).toBe('node/123456');
  });

  it('falls back to osm_id on an archive built before ids, ignoring its feature id', () => {
    expect(href(buildPopupHtml('osm-substations-points-hv', { osm_id: '42' }, 7))).toBe('node/42');
    expect(href(buildPopupHtml(tl, { osm_id: 42 }))).toBe('way/42');
    expect(href(buildPopupHtml('osm-dc-circles', { osm_type: 'relation', osm_id: 5 }))).toBe('relation/5');
  });

  it('skips the link when neither names an OSM object', () => {
    expect(buildPopupHtml('osm-dc-circles', { name: 'D', osm_id: 5 })).not.toContain('OSM ID');
    expect(buildPopupHtml('osm-substations-points-hv', { name: 'S' }, 1234)).not.toContain('OSM ID');
    expect(buildPopupHtml('osm-substations-points-hv', { name: 'S' })).not.toContain('OSM ID');
  });
});

// ─── buildUserFeatureHtml() ───────────────────────────────────────────────────

describe('buildUserFeatureHtml', () => {
  it('uses name property as title', () => {
    const out = buildUserFeatureHtml({ name: 'My Marker', description: 'test', __uid: 'abc' });
    expect(out).toContain('My Marker');
  });

  it('falls back to Name, label, title', () => {
    expect(buildUserFeatureHtml({ Name: 'Alt Name' })).toContain('Alt Name');
    expect(buildUserFeatureHtml({ label: 'Lab' })).toContain('Lab');
    expect(buildUserFeatureHtml({ title: 'Tit' })).toContain('Tit');
  });

  it('uses "Feature" when no name field', () => {
    expect(buildUserFeatureHtml({})).toContain('Feature');
  });

  it('skips __uid and style fields', () => {
    const out = buildUserFeatureHtml({ __uid: 'abc', 'stroke-width': 2, fill: '#fff' });
    expect(out).not.toContain('__uid');
    expect(out).not.toContain('stroke-width');
  });

  it('renders extra properties as rows', () => {
    const out = buildUserFeatureHtml({ name: 'Pin', capacity: 500 });
    expect(out).toContain('capacity');
    expect(out).toContain('500');
  });
});

// ─── odin-outages-fill renderer ──────────────────────────────────────────────

describe('odin-outages-fill renderer', () => {
  it('renders utility rows with google search link when odin_utils present', () => {
    const out = buildPopupHtml('odin-outages-fill', {
      NAME: 'Sample County', STATE_NAME: 'Ohio',
      odin_out: 1234, odin_n: 2,
      odin_utils: [['AEP Ohio', 1000, 1, '2026-07-08T18:55:00+00:00'], ['Duke Energy', 234, 1, null]],
    });
    expect(out).toContain('google.com/search');
    expect(out).toContain('AEP Ohio');
    expect(out).toContain('Duke Energy');
    expect(out).toContain(encodeURIComponent('AEP Ohio power outage map'));
    // No "Since" column: min(start) across a utility's outages is a
    // worst-case time (1 customer out 8h dominates 1000 out 2min).
    expect(out).not.toContain('Since');
    expect(out).toContain('Total customers affected');
  });

  it('escapes HTML in utility name while still encoding the href', () => {
    const out = buildPopupHtml('odin-outages-fill', {
      NAME: 'Sample County', STATE_NAME: 'Ohio',
      odin_out: 100, odin_n: 1,
      odin_utils: [['<script>evil</script>', 100, 1]],
    });
    expect(out).not.toContain('<script>');
    expect(out).toContain('&lt;script&gt;');
    expect(out).toContain(encodeURIComponent('<script>evil</script> power outage map'));
  });

  it('renders county rows without utility breakdown when odin_utils absent', () => {
    const out = buildPopupHtml('odin-outages-fill', {
      NAME: 'Sample County', STATE_NAME: 'Ohio',
      odin_out: 500, odin_n: 3,
    });
    expect(out).toContain('Sample County, Ohio');
    expect(out).toContain('Customers affected');
    expect(out).toContain('500');
    expect(out).toContain('Active incidents');
    expect(out).not.toContain('google.com/search');
  });
});

// ─── buildPopupHtml() ─────────────────────────────────────────────────────────

describe('buildPopupHtml', () => {
  it('routes eia-gen-circles to EIA renderer', () => {
    const out = buildPopupHtml('eia-gen-circles', { plant_name: 'Test Plant', gen_status: 'existing' });
    expect(out).toContain('Test Plant');
  });

  it('routes every osm transmission style layer', () => {
    const ids = OSM_TL_POPUP_IDS;
    expect(ids.length).toBeGreaterThan(1);
    for (const id of ids) {
      const out = buildPopupHtml(id, { name: 'HV Line', nominal_kv: 345 });
      expect(out, id).toContain('HV Line');
      expect(out, id).toContain('345 kV');
    }
  });

  it('shows a voltage only where it is known', () => {
    for (const id of [...OSM_TL_POPUP_IDS, 'osm-substations-points-hv']) {
      expect(buildPopupHtml(id, { name: 'X', nominal_kv: -1 }), id).not.toContain('kV');
      expect(buildPopupHtml(id, { name: 'X', nominal_kv: '345' }), id).toContain('345 kV');
    }
  });

  it('routes a My Data copy stored under a voltage-band style layer id', () => {
    const out = buildPopupHtml('user-x', { name: 'Old Copy', nominal_kv: 345, __src: 'osm-transmission-lines-kv300-hv' });
    expect(out).toContain('Old Copy');
    expect(out).toContain('345 kV');
  });

  it('routes hifld-transmission-lines-hv with SUB_1/SUB_2', () => {
    const out = buildPopupHtml('hifld-transmission-lines-hv', { SUB_1: 'Alpha', SUB_2: 'Beta', VOLTAGE: 500 });
    expect(out).toContain('Alpha → Beta');
    expect(out).toContain('500 kV');
  });

  it('titles a HIFLD line by its picker name, or as a HIFLD line where it has none', () => {
    const rows = cases.picker.filter(r => r.layer.startsWith('hifld-transmission-lines-'));
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      const name = r.nameless ? t('popup.hifldTransmissionLine') : r.after;
      expect(buildPopupHtml(r.layer, r.properties), r.case).toContain(`<div class="popup-title truncate">${name}</div>`);
    }
  });

  it('routes ogf-planned-lines', () => {
    const out = buildPopupHtml('ogf-planned-lines', { Project: 'Horizon Link', Status: '', Link: '' });
    expect(out).toContain('Horizon Link');
  });

  it('routes hifld-natgas-interstate', () => {
    const out = buildPopupHtml('hifld-natgas-interstate', { name: 'Main Line', operator: 'TC Energy', pipe_type: 'interstate' });
    expect(out).toContain('Main Line');
  });

  it('routes nerc-fill', () => {
    const out = buildPopupHtml('nerc-fill', { sub_nm: 'WECC', code: 'WECC', region: 'West', website: '' });
    expect(out).toContain('WECC');
  });

  it('routes ba-fill', () => {
    const out = buildPopupHtml('ba-fill', { name: 'SPP', state: null, tot_cap: 0, peak_ld: 0, year: null, website: '' });
    expect(out).toContain('SPP');
  });

  it('routes user- prefix to user feature renderer', () => {
    const out = buildPopupHtml('user-layer-123', { name: 'Drawn Point' });
    expect(out).toContain('Drawn Point');
  });

  it('returns null for unknown layer', () => {
    expect(buildPopupHtml('unknown-layer', {})).toBeNull();
  });

  it('routes countries-fill', () => {
    const out = buildPopupHtml('countries-fill', { name: 'Canada', iso_a3: 'CAN' });
    expect(out).toContain('Canada');
    expect(out).toContain('CAN');
  });

  it('routes admin1-fill and degrades gracefully when country is missing', () => {
    const out = buildPopupHtml('admin1-fill', { name: 'Ontario', iso_a3: 'CAN' });
    expect(out).toContain('Ontario');
    expect(out).not.toContain('undefined');
    expect(out).not.toContain('null');
  });

  it('routes us-states-fill', () => {
    const out = buildPopupHtml('us-states-fill', { name: 'Texas', stusps: 'TX', geoid: '48' });
    expect(out).toContain('Texas');
    expect(out).toContain('TX');
  });

  it('routes us-counties-fill with state name appended to title', () => {
    const out = buildPopupHtml('us-counties-fill', { NAME: 'Harris', STATE_NAME: 'Texas', GEOID: '48201' });
    expect(out).toContain('Harris, Texas');
    expect(out).toContain('48201');
  });

  it('routes us-zcta-fill and preserves the leading zero in zcta5', () => {
    const out = buildPopupHtml('us-zcta-fill', { zcta5: '00501' });
    expect(out).toContain('00501');
    expect(out).toContain('not the same as ZIP codes');
  });

  it('routes wildfire-smoke-fill by its real MapLibre layer id', () => {
    const out = buildPopupHtml('wildfire-smoke-fill', {
      density: 'Medium', satellite: 'MODIS', start_dt: '2026-07-15', end_dt: '2026-07-18',
    });
    expect(out).toContain('Smoke Plume');
    expect(out).toContain('Medium');
    expect(out).toContain('MODIS');
    expect(out).toContain('2026-07-15');
  });
});

// ─── fema-nri-fill renderer ──────────────────────────────────────────────────

describe('fema-nri-fill renderer', () => {
  beforeEach(() => { state.nriHazard = 'RISK'; });

  it('renders the selected hazard rating with its percentile', () => {
    state.nriHazard = 'WFIR';
    const out = buildPopupHtml('fema-nri-fill', {
      NAME: 'Butte', STATE_NAME: 'California',
      nri_r: 5, nri_s: 99.71, nri_cr: 4, nri_cs: 96.2,
    });
    expect(out).toContain('Butte, California');
    expect(out).toContain('Wildfire');
    expect(out).toContain('Very High (99.7 national percentile)');
    expect(out).toContain('Overall Risk');
    expect(out).toContain('Relatively High (96.2 national percentile)');
    expect(out).toContain('not endorsed by FEMA');
  });

  it('does not repeat the composite row when the composite is selected', () => {
    const out = buildPopupHtml('fema-nri-fill', { NAME: 'X', nri_r: 3, nri_s: 50, nri_cr: 3, nri_cs: 50 });
    expect(out?.match(/Overall Risk/g)).toHaveLength(1);
  });

  it('shows no percentile beside an Insufficient Data rating', () => {
    const out = buildPopupHtml('fema-nri-fill', { NAME: 'X', nri_r: 6, nri_s: 12.3, nri_cr: 6, nri_cs: 12.3 });
    expect(out).toContain('Insufficient data');
    expect(out).not.toContain('12.3');
  });

  it('localises the percentile and footer', async () => {
    await loadDictionary('es');
    setLocale('es');
    try {
      const out = buildPopupHtml('fema-nri-fill', { NAME: 'X', nri_r: 5, nri_s: 99.71, nri_cr: 5, nri_cs: 99.71 });
      expect(out).toContain('Muy alto (percentil nacional 99.7)');
      expect(out).toContain('sin el respaldo de FEMA');
    } finally {
      setLocale('en');
    }
  });

  it('renders nothing for an unlit county (hazard not applicable)', () => {
    expect(buildPopupHtml('fema-nri-fill', { NAME: 'X', nri_r: null })).toBe('');
  });
});

// ─── data center moratoriums ─────────────────────────────────────────────────

describe('buildPopupHtml inherited keys', () => {
  it('resolves no renderer for an Object.prototype key', () => {
    expect(buildPopupHtml('__proto__', {})).toBeNull();
    expect(buildPopupHtml('constructor', {})).toBeNull();
    expect(() => buildPopupHtml('user-x', { __src: '__proto__', name: 'n' })).not.toThrow();
  });
});

describe('dc-moratoriums popup', () => {
  const items = JSON.stringify([
    { name: 'Mesa County', type: 'temporary moratorium', status: 'active', cls: 'active',
      adopted: '2026-09-30', expires: '2027-09-30', summary: '<b>1-year</b> pause',
      src: ['https://example.org/a', 'javascript:alert(1)'], verify: true },
  ]);
  const history = JSON.stringify([{ date: '2026-09-30', event: 'adopted', name: 'Mesa County' }]);

  it('lists each measure with dates, escaped summary and only http(s) sources', () => {
    state.liveFcMeta['dc-moratoriums'] = { generated_utc: '2026-10-04' };
    const html = buildPopupHtml('dcm-county-fill', { name: 'Mesa County, CO', items, history });
    expect(html).toContain('Mesa County, CO');
    expect(html).toContain('2027-09-30');
    expect(html).toContain('&lt;b&gt;1-year&lt;/b&gt;');
    expect(html).toContain('https://example.org/a');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('unconfirmed');
    expect(html).toContain('as of 2026-10-04');
  });

  it('renders the same for points and states, and survives malformed JSON', () => {
    expect(buildPopupHtml('dcm-points', { name: 'X', items, history })).toContain('Recent changes');
    expect(buildPopupHtml('dcm-state-fill', { name: 'Texas', items: '{bad', history: null })).toContain('Texas');
  });

  it('renders a utility service area with every measure of that utility', () => {
    const util = JSON.stringify([
      { name: 'Chelan County PUD', type: 'temporary moratorium', status: 'replaced', cls: 'ended', adopted: '2018-03-19', level: 'utility' },
      { name: 'Chelan County PUD', type: 'temporary moratorium', status: 'lifted', cls: 'ended', adopted: '2014-06-01', level: 'utility' },
    ]);
    const props = { kind: 'utility', name: 'Chelan County PUD, WA', items: util, history: '[]' };
    const html = buildPopupHtml('dcm-utility-fill', props);
    expect(html).toContain('Chelan County PUD, WA');
    expect(html).toContain('2018-03-19');
    expect(html).toContain('2014-06-01');
  });
});

describe('withRelativeDate', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 9, 6, 15, 0)); });
  afterEach(() => { vi.useRealTimers(); });

  it('counts days, then months, then years from today', () => {
    expect(withRelativeDate('2026-09-30')).toBe('2026-09-30 (6 days ago)');
    expect(withRelativeDate('2026-10-06')).toBe('2026-10-06 (today)');
    expect(withRelativeDate('2026-10-07')).toBe('2026-10-07 (tomorrow)');
    expect(withRelativeDate('2027-09-30')).toBe('2027-09-30 (in 12 months)');
    expect(withRelativeDate('2024-01-15')).toBe('2024-01-15 (3 years ago)');
  });

  it('passes through missing or non-ISO values', () => {
    expect(withRelativeDate(undefined)).toBeUndefined();
    expect(withRelativeDate('2026')).toBe('2026');
  });

  it('renders nothing for a non-string date, and the popup still renders', () => {
    expect(withRelativeDate(20260930)).toBeUndefined();
    const items = JSON.stringify([{ name: 'X', cls: 'toString', adopted: 20260930, expires: ['2027'] }]);
    const html = buildPopupHtml('dcm-points', { name: 'X', items, history: '[]' });
    expect(html).toContain('X');
    expect(html).toContain('#9ca3af');
  });

  it('shows both offsets in the moratorium popup', () => {
    const items = JSON.stringify([{ name: 'X', cls: 'active', adopted: '2026-09-30', expires: '2027-09-30' }]);
    const html = buildPopupHtml('dcm-points', { name: 'X', items, history: '[]' });
    expect(html).toContain('6 days ago');
    expect(html).toContain('in 12 months');
  });
});

// ─── OSM ID link ─────────────────────────────────────────────────────────────

describe('OSM ID link', () => {
  it('links a known osm_type', () => {
    expect(buildPopupHtml('osm-dc-circles', { osm_type: 'way', osm_id: 7 }))
      .toContain('https://www.openstreetmap.org/way/7');
  });

  it('omits the link for any other osm_type', () => {
    const out = buildPopupHtml('osm-dc-circles', { osm_type: 'node" onmouseover="alert(1)', osm_id: 7 });
    expect(out).not.toContain('openstreetmap.org');
    expect(out).not.toContain('onmouseover');
  });
});

// ─── Review fixes: dates, alerts, moratorium lists, user data ────────────────

describe('popup edge cases', () => {
  it('shows an unparseable alert time as given', () => {
    const out = buildPopupHtml('nws-alerts-fill', { event: 'Flood Warning', onset: 'garbage' });
    expect(out).toContain('garbage');
    expect(out).not.toContain('Invalid Date');
  });

  it('omits a missing severity beside the urgency', () => {
    const out = buildPopupHtml('nws-alerts-fill', { event: 'Flood Warning', urgency: 'Immediate' })!;
    expect(out).toContain('(Immediate)');
    expect(out).not.toContain('undefined');
  });

  it('opens a moratorium popup whatever shape its JSON lists have', () => {
    for (const items of ['null', '{}', '[null, 3]', '[{"name":"M","src":"https://x"}]']) {
      expect(() => buildPopupHtml('dcm-points', { name: 'X', items, history: '"x"' })).not.toThrow();
    }
  });

  it('translates the default OSM plant title in the active locale', async () => {
    const en = buildPopupHtml('osm-plant-icons', {});
    await loadDictionary('es');
    setLocale('es');
    try {
      expect(buildPopupHtml('osm-plant-icons', {})).not.toBe(en);
    } finally {
      setLocale('en');
    }
  });

  it('keeps zeros and raw column names in a user feature popup', () => {
    const out = buildUserFeatureHtml({ name: 'Site', capacity_mw: 0, 'popup.fuel': 'coal' });
    expect(out).toContain('capacity_mw');
    expect(out).toContain('>0<');
    expect(out).toContain('popup.fuel');
  });
});

// ─── linked-service features ─────────────────────────────────────────────────

describe('buildServiceFeatureHtml', () => {
  const svc = { title: '<b>Svc</b>', credit: 'Agency & <i>co</i>' };

  it('escapes every key, value, the title and the credit', () => {
    const html = buildServiceFeatureHtml(svc, { '<img src=x onerror=alert(1)>': '<script>x</script>', n: 5 });
    expect(html).not.toMatch(/<(img|script|b|i)\b/);
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
    expect(html).toContain('&lt;b&gt;Svc&lt;/b&gt;');
    expect(html).toContain('Agency &amp; &lt;i&gt;co&lt;/i&gt;');
  });

  it('caps at 30 properties of 200 characters and says how many were left out', () => {
    const p = Object.fromEntries(Array.from({ length: 35 }, (_, i) => [`f${i}`, 'v'.repeat(500)]));
    const html = buildServiceFeatureHtml(svc, p);
    expect(html.match(/popup-key/g)).toHaveLength(30);
    expect(html).not.toContain('v'.repeat(200));
    expect(html).toContain('v'.repeat(199) + '…');
    expect(html).toContain('5 more fields not shown');
  });

  it('shows only the rows a library entry names, formatted and escaped', () => {
    const html = buildServiceFeatureHtml(svc, { OBJECTID: 7, type: 'WF', pct: 0, erc: 96.4, name: '<img src=x>', out: null }, [
      { field: 'name', label: 'Name' }, { field: 'type', label: 'Type', values: { WF: 'Wildfire' } },
      { field: 'pct', label: 'Contained', format: 'percent' }, { field: 'erc', label: 'Dryness', format: 'round' },
      { field: 'out', label: 'Out', format: 'date' },
    ]);
    expect(html).toContain('&lt;img src=x&gt;');
    expect(html).toContain('Wildfire');
    expect(html).toContain('>0%<');
    expect(html).toContain('>96<');
    expect(html).not.toMatch(/OBJECTID|>Out<|<img/);
  });

  it('is what a click on a service layer renders', () => {
    state.services = [{ id: 'my-svc', kind: 'geojson', url: 'https://a.gov/x.geojson', host: 'a.gov', title: 'Mine',
      credit: 'A', visible: true, style: { kind: 'fill', color: '#ff0000', opacity: 1 } }];
    expect(buildPopupHtml('svc-my-svc-fill', { a: 1 })).toContain('Mine');
    expect(buildPopupHtml('svc-other-fill', { a: 1 })).toBeNull();
    state.services = [];
  });
});

describe('renderGridNode', () => {
  it('folds the fuel and interchange tables into closed details with their row counts', () => {
    const html = renderGridNode({
      id: 'A40', name: 'Area 40 · Northwest', load: 100, gen: 120, net: 20, members: '["BPAT","PACW"]',
      fuels: '[["hydro",80],["wind",40]]', ties: '[{"with":"A65","mw":30,"mine":30,"theirs":28},{"with":"A60","mw":-10,"mine":null,"theirs":-10},{"with":"A50","mw":5,"mine":5,"theirs":5}]',
    });
    const blocks = html.split('<details class="popup-row">').slice(1);
    expect(blocks).toHaveLength(2);
    expect(html).not.toContain('<details open');
    expect(blocks[0]).toMatch(/^<summary>[^<]*\(2\)<\/summary><table/);
    expect(blocks[0].split('</details>')[0].match(/<tr>/g)).toHaveLength(3);
    expect(blocks[1]).toMatch(/^<summary>[^<]*\(3\)<\/summary><table/);
    expect(blocks[1].split('</details>')[0].match(/<tr>/g)).toHaveLength(4);
  });
  it('names zones, never their ids, in the title, the ties and the arrow', () => {
    const node = renderGridNode({
      id: 'Z-AZ', name: 'Arizona · Southwest', members: '["SRP"]', fuels: '[]',
      ties: '[{"with":"Z-CAL","mw":30,"mine":30,"theirs":28}]',
    });
    const edge = renderGridEdge({ from: 'Z-AZ', to: 'Z-CAL', mw: 30, a: 30, b: 28 });
    expect(node).toContain('Arizona · Southwest');
    expect(node).toContain('→ CAL');
    expect(edge).toContain('Arizona → CAL');
    expect(edge).toContain('As reported by CAL');
    expect(node + edge).not.toContain('Z-');
  });
  it('adds the off-area reason, escaped, only for a gridOps.offArea key', () => {
    const base = { id: 'GRID', name: 'Gridforce', load: 1, gen: 2, net: 1, members: '[]', fuels: '[]', ties: '[]' };
    expect(renderGridNode({ ...base, offArea: 'gridOps.offArea.GRID' })).toContain('Not in any WECC area');
    expect(renderGridNode({ ...base, offArea: '<b>x</b>' })).not.toContain('<b>x</b>');
    expect(renderGridNode({ ...base, offArea: '' })).not.toContain('Not in any WECC area');
  });
});
