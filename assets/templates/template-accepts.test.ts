// What a page-owned template accepts: arguments checked against the catalogue
// and the layer's roles (refusals list what each slot takes and the templates
// that fit), defaults from roles and the view, formChoices and the params a
// card keeps.
// Deps: template-accepts.js over the real catalogue, registry and roles;
//       template-params.js (KEPT_PARAMS), state.js.

import { describe, it, expect, beforeEach, beforeAll, afterAll } from 'vitest';
import { validateTemplateArgs, formChoices, renderParams, coverageArea } from './template-accepts.js';
import { templateById, templatesFor } from './catalogue.js';
import { KEPT_PARAMS } from './template-params.js';
import { state } from '../state.js';

beforeEach(() => {
  state.area = null;
  state.where = {};
  state.layerVisibility = {};
});

const refusal = (args: unknown) => { const r = validateTemplateArgs(args); return r.ok ? '' : r.reason; };

describe('validateTemplateArgs', () => {
  it('refuses unknown arguments, templates and layers, listing what exists', () => {
    expect(refusal({ template: 'composition', layer: 'eia-generators', colour: 'red' })).toMatch(/unknown argument "colour".*template, layer/);
    expect(refusal({ template: 'pie', layer: 'eia-generators' })).toMatch(/unknown template "pie".*composition.*templates that fit "eia-generators": composition, ranking, distribution, timeline, buildout-map, flow, density/);
    expect(refusal({ template: 'composition', layer: 'wind-speed' })).toMatch(/"wind-speed" takes no template: templates read .*eia-generators/);
    expect(refusal({ template: 'constructor', layer: 'eia-generators' })).toMatch(/unknown template/);
  });

  it('refuses a template that is not built yet, suggesting the ready ones that fit', () => {
    expect(refusal({ template: 'hierarchy', layer: 'eia-generators' })).toBe('"hierarchy" is not available yet; templates that fit "eia-generators": composition, ranking, distribution, timeline, buildout-map, flow, density, compare-regions, points-per-polygon, pies-per-region');
  });

  it('refuses a template whose signature the layer cannot fill', () => {
    expect(refusal({ template: 'density', layer: 'osm-transmission-lines' }))
      .toBe('"density" does not fit "osm-transmission-lines": it draws point or polygon layers and "osm-transmission-lines" is a line layer; templates that fit "osm-transmission-lines": composition, ranking, distribution, flow, lines-by-class, compare-regions, points-per-polygon, pies-per-region');
  });

  it('a field of the wrong role names its role and lists what the slot takes', () => {
    const r = refusal({ template: 'composition', layer: 'eia-generators', by: 'plant_name' });
    expect(r).toMatch(/^"plant_name" is a label on "eia-generators", which composition cannot use as by: by takes energy_source \(category, legend fuel\)/);
    expect(r).not.toMatch(/states \(region\)/);     // composition's C slot takes no region list
    expect(refusal({ template: 'composition', layer: 'eia-generators', by: 'nope' })).toMatch(/"eia-generators" has no field "nope"/);
    expect(refusal({ template: 'density', layer: 'eia-generators', by: 'energy_source' })).toBe('"density" takes no by');
    expect(refusal({ template: 'composition', layer: 'hifld-substations', measure: 'max_kv' }))
      .toMatch(/"max_kv" is a level, not an amount: use it as by instead\): measure takes count$/);
  });

  it('distribution takes buckets (5-40) and keeps them for a re-run', () => {
    const base = { template: 'distribution', layer: 'eia-generators' };
    expect(refusal({ ...base, buckets: 4 })).toMatch(/buckets must be a whole number from 5 to 40/);
    expect(refusal({ ...base, buckets: 41 })).toMatch(/buckets must be a whole number from 5 to 40/);
    expect(refusal({ ...base, buckets: 7.5 })).toMatch(/buckets/);
    const v = validateTemplateArgs({ ...base, buckets: 10 });
    expect(v.ok && renderParams(v.result).buckets).toBe(10);
    const d = validateTemplateArgs(base);
    expect(d.ok && 'buckets' in renderParams(d.result)).toBe(false);
  });

  it('checks top, title, area and where', () => {
    const base = { template: 'composition', layer: 'eia-generators' };
    expect(refusal({ ...base, top: 2 })).toMatch(/top must be a whole number from 3 to 30/);
    expect(refusal({ ...base, buckets: 10 })).toMatch(/takes no buckets/);
    expect(refusal({ ...base, top: 4.5 })).toMatch(/top/);
    expect(refusal({ ...base, title: 'x'.repeat(121) })).toMatch(/title/);
    expect(refusal({ ...base, title: 'a\nb' })).toMatch(/title/);
    expect(refusal({ ...base, area: { kind: 'states', codes: ['ZZZ'] } })).not.toBe('');
    expect(refusal({ ...base, where: [{ field: 'nope', op: '==', value: 1 }] })).not.toBe('');
    expect(refusal({ template: 'lines-by-class', layer: 'osm-transmission-lines', area: { kind: 'states', codes: ['TX'] } }))
      .toMatch(/tiled layer: lines-by-class covers the current view only/);
  });

  it('defaults: a facet-linked category, the first additive measure (else length / area, else count), top 10', () => {
    const eia = validateTemplateArgs({ template: 'composition', layer: 'eia-generators' });
    expect(eia.ok && { by: eia.result.by, measure: eia.result.measure, top: eia.result.top }).toEqual({ by: 'energy_source', measure: 'nameplate_mw', top: 10 });
    const lines = validateTemplateArgs({ template: 'composition', layer: 'osm-transmission-lines' });
    expect(lines.ok && [lines.result.by, lines.result.measure]).toEqual(['nominal_kv', 'length_km']);
    const subs = validateTemplateArgs({ template: 'composition', layer: 'hifld-substations' });
    expect(subs.ok && [subs.result.by, subs.result.measure]).toEqual(['max_kv', 'count']);
    const dc = validateTemplateArgs({ template: 'composition', layer: 'osm-datacenters' });
    expect(dc.ok && dc.result.by).toBe('operator');                  // no facet: the first category
  });

  it("defaults area to the view's Area on a GeoJSON layer it reaches, never on a tiled one; where to the layer's conditions", () => {
    state.area = { kind: 'states', codes: ['TX'] };
    state.where = { 'eia-generators': [{ field: 'nameplate_mw', op: '>=', value: 100 }] };
    const eia = validateTemplateArgs({ template: 'composition', layer: 'eia-generators' });
    expect(eia.ok && [eia.result.area, eia.result.where]).toEqual([state.area, state.where['eia-generators']]);
    const lines = validateTemplateArgs({ template: 'lines-by-class', layer: 'osm-transmission-lines' });
    expect(lines.ok && lines.result.area).toBeNull();
    // A columns-file layer reads the whole dataset: it takes the Area (given or the view's), and formChoices says so.
    const col = validateTemplateArgs({ template: 'composition', layer: 'osm-transmission-lines' });
    expect(col.ok && col.result.area).toEqual(state.area);
    const given = validateTemplateArgs({ template: 'composition', layer: 'osm-transmission-lines', area: { kind: 'states', codes: ['NM'] } });
    expect(given.ok && given.result.area).toEqual({ kind: 'states', codes: ['NM'] });
    const tpl = (id: string) => templateById(id)!;
    expect(formChoices(tpl('composition'), 'osm-transmission-lines')!.tiled).toBe(false);
    expect(formChoices(tpl('lines-by-class'), 'osm-transmission-lines')!.tiled).toBe(true);
    const none = validateTemplateArgs({ template: 'composition', layer: 'eia-generators', area: null, where: [] });
    expect(none.ok && [none.result.area, none.result.where]).toEqual([null, []]);
  });

  it('renderParams keeps area null and the where actually used, so a Re-run reproduces the card after the view changes', () => {
    state.where = { 'eia-generators': [{ field: 'nameplate_mw', op: '>=', value: 100 }] };
    const r = validateTemplateArgs({ template: 'composition', layer: 'eia-generators' });
    if (!r.ok) throw new Error(r.reason);
    const kept = renderParams(r.result);
    expect(kept).toMatchObject({ area: null, where: [{ field: 'nameplate_mw', op: '>=', value: 100 }] });
    // The view moves on: a TX Area and no conditions. The kept params still read the whole layer at ≥ 100 MW.
    state.area = { kind: 'states', codes: ['TX'] };
    state.where = {};
    const again = validateTemplateArgs({ ...kept, template: 'composition', layer: 'eia-generators' });
    expect(again.ok && [again.result.area, again.result.where]).toEqual([null, [{ field: 'nameplate_mw', op: '>=', value: 100 }]]);
    // No conditions at all is kept as [] (not picked up from the view later).
    const bare = validateTemplateArgs({ template: 'composition', layer: 'eia-generators', area: null });
    expect(bare.ok && renderParams(bare.result).where).toEqual([]);
    state.where = { 'eia-generators': [{ field: 'nameplate_mw', op: '>=', value: 5 }] };
    const rerun = validateTemplateArgs({ ...(bare.ok ? renderParams(bare.result) : {}), template: 'composition', layer: 'eia-generators' });
    expect(rerun.ok && rerun.result.where).toEqual([]);
  });

  it('renderParams round-trips through the validator', () => {
    const r = validateTemplateArgs({ template: 'composition', layer: 'eia-generators', by: 'gen_status', top: 5, title: 'Mine' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const again = validateTemplateArgs({ ...renderParams(r.result), template: 'composition', layer: 'eia-generators' });
    expect(again.ok && renderParams(again.result)).toEqual(renderParams(r.result));
  });

  it('refuses the wave-2 params on a template whose params do not list them', () => {
    const base = { template: 'composition', layer: 'eia-generators' };
    expect(refusal({ ...base, split: 'states' })).toBe('"composition" takes no split; split is for flow, compare-regions, pies-per-region');
    expect(refusal({ ...base, layer2: 'hifld-substations' })).toBe('"composition" takes no layer2');
    expect(refusal({ ...base, where2: [] })).toBe('"composition" takes no where2');
    expect(refusal({ ...base, within: 5 })).toBe('"composition" takes no within');
    expect(refusal({ template: 'density', layer: 'eia-generators', split: 'states' })).toBe('"density" takes no split; split is for flow, compare-regions, pies-per-region');
  });

  describe('wave-2 params (on catalogue entries made ready for the test)', () => {
    const SOURCE = { kind: 'vega' as const, load: async () => () => ({}) };
    const WAVE2 = ['compare-regions', 'flow', 'nearest', 'distribution'];
    const made: { ready: boolean; source?: unknown }[] = [];
    beforeAll(() => {
      for (const id of WAVE2) {
        const d = templateById(id)! as { ready: boolean; source?: unknown };
        made.push({ ...d });
        Object.assign(d, { ready: true, source: SOURCE });
      }
    });
    afterAll(() => {
      WAVE2.forEach((id, i) => Object.assign(templateById(id)!, made[i]));
    });

    it('split: a field of its slot other than by; a malformed or wrong-role one lists what it takes', () => {
      const cr = { template: 'compare-regions', layer: 'eia-generators' };
      const d = validateTemplateArgs(cr);
      expect(d.ok && [d.result.by, d.result.split]).toEqual(['energy_source', 'states']);
      expect(refusal({ ...cr, split: 7 })).toMatch(/^split must be a field name: split takes states \(region\)/);
      expect(refusal({ ...cr, split: 'gen_status' })).toMatch(/"gen_status" is a category on "eia-generators", which compare-regions cannot use as split: split takes states/);
      expect(refusal({ ...cr, split: 'nope' })).toMatch(/"eia-generators" has no field "nope"/);
      const nerc = validateTemplateArgs({ ...cr, split: 'nerc' });
      expect(nerc.ok && nerc.result.split).toBe('nerc');
      // flow: split may be a category or a region, never the by field.
      expect(refusal({ template: 'flow', layer: 'eia-generators', by: 'energy_source', split: 'energy_source' }))
        .toMatch(/^split must be another field than by \("energy_source"\)/);
      const flow = validateTemplateArgs({ template: 'flow', layer: 'eia-generators', split: 'sector_name' });
      expect(flow.ok && [flow.result.by, flow.result.split]).toEqual(['energy_source', 'sector_name']);
    });

    it("split defaults to the Area's own field when the template takes it", () => {
      const r = validateTemplateArgs({ template: 'compare-regions', layer: 'eia-generators', area: { kind: 'ba', codes: ['ERCO', 'CISO'] } });
      expect(r.ok && r.result.split).toBe('ba');
    });

    it('layer2: a queryable GeoJSON point layer other than layer; where2 through the link validator', () => {
      const nb = { template: 'nearest', layer: 'osm-datacenters' };
      const d = validateTemplateArgs(nb);
      expect(d.ok && [d.result.layer2, d.result.where2, d.result.within]).toEqual(['hifld-substations', [], 16.1]);
      expect(refusal({ ...nb, layer2: 'osm-substations-points' })).toMatch(/^"osm-substations-points" is a tiled layer: .*layer2 takes .*hifld-substations/);
      expect(refusal({ ...nb, layer2: 'hifld-transmission-lines' })).toMatch(/is a line layer and layer2 takes point layers/);
      expect(refusal({ ...nb, layer2: 'osm-datacenters' })).toMatch(/^layer2 must be another layer than layer/);
      expect(refusal({ ...nb, layer2: 'wind-speed' })).toMatch(/^"wind-speed" takes no template: layer2 takes/);
      expect(refusal({ ...nb, layer2: 3 })).toMatch(/^layer2 must be a layer id/);
      expect(refusal({ ...nb, where2: [{ field: 'nope', op: '=', value: 1 }] })).toMatch(/^where2: /);
      expect(refusal({ ...nb, where2: 'x' })).toMatch(/^where2: /);
      const kv = [{ field: 'max_kv', op: '>=' as const, value: 230 }];
      const ok = validateTemplateArgs({ ...nb, where2: kv });
      expect(ok.ok && ok.result.where2).toEqual(kv);
      state.where = { 'hifld-substations': kv };
      const cur = validateTemplateArgs(nb);
      expect(cur.ok && cur.result.where2).toEqual(kv);
    });

    it('within: km from 0.1 to 500', () => {
      const nb = { template: 'nearest', layer: 'osm-datacenters' };
      for (const bad of [0, 0.05, 501, '5', Number.NaN]) expect(refusal({ ...nb, within: bad }), String(bad)).toMatch(/^within must be a distance in km from 0.1 to 500/);
      const r = validateTemplateArgs({ ...nb, within: 3.2 });
      expect(r.ok && r.result.within).toBe(3.2);
    });

    it('renderParams keeps split, layer2, where2 and within, and round-trips', () => {
      for (const args of [
        { template: 'compare-regions', layer: 'eia-generators', split: 'nerc' },
        { template: 'nearest', layer: 'osm-datacenters', layer2: 'eia-generators', within: 2 },
      ]) {
        const r = validateTemplateArgs(args);
        if (!r.ok) throw new Error(r.reason);
        const kept = renderParams(r.result);
        expect(Object.keys(kept).every(k => KEPT_PARAMS.includes(k))).toBe(true);
        const again = validateTemplateArgs({ ...kept, template: args.template, layer: args.layer });
        expect(again.ok && renderParams(again.result)).toEqual(kept);
      }
      const n = validateTemplateArgs({ template: 'nearest', layer: 'osm-datacenters' });
      expect(n.ok && renderParams(n.result)).toMatchObject({ layer2: 'hifld-substations', where2: [], within: 16.1 });
    });

    it('nearest: a world layer beside a US-only layer2 reads the US unless an area is given', () => {
      const USA = { kind: 'countries', codes: ['USA'] };
      expect(coverageArea('osm-datacenters', 'hifld-substations')).toEqual(USA);
      expect(coverageArea('osm-datacenters', 'eia-generators')).toEqual(USA);
      expect(coverageArea('eia-generators', 'hifld-substations')).toBeNull();   // a US layer needs no cut
      const n = validateTemplateArgs({ template: 'nearest', layer: 'osm-datacenters' });
      expect(n.ok && n.result.area).toEqual(USA);
      expect(n.ok && renderParams(n.result).area).toEqual(USA);
      const whole = validateTemplateArgs({ template: 'nearest', layer: 'osm-datacenters', area: null });
      expect(whole.ok && whole.result.area).toBeNull();
      const fr = { kind: 'countries' as const, codes: ['FRA'] };
      const frv = validateTemplateArgs({ template: 'nearest', layer: 'osm-datacenters', area: fr });
      expect(frv.ok && frv.result.area).toEqual(fr);
      state.area = { kind: 'states', codes: ['TX'] };
      const tx = validateTemplateArgs({ template: 'nearest', layer: 'osm-datacenters' });
      expect(tx.ok && tx.result.area).toEqual(state.area);   // the view's Area wins
      const us = validateTemplateArgs({ template: 'nearest', layer: 'eia-generators' });
      expect(us.ok && us.result.area).toEqual(state.area);
      state.area = null;
      const usAll = validateTemplateArgs({ template: 'nearest', layer: 'eia-generators' });
      expect(usAll.ok && usAll.result.area).toBeNull();
    });

    it('formChoices offers split fields and layer2 layers', () => {
      const f = formChoices(templateById('compare-regions')!, 'eia-generators')!;
      expect(f.split.map(x => x.name)).toContain('nerc');
      expect(f.layer2).toEqual([]);
      const n = formChoices(templateById('nearest')!, 'osm-datacenters')!;
      expect(n.layer2).toContain('hifld-substations');
      expect(n.layer2).not.toContain('osm-substations-points');
      expect(n.layer2).not.toContain('osm-datacenters');
    });
  });

  it('templatesFor lists the ready templates a layer fits', () => {
    expect(templatesFor('osm-transmission-lines').map(d => d.id)).toEqual(expect.arrayContaining(['composition', 'ranking']));
    expect(templatesFor('wind-speed')).toEqual([]);
  });
});
