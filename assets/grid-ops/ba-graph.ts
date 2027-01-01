// ─── Grid Operations: one hour of EIA-930 → map features ─────────────────────
// Role: the pure half of the Grid Operations layer. buildHour() turns one hour
//       read by eia930-read.ts into two FeatureCollections: a point per
//       balancing authority (or per group of them) carrying load, generation,
//       net interchange and its fuel mix, and a line per pair of neighbours
//       carrying the interchange between them. Raw MW only.
// Pairs: EIA-930 has each BA report its own net flow to each neighbour
//       (positive = it exports to that neighbour). The two sides of a tie need
//       not agree, so a pair's value is the mean of the two reports, each taken
//       from the exporter's side; both raw reports ride on the feature for the
//       popup. A pair only one side reports uses that report.
// Groups: "region" sums the BAs of each EIA region, "interconnect" each
//       interconnection (Canada and Mexico stay their own groups). A group's
//       load, generation and net interchange are its members' sums; flows
//       between two members drop out, and flows to another group add up. A
//       group sits at the mean of its members' positions.
//       "wecc" sums the BAs of each WECC area (WECC_AREAS; a BA covering several
//       areas makes one node named with all of them); every BA outside the
//       table falls back to its EIA region. A BA that sits in no WECC area but
//       is wired into the western grid (OFF_AREA: GRID) stays its own node in
//       "wecc", drawn at a fixed spot off the coast with its reason on the node.
//       In the western groupings its ties have no edge: tieLines() words them
//       for its label.
//       "zone" sums the BAs of each WECC region (WECC_ZONES) at the table's
//       positions, with straight ties; like "wecc" it is a western grouping
//       (isWestern), so the fallback and OFF_AREA apply.
//       A BA with no EIA region (GRID, CEA) stands alone in "region" and the
//       western groupings instead of dropping off the map. Membership follows
//       the data: a retired code stops reporting and its successor starts.
// Shading: zoneShading() colours and outlines the shapes of
//       src/registry/wecc-zones.json for "zone"; zoneKey() lists each region's
//       zones and their BAs.
// Fuels: EIA-930's energy sources fold into the map's fuel legend rows
//       (src/colors/fuel.ts). Coarse (before 2024-07) and fine (after) sources
//       of one fuel never both carry a value in the same hour, so they add.
//       Storage is signed: a charging battery is negative; the disc draws
//       positive values only and the popup prints the sign.
// Deps: src/registry/eia930-bas.json (positions, names, regions — built by
//       scripts/build_eia930_bas.py), src/colors/fuel.ts (FUEL_LEGEND),
//       src/registry/view-settings.ts (GroupBy, GridGlyph and their lists,
//       re-exported here). Pure.

import BA_TABLE from '../../src/registry/eia930-bas.json';
import { FUEL_LEGEND } from '../../src/colors/fuel.js';
import type { GroupBy } from '../../src/registry/view-settings.js';

export { GROUP_BYS, GRID_GLYPHS, type GroupBy, type GridGlyph } from '../../src/registry/view-settings.js';

export interface BaInfo {
  code: string; name: string; region: string | null; interconnect: string | null;
  retired: string | null; lon: number; lat: number;
}
export const BAS: readonly BaInfo[] = BA_TABLE.bas;
const BA_BY_CODE = new Map(BAS.map(b => [b.code, b]));

/** One BA's values for an hour, as eia930-read.ts returns them. */
export interface BaHour { load: number | null; gen: number | null; net: number | null; fuels: Record<string, number> }
/** One BA's report of its net flow to one neighbour (positive: `ba` exports). */
export interface PairReport { ba: string; adj: string; mw: number }
export interface HourData { at: number; bas: Map<string, BaHour>; pairs: PairReport[] }

