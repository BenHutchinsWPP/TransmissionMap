// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { createExpression } from '@maplibre/maplibre-gl-style-spec';
import { planGridOps } from '../layers/map-layers-load.js';
import { buildHour, tieLines, arc, arrowAt, sizeScale, numbersShown, nodeLabel, OFF_AREA, BAS, GROUP_BYS, WECC_AREAS, WECC_ZONES, SOURCE_FUEL, ZONE_COLORS, zoneShading, zoneKey, type HourData, type BaHour, type Tie, type ZoneShapes } from './ba-graph.js';
import shapes from '../../src/registry/wecc-zones.json';
import { FUEL_LEGEND } from '../../src/colors/fuel.js';

const ba = (load: number | null, gen: number | null, net: number | null, fuels: Record<string, number> = {}): BaHour =>
  ({ load, gen, net, fuels });

function hour(bas: Record<string, BaHour>, pairs: [string, string, number][]): HourData {
  return { at: 0, bas: new Map(Object.entries(bas)), pairs: pairs.map(([b, adj, mw]) => ({ ba: b, adj, mw })) };
}

const props = <T>(fc: GeoJSON.FeatureCollection<GeoJSON.Geometry, T>, key: keyof T, value: unknown) =>
  fc.features.find(f => f.properties[key] === value)?.properties;

describe('buildHour', () => {
  it('averages the two sides of a tie and points the edge from the exporter', () => {
    // BPAT says it sends PGE 1,800; PGE says it takes 2,600 from BPAT.
    const { edges } = buildHour(hour({ BPAT: ba(6800, 13750, 6950), PGE: ba(3900, 2800, -1100) },
      [["BPAT", "PGE", 1800], ["PGE", "BPAT", -2600]]), "ba");
    expect(edges.features).toHaveLength(1);
    expect(edges.features[0].properties).toEqual({ from: "BPAT", to: "PGE", mw: 2200, a: 1800, b: 2600 });
  });

  it('keeps the exporter as `from` when the alphabetically later BA exports', () => {
    const { edges } = buildHour(hour({ AZPS: ba(1, 1, 1), CISO: ba(1, 1, 1) },
      [["CISO", "AZPS", -457], ["AZPS", "CISO", 591]]), "ba");
    expect(edges.features[0].properties).toEqual({ from: "AZPS", to: "CISO", mw: 524, a: 591, b: 457 });
  });

  it('uses one side when only one side reports', () => {
    const { edges } = buildHour(hour({ BPAT: ba(1, 1, 1) }, [["BPAT", "BCHA", -1869]]), "ba");
    expect(edges.features[0].properties).toEqual({ from: "BCHA", to: "BPAT", mw: 1869, a: null, b: 1869 });
  });

  it('marks a neighbour with no load or generation as external', () => {
    const { nodes } = buildHour(hour({ BPAT: ba(6800, 13750, 6950) }, [["BPAT", "BCHA", -1869]]), "ba");
    expect(props(nodes, "id", "BCHA")?.kind).toBe("external");
    expect(props(nodes, "id", "BPAT")?.kind).toBe("ba");
  });

  it('lists each node’s ties with both reports from its own side', () => {
    const { nodes } = buildHour(hour({ BPAT: ba(1, 1, 1), PGE: ba(1, 1, 1) },
      [["BPAT", "PGE", 1800], ["PGE", "BPAT", -2600]]), "ba");
    expect(JSON.parse(props(nodes, "id", "PGE")!.ties)).toEqual([{ with: "BPAT", mw: -2200, mine: -2600, theirs: -1800 }]);
    expect(JSON.parse(props(nodes, "id", "BPAT")!.ties)).toEqual([{ with: "PGE", mw: 2200, mine: 1800, theirs: 2600 }]);
  });

  it('folds EIA-930 sources into the legend fuels and adds coarse and fine', () => {
    const { nodes } = buildHour(hour({ CISO: ba(44000, 39150, -4850, {
      solar_wo_integrated_battery_storage: 17152, solar_w_integrated_battery_storage: 200,
      hydro_excluding_pumped_storage: 3257, battery_storage: -1200, gas: 13668, unknown: 0,
    }) }, []), "ba");
    expect(JSON.parse(props(nodes, "id", "CISO")!.fuels)).toEqual([
      ["solar", 17352], ["hydro", 3257], ["gas", 13668], ["storage", -1200],
    ]);
  });

  it('sums a region and drops the flows inside it', () => {
    const { nodes, edges } = buildHour(hour({
      BPAT: ba(6800, 13750, 6950), PGE: ba(3900, 2800, -1100), CISO: ba(44000, 39150, -4850),
    }, [["BPAT", "PGE", 1100], ["PGE", "BPAT", -1100], ["BPAT", "CISO", 2600], ["CISO", "BPAT", -2600]]), "region");
    const nw = props(nodes, "id", "NW")!;
    expect(nw).toMatchObject({ name: "Northwest", load: 10700, gen: 16550, net: 5850 });
    expect(JSON.parse(nw.members)).toEqual(["BPAT", "PGE"]);
    expect(edges.features.map(e => e.properties)).toEqual([{ from: "NW", to: "CAL", mw: 2600, a: 2600, b: 2600 }]);
  });

  it('keeps Canada its own interconnection group', () => {
    const { nodes } = buildHour(hour({ BPAT: ba(1, 1, 1) }, [["BPAT", "BCHA", -1869]]), "interconnect");
    expect(nodes.features.map(f => f.properties.id).sort()).toEqual(["CAN", "western"]);
  });

  it('reports codes it cannot place and leaves them off the map', () => {
    const { nodes, dropped } = buildHour(hour({ XXXX: ba(1, 1, 1) }, []), "ba");
    expect(dropped).toEqual(["XXXX"]);
    expect(nodes.features).toHaveLength(0);
  });
});

