// ─── Pure formatting logic for popups ────────────────────────────────────────
// Deps: utils/utils.js (escapeHtml, isHttpUrl), src/colors/buckets.js (label maps),
// nws-zone-join.js (alert lookups + ordering), fema-nri.js (selected hazard, data version),
// src/units.js (every quantity with a unit
// goes through a fmt* helper so it follows the File ▸ Settings… preference —
// see docs/settings.md). Row labels must stay unit-neutral ("Area", not
// "Acres") because the rendered value changes with that preference.
// src/i18n/index.js (t), state.js (liveFcMeta — the moratorium file's as-of date),
// src/registry/osm-fid.js (osmRef — the OSM link from a feature's stable id),
// services/service-spec.js (SERVICE_LAYER_PREFIX — a linked service's feature
// popup, looked up in state.services), services/service-render.js
// (serviceLibraryEntry — a library entry's own popup fields), src/colors/fuel.js + icons.js (the Grid
// Operations fuel rows' colour and icon), popup-wildfire.js (a fire's name,
// type and the nearest-line rows of its popup; a Wildfire board flame's record
// and status rows), grid-ops/ba-graph.js (nodeLabel — what a Grid Operations
// node id reads as). LINE_LENGTH_SLOT: the hidden row the
// transmission line and pipeline popups leave for popup.ts's exact length.

import { escapeHtml, isHttpUrl } from './utils/utils.js';
import { osmRef } from '../src/registry/osm-fid.js';
import { OSM_TL_POPUP_IDS } from '../src/registry/transmission.js';
import { NATGAS_FAC_TYPE_BUCKETS, WESTTEC_SCENARIO_BUCKETS, NRI_RATINGS } from '../src/colors/buckets.js';
import { lookupByZone, lookupByFips, compareZoneAlerts, type ZoneAlertEntry } from './live/nws-zone-join.js';
import { fmtTemp, fmtElevation, fmtElevationRange, fmtDistanceMi, fmtAreaAcres, fmtAreaSqFt, fmtArea } from '../src/units.js';
import { t, getLocale } from '../src/i18n/index.js';
import { nriHazard, nriHazardLabel, nriVersion } from './fema-nri.js';
import { DEFAULT_NRI_HAZARD } from '../src/registry/conditions.js';
import { DCM_CLASSES } from '../src/colors/buckets.js';
import { state } from './state.js';
import { fmtPacific } from './utils/pacific-time.js';
import { featureName } from '../src/registry/feature-name.js';
import { nodeLabel } from './grid-ops/ba-graph.js';
import { SERVICE_LAYER_PREFIX, type LinkedService } from './services/service-spec.js';
import { serviceLibraryEntry, type PopupField } from './services/service-render.js';
import { FUEL_LEGEND } from '../src/colors/fuel.js';
import { ICON_SVG } from './icons.js';
import { wildfireNear, fireName, fireType, boardFire, boardRows, historyLines, BOARD_LAYER, type BoardFire } from './popup-wildfire.js';

const _natgasFacLabel = Object.fromEntries(NATGAS_FAC_TYPE_BUCKETS.map(b => [b.id, b.label]));

// BTS NARN NET (network classification) codes → human labels.
const RAIL_NET_LABELS: Record<string, string> = {
  M: "Main", I: "Industrial", Y: "Yard", S: "Siding", A: "Abandoned",
  X: "Out of service", O: "Other", T: "Transit", R: "Removed/rail-trail", F: "Ferry",
};

export function row(key: string, val: unknown) {
  if (val === "0" || val === 0) return "";
  return rawRow(t(key), val);
}

// A row whose label is shown as given and whose value may be 0.
function rawRow(label: string, val: unknown) {
  if (val == null || val === "") return "";
  return `<div class="popup-row"><span class="popup-key">${escapeHtml(label)}</span> <span class="popup-val">${escapeHtml(val)}</span></div>`;
}

const footer = (text: string) =>
  `<div class="popup-row" style="opacity:0.6;font-size:0.8em">${escapeHtml(text)}</div>`;

const countyHeading = (p: Record<string, unknown>) => {
  const county = (p.NAME as string) || t("popup.county");
  return p.STATE_NAME ? `${county}, ${p.STATE_NAME}` : county;
};

export function websiteRow(url: unknown) {
  if (!url || !isHttpUrl(url)) return "";
  return `<div class="popup-row"><a href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(t('popup.website'))}</a></div>`;
}

// OSM object ID, hyperlinked to its openstreetmap.org page. The type and id
// come from the stable `fid` (osm-fid.ts's osmRef): a GeoJSON layer carries
// it as a property, a vector archive as the tile feature id (`id`). An archive
// built before ids carries `osm_id` instead, with `osm_type` where it was
// extracted, else `legacyType`, the type its layer mostly holds.
const OSM_TYPES = new Set<unknown>(["node", "way", "relation"]);
function osmLink(p: Record<string, unknown>, id: unknown, legacyType?: string) {
  const ref = osmRef(p.fid) ?? (p.osm_id == null ? osmRef(id) : null);
  const type = ref?.type ?? p.osm_type ?? legacyType;
  const osmId = ref?.id ?? p.osm_id;
  if (osmId == null || osmId === "" || !OSM_TYPES.has(type)) return "";
  return `<div class="popup-row"><span class="popup-key">OSM ID</span> ` +
    `<span class="popup-val"><a href="https://www.openstreetmap.org/${type}/${encodeURIComponent(String(osmId))}" ` +
    `target="_blank" rel="noopener">${escapeHtml(osmId)}</a></span></div>`;
}

export function title(text: string) {
  return `<div class="popup-title truncate">${escapeHtml(text)}</div>`;
}

function plantRenderer(defaultTitleKey: string) {
  return (p: Record<string, unknown>) => title((p.name as string) || t(defaultTitleKey)) +
    row("popup.fuel", p.source) +
    row("popup.capacity", p.output_mw ? p.output_mw + " MW" : null) +
    row("popup.operator", p.operator) +
    row("popup.since", p.start_date);
}

