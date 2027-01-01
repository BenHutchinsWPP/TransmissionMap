import { describe, expect, it } from 'vitest';
import { assembleWays, distM, pointAt, type Pos } from './along.js';
import { lineFires, type FireBar, type FireRow, type FireWay } from './line-fires.js';

// On the equator a degree of longitude is R·π/180 metres exactly, so distances are known in closed form.
const DEG_M = 6371.0088e3 * Math.PI / 180;
const ls = (c: Pos[]): GeoJSON.LineString => ({ type: 'LineString', coordinates: c });
const way = (fid: string | number, x0: number, x1: number, more: Partial<FireWay> = {}): FireWay =>
  ({ fid, rev: false, geometry: ls([[x0, 0], [x1, 0]]), nominal_kv: 230, is_undergrnd: 0, countries: '|USA|', ...more });
const row = (line_id: string, fire_id: string, spans: [number, number][] | null, year = '2000'): FireRow =>
  ({ line_id, fire_id, fire: `${fire_id} name`, year, spans });

const DATE = { lineDate: '2026-12-01', historyDate: '2026-12-01' };
function run(ways: FireWay[], rows: FireRow[], flip = false) {
  const r = lineFires(ways, rows, { ...DATE, flip });
  if (!r.ok) throw new Error(r.reason);
  return r;
}
/** Bars (or way parts) against [from, to] in metres, to a millimetre. */
function at(got: FireBar[], want: [number, number][]) {
  expect(got.length).toBe(want.length);
  want.forEach(([a, b], i) => { expect(got[i].from).toBeCloseTo(a, 3); expect(got[i].to).toBeCloseTo(b, 3); });
}

describe('offsets', () => {
  it('a single way', () => {
    const r = run([way('1', 0, 1)], [row('1', 'F', [[0.2, 0.5]])]);
    expect(r.lengthM).toBeCloseTo(DEG_M, 3);
    expect(r.fires).toHaveLength(1);
    expect(r.fires[0]).toMatchObject({ fire_id: 'F', fire: 'F name', year: '2000' });
    at(r.fires[0].bars, [[0.2 * DEG_M, 0.5 * DEG_M]]);
    expect(r.fires[0].metres).toBeCloseTo(0.3 * DEG_M, 3);
    at(r.all.bars, [[0.2 * DEG_M, 0.5 * DEG_M]]);
    expect([r.outside, r.unplaced]).toEqual([[], []]);
  });
  it('a way with `rev` is measured from its own first vertex', () => {
    const r = run([way('1', 1, 0, { rev: true })], [row('1', 'F', [[0.1, 0.3]])]);
    at(r.fires[0].bars, [[0.7 * DEG_M, 0.9 * DEG_M]]);
  });
  it('a way that meets the line only backwards is flipped although `rev` is false', () => {
    const r = run([way('1', 0, 1), way('2', 2, 1)], [row('2', 'F', [[0.1, 0.3]])]);
    at(r.fires[0].bars, [[1.7 * DEG_M, 1.9 * DEG_M]]);
  });
  it('`rev` and the extra flip together leave the way forwards', () => {
    const r = run([way('1', 0, 1), way('2', 1, 2, { rev: true })], [row('2', 'F', [[0.1, 0.3]])]);
    at(r.fires[0].bars, [[1.1 * DEG_M, 1.3 * DEG_M]]);
  });
  it('one fire over two ways gives one bar', () => {
    const r = run([way('1', 0, 1), way('2', 1, 2)], [row('1', 'F', [[0.5, 1]]), row('2', 'F', [[0, 0.25]])]);
    expect(r.fires).toHaveLength(1);
    at(r.fires[0].bars, [[0.5 * DEG_M, 1.25 * DEG_M]]);
    expect(r.fires[0].metres).toBeCloseTo(0.75 * DEG_M, 3);
  });
  it('a 4 m gap shifts the later way by 4 m', () => {
    const g = 4 / DEG_M;
    const r = run([way('1', 0, 1), way('2', 1 + g, 2 + g)], [row('2', 'F', [[0.25, 0.5]])]);
    expect(r.lengthM).toBeCloseTo(2 * DEG_M + 4, 3);
    at(r.fires[0].bars, [[1.25 * DEG_M + 4, 1.5 * DEG_M + 4]]);
  });
  it('a 6 m gap is disconnected, and no ways is empty', () => {
    const g = 6 / DEG_M;
    expect(lineFires([way('1', 0, 1), way('2', 1 + g, 2)], [], DATE)).toEqual({ ok: false, reason: 'disconnected' });
    expect(lineFires([], [], DATE)).toEqual({ ok: false, reason: 'empty' });
  });
  it('a way in unequal segments off the equator, drawn backwards, after another way', () => {
    const vertex: Pos = [-100, 45.1];
    const geometry = ls([[-100, 45.4], vertex, [-99.8, 45]]);
    const ways: FireWay[] = [
      { ...way('1', 0, 1), geometry: ls([[-99.7, 44.9], [-99.8, 45]]) },
      { ...way('2', 0, 1), rev: true, geometry },
    ];
    const first = 0.3 * DEG_M;   // along the meridian, from the way's own first vertex to `vertex`
    const length = first + distM(vertex, [-99.8, 45]);
    const r = run(ways, [row('2', 'F', [[0, first / length]])]);
    const line = assembleWays(ways);
    if (!line.ok) throw new Error(line.reason);
    const [bar] = r.fires[0].bars;
    expect(distM(pointAt(line.line, bar.from), vertex)).toBeLessThan(0.01);
    expect(bar.to).toBeCloseTo(line.lengthM, 3);
    expect(r.lengthM).toBe(line.lengthM);
  });
});

