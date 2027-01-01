// Shape geometry on hand-checkable coordinates: the screen outline, the world
// copies, and touching / inside per geometry type.
import { describe, it, expect } from 'vitest';
import { outline, worldRings, relate, type XY } from './shape-pick.js';

const box = (x0: number, y0: number, x1: number, y1: number): XY[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const closed = (r: XY[]): XY[] => [...r, r[0]];
const SQUARE = worldRings(box(0, 0, 10, 10))!;
// Arms x 0..3 and 7..10, joined below y = 3.
const U = worldRings([[0, 0], [10, 0], [10, 10], [7, 10], [7, 3], [3, 3], [3, 10], [0, 10]])!;

const point = (x: number, y: number): GeoJSON.Point => ({ type: 'Point', coordinates: [x, y] });
const line = (...c: XY[]): GeoJSON.LineString => ({ type: 'LineString', coordinates: c });
const poly = (...rings: XY[][]): GeoJSON.Polygon => ({ type: 'Polygon', coordinates: rings.map(closed) });

const IN = { touches: true, inside: true };
const ACROSS = { touches: true, inside: false };
const OUT = { touches: false, inside: false };

describe('relate', () => {
  it('a point in and out', () => {
    expect(relate(SQUARE, point(5, 5))).toEqual(IN);
    expect(relate(SQUARE, point(15, 5))).toEqual(OUT);
  });

  it('a line in, through, out, and out with an overlapping bbox', () => {
    expect(relate(SQUARE, line([2, 2], [8, 8]))).toEqual(IN);
    expect(relate(SQUARE, line([-5, 5], [15, 5]))).toEqual(ACROSS);
    expect(relate(SQUARE, line([20, 20], [30, 30]))).toEqual(OUT);
    expect(relate(SQUARE, line([8, 13], [13, 8]))).toEqual(OUT);
  });

  it('a line with both ends in the arms of a U touches and is not inside', () => {
    expect(relate(U, line([1, 8], [9, 8]))).toEqual(ACROSS);
  });

  it('an edge along a shape edge line that leaves a U is not inside', () => {
    // The step (3,6)-(4,6) lies on the line y = 6; x 4..8 is the notch.
    const stepped = worldRings([[0, 0], [12, 0], [12, 10], [8, 10], [8, 3], [4, 3], [4, 6], [3, 6], [3, 10], [0, 10]])!;
    expect(relate(stepped, line([1, 6], [10, 6]))).toEqual(ACROSS);
  });

  it('a polygon inside, overlapping, around the shape, and with a hole holding the shape', () => {
    expect(relate(SQUARE, poly(box(2, 2, 8, 8)))).toEqual(IN);
    expect(relate(SQUARE, poly(box(5, 5, 15, 15)))).toEqual(ACROSS);
    expect(relate(SQUARE, poly(box(-5, -5, 15, 15)))).toEqual(ACROSS);
    expect(relate(SQUARE, poly(box(-5, -5, 15, 15), box(-2, -2, 12, 12)))).toEqual(OUT);
  });

  it('multi types with one part out touch and are not inside', () => {
    expect(relate(SQUARE, { type: 'MultiPoint', coordinates: [[5, 5], [15, 5]] })).toEqual(ACROSS);
    expect(relate(SQUARE, { type: 'MultiLineString', coordinates: [[[1, 1], [2, 2]], [[20, 20], [30, 30]]] })).toEqual(ACROSS);
    expect(relate(SQUARE, { type: 'MultiPolygon', coordinates: [[closed(box(1, 1, 2, 2))], [closed(box(20, 20, 30, 30))]] })).toEqual(ACROSS);
    expect(relate(SQUARE, { type: 'MultiPolygon', coordinates: [[closed(box(1, 1, 2, 2))], [closed(box(3, 3, 4, 4))]] })).toEqual(IN);
  });

  it('a lasso that overshoots its start fills the overlap', () => {
    // A square, then round its lower left corner again: x 1..4 at y = 1 is wound twice.
    const rings = worldRings([[0, 0], [10, 0], [10, 10], [0, 10], [0, -2], [4, -2], [4, 4]])!;
    expect(relate(rings, point(3, 1))).toEqual(IN);
    expect(relate(rings, point(8, 5))).toEqual(IN);
    expect(relate(rings, line([2, 1], [6, 1]))).toEqual(IN);
  });

  it('both lobes of a figure of eight are in', () => {
    const rings = worldRings([[0, 0], [10, 10], [10, 0], [0, 10]])!;
    expect(relate(rings, point(2, 5))).toEqual(IN);
    expect(relate(rings, point(8, 5))).toEqual(IN);
    expect(relate(rings, point(5, 8))).toEqual(OUT);
  });

  it.each([
    ['from 179 to 181', box(179, 0, 181, 2)],
    ['jumping from 179 to -179', [[179, 0], [-179, 0], [-179, 2], [179, 2]] as XY[]],
  ])('a shape %s finds both sides of the antimeridian', (_name, ring) => {
    const rings = worldRings(ring)!;
    expect(relate(rings, point(179.5, 1))).toEqual(IN);
    expect(relate(rings, point(-179.5, 1))).toEqual(IN);
    expect(relate(rings, point(178, 1))).toEqual(OUT);
  });

  // Catches a feature cut at 180° (Alaska) that Inside leaves out though the shape holds all of it.
  it('Inside holds a feature with parts on both sides of the antimeridian, not one with a part outside', () => {
    const rings = worldRings(box(165, 50, 240, 72))!;
    const west = [closed(box(172, 51, 180, 53))], east = [closed(box(-180, 51, -130, 71))];
    const away = [closed(box(-100, 51, -90, 53))];
    expect(relate(rings, { type: 'MultiPolygon', coordinates: [west, east] })).toEqual(IN);
    expect(relate(rings, { type: 'MultiPolygon', coordinates: [west, east, away] })).toEqual(ACROSS);
  });

  it('null, empty and GeometryCollection geometry give false, false', () => {
    expect(relate(SQUARE, null)).toEqual(OUT);
    expect(relate(SQUARE, { type: 'LineString', coordinates: [] })).toEqual(OUT);
    expect(relate(SQUARE, { type: 'MultiPolygon', coordinates: [] })).toEqual(OUT);
    expect(relate(SQUARE, { type: 'GeometryCollection', geometries: [point(5, 5)] })).toEqual(OUT);
  });
});

describe('worldRings', () => {
  it('closes once, centres the ring and adds the two copies', () => {
    const rings = worldRings(box(539, 0, 541, 2))!;
    expect(rings.map(r => r.map(p => p[0]))).toEqual([
      [-181, -179, -179, -181, -181], [179, 181, 181, 179, 179], [-541, -539, -539, -541, -541],
    ]);
  });

  it('takes an already closed ring as the open one', () => {
    expect(worldRings(closed(box(0, 0, 10, 10)))).toEqual(SQUARE);
    expect(SQUARE[0]).toHaveLength(5);
  });

  it('a value that is not finite and a 2-point ring give null', () => {
    expect(worldRings([[0, 0], [NaN, 0], [1, 1]])).toBeNull();
    expect(worldRings([[0, 0], [1, 0], [1, Infinity]])).toBeNull();
    expect(worldRings([[0, 0], [1, 1]])).toBeNull();
    expect(worldRings([[0, 0], [1, 1], [0, 0]])).toBeNull();
  });
});

describe('outline', () => {
  it.each<[XY, XY]>([
    [[0, 0], [80, 40]], [[80, 40], [0, 0]], [[0, 40], [80, 0]], [[80, 0], [0, 40]],
  ])('a rectangle from %j to %j has 32 points', (from, to) => {
    const o = outline('rect', [from, [3, 3], to])!;
    expect(o).toHaveLength(32);
    expect(o[0]).toEqual(from);
    expect([o[8], o[16], o[24]]).toEqual([[to[0], from[1]], to, [from[0], to[1]]]);
    expect(o[1]).toEqual([from[0] + (to[0] - from[0]) / 8, from[1]]);
  });

  it('thins a 5,000-point lasso to at most 200, keeping the ends', () => {
    const points = Array.from({ length: 5000 }, (_, i): XY => [i, i % 7]);
    const o = outline('lasso', points)!;
    expect(o.length).toBeLessThanOrEqual(200);
    expect(o[0]).toEqual(points[0]);
    expect(o[o.length - 1]).toEqual(points[4999]);
  });

  it('a 3 px drag is a tap; a lasso is measured over all its points', () => {
    expect(outline('rect', [[0, 0], [3, 3]])).toBeNull();
    expect(outline('lasso', [[0, 0], [3, 3]])).toBeNull();
    expect(outline('lasso', [])).toBeNull();
    expect(outline('rect', [[0, 0], [3, 20]])).toHaveLength(32);
    expect(outline('lasso', [[0, 0], [50, 0], [50, 50], [1, 1]])).toHaveLength(4);
  });
});