describe('the BA table and fuel map', () => {
  it('places every BA once, on the map', () => {
    expect(new Set(BAS.map(b => b.code)).size).toBe(BAS.length);
    for (const b of BAS) {
      expect(b.lon).toBeGreaterThan(-170);
      expect(b.lon).toBeLessThan(-50);
      expect(b.lat).toBeGreaterThan(14);
      expect(b.lat).toBeLessThan(72);
    }
  });

  it('maps every EIA-930 source to a fuel legend row', () => {
    const ids = new Set(FUEL_LEGEND.map(f => f.id));
    for (const fuel of Object.values(SOURCE_FUEL)) expect(ids.has(fuel)).toBe(true);
  });
});

describe('arc', () => {
  it('starts and ends on its points', () => {
    const pts = arc([0, 0], [10, 0]);
    expect(pts[0]).toEqual([0, 0]);
    expect(pts[pts.length - 1]).toEqual([10, 0]);
    expect(pts[6][1]).toBeGreaterThan(0);
  });
});

describe('arrowAt', () => {
  const deg = (a: [number, number], b: [number, number]) => (Math.round(arrowAt([a, b, b]).rotate) + 360) % 360;
  it('turns the east-pointing head clockwise onto the line, from its start to its end', () => {
    expect(deg([0, 40], [1, 40])).toBe(0);
    expect(deg([1, 40], [0, 40])).toBe(180);
    expect(deg([0, 40], [0, 41])).toBe(270);
    expect(deg([0, 41], [0, 40])).toBe(90);
  });

  it('measures the angle in Web Mercator, where a degree of latitude is longer', () => {
    // One degree east and one north at 45°N is steeper than 45° on the map.
    expect(arrowAt([[0, 45], [1, 46], [1, 46]]).rotate).toBeLessThan(-50);
  });

  it('sits on the middle point of an arc and follows its tangent there', () => {
    const line = arc([0, 30], [10, 30]);
    const { at, rotate } = arrowAt(line);
    expect(at).toEqual(line[6]);
    expect(Math.abs(rotate)).toBeLessThan(1);
  });
});

describe('sizeScale', () => {
  it('measures each BA against its own interconnection', () => {
    expect(sizeScale('CISO', 'ba')).toBe('western');
    expect(sizeScale('BPAT', 'ba')).toBe('western');
    expect(sizeScale('MISO', 'ba')).toBe('eastern');
    expect(sizeScale('ERCO', 'ba')).toBe('ercot');
    expect(sizeScale('BCHA', 'ba')).toBe('CAN');
  });
  it('measures regions by their interconnection, and interconnections on one scale', () => {
    expect(sizeScale('NW', 'region')).toBe('western');
    expect(sizeScale('MIDW', 'region')).toBe('eastern');
    expect(sizeScale('western', 'interconnect')).toBe(sizeScale('eastern', 'interconnect'));
  });
});