export const REGION_NAMES: Record<string, string> = {
  NW: "Northwest", CAL: "California", SW: "Southwest", CENT: "Central", MIDW: "Midwest",
  TEX: "Texas", SE: "Southeast", FLA: "Florida", CAR: "Carolinas", TEN: "Tennessee",
  MIDA: "Mid-Atlantic", NY: "New York", NE: "New England", CAN: "Canada", MEX: "Mexico",
};
export const INTERCONNECT_NAMES: Record<string, string> = {
  western: "Western Interconnection", eastern: "Eastern Interconnection", ercot: "ERCOT",
  CAN: "Canada", MEX: "Mexico",
};

// EIA-930 energy source → FUEL_LEGEND id.
export const SOURCE_FUEL: Record<string, string> = {
  solar: "solar", solar_w_integrated_battery_storage: "solar", solar_wo_integrated_battery_storage: "solar",
  wind: "wind", wind_w_integrated_battery_storage: "wind", wind_wo_integrated_battery_storage: "wind",
  hydro: "hydro", hydro_excluding_pumped_storage: "hydro", pumped_storage: "pumped_storage",
  battery_storage: "storage", other_energy_storage: "storage", unknown_energy_storage: "storage",
  geothermal: "geo", coal: "coal", gas: "gas", nuclear: "nuclear", oil: "oil", other: "other", unknown: "other",
};
/** The fuel rows in legend order, as a node's `fuels` lists them. */
export const FUEL_ORDER = FUEL_LEGEND.map(f => f.id);

/** WECC area groups: id → name and the EIA-930 BAs reporting inside it. Areas
 *  17 (AEPCO), 52 (FortisBC), 78 (PRPA) and 82 (SunZia) have no BA of their own. */
/** WECC areas: `short` is the 2–5 letter code the bubble label shows after the
 *  area number ("A65: PACE"); `name` is the popup title. */
export const WECC_AREAS: Record<string, { short: string; name: string; members: readonly string[] }> = {
  A10: { short: "PNM", name: "Area 10 · New Mexico", members: ["PNM"] },
  A11: { short: "EPE", name: "Area 11 · El Paso", members: ["EPE"] },
  A14: { short: "APS", name: "Area 14 · Arizona (APS)", members: ["AZPS", "DEAA", "HGMA", "GRMA"] },
  A15: { short: "SRP", name: "Area 15 · SRP", members: ["SRP"] },
  A16: { short: "TEP", name: "Area 16 · Tucson (TEP)", members: ["TEPC"] },
  A19: { short: "WALC", name: "Area 19 · WAPA Lower Colorado", members: ["WALC", "GRIF"] },
  A20: { short: "CFE", name: "Area 20 · Mexico (CFE Baja)", members: ["CEN", "CFE"] },
  A21: { short: "IID", name: "Area 21 · Imperial (IID)", members: ["IID"] },
  "A22-24-30": { short: "CAISO, BANC, TID", name: "Areas 22, 24, 30 · California (CAISO, BANC, TID)", members: ["CISO", "BANC", "TIDC"] },
  A26: { short: "LDWP", name: "Area 26 · LADWP", members: ["LDWP"] },
  "A18-64": { short: "NEVP", name: "Areas 18, 64 · Nevada (NV Energy)", members: ["NEVP"] },
  A40: { short: "NW", name: "Area 40 · Northwest", members: ["BPAT", "PACW", "PSEI", "SCL", "TPWR", "PGE", "AVA", "CHPD", "DOPD", "GCPD", "AVRN"] },
  A50: { short: "BCHA", name: "Area 50 · BC Hydro", members: ["BCHA"] },
  A54: { short: "AESO", name: "Area 54 · Alberta", members: ["AESO"] },
  A60: { short: "IPCO", name: "Area 60 · Idaho", members: ["IPCO"] },
  A62: { short: "NWMT", name: "Area 62 · Montana", members: ["NWMT", "GWA", "WWA"] },
  A63: { short: "WAUW", name: "Area 63 · WAPA Upper West", members: ["WAUW"] },
  A65: { short: "PACE", name: "Area 65 · PacifiCorp East", members: ["PACE"] },
  A70: { short: "PSCO", name: "Area 70 · Colorado (PSCo)", members: ["PSCO"] },
  A73: { short: "WACM", name: "Area 73 · WAPA Rocky Mountain", members: ["WACM"] },
  "A63-73": { short: "SPPW", name: "Areas 63, 73 · SPP West", members: ["SWPW"] },
  A74: { short: "BHBA", name: "Area 74 · Black Hills", members: ["BHBA"] },
};
/** A WECC area's bubble label: "A65: PACE", "A22/24/30: CAISO, BANC, TID". */
export const weccTag = (id: string): string => `${id.replace(/-/g, "/")}: ${WECC_AREAS[id].short}`;
const WECC_OF = new Map(Object.entries(WECC_AREAS).flatMap(([id, a]) => a.members.map(m => [m, id] as const)));

