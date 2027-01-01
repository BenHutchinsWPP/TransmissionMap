// ─── Shape pick: a drawn rectangle or lasso against map geometry ────────────
// Role: the pure geometry of the map selection tool: the outline on screen, the
//       lng/lat ring and its world copies, and whether one piece of a feature
//       touches or lies inside the shape. The shape is filled by non-zero
//       winding; planar in lon/lat, as geo-kit.ts is.
//
// Deps: assets/sandbox/geo-kit.ts.

import { bbox, lineRingCrossings, pointInPolygon, polygonsOf } from '../sandbox/geo-kit.js';

export type ShapeKind = 'rect' | 'lasso';
export type PickRule = 'touching' | 'inside';
export type XY = [number, number];

type Geom = Parameters<typeof bbox>[0];

const MIN_PX = 4;
const EDGE_STEPS = 8;
const MAX_LASSO_POINTS = 200;

/** The outline on screen, open (last point not repeated). rect: from points[0] to the last point, 8 steps an edge.
 *  lasso: thinned to at most 200 points. null when smaller than 4 px both ways (a tap). */
export function outline(kind: ShapeKind, points: readonly XY[]): XY[] | null {
  const n = points.length;
  if (n === 0) return null;
  const [x0, y0] = points[0], [x1, y1] = points[n - 1];
  const corners: XY[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const box = bbox({ type: 'LineString', coordinates: kind === 'rect' ? corners : points })!;
  if (box[2] - box[0] < MIN_PX && box[3] - box[1] < MIN_PX) return null;
  if (kind === 'rect') {
    return corners.flatMap(([ax, ay], i) => {
      const [bx, by] = corners[(i + 1) % 4];
      return Array.from({ length: EDGE_STEPS }, (_, k): XY =>
        [ax + ((bx - ax) * k) / EDGE_STEPS, ay + ((by - ay) * k) / EDGE_STEPS]);
    });
  }
  if (n <= MAX_LASSO_POINTS) return [...points];
  return Array.from({ length: MAX_LASSO_POINTS }, (_, i) => points[Math.round((i * (n - 1)) / (MAX_LASSO_POINTS - 1))]);
}

/** The lng/lat ring unwrapped, closed, with its centre in -180..180, then its copies at +360 and -360. null if a value is not finite. */
export function worldRings(ring: readonly XY[]): XY[][] | null {
  if (!ring.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))) return null;
  const first = ring[0], last = ring[ring.length - 1];
  const closed = ring.length > 1 && first[0] === last[0] && first[1] === last[1];
  const open = closed ? ring.slice(0, -1) : ring;
  if (open.length < 3) return null;
  let prev = open[0][0];
  const flat = open.map(([x, y]): XY => {
    prev = x - 360 * Math.round((x - prev) / 360);
    return [prev, y];
  });
  flat.push(flat[0]);
  const [w, , e] = ringBox(flat);
  const home = -360 * Math.round((w + e) / 720);
  return [0, 360, -360].map(turn => flat.map(([x, y]): XY => [x + home + turn, y]));
}

const ringBoxes = new WeakMap<XY[], number[]>();

function ringBox(ring: XY[]): number[] {
  let box = ringBoxes.get(ring);
  if (!box) ringBoxes.set(ring, box = bbox({ type: 'LineString', coordinates: ring })!);
  return box;
}

/** Non-zero winding: whether the closed ring goes round the point. */
function winds(p: number[], ring: XY[]): boolean {
  let turns = 0;
  for (let i = 1; i < ring.length; i++) {
    const [ax, ay] = ring[i - 1], [bx, by] = ring[i];
    const side = (bx - ax) * (p[1] - ay) - (p[0] - ax) * (by - ay);
    if (ay <= p[1]) { if (by > p[1] && side > 0) turns++; }
    else if (by <= p[1] && side < 0) turns--;
  }
  return turns !== 0;
}

/** Whether every stretch of a-b between its crossings of the ring has its midpoint in the ring. */
function edgeInside(a: number[], b: number[], ring: XY[]): boolean {
  const along = (p: number[]) => Math.abs(p[0] - a[0]) + Math.abs(p[1] - a[1]);
  const stops = [a, ...lineRingCrossings([a, b], ring).sort((p, q) => along(p) - along(q)), b];
  // A stretch of no length is a crossing met twice (a ring corner): its midpoint is on the edge.
  return stops.slice(1).every((q, i) =>
    along(q) - along(stops[i]) < 1e-9 || winds([(stops[i][0] + q[0]) / 2, (stops[i][1] + q[1]) / 2], ring));
}

/** A geometry's vertex runs: one per point, line or polygon ring. */
function pathsOf(g: Geom): number[][][] {
  switch (g.type) {
    case 'Point': return [[g.coordinates]];
    case 'MultiPoint': return g.coordinates.map((p: number[]) => [p]);
    case 'LineString': return [g.coordinates];
    case 'MultiLineString':
    case 'Polygon': return g.coordinates;
    default: return polygonsOf(g).flat();
  }
}

/** One piece against the rings. A null, empty or GeometryCollection geometry gives false, false. */
export function relate(rings: XY[][], g: GeoJSON.Geometry | null): { touches: boolean; inside: boolean } {
  let touches = false, inside = false;
  const geom = g as Geom | null;
  const box = geom && bbox(geom);
  if (geom && box) {
    const paths = pathsOf(geom);
    const polys = polygonsOf(geom);
    const near = rings.filter(ring => {
      const [w, s, e, n] = ringBox(ring);
      return box[2] >= w && box[0] <= e && box[3] >= s && box[1] <= n;
    });
    // Each path in a world copy of its own: a feature cut at 180° has parts on both sides.
    inside = near.length > 0 && paths.every(path => near.some(ring => path.every((v, i) =>
      winds(v, ring) && (i === 0 || edgeInside(path[i - 1], v, ring)))));
    touches = inside || near.some(ring =>
      paths.some(path => path.some((v, i) =>
        winds(v, ring) || (i > 0 && lineRingCrossings([path[i - 1], v], ring).length > 0)))
      || polys.some(poly => ring.some(corner => pointInPolygon(corner, poly))));
  }
  return { touches, inside };
}