describe('WECC areas', () => {
  const west = BAS.filter(b => b.interconnect === "western" || (b.region && ["NW", "CAL", "SW"].includes(b.region)) || ["AESO", "BCHA", "CEN", "CFE"].includes(b.code));
  it('puts every western BA in exactly one area, or in OFF_AREA', () => {
    expect(west.length).toBeGreaterThan(30);
    const owners = (code: string) => Object.entries(WECC_AREAS).filter(([, a]) => a.members.includes(code)).map(([id]) => id);
    for (const b of west) expect(owners(b.code).length + (b.code in OFF_AREA ? 1 : 0), b.code).toBe(1);
  });
  it('groups the pinned BAs into the contract areas', () => {
    const area = (code: string) => Object.keys(WECC_AREAS).find(id => WECC_AREAS[id].members.includes(code));
    expect(area('CISO')).toBe('A22-24-30');
    expect(area('BPAT')).toBe('A40');
    expect(area('AESO')).toBe('A54');
    expect(area('NEVP')).toBe('A18-64');
  });
  it('drops flows inside one area and sums the rest', () => {
    const { nodes, edges } = buildHour(hour({ BPAT: ba(1, 1, 1), PACW: ba(1, 1, 1), CISO: ba(1, 1, 1), BANC: ba(1, 1, 1) },
      [["BPAT", "PACW", 500], ["PACW", "CISO", 300], ["BPAT", "CISO", 100], ["CISO", "BANC", 50]]), "wecc");
    expect(nodes.features.map(f => f.properties.id).sort()).toEqual(["A22-24-30", "A40"]);
    expect(edges.features).toHaveLength(1);
    expect(edges.features[0].properties).toMatchObject({ from: "A40", to: "A22-24-30", mw: 400 });
    expect(props(nodes, "id", "A40")?.name).toBe("Area 40 · Northwest");
    expect(props(nodes, "id", "A40")?.tag).toBe("A40: NW");
    expect(props(nodes, "id", "A22-24-30")?.tag).toBe("A22/24/30: CAISO, BANC, TID");
    expect(JSON.parse(props(nodes, "id", "A40")!.members)).toEqual(["BPAT", "PACW"]);
  });
  it('groups WACM into A73 before 2026-04-01 and SWPW into A63-73 after', () => {
    const before = buildHour(hour({ WACM: ba(1, 1, 1) }, []), "wecc");
    const after = buildHour(hour({ SWPW: ba(1, 1, 1) }, []), "wecc");
    expect(before.nodes.features.map(f => f.properties.id)).toEqual(["A73"]);
    expect(after.nodes.features.map(f => f.properties.id)).toEqual(["A63-73"]);
  });
  it('falls back to the EIA region for a BA outside WECC', () => {
    const { nodes } = buildHour(hour({ MISO: ba(1, 1, 1), ERCO: ba(1, 1, 1) }, []), "wecc");
    expect(nodes.features.map(f => f.properties.id).sort()).toEqual(["MIDW", "TEX"]);
    expect(props(nodes, "id", "MIDW")?.name).toBe("Midwest");
    expect(sizeScale('MIDW', 'wecc')).toBe('eastern');
    expect(sizeScale('TEX', 'wecc')).toBe('ercot');
    expect(sizeScale('A40', 'wecc')).toBe('western');
    expect(sizeScale('A54', 'wecc')).toBe('western');
  });
});