export function renderOgfPlanned(p: Record<string, unknown>) {
  const link = typeof p.Link === "string" ? p.Link.trim() : "";
  const voltStr = p.MinVolt && p.MaxVolt && p.MinVolt !== p.MaxVolt
    ? p.MinVolt + "–" + p.MaxVolt + " kV"
    : (p.MaxVolt || p.MinVolt) ? (p.MaxVolt || p.MinVolt) + " kV" : null;
  return title((p.Project as string) || t("popup.plannedTransmission")) +
    row("popup.owner", p.Owner) +
    row("popup.status", (p.Status as string || "").trim() || null) +
    row("popup.type", p.Type) +
    row("popup.voltage", voltStr) +
    row("popup.capacity", p.CapacityMW ? p.CapacityMW + " MW" : null) +
    row("popup.estYear", p.EstYear) +
    row("popup.acdc", (p.ACDC as string || "").trim() || null) +
    row("popup.from", p.FromSub) +
    row("popup.to", p.ToSub) +
    row("popup.states", p.StatesFull) +
    row("popup.region", p.Region) +
    row("popup.rtoIso", p.ISO_RTO) +
    row("popup.planAuth", p.PlanAuth) +
    row("popup.portfolio", p.Portfolio) +
    row("popup.length", typeof p.Length_mi === 'number' ? fmtDistanceMi(p.Length_mi) : null) +
    (link && isHttpUrl(link) ? `<div class="popup-row"><a href="${escapeHtml(link)}" target="_blank" rel="noopener">${escapeHtml(t("popup.projectPage"))}</a></div>` : "") +
    footer("Our Grid Future — Horizon Energy Systems, 2026");
}

export function renderEiaGen(p: Record<string, unknown>) {
  const onlineLabel = p.gen_status === "proposed" ? "popup.estOnline" : "popup.online";
  const retireRow = p.gen_status === "retirement" && p.retirement_year ? row("popup.retires", p.retirement_year) : "";
  const retiredRow = p.gen_status === "retired" && p.retirement_year ? row("popup.retired", p.retirement_year) : "";
  return title((p.plant_name as string) || t("popup.eiaPlant")) +
    row("popup.technology", p.technology) +
    row("popup.fuel", p.energy_source) +
    row("popup.capacity", p.nameplate_mw ? p.nameplate_mw + " MW" : null) +
    row("popup.utility", p.utility_name) +
    row("popup.sector", p.sector_name) +
    row("popup.nercRegion", p.nerc_region) +
    row("popup.baCode", p.ba_code) +
    row("popup.state", p.state) +
    row(onlineLabel, p.op_year) +
    retireRow + retiredRow +
    row("popup.pipelines", p.pipelines);
}

export function renderHifldNatgasPts(p: Record<string, unknown>) {
  const typeLabel = _natgasFacLabel[p.fac_type as string] || (p.fac_type as string) || t("popup.natgasFacility");
  return title((p.name as string) || typeLabel) +
    row("popup.type", typeLabel) +
    row("popup.operator", p.operator) +
    row("popup.state", p.state) +
    row("popup.status", p.status) +
    row("popup.detail", p.detail);
}

export function renderGeoHydroPts(p: Record<string, unknown>) {
  const depthStr = typeof p.min_depth_m === 'number'
    ? (typeof p.max_depth_m === 'number' ? fmtElevationRange(p.min_depth_m, p.max_depth_m) : fmtElevation(p.min_depth_m))
    : null;
  return title((p.name as string) || t("popup.hydrothermalSystem")) +
    row("popup.temperature", typeof p.temp_c === 'number' ? fmtTemp(p.temp_c) : null) +
    row("popup.state", p.state) +
    row("popup.county", p.county) +
    row("popup.depth", depthStr) +
    row("popup.beneficialHeat", typeof p.heat_mwt === 'number' ? p.heat_mwt.toFixed(2) + " MWt (30 yr)" : null) +
    row("popup.source", p.reference);
}

function renderWeccPath(p: Record<string, unknown>) {
  // MapLibre serialises array/object GeoJSON properties to JSON strings.
  let lines: string[] = [];
  if (Array.isArray(p.lines)) lines = p.lines as string[];
  else if (typeof p.lines === "string" && p.lines.startsWith("[")) {
    try { lines = JSON.parse(p.lines); } catch { /* ignore */ }
  }
  const linesBlock = lines.length
    ? `<details class="popup-row"><summary>${lines.length === 1 ? escapeHtml(t("popup.linesInPathOne", { count: 1 })) : escapeHtml(t("popup.linesInPath", { count: lines.length }))}</summary>` +
      `<ul style="margin:4px 0 0;padding-left:18px">${lines.map(l => `<li>${escapeHtml(l)}</li>`).join("")}</ul></details>`
    : "";
  const seasonalBlock = p.seasonal && p.rating_detail
    ? `<div class="popup-row"><span class="popup-key">${escapeHtml(t("popup.seasonalLimits"))}</span> ` +
      `<span class="popup-val">${escapeHtml(p.rating_detail as string)}</span></div>`
    : "";
  // `revised` embeds status+date ("Revised March 2022" / "Added March 2024").
  // Render it as its own labelled row (key = status word, value = date).
  const rev = (p.revised as string) || "";
  const revRow = rev
    ? row(p.status === "Added" ? "popup.added" : (p.status as string) || "popup.revised", rev.replace(/^(Revised|Added)\s+/, ""))
    : "";
  // name already carries the "N:" prefix, so title is just "Path <name>".
  return title(t("popup.pathTitle", { name: String(p.name || p.number) })) +
    row("popup.ratingType", p.rating_category) +
    revRow +
    row((p.dir_fwd as string) || "popup.forward", p.mw_fwd_raw) +
    row((p.dir_rev as string) || "popup.reverse", p.mw_rev_raw) +
    row("popup.note", p.note) +
    seasonalBlock +
    linesBlock +
    footer((p.source as string) || "WECC Path Rating Catalog");
}

export function renderBa(p: Record<string, unknown>) {
  return title((p.name as string) || t("popup.balancingAuthority")) +
    row("popup.state", p.state) +
    row("popup.totalCapacity", typeof p.tot_cap === 'number' && p.tot_cap > 0 ? p.tot_cap.toLocaleString(getLocale()) + " MW" : null) +
    row("popup.peakLoad", typeof p.peak_ld === 'number' && p.peak_ld > 0 ? p.peak_ld.toLocaleString(getLocale()) + " MW" : null) +
    row("popup.year", p.year) +
    websiteRow(p.website as string);
}