export interface WeccZone { label: string; region: string; at: [number, number]; members: readonly string[]; name?: string }
/** WECC regions, by node id: bubble label, shading region, position and BAs.
 *  `name` replaces "label · region" as the popup title. */
export const WECC_ZONES: Record<string, WeccZone> = {
  "Z-BC": { label: "B.C.", region: "British Columbia", at: [-121.8, 50.4], members: ["BCHA"] },
  "Z-AB": { label: "Alberta", region: "Alberta", at: [-113.6, 50.2], members: ["AESO"] },
  "Z-NW": { label: "Pacific Northwest", region: "Northwest", at: [-121.6, 46.0], members: ["BPAT", "PACW", "PSEI", "SCL", "TPWR", "PGE", "AVA", "CHPD", "DOPD", "GCPD", "AVRN"] },
  "Z-MT": { label: "Montana", region: "Northwest", at: [-110.6, 46.6], members: ["NWMT", "GWA", "WWA"] },
  "Z-WAUW": { label: "WAUW", region: "Northwest", at: [-105.6, 47.6], members: ["WAUW"] },
  "Z-ID": { label: "Idaho", region: "Basin", at: [-115.2, 43.6], members: ["IPCO"] },
  "Z-PACE": { label: "PACE", region: "Basin", at: [-111.7, 40.6], members: ["PACE"] },
  "Z-NV": { label: "Nevada", region: "Southwest", at: [-117.0, 39.6], members: ["NEVP"] },
  "Z-CAL": { label: "CAL", region: "California", at: [-117.7, 35.2], members: ["CISO", "BANC", "TIDC"], name: "CAL · California (CAISO, BANC, TID)" },
  "Z-LDWP": { label: "LDWP", region: "California", at: [-123.3, 33.9], members: ["LDWP"] },
  "Z-IID": { label: "IID", region: "California", at: [-114.3, 32.2], members: ["IID"] },
  "Z-MX": { label: "CENACE", region: "Mexico", at: [-116.2, 30.4], members: ["CEN", "CFE"] },
  "Z-AZ": { label: "Arizona", region: "Southwest", at: [-111.9, 34.0], members: ["AZPS", "SRP", "TEPC", "WALC", "DEAA", "HGMA", "GRMA", "GRIF"] },
  "Z-PNM": { label: "PNM", region: "Southwest", at: [-106.4, 34.6], members: ["PNM"] },
  "Z-EPE": { label: "EPE", region: "Southwest", at: [-106.4, 31.8], members: ["EPE"] },
  "Z-ROCK": { label: "Rockies", region: "Rocky Mountain", at: [-105.2, 40.2], members: ["PSCO", "WACM", "BHBA", "SWPW"] },
};
const ZONE_OF = new Map(Object.entries(WECC_ZONES).flatMap(([id, z]) => z.members.map(m => [m, id] as const)));
/** What a node id reads as: a zone's label, else the id itself. */
export const nodeLabel = (id: string): string => WECC_ZONES[id]?.label ?? id;

/** The groupings drawn for the West: by WECC area or WECC region. */
export const isWestern = (by: GroupBy): boolean => by === "wecc" || by === "zone";