describe('off-area and lone BAs', () => {
  const synth = hour({ GRID: ba(100, 50, -50), PNM: ba(1, 1, 1), SRP: ba(1, 1, 1), WALC: ba(1, 1, 1), BPAT: ba(1, 1, 1) },
    [["GRID", "BPAT", 10], ["GRID", "PNM", 20], ["GRID", "SRP", 30], ["GRID", "WALC", 40]]);
  it('keeps GRID its own node in wecc, at OFF_AREA.at, with its reason', () => {
    const { nodes } = buildHour(synth, "wecc");
    const g = props(nodes, "id", "GRID")!;
    expect(g.offArea).toBe(OFF_AREA.GRID.why);
    expect(nodes.features.find(f => f.properties.id === "GRID")!.geometry.coordinates).toEqual(OFF_AREA.GRID.at);
    expect(g.name).toBe('Gridforce Energy Management LLC');
    expect(JSON.parse(props(nodes, "id", "A40")!.members)).toEqual(["BPAT"]);
    expect(props(nodes, "id", "A40")!.offArea).toBe("");
  });
  it('draws no arrow to GRID in the western groupings, keeps its ties, and draws all of them by BA', () => {
    const touching = (by: 'wecc' | 'zone' | 'ba') => buildHour(synth, by).edges.features.map(e => e.properties)
      .filter(p => p.from === "GRID" || p.to === "GRID").map(p => `${p.from}>${p.to} ${p.mw}`).sort();
    for (const by of ['wecc', 'zone'] as const) expect(touching(by), by).toEqual([]);
    expect(touching('ba')).toEqual(["GRID>BPAT 10", "GRID>PNM 20", "GRID>SRP 30", "GRID>WALC 40"]);
    const ties = JSON.parse(props(buildHour(synth, "zone").nodes, "id", "GRID")!.ties) as Tie[];
    expect(ties.map(t => [t.with, t.mw])).toEqual([["Z-AZ", 70], ["Z-PNM", 20], ["Z-NW", 10]]);
  });
  it('words a tie by its direction in short lines and leaves out one of 0 MW', () => {
    const tie = (id: string, mw: number): Tie => ({ with: id, mw, mine: null, theirs: null });
    expect(tieLines([tie("Z-NW", 310), tie("Z-AZ", -45), tie("Z-PNM", 0)], nodeLabel, String))
      .toEqual(["→ Pacific\nNorthwest\n310 MW", "← Arizona\n45 MW"]);
  });
  it('draws GRID at its BA position in ba mode, with no off-area reason', () => {
    const { nodes } = buildHour(synth, "ba");
    expect(props(nodes, "id", "GRID")!.offArea).toBe("");
    expect(nodes.features.find(f => f.properties.id === "GRID")!.geometry.coordinates).not.toEqual(OFF_AREA.GRID.at);
  });
  it('keeps a BA with no region as a node in region mode', () => {
    const { nodes } = buildHour(hour({ GRID: ba(1, 1, 1), CEA: ba(1, 1, 1) }, []), "region");
    expect(nodes.features.map(f => f.properties.id).sort()).toEqual(["CEA", "GRID"]);
    expect(props(nodes, "id", "CEA")?.name).toBe('Chugach Electric Association Inc');
  });
  it('sizes GRID against the western interconnection', () => {
    expect(sizeScale('GRID', 'wecc')).toBe('western');
    expect(sizeScale('GRID', 'region')).toBe('western');
  });
});

describe('node cover and short', () => {
  const one = (b: BaHour, by: 'ba' | 'wecc' = 'ba', code = 'BPAT') => buildHour(hour({ [code]: b }, []), by).nodes.features[0].properties;
  it('is gen over load to 2 decimals', () => { expect(one(ba(3, 1, 0)).cover).toBe(0.33); expect(one(ba(6800, 13750, 0)).cover).toBe(2.02); });
  it('is null without load, with zero load or without gen', () => {
    expect(one(ba(null, 5, 0)).cover).toBeNull();
    expect(one(ba(0, 5, 0)).cover).toBeNull();
    expect(one(ba(5, null, 0)).cover).toBeNull();
  });
  it('is a WECC area code for an area and the id for a BA', () => {
    expect(one(ba(1, 1, 0), 'wecc').short).toBe('NW');
    expect(one(ba(1, 1, 0), 'ba').short).toBe('BPAT');
    expect(one(ba(1, 1, 0), 'wecc', 'MISO').short).toBe('MIDW');
  });
});

