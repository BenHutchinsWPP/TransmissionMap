// ─── Voltage, placement and country of OSM transmission ways (lazy) ──────────
// Role: the line files hold none of the three, so they are read from the columns
//       file of osm_transmission_lines (one row per way).
//   wayRecords(ways)   a record per way, keyed String(fid); only the row groups
//                      whose px/py statistics meet the box of the ways are read,
//                      until every way is found; `snapshot` is the date of the
//                      file's OSM extract. `unavailable`: no file or a
//                      column it lacks; `missing`: a way not in it (the two files
//                      are of different builds); `failed`: the read failed
// Deps: columns/columns-read.ts (imported dynamically), lines/along.ts.

import { linePieces } from './along.js';

export interface WayRecord { nominal_kv: number | null; is_undergrnd: number | null; countries: string | null }

const COLUMNS = ['fid', 'nominal_kv', 'is_undergrnd', 'countries'];
const MARGIN = 10;   // micro-degrees

export async function wayRecords(ways: readonly { fid: string | number; geometry: GeoJSON.Geometry }[]):
  Promise<{ ok: true; records: Map<string, WayRecord>; snapshot: string | null } | { ok: false; reason: 'unavailable' | 'failed' | 'missing' }> {
  let col: typeof import('../columns/columns-read.js') | undefined;
  try {
    col = await import('../columns/columns-read.js');
    const e = await col.columnsEntry('osm_transmission_lines');
    if (!e.ok || !COLUMNS.every(c => e.result.columns.includes(c))) return { ok: false, reason: 'unavailable' };
    let w = Infinity, s = Infinity, east = -Infinity, n = -Infinity;
    for (const way of ways) for (const piece of linePieces(way.geometry)) for (const [x, y] of piece) {
      w = Math.min(w, x); east = Math.max(east, x); s = Math.min(s, y); n = Math.max(n, y);
    }
    // The file stores px/py as int32 micro-degrees, and its statistics with them.
    const low = (v: number) => Math.floor(v * 1e6) - MARGIN, high = (v: number) => Math.ceil(v * 1e6) + MARGIN;
    const groups = col.pruneGroups(await col.columnsMeta(e.result), [
      { field: 'px', op: '>=', value: low(w) }, { field: 'px', op: '<=', value: high(east) },
      { field: 'py', op: '>=', value: low(s) }, { field: 'py', op: '<=', value: high(n) },
    ]);
    const want = new Set(ways.map(way => String(way.fid)));
    const records = new Map<string, WayRecord>();
    for await (const row of col.readGroups(e.result, groups, COLUMNS)) {
      const id = String(row.id);
      if (!want.delete(id)) continue;
      const p = row.properties;
      records.set(id, {
        nominal_kv: (p.nominal_kv as number | undefined) ?? null,
        is_undergrnd: (p.is_undergrnd as number | undefined) ?? null,
        countries: (p.countries as string | undefined) ?? null,
      });
      if (!want.size) break;
    }
    return want.size ? { ok: false, reason: 'missing' } : { ok: true, records, snapshot: e.result.snapshot ?? null };
  } catch (err) {
    // A rebuild renames the file under an open tab: the next try reads index.json again.
    if ((err as { reason?: string } | null)?.reason === 'stale-build') col?.forgetIndex();
    return { ok: false, reason: 'failed' };
  }
}