/** Shading region → colour, north to south: the order of the key. */
export const ZONE_COLORS: Record<string, string> = {
  "British Columbia": "#949491", "Alberta": "#7093a8", "Northwest": "#9f7d8b", "Basin": "#75a087",
  "Rocky Mountain": "#c3b488", "California": "#d18873", "Southwest": "#748aaa", "Mexico": "#b39179",
};
/** The shapes of wecc-zones.json, each named by a zone id without "Z-". */
export type ZoneShapes = GeoJSON.FeatureCollection<GeoJSON.Geometry, { zone: string }>;
/** A node of the hour shown, with the BA codes it holds. */
export interface ZoneNode { id: string; members: readonly string[] }

/** The shapes to draw, each with its region's colour and whether it belongs to
 *  the `selected` node. WAUW's ground is the Rockies' once SWPW reports. */
export function zoneShading(shapes: ZoneShapes, nodes: readonly ZoneNode[], selected: string | null) {
  const swpw = nodes.some(n => n.id === "Z-ROCK" && n.members.includes("SWPW"));
  return shapes.features.map(f => {
    const { zone } = f.properties;
    const id = zone === "WAUW" && swpw ? "Z-ROCK" : `Z-${zone}`;
    return { ...f, properties: { zone, color: ZONE_COLORS[WECC_ZONES[id].region], on: selected === id } };
  });
}

/** The key: every shading region, each with its zones on the map this hour. */
export function zoneKey(nodes: readonly ZoneNode[]) {
  const members = new Map(nodes.map(n => [n.id, n.members]));
  return Object.entries(ZONE_COLORS).map(([region, color]) => ({
    region, color,
    zones: Object.entries(WECC_ZONES).filter(([id, z]) => z.region === region && members.has(id))
      .map(([id, z]) => ({ label: z.label, codes: members.get(id)! })),
  }));
}

/** Western BAs that belong to no WECC area: where the western groupings draw
 *  them and the i18n key of the popup's reason. */
export const OFF_AREA: Record<string, { at: [number, number]; why: string }> = {
  GRID: { at: [-126.3, 43.0], why: "gridOps.offArea.GRID" },
};
/** Whether a node prints its numbers: the visitor's choice, else off in the western groupings. */
export const numbersShown = (numbers: boolean | null, by: GroupBy): boolean => numbers ?? !isWestern(by);

const WESTERN_REGIONS = new Set(["NW", "CAL", "SW"]);
function groupOf(b: BaInfo, by: GroupBy): string | null {
  if (by === "ba") return b.code;
  if (by === "region") return b.region ?? b.code;
  if (isWestern(by)) {
    if (OFF_AREA[b.code]) return b.code;
    const of = by === "wecc" ? WECC_OF : ZONE_OF;
    return of.get(b.code) ?? b.region ?? b.code;
  }
  if (b.region === "CAN" || b.region === "MEX") return b.region;
  return b.interconnect ?? (b.region === "TEX" ? "ercot" : b.region && WESTERN_REGIONS.has(b.region) ? "western" : b.region ? "eastern" : null);
}

const REGION_SYSTEM: Record<string, string> = { NW: "western", CAL: "western", SW: "western", TEX: "ercot", CAN: "CAN", MEX: "MEX" };
/** The system a node's size is measured against: its interconnection (Canada
 *  and Mexico apart), so WECC's largest BA draws as large as the East's. One
 *  scale for everything when the nodes are the interconnections themselves. */
export function sizeScale(id: string, by: GroupBy): string {
  if (by === "interconnect") return "all";
  if (by === "wecc" && id in WECC_AREAS) return "western";
  if (isWestern(by) && id in WECC_ZONES) return "western";
  if ((by === "region" || isWestern(by)) && (id in OFF_AREA || (BA_BY_CODE.has(id) && !(id in REGION_NAMES)))) return sizeScale(id, "ba");
  if (by === "region" || isWestern(by)) return REGION_SYSTEM[id] ?? "eastern";
  const b = BA_BY_CODE.get(id);
  return (b && groupOf(b, "interconnect")) ?? "eastern";
}