// A made-up western hour: every kind of tie, some reported by both sides.
const western = hour({
  CISO: ba(30000, 20000, -2000, { gas: 9000 }), BANC: ba(2000, 500, 0, { hydro: 500 }), TIDC: ba(400, 100, 0, { gas: 100 }),
  LDWP: ba(3000, 1000, 0), IID: ba(500, 300, 0), AZPS: ba(5000, 6000, 1000), SRP: ba(4000, 3000, -1000),
  TEPC: ba(2000, 1500, -500), WALC: ba(1000, 1800, 800), NEVP: ba(6000, 5000, -1000), BPAT: ba(7000, 9000, 2000),
  PACW: ba(3000, 2000, -1000), CEN: ba(null, null, null), GRID: ba(null, 800, 800),
}, [
  ["AZPS", "CISO", 600], ["CISO", "AZPS", -400], ["SRP", "CISO", 300], ["CISO", "WALC", -200],
  ["AZPS", "LDWP", 150], ["LDWP", "AZPS", -150], ["IID", "SRP", 50],
  ["AZPS", "SRP", 700], ["SRP", "WALC", 100],
  ["BPAT", "CISO", 2000], ["CISO", "BPAT", -1800], ["PACW", "CISO", 100], ["CISO", "NEVP", 250],
  ["CISO", "BANC", 900], ["TIDC", "CISO", -120], ["CISO", "LDWP", 800], ["IID", "CISO", 70], ["CISO", "CEN", -30],
  ["NEVP", "AZPS", 40], ["GRID", "BPAT", 10], ["GRID", "SRP", 20], ["BPAT", "PACW", 500],
]);
const flows = (fc: ReturnType<typeof buildHour>['edges']) => Object.fromEntries(fc.features.map(f => [`${f.properties.from}>${f.properties.to}`, f.properties.mw]));
const node = (r: ReturnType<typeof buildHour>, id: string) => props(r.nodes, "id", id)!;
const at = (r: ReturnType<typeof buildHour>, id: string) => r.nodes.features.find(f => f.properties.id === id)!.geometry.coordinates;
const tieSum = (ties: string) => (JSON.parse(ties) as { mw: number }[]).reduce((s, t) => s + t.mw, 0);

/** Map pixels at a zoom (512 px world tiles). */
const pixel = ([lon, lat]: [number, number], zoom: number) => {
  const world = 512 * 2 ** zoom;
  return [lon * world / 360, -Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) * world / (2 * Math.PI)];
};
/** The box of GRID's text beside its largest ties, placed by the style layer that draws it. */
function gridTextBox(zoom: number) {
  const step = planGridOps().find(s => 'layer' in s && s.layer.id === "bai-off-labels") as { layer: { layout: Record<string, unknown> } };
  const layout = step.layer.layout;
  const offset = createExpression(layout["text-radial-offset"], "layers[0].layout.text-radial-offset");
  if (offset.result !== "success") throw new Error("text-radial-offset does not parse");
  const size = layout["text-size"] as number;
  // 1,500 MW beside a western peak of 30,000 MW: a 7.2 px bubble.
  const gap = size * (offset.value.evaluate({ zoom }, { type: "Point", properties: { r: 7.2 } } as never) as number);
  const tie = (id: string): Tie => ({ with: id, mw: 1310, mine: null, theirs: null });
  const lines = ["GRID", ...tieLines(["Z-NW", "Z-AZ", "Z-PNM"].map(tie), nodeLabel, mw => mw.toLocaleString("en")).flatMap(l => l.split("\n"))];
  // The regions' 7.5 px a character at 13 px, at this layer's size; the ties are drawn at 0.88 of it.
  const wide = Math.max(...lines.map((l, i) => l.length * 7.5 * size / 13 * (i ? 0.88 : 1))) + 8;
  const high = lines.length * size * (layout["text-line-height"] as number);
  const [x, y] = pixel(OFF_AREA.GRID.at, zoom);
  const anchor = (layout["text-variable-anchor"] as string[]).join();
  if (anchor === "left") return { lo: [x + gap, y - high / 2], hi: [x + gap + wide, y + high / 2] };
  return { lo: [x - wide / 2, y + gap], hi: [x + wide / 2, y + gap + high] };
}