describe('rows', () => {
  it('one fire in two states on one way is one fire', () => {
    const r = run([way('1', 0, 1)], [row('1', 'F', [[0, 0.4]]), row('1', 'F', [[0.4, 0.7]])]);
    expect(r.fires).toHaveLength(1);
    at(r.fires[0].bars, [[0, 0.7 * DEG_M]]);
  });
  it('joins bars 4 m apart and keeps bars 6 m apart', () => {
    const spans = (gap: number): [number, number][] => [[0.5 + gap / DEG_M, 0.6], [0, 0.5]];
    at(run([way('1', 0, 1)], [row('1', 'F', spans(4))]).fires[0].bars, [[0, 0.6 * DEG_M]]);
    at(run([way('1', 0, 1)], [row('1', 'F', spans(6))]).fires[0].bars, [[0, 0.5 * DEG_M], [0.5 * DEG_M + 6, 0.6 * DEG_M]]);
  });
  it('a numeric `fid` matches a text `line_id`, and rows of other lines are ignored', () => {
    const r = run([way(42, 0, 1)], [row('42', 'F', [[0, 0.5]]), row('43', 'G', [[0, 1]])]);
    expect(r.fires.map(f => f.fire_id)).toEqual(['F']);
  });
  it('two fires of different years count their overlap once', () => {
    const r = run([way('1', 0, 1)], [row('1', 'A', [[0.1, 0.5]], '2000'), row('1', 'B', [[0.3, 0.7]], '2010')]);
    expect(r.fires.map(f => f.fire_id)).toEqual(['B', 'A']);
    at(r.all.bars, [[0.1 * DEG_M, 0.7 * DEG_M]]);
    expect(r.all.metres).toBeCloseTo(0.6 * DEG_M, 3);
    expect(r.all.years).toBe(2);
  });
  it('two fires of one year are one year, ordered by first bar then id', () => {
    const r = run([way('1', 0, 1)],
      [row('1', 'C', [[0.6, 0.7]]), row('1', 'B', [[0.1, 0.2]]), row('1', 'A', [[0.6, 0.8]])]);
    expect(r.fires.map(f => f.fire_id)).toEqual(['B', 'A', 'C']);
    expect(r.all.years).toBe(1);
  });
  it('`spans` null makes the way unplaced, and its other rows still give bars', () => {
    const r = run([way('1', 0, 1), way('2', 1, 2)],
      [row('2', 'G', null, '2010'), row('2', 'F', [[0, 0.5]]), row('2', 'F', null)]);
    expect(r.fires.map(f => f.fire_id)).toEqual(['F']);
    expect(r.unplaced.map(p => p.fid)).toEqual(['2']);
    at(r.unplaced, [[DEG_M, 2 * DEG_M]]);
    expect(r.all.years).toBe(1);
  });
});