function groupName(id: string, by: GroupBy): string {
  if (by === "ba") return BA_BY_CODE.get(id)?.name ?? id;
  if (by === "wecc" && id in WECC_AREAS) return WECC_AREAS[id].name;
  const zone = WECC_ZONES[id];
  if (zone) return zone.name ?? (zone.label === zone.region ? zone.label : `${zone.label} · ${zone.region}`);
  const named = (by === "region" || isWestern(by) ? REGION_NAMES : INTERCONNECT_NAMES)[id];
  return named ?? BA_BY_CODE.get(id)?.name ?? id;
}

const add = (a: number | null, b: number | null) => b == null ? a : (a ?? 0) + b;

export interface NodeProps {
  id: string; name: string; kind: "ba" | "external";
  tag: string;                  // the bubble label: the id, or "A65: PACE" for a WECC area
  load: number | null; gen: number | null; net: number | null;
  short: string;                // a WECC area's short code ("NW"); else the id
  cover: number | null;         // gen / load, 2 decimals, when load > 0 and gen is a number; else null
  offArea: string;              // i18n key: why an off-area BA sits apart in a western grouping; else ""
  size: number;                 // max(load, gen), for the bubble's area
  members: string;              // JSON string[]: the BA codes in a group ([] for a BA)
  fuels: string;                // JSON [fuel id, MW][] in legend order, MW ≠ 0
  ties: string;                 // JSON Tie[]: this node's neighbours, by |MW| descending
}
export interface Tie { with: string; mw: number; mine: number | null; theirs: number | null }
/** A node's ties in words, largest first: "→ Arizona", then "310 MW", for an
 *  export, "←" for an import. A name of several words breaks into lines of up to
 *  9 characters, so the text stays a narrow column. */
export const tieLines = (ties: readonly Tie[], label: (id: string) => string, fmt: (mw: number) => string): string[] =>
  ties.filter(x => x.mw !== 0).map(x => `${x.mw > 0 ? "→" : "←"} ${label(x.with).replace(/(\S.{0,8})(?: |$)/g, "$1\n")}${fmt(Math.abs(x.mw))} MW`);
export interface EdgeProps { from: string; to: string; mw: number; a: number | null; b: number | null }

interface PairAcc { a: number | null; b: number | null }

/** The hour as map features. `dropped` lists codes in the data with no
 *  position in eia930-bas.json; they are left off the map. */