describe('WECC regions', () => {
  const west = BAS.filter(b => b.interconnect === "western" || (b.region && ["NW", "CAL", "SW"].includes(b.region)) || ["AESO", "BCHA", "CEN", "CFE"].includes(b.code));

  it('puts every western BA but GRID in one region, retired codes too', () => {
    expect(west.length).toBeGreaterThan(30);
    const rows = (code: string) => Object.values(WECC_ZONES).filter(z => z.members.includes(code)).length;
    for (const b of west) expect(rows(b.code), b.code).toBe(b.code === "GRID" ? 0 : 1);
  });

  it('sums Arizona, drops the ties inside it and draws its flows', () => {
    const r = buildHour(western, "zone");
    expect(node(r, "Z-AZ")).toMatchObject({ name: "Arizona · Southwest", tag: "Arizona", short: "Arizona", load: 12000, gen: 12300, net: 300 });
    expect(JSON.parse(node(r, "Z-AZ").members)).toEqual(["AZPS", "SRP", "TEPC", "WALC"]);
    expect(flows(r.edges)).toEqual({
      "Z-AZ>Z-CAL": 1000, "Z-AZ>Z-LDWP": 150, "Z-IID>Z-AZ": 50, "Z-NV>Z-AZ": 40,
      "Z-NW>Z-CAL": 2000, "Z-CAL>Z-NV": 250, "Z-CAL>Z-LDWP": 800, "Z-IID>Z-CAL": 70, "Z-MX>Z-CAL": 30,
    });
  });

  it('sums CAISO, BANC and TID as CAL, the ties between them dropped', () => {
    const r = buildHour(western, "zone");
    expect(node(r, "Z-CAL")).toMatchObject({ tag: "CAL", name: "CAL · California (CAISO, BANC, TID)", load: 32400, gen: 20600, net: -2000 });
    expect(JSON.parse(node(r, "Z-CAL").fuels)).toEqual([["hydro", 500], ["gas", 9100]]);
    expect(JSON.parse(node(r, "Z-CAL").members)).toEqual(["BANC", "CISO", "TIDC"]);
    expect(tieSum(node(r, "Z-CAL").ties)).toBe(-2050);
  });

  it('draws a CAISO tie to any neighbour', () => {
    const r = buildHour(hour({ CISO: ba(1, 1, 1) }, [["CISO", "PNM", 50], ["CFE", "CISO", 5]]), "zone");
    expect(r.dropped).toEqual([]);
    expect(flows(r.edges)).toEqual({ "Z-CAL>Z-PNM": 50, "Z-MX>Z-CAL": 5 });
  });

  it('keeps the table’s positions whoever reports, GRID off the coast and other BAs by EIA region', () => {
    const lone = buildHour(hour({ WALC: ba(1, 1, 1), GRID: ba(1, 1, 1), MISO: ba(1, 1, 1) }, []), "zone");
    expect(at(lone, "Z-AZ")).toEqual([-111.9, 34.0]);
    expect(at(lone, "GRID")).toEqual(OFF_AREA.GRID.at);
    expect(node(lone, "GRID").offArea).toBe(OFF_AREA.GRID.why);
    expect(node(lone, "MIDW").name).toBe("Midwest");
    expect([sizeScale("Z-AZ", "zone"), sizeScale("Z-BC", "zone"), sizeScale("MIDW", "zone"), sizeScale("GRID", "zone")]).toEqual(["western", "western", "eastern", "western"]);
    expect(numbersShown(null, "zone")).toBe(false);
    const r = buildHour(western, "zone");
    expect([at(r, "Z-CAL"), at(r, "Z-LDWP")]).toEqual([[-117.7, 35.2], [-123.3, 33.9]]);
    for (const [id, z] of Object.entries(WECC_ZONES)) {
      if (r.nodes.features.some(f => f.properties.id === id)) expect(at(r, id), id).toEqual(z.at);
    }
  });

  it('draws every tie straight on the map, with the arrow point in its middle', () => {
    const y = (lat: number) => Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) * 180 / Math.PI;
    const { edges } = buildHour(western, "zone");
    expect(edges.features.length).toBeGreaterThan(3);
    for (const e of edges.features) {
      const [a, m, b] = e.geometry.coordinates;
      expect(e.geometry.coordinates).toHaveLength(3);
      expect(m[0]).toBeCloseTo((a[0] + b[0]) / 2, 9);
      expect(y(m[1])).toBeCloseTo((y(a[1]) + y(b[1])) / 2, 9);
    }
  });

  it('never labels a node holding BANC or TID as CAISO alone', () => {
    for (const by of GROUP_BYS) {
      const r = buildHour(western, by);
      for (const f of r.nodes.features) {
        const p = f.properties;
        if (!["BANC", "TIDC"].some(c => p.id === c || (JSON.parse(p.members) as string[]).includes(c))) continue;
        for (const label of [p.tag, p.short, p.name]) expect(label, `${by} ${p.id}`).not.toBe("CAISO");
      }
    }
  });

  it('reads a zone id as its label and any other id as itself', () => {
    expect([nodeLabel("Z-AZ"), nodeLabel("Z-CAL"), nodeLabel("A40"), nodeLabel("CISO")]).toEqual(["Arizona", "CAL", "A40", "CISO"]);
    expect(node(buildHour(hour({ AESO: ba(1, 1, 1) }, []), "zone"), "Z-AB").name).toBe("Alberta");
  });

  it('passes no tie behind the label of a region it does not end at', () => {
    const ties = ("BC-AB BC-NW AB-MT NW-MT MT-WAUW NW-ID MT-ID MT-PACE ID-NV ID-PACE NW-NV NW-CAL NW-LDWP WAUW-ROCK NV-PACE PACE-ROCK " +
      "NV-LDWP PACE-LDWP NV-CAL NV-AZ PACE-AZ ROCK-AZ ROCK-PNM CAL-LDWP CAL-AZ CAL-IID CAL-MX LDWP-AZ IID-AZ AZ-PNM AZ-EPE PNM-EPE").split(" ");
    // At map zoom 3.6; the regions' labels are 13 px text.
    const px = (at: [number, number]) => pixel(at, 3.6);
    const boxes = Object.entries(WECC_ZONES).map(([id, z]) => {
      const [x, y] = px(z.at), w = (z.label.length * 7.5 + 8) / 2;
      return { id, label: z.label, lo: [x - w, y - 10], hi: [x + w, y + 10] };
    });
    boxes.push({ id: "GRID", label: "GRID", ...gridTextBox(3.6) });
    const crossings: string[] = [];
    for (const tie of ties) {
      const ends = tie.split("-").map(s => `Z-${s}`);
      const [a, b] = ends.map(id => px(WECC_ZONES[id].at));
      for (const { id, label, lo: min, hi: max } of boxes) {
        if (ends.includes(id)) continue;
        // The part of the segment inside the box, as fractions of its length.
        let lo = 0, hi = 1;
        for (const k of [0, 1]) {
          const d = b[k] - a[k] || 1e-9;
          const t = [(min[k] - a[k]) / d, (max[k] - a[k]) / d].sort((p, q) => p - q);
          lo = Math.max(lo, t[0]); hi = Math.min(hi, t[1]);
        }
        if (lo < hi) crossings.push(`${tie} crosses ${label}`);
      }
    }
    expect(crossings).toEqual([]);
  });

  it('starts the text of GRID right of its node, and right of the open legend on a 1440 px window', () => {
    expect(gridTextBox(3.6).lo[0]).toBeGreaterThan(pixel(OFF_AREA.GRID.at, 3.6)[0]);
    // The legend card ends 272 px from the map's left edge; the view is centred at 40.5, -114, zoom 4.6.
    const left = pixel([-114, 40.5], 4.6)[0] - 1440 / 2;
    expect(gridTextBox(4.6).lo[0] - left).toBeGreaterThan(272);
  });
  it('keeps the numbers of two ties from covering each other, whichever way they flow', () => {
    const bas = ["BPAT", "NWMT", "IPCO", "PACE", "NEVP", "CISO", "LDWP", "IID", "CEN", "AZPS", "PNM", "EPE", "SWPW", "BCHA", "AESO"];
    const ties = ("BCHA-BPAT AESO-NWMT BPAT-NWMT NWMT-SWPW BPAT-IPCO NWMT-IPCO NWMT-PACE IPCO-NEVP IPCO-PACE BPAT-NEVP BPAT-CISO BPAT-LDWP " +
      "NEVP-PACE PACE-SWPW NEVP-LDWP PACE-LDWP NEVP-CISO NEVP-AZPS PACE-AZPS SWPW-AZPS SWPW-PNM CISO-LDWP CISO-AZPS CISO-IID CISO-CEN LDWP-AZPS " +
      "IID-AZPS AZPS-PNM AZPS-EPE PNM-EPE").split(" ").map(t => t.split("-"));
    const world = 512 * 2 ** 4.2;   // the map zoom that fits the West on a laptop
    for (const sign of [1, -1]) {
      const pairs = ties.map(([a, b]): [string, string, number] => [a, b, sign * 1000]);
      const { edges } = buildHour(hour(Object.fromEntries(bas.map(c => [c, ba(1, 1, 0)])), pairs), 'zone');
      expect(edges.features).toHaveLength(ties.length);
      const at = edges.features.map(e => {
        const [lon, lat] = arrowAt(e.geometry.coordinates as [number, number][]).at;
        return { tie: `${e.properties.from} ${e.properties.to}`, x: lon * world / 360, y: -Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) * world / (2 * Math.PI) };
      });
      // A number is up to 40 by 16 px.
      const covered = at.flatMap((p, i) => at.slice(i + 1).filter(q => Math.abs(p.x - q.x) < 40 && Math.abs(p.y - q.y) < 16).map(q => `${p.tie} / ${q.tie}`));
      expect(covered).toEqual([]);
    }
  });
});

