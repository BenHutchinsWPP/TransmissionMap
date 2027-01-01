// ─── Recorded fires along a line (pure) ──────────────────────────────────────
// Role: places the rows of the fire history file (fire_history_lines) on one
//       line, a chain or one way, as bars in metres from its end A.
//   lineFires(ways, rows, opts)   the bars of each fire and their union over all
//                                 fires; `flip` measures from the other end.
//                                 `outside`: ways the fire history did not look
//                                 at (not overhead, under 100 kV or unknown, not
//                                 in the USA); `unplaced`: ways with a row whose
//                                 place on the way is not known (`spans` null);
//                                 `border`: ways looked at only for their part in
//                                 the USA, since they reach another country
// Ways sit as assembleWays places them: each one's direction (`rev`, and the
// extra flip when only its far end meets the line) and the joining gap before it.
// Deps: lines/along.ts.

import { JOIN_TOL_M, assembleWays, distM, linePieces, orderPieces, pathLengthM, type Pos } from './along.js';

export interface FireRow {   // the properties used of one row of fire_history_lines
  line_id: string; fire_id: string; fire: string | null; year: string; fire_acres?: number | null;
  spans: [number, number][] | null;   // fractions 0..1 of the way's length, from the way's OWN first vertex; null for a way in several parts
}
export interface FireWay {
  fid: string | number; rev: boolean; geometry: GeoJSON.Geometry;
  nominal_kv?: number | null; is_undergrnd?: number | null; countries?: string | null;   // "|USA|", "|CAN|USA|"
}
export interface FireBar { from: number; to: number }   // metres from end A
export interface WayPart { fid: string | number; from: number; to: number }
export interface LineFire { fire_id: string; fire: string | null; year: string; acres: number | null; bars: FireBar[]; metres: number }
export type LineFires =
  | { ok: true; lengthM: number; fires: LineFire[]; all: { bars: FireBar[]; metres: number; years: number };
      outside: WayPart[]; unplaced: WayPart[]; border: WayPart[] }
  | { ok: false; reason: 'line-date' | 'empty' | 'disconnected' };

const countriesOf = (w: FireWay) => (w.countries ?? '').split('|').filter(Boolean);
const inScope = (w: FireWay) =>
  w.is_undergrnd !== 1 && (w.nominal_kv ?? 0) >= 100 && countriesOf(w).includes('USA');

/** Bars in rising order, those at most JOIN_TOL_M apart made one. */
function union(bars: FireBar[]): FireBar[] {
  const out: FireBar[] = [];
  for (const b of [...bars].sort((x, y) => x.from - y.from)) {
    const last = out[out.length - 1];
    if (last && b.from <= last.to + JOIN_TOL_M) last.to = Math.max(last.to, b.to);
    else out.push({ ...b });
  }
  return out;
}

const metresOf = (bars: FireBar[]) => bars.reduce((m, b) => m + b.to - b.from, 0);

export function lineFires(ways: FireWay[], rows: FireRow[],
  opts: { flip?: boolean; lineDate: string | null; historyDate: string | null }): LineFires {
  if (!opts.lineDate || opts.lineDate !== opts.historyDate) return { ok: false, reason: 'line-date' };
  const whole = assembleWays(ways);
  if (!whole.ok) return { ok: false, reason: whole.reason };
  const lengthM = whole.lengthM;
  const place = (from: number, to: number): FireBar => {
    const [a, b] = opts.flip ? [lengthM - to, lengthM - from] : [from, to];
    return { from: Math.max(0, a), to: Math.min(lengthM, b) };
  };

  const byLine = new Map<string, FireRow[]>();
  for (const r of rows) byLine.set(r.line_id, [...byLine.get(r.line_id) ?? [], r]);

  const found = new Map<string, LineFire>();
  const outside: WayPart[] = [], unplaced: WayPart[] = [], border: WayPart[] = [];
  let end = 0;
  let tail: Pos | null = null;
  for (const w of ways) {
    const one = orderPieces(linePieces(w.geometry));
    if (!one.ok) return { ok: false, reason: one.reason };
    let line = w.rev ? [...one.line].reverse() : one.line;
    let backwards = w.rev;
    if (tail && distM(tail, line[0]) > JOIN_TOL_M) { line = [...line].reverse(); backwards = !backwards; }
    const start = tail ? end + distM(tail, line[0]) : 0;
    const length = pathLengthM(line);
    end = start + length;
    tail = line[line.length - 1];

    const part = { fid: w.fid, ...place(start, end) };
    if (!inScope(w)) { outside.push(part); continue; }
    if (countriesOf(w).length > 1) border.push(part);
    const own = byLine.get(String(w.fid)) ?? [];
    if (own.some(r => !r.spans)) unplaced.push(part);
    for (const r of own) {
      if (!r.spans?.length) continue;
      let f = found.get(r.fire_id);
      if (!f) found.set(r.fire_id, f = { fire_id: r.fire_id, fire: r.fire, year: r.year, acres: r.fire_acres ?? null, bars: [], metres: 0 });
      for (const [a, b] of r.spans) {
        const [u, v] = backwards ? [1 - b, 1 - a] : [a, b];
        f.bars.push(place(start + u * length, start + v * length));
      }
    }
  }
  if (opts.flip) { outside.reverse(); unplaced.reverse(); border.reverse(); }

  const fires = [...found.values()].map(f => {
    const bars = union(f.bars);
    return { ...f, bars, metres: metresOf(bars) };
  }).sort((a, b) => b.year.localeCompare(a.year) || a.bars[0].from - b.bars[0].from || a.fire_id.localeCompare(b.fire_id));
  const bars = union(fires.flatMap(f => f.bars));
  const all = { bars, metres: metresOf(bars), years: new Set(fires.map(f => f.year)).size };
  return { ok: true, lengthM, fires, all, outside, unplaced, border };
}