export function buildHour(hour: HourData, by: GroupBy): {
  nodes: GeoJSON.FeatureCollection<GeoJSON.Point, NodeProps>;
  edges: GeoJSON.FeatureCollection<GeoJSON.LineString, EdgeProps>;
  dropped: string[];
} {
  const dropped = new Set<string>();
  const known = (code: string) => { const b = BA_BY_CODE.get(code); if (!b) dropped.add(code); return b; };

  // Pairs first: average the two sides of each tie, from the first code's side.
  const pairs = new Map<string, PairAcc>();
  for (const r of hour.pairs) {
    if (!Number.isFinite(r.mw)) continue;
    const [x, y] = r.ba < r.adj ? [r.ba, r.adj] : [r.adj, r.ba];
    const acc = pairs.get(x + "|" + y) ?? { a: null, b: null };
    if (r.ba === x) acc.a = r.mw; else acc.b = -r.mw;
    pairs.set(x + "|" + y, acc);
  }

  // Nodes: every BA with values or a tie, folded into its group.
  interface Acc { load: number | null; gen: number | null; net: number | null; fuels: Map<string, number>; members: Set<string>; lon: number[]; lat: number[]; hasOps: boolean }
  const groups = new Map<string, Acc>();
  const groupOfCode = new Map<string, string>();
  const touch = (code: string) => {
    if (groupOfCode.has(code)) return groupOfCode.get(code)!;
    const b = known(code);
    const g = b ? groupOf(b, by) : null;
    if (!b || !g) return null;
    groupOfCode.set(code, g);
    const acc: Acc = groups.get(g) ?? { load: null, gen: null, net: null, fuels: new Map(), members: new Set(), lon: [], lat: [], hasOps: false };
    acc.members.add(code); acc.lon.push(b.lon); acc.lat.push(b.lat);
    groups.set(g, acc);
    return g;
  };
  for (const [code, v] of hour.bas) {
    const g = touch(code);
    if (!g) continue;
    const acc = groups.get(g)!;
    acc.load = add(acc.load, v.load); acc.gen = add(acc.gen, v.gen); acc.net = add(acc.net, v.net);
    if (v.load != null || v.gen != null) acc.hasOps = true;
    for (const [src, mw] of Object.entries(v.fuels)) {
      const fuel = SOURCE_FUEL[src];
      if (fuel && Number.isFinite(mw)) acc.fuels.set(fuel, (acc.fuels.get(fuel) ?? 0) + mw);
    }
  }
  for (const key of pairs.keys()) for (const code of key.split("|")) touch(code);

  // Edges between groups: each pair's mean, summed per group pair.
  const mean = (p: PairAcc) => p.a != null && p.b != null ? (p.a + p.b) / 2 : (p.a ?? p.b ?? 0);
  const links = new Map<string, PairAcc & { mw: number }>();
  const ties = new Map<string, Map<string, Tie>>();
  for (const [key, p] of pairs) {
    const [x, y] = key.split("|");
    const gx = groupOfCode.get(x), gy = groupOfCode.get(y);
    if (!gx || !gy || gx === gy) continue;
    const [g1, g2, s] = gx < gy ? [gx, gy, 1] : [gy, gx, -1];
    const l = links.get(g1 + "|" + g2) ?? { a: null, b: null, mw: 0 };
    l.mw += s * mean(p);
    if (p.a != null) l.a = (l.a ?? 0) + s * p.a;
    if (p.b != null) l.b = (l.b ?? 0) + s * p.b;
    links.set(g1 + "|" + g2, l);
  }
  for (const [key, l] of links) {
    const [g1, g2] = key.split("|");
    const tie = (from: string, to: string, sign: number) => {
      const m = ties.get(from) ?? new Map<string, Tie>();
      m.set(to, { with: to, mw: sign * l.mw, mine: sign > 0 ? l.a : l.b == null ? null : -l.b, theirs: sign > 0 ? l.b : l.a == null ? null : -l.a });
      ties.set(from, m);
    };
    tie(g1, g2, 1); tie(g2, g1, -1);
  }

  const pos = (id: string, acc: Acc): [number, number] =>
    (isWestern(by) ? OFF_AREA[id]?.at ?? WECC_ZONES[id]?.at : undefined)
    ?? [acc.lon.reduce((s, v) => s + v, 0) / acc.lon.length, acc.lat.reduce((s, v) => s + v, 0) / acc.lat.length];

  const nodes: GeoJSON.Feature<GeoJSON.Point, NodeProps>[] = [...groups].map(([id, acc]) => {
    const fuels = FUEL_ORDER.filter(f => acc.fuels.has(f) && acc.fuels.get(f) !== 0).map(f => [f, Math.round(acc.fuels.get(f)!)]);
    const nodeTies = [...(ties.get(id)?.values() ?? [])].sort((p, q) => Math.abs(q.mw) - Math.abs(p.mw))
      .map(t => ({ ...t, mw: Math.round(t.mw), mine: t.mine == null ? null : Math.round(t.mine), theirs: t.theirs == null ? null : Math.round(t.theirs) }));
    const r = (v: number | null) => v == null ? null : Math.round(v);
    return {
      type: "Feature",
      geometry: { type: "Point", coordinates: pos(id, acc) },
      properties: {
        id, name: groupName(id, by), kind: acc.hasOps ? "ba" : "external",
        tag: by === "wecc" && id in WECC_AREAS ? weccTag(id) : nodeLabel(id),
        short: by === "wecc" && id in WECC_AREAS ? WECC_AREAS[id].short : nodeLabel(id),
        cover: acc.load != null && acc.load > 0 && acc.gen != null ? Math.round(acc.gen / acc.load * 100) / 100 : null,
        offArea: isWestern(by) && OFF_AREA[id] ? OFF_AREA[id].why : "",
        load: r(acc.load), gen: r(acc.gen), net: r(acc.net),
        size: Math.max(acc.load ?? 0, acc.gen ?? 0),
        members: JSON.stringify(by === "ba" ? [] : [...acc.members].sort()),
        fuels: JSON.stringify(fuels), ties: JSON.stringify(nodeTies),
      },
    };
  });

  const where = new Map(nodes.map(n => [n.properties.id, n.geometry.coordinates as [number, number]]));
  const edges: GeoJSON.Feature<GeoJSON.LineString, EdgeProps>[] = [];
  for (const [key, l] of links) {
    const [g1, g2] = key.split("|");
    if (Math.round(l.mw) === 0 || (isWestern(by) && (g1 in OFF_AREA || g2 in OFF_AREA))) continue;
    // Each side's own report, from the exporter's side: `a` by `from`, `b` by `to`.
    const [from, to, a, b] = l.mw > 0
      ? [g1, g2, l.a, l.b]
      : [g2, g1, l.b == null ? null : -l.b, l.a == null ? null : -l.a];
    edges.push({
      type: "Feature",
      geometry: { type: "LineString", coordinates: by === "zone" ? straight(from, to, where.get(from)!, where.get(to)!) : arc(where.get(from)!, where.get(to)!) },
      properties: { from, to, mw: Math.round(Math.abs(l.mw)), a: round(a), b: round(b) },
    });
  }
  return {
    nodes: { type: "FeatureCollection", features: nodes },
    edges: { type: "FeatureCollection", features: edges },
    dropped: [...dropped].sort(),
  };
}