describe('numbersShown', () => {
  it('follows the visitor, else off only for WECC areas and regions', () => {
    expect(numbersShown(null, 'wecc')).toBe(false);
    expect(numbersShown(null, 'ba')).toBe(true);
    expect(numbersShown(null, 'region')).toBe(true);
    expect(numbersShown(true, 'wecc')).toBe(true);
    expect(numbersShown(false, 'ba')).toBe(false);
  });
});

describe('WECC region shading and key', () => {
  const zones = shapes.features.map(f => f.properties.zone);
  const one = ba(1, 1, 0);
  const common = { CISO: one, BANC: one, TIDC: one, LDWP: one, IID: one, AZPS: one };
  const nodesOf = (bas: Record<string, BaHour>) => buildHour(hour(bas, []), 'zone').nodes.features
    .map(f => ({ id: f.properties.id, members: JSON.parse(f.properties.members) as string[] }));
  const before = { ...common, WACM: one, WAUW: one };
  const after = { ...common, SWPW: one };
  const drawn = (bas: Record<string, BaHour>, selected: string | null) =>
    Object.fromEntries(zoneShading(shapes as ZoneShapes, nodesOf(bas), selected).map(f => [f.properties.zone, f.properties]));
  const outlined = (bas: Record<string, BaHour>, selected: string | null) =>
    Object.values(drawn(bas, selected)).filter(p => p.on).map(p => p.zone).sort();

  it('has a shape for every zone and a zone for every shape', () => {
    expect([...zones].sort()).toEqual(Object.keys(WECC_ZONES).map(id => id.slice(2)).sort());
  });

  it('keeps the ground of US regions south of the 49th parallel', () => {
    const north = (c: unknown): number => typeof (c as number[])[0] === 'number'
      ? (c as number[])[1] : (c as unknown[]).reduce<number>((m, x) => Math.max(m, north(x)), -90);
    const over = (shapes as ZoneShapes).features
      .filter(f => !['BC', 'AB'].includes(f.properties.zone) && north((f.geometry as GeoJSON.MultiPolygon).coordinates) > 49.005)
      .map(f => f.properties.zone);
    expect(over).toEqual([]);
  });

  it('colours every region of the table and keeps no colour unused', () => {
    expect(Object.keys(ZONE_COLORS).sort()).toEqual([...new Set(Object.values(WECC_ZONES).map(z => z.region))].sort());
  });

  it('keys each region’s zones with the hour’s codes, WAUW gone once SWPW reports', () => {
    const key = (bas: Record<string, BaHour>) => zoneKey(nodesOf(bas)).map(r => [r.region, r.zones.map(z => `${z.label}: ${z.codes.join(' ')}`)]);
    const rest = [['British Columbia', []], ['Alberta', []]];
    const california = ['California', ['CAL: BANC CISO TIDC', 'LDWP: LDWP', 'IID: IID']];
    expect(key(before)).toEqual([...rest, ['Northwest', ['WAUW: WAUW']], ['Basin', []], ['Rocky Mountain', ['Rockies: WACM']],
      california, ['Southwest', ['Arizona: AZPS']], ['Mexico', []]]);
    expect(key(after)).toEqual([...rest, ['Northwest', []], ['Basin', []], ['Rocky Mountain', ['Rockies: SWPW']],
      california, ['Southwest', ['Arizona: AZPS']], ['Mexico', []]]);
  });

  it('gives WAUW’s ground the Rockies’ colour and outline once SWPW reports', () => {
    expect(drawn(before, null).WAUW.color).toBe('#9f7d8b');
    expect(drawn(after, null).WAUW.color).toBe('#c3b488');
    expect(outlined(before, 'Z-WAUW')).toEqual(['WAUW']);
    expect(outlined(before, 'Z-ROCK')).toEqual(['ROCK']);
    expect(outlined(after, 'Z-ROCK')).toEqual(['ROCK', 'WAUW']);
  });

  it('outlines the CAL shape for Z-CAL, nothing unselected', () => {
    expect(outlined(before, 'Z-CAL')).toEqual(['CAL']);
    expect(outlined(before, null)).toEqual([]);
  });
});