describe('scope', () => {
  it('a 69 kV way in the chain has its row ignored', () => {
    const r = run([way('1', 0, 1), way('2', 1, 2, { nominal_kv: 69 })], [row('2', 'F', [[0, 1]]), row('2', 'G', null)]);
    expect(r.fires).toEqual([]);
    expect(r.all).toEqual({ bars: [], metres: 0, years: 0 });
    expect(r.unplaced).toEqual([]);
    expect(r.outside.map(p => p.fid)).toEqual(['2']);
    at(r.outside, [[DEG_M, 2 * DEG_M]]);
  });
  it('underground, outside the USA, unknown voltage and missing fields are outside', () => {
    const ways = [
      way('under', 0, 1, { is_undergrnd: 1 }), way('can', 1, 2, { countries: '|CAN|' }),
      way('nokv', 2, 3, { nominal_kv: null }), way('nocountry', 3, 4, { countries: undefined }),
      way('border', 4, 5, { countries: '|CAN|USA|' }), way('100', 5, 6, { nominal_kv: 100 }),
    ];
    const r = run(ways, ways.map(w => row(String(w.fid), String(w.fid), [[0, 1]])));
    expect(r.outside.map(p => p.fid)).toEqual(['under', 'can', 'nokv', 'nocountry']);
    expect(r.fires.map(f => f.fire_id)).toEqual(['border', '100']);
    expect(r.border.map(p => p.fid)).toEqual(['border']);
  });
});

describe('dates', () => {
  const refused = { ok: false, reason: 'line-date' };
  it('another date, a null date or an empty one is refused, before the geometry is looked at', () => {
    const ask = (lineDate: string | null, historyDate: string | null) => lineFires([], [], { lineDate, historyDate });
    expect(ask('2026-12-01', '2026-11-01')).toEqual(refused);
    expect(ask(null, '2026-12-01')).toEqual(refused);
    expect(ask('2026-12-01', null)).toEqual(refused);
    expect(ask(null, null)).toEqual(refused);
    expect(ask('', '')).toEqual(refused);
  });
});

describe('flip', () => {
  it('measures everything from the other end and orders after the flip', () => {
    const ways = [way('1', 0, 1), way('2', 1, 2, { nominal_kv: 69 }), way('3', 2, 3), way('4', 3, 4, { nominal_kv: 69 })];
    const rows = [row('1', 'A', [[0.1, 0.2], [0.5, 0.6]]), row('3', 'B', [[0.2, 0.4]]), row('1', 'N', null), row('3', 'N', null)];
    expect(run(ways, rows).fires.map(f => f.fire_id)).toEqual(['A', 'B']);
    const r = run(ways, rows, true);
    expect(r.fires.map(f => f.fire_id)).toEqual(['B', 'A']);
    at(r.fires[0].bars, [[1.6 * DEG_M, 1.8 * DEG_M]]);
    at(r.fires[1].bars, [[3.4 * DEG_M, 3.5 * DEG_M], [3.8 * DEG_M, 3.9 * DEG_M]]);
    at(r.all.bars, [[1.6 * DEG_M, 1.8 * DEG_M], [3.4 * DEG_M, 3.5 * DEG_M], [3.8 * DEG_M, 3.9 * DEG_M]]);
    at(r.outside, [[0, DEG_M], [2 * DEG_M, 3 * DEG_M]]);
    expect(r.outside.map(p => p.fid)).toEqual(['4', '2']);
    at(r.unplaced, [[DEG_M, 2 * DEG_M], [3 * DEG_M, 4 * DEG_M]]);
    expect(r.unplaced.map(p => p.fid)).toEqual(['3', '1']);
  });
});