const round = (v: number | null) => v == null ? null : Math.round(v);

/** A gentle curve from a to b (bowed left of the direction of travel), so the
 *  two directions of a busy corridor and nearby parallel ties stay apart. */
export function arc(a: [number, number], b: [number, number], steps = 12): [number, number][] {
  const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const cx = mx - dy * 0.12, cy = my + dx * 0.12;
  const out: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, u = 1 - t;
    out.push([u * u * a[0] + 2 * u * t * cx + t * t * b[0], u * u * a[1] + 2 * u * t * cy + t * t * b[1]]);
  }
  return out;
}

const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) * 180 / Math.PI;
const mercLat = (y: number) => Math.atan(Math.exp(y * Math.PI / 180)) * 360 / Math.PI - 90;

/** Ties whose arrow sits off the middle, clear of another tie's number: the
 *  share of the way from the first region named to the second. */
const ARROW_SHARE: Record<string, number> = { "Z-LDWP|Z-PACE": 0.8 };
/** A straight tie: its ends and the point on the map's line where the arrow sits. */
function straight(from: string, to: string, a: [number, number], b: [number, number]): [number, number][] {
  const back = ARROW_SHARE[`${to}|${from}`];
  const f = ARROW_SHARE[`${from}|${to}`] ?? (back == null ? 0.5 : 1 - back);
  return [a, [a[0] + f * (b[0] - a[0]), mercLat(mercY(a[1]) + f * (mercY(b[1]) - mercY(a[1])))], b];
}

/** Where an edge's arrowhead sits (the curve's middle point) and its
 *  `icon-rotate` in degrees, clockwise from east, for an icon drawn pointing
 *  east with map rotation alignment. The direction is measured in Web Mercator,
 *  as the map draws it, not in raw degrees. */
export function arrowAt(line: [number, number][]): { at: [number, number]; rotate: number } {
  const mid = Math.floor(line.length / 2);
  const p = line[Math.max(0, mid - 1)], q = line[Math.min(line.length - 1, mid + 1)];
  const east = q[0] - p[0], north = mercY(q[1]) - mercY(p[1]);
  return { at: line[mid], rotate: -Math.atan2(north, east) * 180 / Math.PI };
}