// OSM substations come in two map layers: points and way/relation polygons.
// Same fields; the stable id names the OSM type, which an archive built before
// ids lacks (legacyType is that archive's guess).
function substationRenderer(legacyType: "node" | "way") {
  return (p: Record<string, unknown>, id?: unknown) =>
    title((p.name as string) || t("popup.substation")) +
    row("popup.voltage", Number(p.nominal_kv) > 0 ? p.nominal_kv + " kV" : null) +
    row("popup.type", p.sub_type) +
    row("popup.operator", p.operator) +
    osmLink(p, id, legacyType);
}

export function renderRetail(p: Record<string, unknown>) {
  return title((p.name as string) || t("popup.retailTerritory")) +
    row("popup.type", p.type) +
    row("popup.state", p.state) +
    row("popup.customers", typeof p.customers === 'number' && p.customers > 0 ? p.customers.toLocaleString(getLocale()) : null) +
    row("popup.retailMwh", typeof p.retail_mwh === 'number' && p.retail_mwh > 0 ? p.retail_mwh.toLocaleString(getLocale()) + " MWh" : null) +
    row("popup.summerPeak", typeof p.sumr_peak === 'number' && p.sumr_peak > 0 ? p.sumr_peak + " MW" : null) +
    row("popup.controlArea", p.ctrl_area) +
    websiteRow(p.website as string);
}

// A renderer gets the feature's properties and its MapLibre feature id.
type Renderer = (p: Record<string, unknown>, id?: unknown) => string;
const POPUP_RENDERERS: Record<string, Renderer> = {};

// ── Joined zone/county alert-list popups (nws-zone-fill / nws-county-fill) ──
// Several alerts can name one zone/county; list all of them (not just the
// feature-state "winner" nws-zone-join.ts paints with), in that module's order.
// An unparseable timestamp is shown as given.
function fmtDt(iso: unknown): string | null {
  if (!iso) return null;
  const d = new Date(iso as string);
  return Number.isNaN(d.getTime()) ? String(iso)
    : d.toLocaleString(getLocale(), { dateStyle: "short", timeStyle: "short" });
}
function renderZoneAlertBlock(e: ZoneAlertEntry): string {
  const eccc = e.senderName === "Environment and Climate Change Canada";
  return `<div class="popup-row"><strong>${escapeHtml(e.event)}${eccc ? " (ECCC)" : ""}</strong></div>` +
    row("popup.headline", e.headline) +
    row("popup.ends", fmtDt(e.ends || e.expires));
}
function renderZoneAlertList(entries: ZoneAlertEntry[]): string {
  return [...entries].sort(compareZoneAlerts).map(renderZoneAlertBlock).join("");
}

// Data center moratoriums: every measure adopted by this jurisdiction (newest
// first), then its most recent changes. `items`/`history` arrive as JSON
// strings — MapLibre flattens nested GeoJSON properties.
interface DcmItem {
  name: string; type?: string; status?: string; cls?: string; adopted?: string;
  expires?: string; scope?: string; summary?: string; src?: string[]; verify?: boolean;
}
interface DcmEvent { date: string; event: string; name: string; new?: string }
const DCM_COLOR_BY_ID = Object.fromEntries(DCM_CLASSES.map(c => [c.id, c.color]));

// Only the objects of a JSON array; anything else parses to [].
function parseJsonList<T>(v: unknown): T[] {
  let list = v;
  if (typeof v === "string") { try { list = JSON.parse(v); } catch { return []; } }
  return Array.isArray(list) ? list.filter(x => x && typeof x === "object") : [];
}

// "2026-09-30" → "2026-09-30 (6 days ago)" / "2027-09-30 (in 12 months)",
// counted from today's date when the popup opens, in the active locale.
export function withRelativeDate(iso: unknown): string | undefined {
  if (typeof iso !== "string") return undefined;
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return iso;
  const now = new Date();
  const days = Math.round((Date.UTC(+m[1], +m[2] - 1, +m[3]) -
    Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 864e5);
  const abs = Math.abs(days);
  const [n, unit]: [number, Intl.RelativeTimeFormatUnit] =
    abs < 45 ? [days, "day"] : abs < 730 ? [Math.round(days / 30.44), "month"] : [Math.round(days / 365.25), "year"];
  return `${iso} (${new Intl.RelativeTimeFormat(getLocale(), { numeric: "auto" }).format(n, unit)})`;
}

function renderDcMoratorium(p: Record<string, unknown>) {
  const items = parseJsonList<DcmItem>(p.items);
  const history = parseJsonList<DcmEvent>(p.history);
  const small = (s: string) => `<span style="opacity:0.7;font-size:0.85em">${s}</span>`;
  const list = items.map(it => {
    const dot = `<span class="legend-swatch" style="background:${(typeof it.cls === "string" && Object.hasOwn(DCM_COLOR_BY_ID, it.cls) ? DCM_COLOR_BY_ID[it.cls] : "#9ca3af")};display:inline-block;margin-right:4px"></span>`;
    const head = [it.type, it.status].filter(Boolean).map(s => escapeHtml(s)).join(" · ");
    const links = (Array.isArray(it.src) ? it.src : []).filter(u => typeof u === "string" && isHttpUrl(u)).map((u, i) =>
      `<a href="${escapeHtml(u)}" target="_blank" rel="noopener">[${i + 1}]</a>`).join(" ");
    return `<div class="popup-row" style="border-top:1px solid rgba(128,128,128,0.25);padding-top:4px">` +
      `${dot}<b>${escapeHtml(it.name)}</b>` +
      (it.verify ? ` ${small(`(${escapeHtml(t("popup.dcmUnconfirmed"))})`)}` : "") +
      `<br>${small(head)}</div>` +
      (it.status === "rejected" ? `<div class="popup-row" style="font-size:0.85em">${escapeHtml(t("popup.dcmRejected"))}</div>` : "") +
      (it.status === "unknown" ? `<div class="popup-row" style="font-size:0.85em">${escapeHtml(t("popup.dcmUnknown"))}</div>` : "") +
      row("popup.dcmAdopted", withRelativeDate(it.adopted)) +
      row("popup.dcmExpires", withRelativeDate(it.expires)) +
      (it.summary ? `<div class="popup-row" style="font-size:0.85em">${escapeHtml(it.summary)}</div>` : "") +
      (links ? `<div class="popup-row" style="font-size:0.85em">${links}</div>` : "");
  }).join("");
  const recent = history.slice(0, 5).map(h =>
    `<div style="font-size:0.85em">${escapeHtml(h.date || "—")} · ${escapeHtml(h.event)}` +
    (items.length > 1 ? ` · ${escapeHtml(h.name)}` : "") + `</div>`).join("");
  const asOf = state.liveFcMeta["dc-moratoriums"]?.generated_utc ?? "—";
  return title(String(p.name ?? "")) +
    `<div style="max-height:260px;overflow-y:auto">${list}</div>` +
    (recent ? `<div class="popup-row" style="margin-top:4px"><span class="popup-key">${escapeHtml(t("popup.dcmRecent"))}</span>${recent}</div>` : "") +
    footer(t("popup.dcmFooter", { date: asOf }));
}

// ─── Grid Operations (EIA-930) ───────────────────────────────────────────────
// A bubble (a BA or a group of them) and an interchange arrow, from the
// properties grid-ops/grid-ops.ts put on them: every number raw MW, so the hour
// on the map can be read back off it. `fuels` and `ties` are JSON strings.
const FUEL_ROW = new Map(FUEL_LEGEND.map(f => [f.id, f]));
const mw = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? `${Math.round(v).toLocaleString(getLocale())} MW` : "–";
const gridHourLine = (at: unknown) => typeof at === "number"
  ? footer(t("gridOps.hourEnding", { time: new Intl.DateTimeFormat(getLocale(), {
    year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short",
  }).format(new Date(at)) }))
  : "";

export function renderGridNode(p: Record<string, unknown>) {
  const net = typeof p.net === "number" ? p.net : null;
  const netText = net == null ? null
    : t(net >= 0 ? "gridOps.exports" : "gridOps.imports", { mw: mw(Math.abs(net)) });
  const fuels = parseJsonList<unknown>(p.fuels).filter((r): r is [string, number] =>
    Array.isArray(r) && typeof r[0] === "string" && typeof r[1] === "number");
  const genSum = fuels.reduce((s, [, v]) => s + Math.max(0, v), 0);
  const fuelTable = fuels.length
    ? `<details class="popup-row"><summary>${escapeHtml(t("gridOps.byFuel"))} (${fuels.length})</summary>` +
      `<table class="popup-table"><thead><tr><th>${escapeHtml(t("gridOps.byFuel"))}</th><th>%</th><th>MW</th></tr></thead><tbody>` +
      fuels.map(([id, v]) => {
        const f = FUEL_ROW.get(id);
        const icon = f && ICON_SVG[f.icon] ? `<svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true" style="vertical-align:-2px">${ICON_SVG[f.icon]}</svg> ` : "";
        const swatch = `<span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${f?.color ?? "#d1d5db"};margin-right:4px"></span>`;
        const pct = v > 0 && genSum > 0 ? `${Math.round(v / genSum * 100)}%` : "";
        return `<tr><td>${swatch}${icon}${escapeHtml(f?.label ?? id)}</td><td>${pct}</td><td>${escapeHtml(mw(v))}</td></tr>`;
      }).join("") + `</tbody></table>` + `</details>`
    : "";
  const ties = parseJsonList<{ with?: unknown; mw?: unknown; mine?: unknown; theirs?: unknown }>(p.ties)
    .filter(r => typeof r.with === "string" && typeof r.mw === "number");
  const tieTable = ties.length
    ? `<details class="popup-row"><summary>${escapeHtml(t("gridOps.ties"))} (${ties.length})</summary>` +
      `<table class="popup-table"><thead><tr><th>${escapeHtml(t("gridOps.ties"))}</th><th>${escapeHtml(t("gridOps.reportedBoth"))}</th><th>MW</th></tr></thead><tbody>` +
      ties.map(r => {
        const out = (r.mw as number) >= 0;
        const both = `${typeof r.mine === "number" ? Math.round(r.mine).toLocaleString(getLocale()) : "–"} / ${typeof r.theirs === "number" ? Math.round(r.theirs).toLocaleString(getLocale()) : "–"}`;
        return `<tr><td>${out ? "→" : "←"} ${escapeHtml(nodeLabel(r.with as string))}</td><td>${escapeHtml(both)}</td><td>${escapeHtml(mw(Math.abs(r.mw as number)))}</td></tr>`;
      }).join("") + `</tbody></table>` + `</details>`
    : "";
  const members = parseJsonList<unknown>(p.members).filter((m): m is string => typeof m === "string");
  // A zone's id is internal; its title is the name alone.
  const label = nodeLabel(String(p.id));
  return title(`${p.name ?? label}${p.name && p.name !== p.id && label === p.id ? ` (${p.id})` : ""}`) +
    rawRow(t("gridOps.load"), p.load == null ? null : mw(p.load)) +
    rawRow(t("gridOps.gen"), p.gen == null ? null : mw(p.gen)) +
    rawRow(t("gridOps.net"), netText) +
    (members.length ? rawRow(t("gridOps.members"), members.join(", ")) : "") +
    (typeof p.offArea === "string" && p.offArea.startsWith("gridOps.offArea.") ? `<div class="popup-row">${escapeHtml(t(p.offArea))}</div>` : "") +
    fuelTable + tieTable + gridHourLine(p.at) + footer(t("gridOps.footer"));
}

export function renderGridEdge(p: Record<string, unknown>) {
  const side = (v: unknown, who: unknown) => rawRow(t("gridOps.reportedBy", { ba: String(who) }), typeof v === "number" ? mw(v) : null);
  const from = nodeLabel(String(p.from)), to = nodeLabel(String(p.to));
  return title(`${from} → ${to}`) +
    rawRow(t("gridOps.flow"), mw(p.mw)) +
    side(p.a, from) + side(p.b, to) +
    footer(t("gridOps.edgeFooter"));
}

// ── Fire popups ─────────────────────────────────────────────────────────────
// The feed's two fire records; with `board`, the same record under the Wildfire board's name and status.
function incidentHtml(p: Record<string, unknown>, board?: BoardFire) {
  const name = board ? title(board.fire) + boardRows(board) : title(fireName(p, true));
  const id = row("popup.id", p.fire_id);
  const type = row("popup.type", fireType(p.type_cat));
  const place = row("popup.state", p.state);
  const size = row("popup.areaBurned", p.acres != null ? fmtAreaAcres(Number(p.acres)) : null) +
    row("popup.contained", p.pct_contained != null ? p.pct_contained + "%" : null);
  const discovered = row("popup.discovered", fmtDt(p.discovery_dt));
  const near = wildfireNear(p);
  return near ? name + type + size + near.top + id + place + discovered + near.end
    : name + id + type + place + size + discovered + row("popup.currentAsOf", fmtDt(p.modified_dt));
}

function perimeterHtml(p: Record<string, unknown>, board?: BoardFire) {
  const name = board ? title(board.fire) + boardRows(board) : title(fireName(p, false));
  const facts = row("popup.state", p.state) +
    row("popup.cause", p.cause) +
    row("popup.discovered", p.discovery_date);
  const contained = row("popup.contained", p.pct_contained != null ? p.pct_contained + "%" : null);
  const size = row("popup.size", p.gis_acres ? fmtAreaAcres(Number(p.gis_acres)) : null);
  const hotspots = row("popup.hotspots", p.hotspot_count);
  const note = p.country === "CA" ? row("popup.note", t("popup.estimatedExtentFromHotspots")) : "";
  const near = wildfireNear(p);
  return near ? name + row("popup.type", fireType(p.type_cat)) + size + contained + near.top + facts + hotspots + note + near.end
    : name + facts + contained + size + hotspots + row("popup.updated", p.updated_dt) + note;
}

// >>> ADD-LAYER: popup-renderers — see docs/adding-a-layer.md §10. Add a
// [ [mapLayerIds…], (p) => html ] tuple; the loop below registers it into POPUP_RENDERERS.
// Raw scenario value → legend label, derived from the legend buckets so the
// popup can never drift from the legend.
const WESTTEC_SCENARIO_LABELS: Record<string, string> = Object.fromEntries(
  WESTTEC_SCENARIO_BUCKETS.flatMap(b => (b.values ?? []).map(v => [v, b.label])));

// Where popup.ts puts a line's exact length once its line-file
// lookup lands (lines/line-read.ts); hidden until then, and when it fails.
export const LINE_LENGTH_SLOT = "popup-line-length";
const lengthSlot = `<div class="popup-row ${LINE_LENGTH_SLOT}" hidden></div>`;

const text = (s: string) => `<div class="popup-row">${escapeHtml(s)}</div>`;

// A stretch of line inside one recorded past fire perimeter, with the miles inside that perimeter.
function historyHtml(p: Record<string, unknown>) {
  const miles = p.miles_inside == null || p.miles_inside === "" ? null : Number(p.miles_inside).toLocaleString(getLocale());
  return (state.liveFcMeta["fire-history-lines"]?.sample ? text(t("wf.strip.sample")) : "") +
    title(featureName("fire-history-lines", p) ?? String(p.year ?? "")) +
    rawRow(t("wf.col.milesThisFire"), miles) +
    rawRow(t("wf.col.line"), p.line) +
    rawRow(t("wf.col.voltage"), p.nominal_kv) +
    rawRow(t("wf.col.source"), p.source) +
    (p.source === "NIFC" ? text(t("wf.history.preliminaryFire")) : "") +
    text(t("wf.history.missing")) +
    text(historyLines(p.lines_date)) +
    `<div class="popup-row"><strong>${escapeHtml(t("wf.history.planning"))}</strong></div>`;
}

// A Red Flag Warning or Fire Weather Watch of the Near-term layer: its row in words.
function aheadHtml(p: Record<string, unknown>) {
  const when = (v: unknown) => v ? fmtPacific(String(v), new Date(), { zone: true }) : "";
  const miles = (v: unknown) => Number(v).toLocaleString(getLocale());
  return (state.liveFcMeta["wildfire-ahead"]?.sample ? text(t("wf.strip.sample")) : "") +
    title(featureName("wildfire-ahead", p) ?? "") +
    rawRow(t("wf.col.office"), p.office) +
    rawRow(t("wf.col.starts"), when(p.starts_utc)) +
    rawRow(t("wf.col.ends"), when(p.ends_utc)) +
    text(p.mi_200 == null || p.mi_200 === "" ? t("wf.ahead.notCounted")
      : t("wf.ahead.miles", { n200: miles(p.mi_200), n500: miles(p.mi_500) })) +
    // With zones named but not all counted, the shape may hold only some of them.
    ((p.mi_200 == null || p.mi_200 === "") && p.states ? text(t("wf.ahead.partArea")) : "") +
    rawRow(t("wf.col.baMiles"), p.ba_miles) +
    text(t("wf.ahead.usOnly")) +
    `<div class="popup-row"><strong>${escapeHtml(t("wf.notAlarm"))}</strong></div>`;
}

const _defs = [
  [["bai-bubbles"], renderGridNode],
  [["bai-arrows"], renderGridEdge],
  [["ogf-planned-lines"], renderOgfPlanned],
  [["westtec-lines"], (p: Record<string, unknown>) =>
    title(p.name as string) +
    row("popup.scenario", WESTTEC_SCENARIO_LABELS[p.scenario as string] || (p.scenario as string)) +
    row("popup.projectType", p.dataset === "planned" ? t("popup.plannedProject") : p.dataset === "identified" ? t("popup.identifiedUpgrade") : null) +
    row("popup.upgradeType", p.upgrade_type) +
    row("popup.voltage", p.voltage_kv ? `${p.voltage_kv} kV` : null) +
    row("popup.lineType", p.line_type) +
    row("popup.length", p.length_mi ? fmtDistanceMi(Number(p.length_mi)) : null)],
  [OSM_TL_POPUP_IDS, (p: Record<string, unknown>, id?: unknown) =>
    title((p.name as string) || t("popup.transmissionLine")) +
    row("popup.voltage", Number(p.nominal_kv) > 0 ? p.nominal_kv + " kV" : null) +
    lengthSlot +
    row("popup.current", p.is_dc ? "DC" : null) +
    row("popup.placement", p.is_undergrnd ? t("popup.underground") : null) +
    row("popup.operator", p.operator) +
    osmLink(p, id, "way")],
  [["hifld-transmission-lines-hv", "hifld-transmission-lines-mv", "hifld-transmission-lines-lv", "hifld-transmission-lines-unknown", "hifld-transmission-lines-dc"], (p: Record<string, unknown>) =>
    title(featureName("hifld-transmission-lines", p) ?? t("popup.hifldTransmissionLine")) +
    row("popup.voltage", p.VOLTAGE ? p.VOLTAGE + " kV" : null) +
    lengthSlot +
    row("popup.class", p.VOLT_CLASS) +
    row("popup.owner", p.OWNER) +
    row("popup.type", p.TYPE) +
    row("popup.status", p.STATUS) +
    row("popup.hifldId", p.ID)],
  [["osm-substations-points-hv", "osm-substations-points-lv"], substationRenderer("node")],
  [["osm-substations-polygons-fill"], substationRenderer("way")],
  [["hifld-substations-hv", "hifld-substations-lv"], (p: Record<string, unknown>) =>
    title((p.name as string) || t("popup.hifldSubstation")) +
    row("popup.maxKv", p.max_kv) +
    row("popup.minKv", p.min_kv) +
    row("popup.hifldId", p.hifld_id)],
  [["eia-gen-circles"], renderEiaGen],
  [["wecc-paths-circles"], renderWeccPath],
  [["osm-plant-icons"], plantRenderer("popup.osmPowerPlant")],
  [["osm-plants-polygons-fill"], plantRenderer("popup.powerPlantSite")],
  [["osm-gen-circles"], (p: Record<string, unknown>) =>
    title((p.name as string) || t("popup.osmGenerator")) +
    row("popup.fuel", p.source) +
    row("popup.method", p.gen_method) +
    row("popup.type", p.gen_type) +
    row("popup.capacity", p.output_mw ? p.output_mw + " MW" : null) +
    row("popup.operator", p.operator)],
  [["hifld-natgas-interstate", "hifld-natgas-intrastate", "hifld-natgas-hgl", "hifld-natgas-gathering"], (p: Record<string, unknown>) =>
    title((p.name as string) || (p.operator as string) || t("popup.hifldPipeline")) +
    row("popup.type", p.pipe_type) +
    lengthSlot +
    row("popup.operator", p.operator)],
  [["hifld-natgas-points"], renderHifldNatgasPts],
  [["osm-pipelines-lines"], (p: Record<string, unknown>) =>
    title((p.name as string) || t("popup.pipeline")) +
    row("popup.substance", p.substance) +
    row("popup.type", p.facil_type) +
    lengthSlot +
    row("popup.operator", p.operator)],
  [["railroads"], (p: Record<string, unknown>) =>
    title((p.RROWNER1 as string) || t("popup.railroad")) +
    row("popup.subdivision", p.SUBDIV) +
    row("popup.division", p.DIVISION) +
    row("popup.branch", p.BRANCH) +
    row("popup.netClass", RAIL_NET_LABELS[p.NET as string] || (p.NET as string)) +
    row("popup.tracks", p.TRACKS) +
    row("popup.passenger", p.PASSNGR ? t("popup.yes") : null) +
    lengthSlot +
    row("popup.state", p.STATEAB)],
  [["osm-pipelines-points"], (p: Record<string, unknown>) =>
    title((p.pipeline as string) || t("popup.pipelineFeature")) +
    row("popup.operator", p.operator)],
  [["osm-dc-circles", "osm-dc-points", "osm-dc-heat-points"], (p: Record<string, unknown>, id?: unknown) =>
    title((p.name as string) || t("popup.dataCenter")) +
    row("popup.operator", p.operator) +
    row("popup.siteCode", p.im3_ref) +
    websiteRow(p.website as string) +
    row("popup.city", p.addr_city) +
    row("popup.state", p.addr_state) +
    row("popup.since", p.start_date) +
    row("popup.size", Number(p.im3_sqft) > 0 ? fmtAreaSqFt(Number(p.im3_sqft)) + " (IM3)" : null) +
    // no fid and no osm_type (an older build): skip the link rather than guess the type
    osmLink(p, id)],
  [["mines-icons"], (p: Record<string, unknown>) =>
    title((p.name as string) || t("popup.mine")) +
    row("popup.commodity", p.commodity) +
    row("popup.status", p.status === "active" ? t("popup.active") : t("popup.retiredIdled")) +
    row("popup.peakEmployment", p.employees) +
    row("popup.operator", p.operator) +
    row("popup.state", p.state)],
  [["nrel-hydrothermal-points"], renderGeoHydroPts],
  [["padus-fill"], (p: Record<string, unknown>) =>
    title((p.name as string) || t("popup.protectedLand")) +
    row("popup.designation", p.desig) +
    row("popup.manager", p.mng_agency) +
    row("popup.managerType", p.mng_type) +
    row("popup.gapStatus", p.gap) +
    row("popup.publicAccess", p.access) +
    row("popup.area", p.acres ? fmtAreaAcres(Number(p.acres)) : null) +
    row("popup.state", p.state) +
    row("popup.established", p.yr_est) +
    footer(t("popup.padusFooter"))],
  [["tribal-fill"], (p: Record<string, unknown>) =>
    title((p.name as string) || t("popup.tribalCensus")) +
    row("popup.areaType", p.area_type) +
    row("popup.recognition", p.recognized) +
    row("popup.landArea", p.acres_land ? fmtAreaAcres(Number(p.acres_land)) : null) +
    footer(t("popup.tribalCensusFooter"))],
  [["bia-tribal-fill"], (p: Record<string, unknown>) =>
    title((p.LARNAME as string) || t("popup.tribalBia")) +
    row("popup.agency", p.AGENCY) +
    footer(t("popup.tribalBiaFooter"))],
  [["crithab-fill"], (p: Record<string, unknown>) =>
    title((p.comname as string) || (p.sciname as string) || t("popup.criticalHabitat")) +
    row("popup.scientificName", p.sciname) +
    row("popup.status", p.status) +
    row("popup.listing", p.listing_st) +
    row("popup.unit", p.unitname) +
    row("popup.subunit", p.subunitnam) +
    row("popup.effective", p.effectdate)],
  [["nerc-fill"], (p: Record<string, unknown>) =>
    title((p.sub_nm as string) || (p.code as string) || t("popup.nercRegion")) +
    row("popup.region", p.region) +
    row("popup.code", p.code) +
    websiteRow(p.website as string)],
  [["ba-fill"], renderBa],
  [["eiaba-fill"], (p: Record<string, unknown>) =>
    title((p.name as string) || t("popup.balancingAuthority")) +
    row("popup.abbreviation", p.abbrev) +
    row("popup.area", p.area_sqmi ? fmtArea(Number(p.area_sqmi) * 2589988.11) : null)],
  [["retail-fill"], renderRetail],
  [["countries-fill"], (p: Record<string, unknown>) =>
    title((p.name as string) || t("popup.country")) +
    row("popup.isoCode", p.iso_a3)],
  [["admin1-fill"], (p: Record<string, unknown>) =>
    // `country` is absent from some builds — row() drops it cleanly rather
    // than rendering a blank/"undefined" line.
    title((p.name as string) || t("popup.state")) +
    row("popup.country", p.country) +
    row("popup.isoCode", p.iso_a3)],
  [["us-states-fill"], (p: Record<string, unknown>) =>
    title((p.name as string) || t("popup.state")) +
    row("popup.abbreviation", p.stusps) +
    row("popup.geoid", p.geoid)],
  [["us-counties-fill"], (p: Record<string, unknown>) => {
    return title(countyHeading(p)) + row("popup.geoid", p.GEOID);
  }],
  [["us-zcta-fill"], (p: Record<string, unknown>) =>
    title(`ZCTA ${p.zcta5 ?? ""}`) +
    footer(t("popup.zctaNote"))],
  [["wildfire-incidents-circle"], (p: Record<string, unknown>) => incidentHtml(p)],
  [["wildfire-ahead-fill"], aheadHtml],
  [["fire-history-lines-stretch"], historyHtml],
  [[BOARD_LAYER], (p: Record<string, unknown>) => {
    const board = boardFire(p);
    return board.record._type === "incident" ? incidentHtml(board.record, board) : perimeterHtml(board.record, board);
  }],
  [["nws-alerts-fill"], (p: Record<string, unknown>) => {
    const severity = [p.severity, p.urgency && `(${p.urgency})`].filter(Boolean).join(" ");
    const eccc = p.country === "CA";
    const eventTitle = ((p.event as string) || t("popup.weatherAlert")) + (eccc ? " (ECCC)" : "");
    return title(eventTitle) +
      row("popup.severity", severity) +
      row("popup.onset", fmtDt(p.onset)) +
      row("popup.ends", fmtDt(p.ends || p.expires)) +
      row("popup.area", p.areaDesc) +
      row("popup.issuedBy", p.senderName) +
      row("popup.headline", p.headline);
  }],
  [["odin-outages-fill"], (p: Record<string, unknown>) => {
    // Numbers come from the feature-state join (merged into p by popup.ts);
    // county NAME/STATE_NAME come from the county_boundaries tile properties.
    // No join value → unlit county → no popup.
    if (p.odin_out == null) return "";
    const fmt = (v: unknown) => escapeHtml(Number(v).toLocaleString(getLocale()));
    // No "Since" column: the snapshot's per-utility `since` is min(start) across
    // the group, so 1 customer out for 8h dominates 1000 out for 2min — a
    // worst-case time that reads worse than reality. Per-report times live in
    // the raw incident pager instead.
    const hasUtils = Array.isArray(p.odin_utils) && p.odin_utils.length;
    // County total lives in the table's Total row; without a per-utility
    // breakdown (older snapshot) it falls back to a plain popup row.
    const utilRows = hasUtils
      ? `<table class="popup-table"><thead><tr><th>${escapeHtml(t("popup.utilityOutageMap"))}</th><th>${escapeHtml(t("popup.out"))}</th></tr></thead><tbody>` +
        (p.odin_utils as [string, number, number, (string | null)?][]).map(([name, out]) => {
          const href = `https://www.google.com/search?q=${encodeURIComponent(`${name} power outage map`)}`;
          return `<tr><td><a href="${href}" target="_blank" rel="noopener">${escapeHtml(name)} ↗</a></td>` +
            `<td>${fmt(out)}</td></tr>`;
        }).join("") +
        `<tr class="popup-table-total"><td>${escapeHtml(t("popup.totalCustomersAffected"))}</td><td>${fmt(p.odin_out)}</td></tr>` +
        `</tbody></table>`
      : "";
    // Per-outage report pager: shell only — records are fetched on demand
    // and the buttons are wired by odin-outages.ts (document-level delegation).
    const rawUi = typeof p.GEOID === "string"
      ? `<div class="odin-raw" data-fips="${escapeHtml(p.GEOID)}">` +
        `<button type="button" class="odin-raw-btn">${escapeHtml(t("popup.viewIncidentReports"))}</button>` +
        `<div class="odin-raw-body"></div></div>`
      : "";
    return title(countyHeading(p)) +
      (hasUtils ? "" : row("popup.customersAffected", typeof p.odin_out === "number" ? Number(p.odin_out).toLocaleString(getLocale()) : p.odin_out)) +
      row("popup.activeIncidents", p.odin_n) +
      utilRows +
      rawUi +
      footer(t("popup.odinFooter"));
  }],
  [["dcm-points", "dcm-county-fill", "dcm-state-fill", "dcm-utility-fill"], renderDcMoratorium],
  [["fema-nri-fill"], (p: Record<string, unknown>) => {
    // Rating/score come from the feature-state join (merged into p by popup.ts);
    // county NAME/STATE_NAME from the county_boundaries tile properties.
    if (p.nri_r == null) return "";
    const rating = (code: unknown, score: unknown) => {
      const key = NRI_RATINGS.find(r => r.code === code)?.labelKey;
      if (!key) return null;
      const label = t(key);
      // Codes 1–5 are ratings; 6 ("Insufficient Data") carries no percentile.
      return typeof score === "number" && Number(code) <= 5
        ? t("popup.nriPercentile", { rating: label, score: score.toFixed(1) })
        : label;
    };
    const hazard = nriHazard();
    const version = nriVersion();
    return title(countyHeading(p)) +
      rawRow(nriHazardLabel(hazard), rating(p.nri_r, p.nri_s)) +
      (hazard === DEFAULT_NRI_HAZARD ? "" : rawRow(nriHazardLabel(DEFAULT_NRI_HAZARD), rating(p.nri_cr, p.nri_cs))) +
      footer(t("popup.nriFooter", { version: version ? ` (${version})` : "" }));
  }],
  [["nws-zone-fill"], (p: Record<string, unknown>) => {
    // nws_group comes from the feature-state join (merged into p by popup.ts).
    // No join value → unlit zone → no popup.
    if (p.nws_group == null) return "";
    const type = p.type as string;
    const ugc = p.ugc as string;
    const entries = lookupByZone(type, ugc);
    if (!entries.length) return "";
    const heading = (p.name as string || t("popup.weatherZone")) + (type === "fire" ? ` (${t("popup.fireWeatherZone")})` : type === "marine" ? ` (${t("popup.marineZone")})` : "");
    return title(heading) + renderZoneAlertList(entries);
  }],
  [["nws-county-fill"], (p: Record<string, unknown>) => {
    // Same unlit-feature guard as nws-zone-fill, keyed by county GEOID instead.
    if (p.nws_group == null) return "";
    const geoid = p.GEOID as string;
    const entries = lookupByFips(geoid);
    if (!entries.length) return "";
    return title(countyHeading(p)) + renderZoneAlertList(entries);
  }],
  [["wildfire-smoke-fill"], (p: Record<string, unknown>) =>
    title(t("popup.smokePlume")) +
    row("popup.density", p.density as string) +
    row("popup.satellite", p.satellite) +
    row("popup.start", p.start_dt) +
    row("popup.end", p.end_dt)],
  [["wildfire-perimeters-fill"], (p: Record<string, unknown>) => perimeterHtml(p)],
  [["wildfire-hotspots-circle"], (p: Record<string, unknown>) =>
    title(t("popup.fireHotspot")) +
    row("popup.frp", p.frp ? p.frp + " MW" : null) +
    row("popup.confidence", p.confidence === "h" ? t("popup.high") : p.confidence === "n" ? t("popup.nominal") : p.confidence) +
    row("popup.satellite", p.satellite) +
    row("popup.detected", p.acq_date ? p.acq_date + (p.acq_time ? " " + String(p.acq_time).padStart(4, "0").replace(/(..)(..)/, "$1:$2") + " UTC" : "") : null) +
    row("popup.age", p.age_hours != null ? t("popup.hoursAgo", { hours: String(p.age_hours) }) : null)],
  [["boem-wind-leases-fill"], (p: Record<string, unknown>) =>
    title((p.project as string) || (p.company as string) || t("popup.offshoreWindLease")) +
    row("popup.company", p.company) +
    row("popup.leaseNo", p.lease) +
    row("popup.type", p.type) +
    row("popup.state", p.state) +
    row("popup.area", p.acres ? fmtAreaAcres(Number(p.acres)) : null) +
    row("popup.leaseDate", p.date) +
    row("popup.term", p.term)],
] as [string[], Renderer][];

for (const [ids, fn] of _defs) {
  for (const id of ids) POPUP_RENDERERS[id] = fn;
}

export function buildUserFeatureHtml(p: Record<string, unknown>) {
  const name = (p.name || p.Name || p.label || p.title || "Feature") as string;
  const skip = new Set([
    "__uid", "__src", "name", "Name", "label", "title",
    "styleUrl", "styleHash", "styleMapHash", "stroke", "stroke-width",
    "stroke-opacity", "fill", "fill-opacity", "icon", "visibility",
  ]);
  let html = title(name);
  for (const [k, v] of Object.entries(p)) {
    if (skip.has(k) || v == null || typeof v === "object") continue;
    html += rawRow(k, v);
  }
  return html;
}

// A linked service's feature: its title, the rows its library entry names or else every property as text (each key and
// value escaped — a service is outside data), capped, and the service's credit.
export const SERVICE_POPUP_MAX_PROPS = 30;
export const SERVICE_POPUP_MAX_CHARS = 200;
const clip = (v: string) => v.length > SERVICE_POPUP_MAX_CHARS ? v.slice(0, SERVICE_POPUP_MAX_CHARS - 1) + "…" : v;

function serviceValue(f: PopupField, v: unknown): unknown {
  if (v == null || v === "") return null;
  if (f.values) return f.values[String(v)] ?? v;
  if (f.format === "date") return fmtDt(v);
  const n = Number(v);
  if (!f.format || !Number.isFinite(n)) return v;
  return f.format === "acres" ? (n > 0 && n < 1 ? "under 1 acre" : fmtAreaAcres(n)) : f.format === "percent" ? n + "%" : Math.round(n);
}

export function buildServiceFeatureHtml(service: Pick<LinkedService, "title" | "credit">, p: Record<string, unknown>, fields?: PopupField[]) {
  if (fields) {
    const rows = fields.map(f => {
      const v = serviceValue(f, p[f.field]);
      return rawRow(f.label, v == null ? v : clip(String(v)));
    });
    return title(service.title) + rows.join("") + (service.credit ? footer(service.credit) : "");
  }
  const entries = Object.entries(p).filter(([, v]) => v != null && v !== "");
  let html = title(service.title);
  for (const [k, v] of entries.slice(0, SERVICE_POPUP_MAX_PROPS))
    html += rawRow(clip(k), clip(typeof v === "object" ? JSON.stringify(v) : String(v)));
  if (entries.length > SERVICE_POPUP_MAX_PROPS)
    html += footer(t("services.popup.more", { count: entries.length - SERVICE_POPUP_MAX_PROPS }));
  if (service.credit) html += footer(service.credit);
  return html;
}

function serviceOf(layerId: string) {
  const id = layerId.slice(SERVICE_LAYER_PREFIX.length).replace(/-(fill|line|circle)$/, "");
  return state.services.find(s => s.id === id);
}

// `id` is the clicked feature's MapLibre id (a native stable id rides there).
// Copies stored before the single world archive name the band's style layer
// with a voltage-band segment; the layer id has none.
export const migrateSrc = (src: unknown) =>
  typeof src === "string" ? src.replace(/^osm-transmission-lines-kv\d+-/, "osm-transmission-lines-") : src;

export function buildPopupHtml(layerId: string, properties: Record<string, unknown>, id?: unknown) {
  if (layerId.startsWith(SERVICE_LAYER_PREFIX)) {
    const service = serviceOf(layerId);
    return service ? buildServiceFeatureHtml(service, properties, serviceLibraryEntry(service)?.popup) : null;
  }
  if (layerId.startsWith("user-")) {
    // Features copied from a main layer carry __src = origin layer id; reuse its
    // formatted popup so the source's data/labels survive the copy.
    const src = migrateSrc(properties.__src);
    if (typeof src === "string" && Object.hasOwn(POPUP_RENDERERS, src)) return POPUP_RENDERERS[src](properties);
    return buildUserFeatureHtml(properties);
  }
  return Object.hasOwn(POPUP_RENDERERS, layerId) ? POPUP_RENDERERS[layerId](properties, id) : null;
}

export const hasPopupRenderer = (mapLayerId: string) => Object.hasOwn(POPUP_RENDERERS, mapLayerId);
