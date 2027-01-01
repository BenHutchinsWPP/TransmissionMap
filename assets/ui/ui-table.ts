// ─── Table drawer (lazy chunk) ───────────────────────────────────────────────
// A dataset's rows as a table in a bottom drawer. Nothing here is in the view
// or the link; the drawer lasts the tab (sessionStorage `tm-drawer`, kept by
// drawer.ts; the table's part below).
//   showTable(req)       open (or replace) the drawer's one table. A request
//                        with only a layerId shows what the map draws when the
//                        layer is on (asDrawn), else the view's `where` and
//                        Area for it; `ids` limits it to those features,
//                        `focusId` makes that row active. Before the first
//                        load of a GeoJSON file over 2 MiB the drawer states
//                        its size and asks; closing the drawer or the next
//                        showTable() answers "no". A sort, a filter or any other
//                        control used before the answer waits for that load.
//   zoomToSelection()    fit the map to state.sel's features.
//   prepareRestore(s) / startRestore(s)  the table's half of a restore of this
//                        tab (drawer.ts's restoreDrawer, through table-open.ts):
//                        whether the snapshot's layer is queryable now (a
//                        vector-tile layer after the map's `idle`), then the
//                        table as the snapshot left it (its fields checked
//                        against describe(); a large file through the size
//                        prompt, never answered for the visitor). startRestore
//                        runs synchronously up to its first wait.
// Rows come from dataset-query.ts's query() (≤ QUERY_MAX_ROWS, sorted there,
// so a sort re-queries); the left column is aggregate() over the same options.
// While the sort is not the one the table opens with (defaultSumField,
// descending, else file order), an "Original order" button puts it back: in
// the footer, or on a compact layout beside the folded summary (paintUnsort).
// What is asked, what was answered and which answer is too late are
// table-query.ts's; this module passes it the gestures and draws its notices.
// The grid is Tabulator (tabulator-tables, this chunk only), a renderer and
// nothing more: it never sorts, filters or groups; query()/aggregate() do, and
// a header click re-queries. Copy is not paint: a cell copies its raw value
// (full precision; a string formula-guarded like the CSV, tabs and line breaks
// flattened), never the display text. Footguns, all handled below: fields are
// positional (`f0`, `f1`, …) since a field name may hold a dot, which Tabulator
// reads as a path; a drag must make a range, not a text selection, or Ctrl+C
// copies the selection (style.css: user-select none); Tabulator resets the
// range on every data load and would take focus with it (selectableRangeAutoFocus
// off); the header's controls keep mousedown from Tabulator; a formatter's
// string is HTML to Tabulator, so cells are text nodes; and Tabulator's
// clipboard module writes each copied value into an HTML table by innerHTML, so
// the copy is this module's own (copyRange: text only, inside the keypress).
// A row click highlights the feature (highlights.ts, as its 'table' owner) and
// fits the camera to it. "Select" commits the checked rows (or every row, up to
// MAX_SELECTION_IDS) through panel-mirror.ts's commitSelection (one 'url:write').
// Column filters filter the map too: a header's ▾ applies conditions to the
// layer's `where` through map-api.ts setWhere (validated as a link is; one
// 'url:write', its own undo step), so the map, the table, the CSV, templates
// and the link agree. A vector-tile layer with a columns file (dataset-query.ts
// scope 'dataset') lists the whole dataset: the partial note follows each
// result's `complete`, the size prompt uses the file's planned bytes
// (plannedReadBytes), and a row (`pointOnly`) carries only a point on its feature,
// so a row's highlight and fit use the loaded tile feature with its id (else
// the camera goes to the point and the highlight is retried at the next
// `idle`; the point itself is never drawn). Any other vector-tile layer covers
// the current view only. A table that follows the view reloads when the layer's `where` changes
// elsewhere; one asked for with its own conditions keeps them until a column
// filter makes them the view's. The summary bars of a `barsFilter` table write the
// view's conditions, but in a table with its own conditions, Area or rows (not
// asDrawn) its own. A table in TABLE_LOOKS (the wildfire tables) also
// follows its file: a new one ('layer:data') is read in without moving the reader
// (placeOf / backTo) or the camera.
// Fixed strings carry data-i18n* keys (ui.ts's lang:changed handler
// re-translates them); the rest, the status line included (setStatus keeps
// its key), is redrawn by this module's own lang:changed subscriber.
// The table is one pane of the drawer (drawer.ts, the shell): this module binds
// itself there at load (bindTable) and wires its controls on the drawer's root
// once it exists (mount).
// Deps: utils/utils-dom.ts (h), tabulator-tables (+ its simple theme CSS), state.ts, state-bus.ts (on),
//       table-query.ts, dataset-query.ts, feature-id.ts, highlights.ts, filters.ts (drawnFilterLabels),
//       panel-mirror.ts (commitSelection, conditionLabel), map-api.ts (setWhere),
//       view-validate.ts (validateWhere), user-data-export.ts (toCsv, downloadFile),
//       grid-copy.ts (range-grid options, copy key, clipValue, tsvOf, copyText),
//       layers/layer-source.ts (layerSourceId, layerDataUrl), ../area-labels.ts,
//       registry (layerById), area-filter.ts (areaCondition),
//       view-validate.ts (MAX_SELECTION_IDS), i18n (t),
//       wildfire-cells.ts (TABLE_LOOKS: one layer's own cells, bar icons, bar
//       order, whether all bars are listed, and row class, looked up by layer id; labelOf: the label a field is
//       shown under, while the CSV, a copy, the filter pills and the snapshot name the field),
//       wildfire-strip.ts (hasStrip, paintStrip: the words above a wildfire table's grid; stripFor: the same
//       sentences as note rows of its CSV), wildfire-open.ts (hidesSmall),
//       drawer.ts (the shell: panel, openPane, closePane, paneOpen, selectPane,
//       drawerPadding, drawerChanged, mapIdle, noteVisitorAct, bindTable,
//       registerSnapshotPart), drawer-snapshot.ts (types);
//       user-data/copy-fit.ts (caps,
//       showCopyResult, downloadCopy); user-data/copy-rows.ts (dynamic import:
//       "Copy N checked to My Data" on a GeoJSON layer, a tiled point layer or a
//       layer with GeoParquet geometry, shown once copyAvailable answers true; its wording
//       follows copyNoun: lines, else features).
// Loaded by: table-open.ts (dynamic import); drawer-test-names.ts (tests).

import {
  Tabulator, FormatModule, FrozenColumnsModule, InteractionModule, KeybindingsModule,
  MoveColumnsModule, ResizeColumnsModule, SelectRangeModule,
  type CellComponent, type ColumnDefinition, type RowComponent,
} from 'tabulator-tables';
import 'tabulator-tables/dist/css/tabulator_simple.min.css';
import { state } from '../state.js';
import { layerById } from '../../src/registry/index.js';
import { MAX_SELECTION_IDS, validateWhere } from '../../src/registry/view-validate.js';
import type { Condition } from '../../src/registry/condition-compile.js';
import { areaCondition, type AreaFilter } from '../../src/registry/area-filter.js';
import { featureId, type FeatureId } from '../feature-id.js';
import {
  query, count, describe, hasColumns, QUERY_MAX_ROWS,
  type QueryRow, type FieldInfo,
} from '../query/dataset-query.js';
import { tableQuery, type TableQuery, type TableRequest, type Seen, type Notice } from './table-query.js';
import { setHighlightFeatures, clearHighlights, highlightOwner } from '../highlights.js';
import { drawnFilterLabels } from '../filters.js';
import { commitSelection, conditionLabel } from './panel-mirror.js';
import { setWhere } from '../map-api.js';
import { toCsv, downloadFile } from '../user-data/user-data-export.js';
import { layerSourceId, layerDataUrl } from '../layers/layer-source.js';
import { areaLabel, areaLabelsNow } from '../area-labels.js';
import { on } from '../state-bus.js';
import { t, getLocale } from '../../src/i18n/index.js';
import { h } from '../utils/utils-dom.js';
import type { TableSnapshot } from './drawer-snapshot.js';
import {
  panel, openPane, closePane, paneOpen, selectPane, drawerPadding, drawerChanged, mapIdle,
  noteVisitorAct, bindTable, registerSnapshotPart,
} from './drawer.js';
import { GRID_RANGE_DEFAULTS, isCopyKey, keepFromGrid, clipValue, tsvOf, copyText } from './grid-copy.js';
import { MAX_COPY_ITEMS, showCopyResult, downloadCopy } from '../user-data/copy-fit.js';
import { TABLE_LOOKS, labelOf, svgIcon } from './wildfire-cells.js';
import { hasStrip, paintStrip, stripFor, STRIP_FAILED, type StripInput } from './wildfire-strip.js';
import { hidesSmall } from './wildfire-open.js';

export type { TableRequest };

const SIZE_WARN_BYTES = 2 * 1024 * 1024;
const MAX_BARS = 10;
const PHONE_BARS = 6;   // of a list with all its bars, those a compact layout shows folded (style.css)
const MAX_PILL_VALUES = 4;

interface Table {
  q: TableQuery;             // what is asked and answered; its checks and active row
  fields: FieldInfo[];       // every allowed field: the query, the CSV and the Columns panel
  idField: string;
  shown: Set<string>;        // the columns on screen, in screen order (shownCols' entry for the layer)
  canFilter: boolean;        // the layer takes `where` conditions (the header's ▾)
  unfolded: boolean;         // a compact layout lists all the bars
  strip?: StripInput | typeof STRIP_FAILED;   // a wildfire table's strip; `area` is named when it is painted
  init?: TableSnapshot;      // a restore's checks, active row and scroll, until the first load lands
}

let drawer: HTMLElement | null = null;   // the drawer's root, from drawer.ts (mount)
let tbl: Table | null = null;
let opener: HTMLElement | null = null;

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => drawer!.querySelector<T>(sel)!;
const fmt = (n: number, digits = 1) => n.toLocaleString(getLocale(), { maximumFractionDigits: digits });
const isMw = (field: string) => /(^|_)mw$/i.test(field);
const fmtSum = (n: number, field: string) => !field ? fmt(n, 0)
  : isMw(field) ? (Math.abs(n) >= 1000 ? `${fmt(n / 1000)} GW` : `${fmt(n)} MW`) : fmt(n);
/** A sum over `rows` rows that leaves `uncounted` of them out: a floor, or no figure when it leaves out all. */
const fmtPartSum = (n: number, field: string, uncounted: number, rows: number) => !uncounted ? fmtSum(n, field)
  : uncounted >= rows ? t('wf.ahead.sumNone') : `≥ ${fmtSum(n, field)}`;

// ─── Public entry points ─────────────────────────────────────────────────────
export function showTable(req: TableRequest): Promise<void> {
  noteVisitorAct();
  return openTable(req);
}

/** showTable, or (with `init`) a restore: the snapshot's sort, grouping, sum
 *  field, bar filter and columns where they still belong to the layer, and no
 *  focus moved. */
async function openTable(req: TableRequest, init?: TableSnapshot): Promise<void> {
  const entry = layerById(req.layerId);
  const d = describe(req.layerId);
  if (!entry || !d.ok || !d.result.queryable) return;
  panel('table');
  sizeAnswer?.(false);
  if (!tbl) {
    const a = document.activeElement as HTMLElement | null;
    opener = a && a !== document.body ? a : null;
  }
  const ordered = orderFields(d.result.fields, d.result.idField);
  const groupables = ordered.filter(f => (f.values || f.valueCount) && !f.list);
  const idField = d.result.idField;
  // A designed default list leads the columns in its own order.
  const pin = TABLE_DEFAULT_COLUMNS[req.layerId] ?? [];
  const at = (f: FieldInfo) => pin.includes(f.name) ? pin.indexOf(f.name) : pin.length;
  const fields = [...ordered].sort((a, b) => at(a) - at(b));
  const names = new Set(fields.map(f => f.name));
  const restoredCols = init?.shown.filter(n => names.has(n)) ?? [];
  if (restoredCols.length) shownCols.set(req.layerId, new Set(restoredCols));
  if (!shownCols.has(req.layerId)) shownCols.set(req.layerId, new Set(defaultColumns(req.layerId, ordered, idField)));
  const summable = summableFields(ordered).map(f => f.name);
  const groupBy = init?.groupBy !== undefined && (init.groupBy === '' || groupables.some(f => f.name === init.groupBy))
    ? init.groupBy : groupables[0]?.name ?? '';
  const openingField = defaultSumField(ordered);
  const sumField = init?.sumField !== undefined && (init.sumField === '' || summable.includes(init.sumField))
    ? init.sumField : openingField;
  tbl?.q.close();
  const tb: Table = {
    q: tableQuery({
      req, fields, partial: !d.result.complete, groupBy, sumField,
      barFilter: init && !TABLE_LOOKS[req.layerId]?.barsFilter ? init.barFilter : null,
      barsFilter: TABLE_LOOKS[req.layerId]?.barsFilter,
      sort: init?.sort !== undefined && (init.sort === null || names.has(init.sort.field)) ? init.sort : undefined,
      opening: openingField ? { field: openingField, desc: true } : null,
      marks: init && { checked: init.checked, active: init.active },
      bars: TABLE_LOOKS[req.layerId]?.bars,
      strip: hasStrip(req.layerId) ? (seen, shown, rows) => stripInput(req.layerId, seen, shown, rows, !!tb.q.sort) : undefined,
    }, n => onNotice(tb, n)),
    fields, idField, shown: shownCols.get(req.layerId)!,
    canFilter: !validateWhere(req.layerId, []), unfolded: false, init,
  };
  tbl = tb;
  showColPanel(false);
  syncColsButton();
  $('.td-tab-name').dataset.i18n = entry.titleKey;
  $('.td-tab-name').textContent = t(entry.titleKey);
  drawer!.dataset.layer = req.layerId;
  $<HTMLSelectElement>('.td-groupby').replaceChildren(
    ...groupables.map(f => new Option(labelOf(req.layerId, f.name), f.name)));
  $<HTMLSelectElement>('.td-groupby').value = tb.q.groupBy;
  $('.td-group-ctl').hidden = !groupables.length;
  $<HTMLSelectElement>('.td-sum').replaceChildren(
    new Option(t('table.count'), ''), ...summableFields(ordered).map(f => new Option(labelOf(req.layerId, f.name), f.name)));
  $<HTMLSelectElement>('.td-sum').value = tb.q.sumField;
  $('.td-credit').innerHTML = entry.data!.credit;   // the registry's own credit markup
  open(!!init);
  clearHighlights('table');
  const src = layerSourceId(req.layerId);
  if (entry.data!.kind === 'geojson' && !state.sourcesLoaded[src]) {
    const bytes = await contentLength(layerDataUrl(src));
    if (tbl !== tb) return;
    if (bytes > SIZE_WARN_BYTES && !await confirmSize(bytes, !init)) { if (tbl === tb) closeTable(); return; }
  } else if (hasColumns(req.layerId)) {
    const bytes = await tb.q.plannedBytes();
    if (tbl !== tb) return;
    if (bytes > SIZE_WARN_BYTES && !await confirmSize(bytes, !init)) { if (tbl === tb) closeTable(); return; }
  }
  await tb.q.start();
}

export async function zoomToSelection(): Promise<void> {
  const sel = state.sel;
  if (!sel) return;
  const boxes: BBox[] = [];
  for (const [layerId, ids] of Object.entries(sel.ids)) {
    if (!ids.length) continue;
    const r = await query(layerId, { ids, limit: QUERY_MAX_ROWS });
    if (r.ok) for (const row of r.result.rows) { const b = bbox(row.feature.geometry); if (b) boxes.push(b); }
  }
  if (boxes.length) fitTo(boxes.reduce(union), false);
}

export function closeTable(): void { closePane('table'); }

/** The drawer closes the table (its × or Esc, closePane): what it held goes;
 *  focus returns to what opened it. */
function dropTable(): HTMLElement | null {
  tbl?.q.close();
  sizeAnswer?.(false);
  showColPanel(false);
  clearHighlights('table');
  tbl = null;
  if (drawer) { delete drawer.dataset.layer; paintStrip($('.td-strip'), '', null); }
  const back = opener;
  opener = null;
  return back;
}

// ─── Fields and options ──────────────────────────────────────────────────────
// Name-like display fields first, then the schema's fields, the region lists,
// and the id column last. The rank is also the Columns panel's group.
const rankOf = (f: FieldInfo, idField: string) => f.name === idField ? 3 : !f.ops.length ? 0 : f.list ? 2 : 1;
const RANK_KEYS = ['table.colGroupNames', 'table.colGroupFields', 'table.colGroupRegions', 'table.colGroupId'];

function orderFields(fields: FieldInfo[], idField: string): FieldInfo[] {
  return [...fields].sort((a, b) => rankOf(a, idField) - rankOf(b, idField));
}

// The columns a table starts with: the layer's designed list (the useful
// columns, in order; the Columns panel lists them first as Suggested and every
// other field below them, off), else every field but the region lists and the
// id. Shown columns are a render choice only — the query, the sort, the
// group-by and the CSV keep every allowed field.
export const TABLE_DEFAULT_COLUMNS: Record<string, string[]> = {
  'eia-generators': ['plant_name', 'technology', 'nameplate_mw', 'gen_status', 'op_year', 'state', 'ba_code', 'utility_name'],
  'osm-plants-points': ['name', 'source', 'output_mw', 'operator', 'start_date', 'countries', 'admin1'],
  'osm-plants-polygons': ['name', 'source', 'output_mw', 'operator', 'start_date', 'countries', 'admin1'],
  'osm-generators': ['name', 'source', 'output_mw', 'operator', 'gen_method', 'gen_type', 'countries'],
  'osm-substations-points': ['name', 'operator', 'nominal_kv', 'sub_type', 'countries', 'admin1'],
  'osm-substations-polygons': ['name', 'operator', 'nominal_kv', 'sub_type', 'countries', 'admin1'],
  'hifld-substations': ['name', 'max_kv', 'min_kv', 'states'],
  'osm-transmission-lines': ['name', 'nominal_kv', 'operator', 'countries', 'admin1'],
  'hifld-transmission-lines': ['OWNER', 'VOLTAGE', 'VOLT_CLASS', 'STATUS', 'TYPE', 'SUB_1', 'SUB_2', 'states'],
  'ogf-planned-transmission': ['Project', 'Owner', 'Status', 'FP_Filter', 'SP_Filter', 'MaxVolt', 'CapacityMW', 'EstYear', 'Type', 'Length_mi', 'FromSub', 'ToSub', 'StatesFull', 'Region'],
  'westtec-10yr': ['name', 'scenario', 'dataset', 'upgrade_type', 'voltage_kv', 'line_type', 'length_mi'],
  'osm-pipelines-lines': ['name', 'substance', 'operator', 'countries', 'admin1'],
  'osm-pipelines-points': ['pipeline', 'operator', 'countries', 'admin1'],
  'hifld-natgas-lines': ['name', 'operator', 'pipe_type', 'states'],
  'hifld-natgas-points': ['name', 'fac_type', 'operator', 'status', 'state', 'detail'],
  'railroads': ['RROWNER1', 'SUBDIV', 'BRANCH', 'TRACKS', 'PASSNGR', 'STATEAB', 'NET', 'DIVISION'],
  'nrel-hydrothermal-points': ['name', 'state', 'county', 'temp_c', 'heat_mwt', 'min_depth_m', 'max_depth_m'],
  'mines': ['name', 'commodity', 'status', 'employees', 'operator', 'state'],
  'osm-datacenters': ['name', 'operator', 'addr_city', 'addr_state', 'im3_sqft', 'start_date'],
  'nerc-regions': ['sub_nm', 'region', 'code', 'state'],
  'control-areas': ['name', 'state', 'tot_cap', 'peak_ld', 'min_ld', 'avail_cap', 'year'],
  'eia-ba': ['name', 'area_sqmi'],
  'retail-territories': ['name', 'type', 'state', 'customers', 'retail_mwh', 'sumr_peak', 'wntr_peak', 'hold_co', 'ctrl_area', 'year'],
  'padus': ['name', 'desig', 'mng_agency', 'own_type', 'gap', 'access', 'state', 'acres', 'yr_est'],
  'tribal-lands': ['name', 'area_type', 'recognized', 'acres_land'],
  'bia-tribal-lands': ['LARNAME', 'AGENCY'],
  'crithab': ['comname', 'sciname', 'listing_st', 'status'],
  'dc-moratoriums': ['name', 'state', 'cls', 'level', 'kind', 'n', 'last_event'],
  'boem-wind-leases': ['lease', 'project', 'company', 'type', 'state', 'acres', 'date'],
  'wecc-paths': ['name', 'status', 'rating_category', 'mw_fwd', 'mw_rev', 'dir_fwd', 'dir_rev'],
  'countries': ['name'],
  'admin1': ['name', 'country'],
  'us-states': ['name'],
  'us-counties': ['NAME', 'STATE_NAME', 'STUSPS'],
  'us-zcta': ['zcta5'],
  'wildfire-board': ['status', 'fire', 'nearest_mi', 'earlier_mi', 'earlier_utc', 'nearest_kv', 'owner', 'measured_from', 'data_utc'],
  'wildfire-ahead': ['product', 'office', 'starts_utc', 'ends_utc', 'mi_200', 'mi_500', 'ba_miles'],
  'fire-history-lines': ['year', 'fire', 'miles', 'line', 'nominal_kv', 'operator', 'states', 'ba'],
};

/** Layer id → the columns shown; kept for the session, not across reloads. */
const shownCols = new Map<string, Set<string>>();

export function defaultColumns(layerId: string, fields: FieldInfo[], idField: string): string[] {
  const names = new Set(fields.map(f => f.name));
  const list = TABLE_DEFAULT_COLUMNS[layerId]?.filter(n => names.has(n));
  return list?.length ? list : fields.filter(f => !f.list && f.name !== idField).map(f => f.name);
}

/** The field the summary sums and the rows sort by at first: an MW field,
 *  else the first number field that is not a year or a level (kV); '' = count. */
const summableFields = (fields: FieldInfo[]) => fields.filter(f => f.type === 'number' && f.ops.length && f.additive !== false && !/year/i.test(f.name));

export function defaultSumField(fields: FieldInfo[]): string {
  const summable = summableFields(fields);
  return summable.find(f => isMw(f.name))?.name ?? summable[0]?.name ?? '';
}

/** The Area's names; null for more than three. */
const areaNames = (area: AreaFilter): string | null => area.codes.length > 3 ? null
  : area.codes.map(c => areaLabel(areaLabelsNow(), area.kind, c)).join(', ');

/** What a wildfire table's strip says of the rows just read; the file's own data as it is now. */
async function stripInput(layerId: string, { where, area }: Seen, shown: number, rows: readonly QueryRow[], sorted: boolean): Promise<StripInput> {
  const src = layerSourceId(layerId);
  const features = (state.sourcesData[src] ?? []) as GeoJSON.Feature[];
  const meta = state.liveFcMeta[src], inFile = features.length;
  const uncounted = features.filter(f => f.properties?.mi_200 === null).length;
  const linesDate = features[0]?.properties?.lines_date;   // one build, one date
  const within = area ? await count(layerId, { area }) : null;
  const reached = within?.ok ? within.result.total : null;   // an Area that cannot reach the layer narrows nothing
  const quiet = rows.filter(r => r.props.quiet === true).length;
  const hidden = layerId === 'wildfire-board' && hidesSmall(where)
    ? await count(layerId, { ...(reached !== null && { area: area! }), where: [{ field: 'small', op: '=', value: true }] }) : null;
  const small = hidden?.ok ? hidden.result.total : 0;
  return { shown, inArea: reached ?? inFile, inFile, area: reached === null ? null : '', meta, uncounted, quiet, small, sorted, linesDate };
}

/** The strip's input with the Area named in the current language. */
function namedStrip({ strip, q: { seen } }: Table) {
  const area = seen?.area;
  return strip && strip !== STRIP_FAILED && strip.area !== null && area
    ? { ...strip, area: areaNames(area) ?? t('wf.strip.areas', { n: area.codes.length }) } : strip;
}

function renderStrip(tb: Table) {
  const el = $('.td-strip');
  const held = el.contains(document.activeElement);
  let input = namedStrip(tb) ?? null;
  // The Near-term table's map draws the board; its condition is read as the strip is painted.
  if (input && input !== STRIP_FAILED && tb.q.req.layerId === 'wildfire-ahead')
    input = { ...input, aheadSmall: hidesSmall(state.where['wildfire-board'] ?? []) };
  paintStrip(el, tb.q.req.layerId, input, () => tbl?.q.refresh());
  if (held && !el.contains(document.activeElement)) gridFocus().focus({ preventScroll: true });   // Retry worked
}

// `short`: a pill on screen names at most MAX_PILL_VALUES values of a filter;
// the CSV's note row names them all.
function pillsFor(layerId: string, { view, opts, areaDropped, where, area, ids }: Seen, short = true): string[] {
  const out: string[] = [];
  if (opts.asDrawn) out.push(t('table.asDrawn'));
  if (ids?.length) out.push(t('table.onlySelected', { n: ids.length }));
  // The Area comes before the legend filters, so a phone's one-line footer shows it.
  const cond = opts.asDrawn && area && areaCondition(layerById(layerId)?.dataset, area);
  if (cond && typeof cond === 'object' && 'unfiltered' in cond) areaDropped = true;
  else if (area) {
    out.push(`${t('area.title')}: ${areaNames(area) ?? t('area.selected', { n: area.codes.length })}`);
  }
  if (areaDropped) out.push(t('table.areaNotApplied'));
  if (opts.asDrawn) {
    for (const { title, values } of drawnFilterLabels(layerId, view)) {
      const more = short ? values.length - MAX_PILL_VALUES : 0;
      const shown = more > 0 ? [...values.slice(0, MAX_PILL_VALUES), t('table.more', { n: more })] : values;
      out.push(`${title}: ${shown.join(', ') || '—'}`);
    }
  }
  for (const c of where) out.push(conditionLabel(c));
  return out;
}

/** The layer's own bars, while the table is grouped by their field. */
function barLook({ q }: Table) {
  const bars = TABLE_LOOKS[q.req.layerId]?.bars;
  return bars?.field === q.groupBy ? bars : undefined;
}

// ─── Loading ─────────────────────────────────────────────────────────────────
async function contentLength(url: string | undefined): Promise<number> {
  if (!url) return 0;
  try {
    const r = await fetch(url, { method: 'HEAD' });
    return Number(r.headers.get('content-length')) || 0;
  } catch { return 0; }
}

// The open size prompt's answer; closing the drawer or the next showTable()
// answers it "no", so a caller awaiting showTable() (the chat) always resumes.
let sizeAnswer: ((ok: boolean) => void) | null = null;

function confirmSize(bytes: number, focus = true): Promise<boolean> {
  selectPane('table');
  return new Promise(resolve => {
    sizeAnswer = ok => { sizeAnswer = null; resolve(ok); };
    status = null;
    const line = $('.td-status');
    line.hidden = false;
    line.replaceChildren(document.createTextNode(t('table.sizeWarn', { size: `${fmt(bytes / 1048576)} MB` }) + ' '));
    const btn = (label: string, ok: boolean) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'td-btn';
      b.textContent = label;
      b.addEventListener('click', () => sizeAnswer?.(ok));
      return b;
    };
    const load = btn(t('table.load'), true);
    line.append(load, btn(t('table.cancel'), false));
    if (focus) load.focus();
  });
}

type StatusKind = 'info' | 'warn' | 'error';
// The status line's key, so lang:changed can redraw it; null = empty or the size prompt.
let status: { key: string; params?: Record<string, string | number>; kind: StatusKind } | null = null;

function setStatus(key = '', params?: Record<string, string | number>, kind: StatusKind = 'info') {
  status = key ? { key, params, kind } : null;
  const s = $('.td-status');
  s.hidden = !key;
  s.dataset.kind = kind;
  s.textContent = key ? t(key, params) : '';
}

/** What the query state says: a load began, failed, or has new rows to draw. */
function onNotice(tb: Table, n: Notice): void | Promise<void> {
  if (n.kind === 'asking') { setStatus('table.loading'); return; }
  const init = tb.init;
  tb.init = undefined;
  if (n.kind === 'answer') return drawAnswer(tb, n, init);
  const { layerId } = tb.q.req;
  const strip = hasStrip(layerId);
  if (strip) { tb.strip = STRIP_FAILED; renderStrip(tb); }
  if (strip && !state.sourcesLoaded[layerSourceId(layerId)]) setStatus(); else setStatus('table.error', { reason: n.reason }, 'error');
}

/** Draw a new answer. With `was` (a new file) the reader's place is kept. */
async function drawAnswer(tb: Table, { was, strip, current }: Extract<Notice, { kind: 'answer' }>, init?: TableSnapshot) {
  if (strip) tb.strip = strip;
  const place = was ? placeOf(was) : null;
  const { q } = tb;
  setStatus(q.partial ? 'table.partial' : !q.rows.length && !strip ? 'table.empty' : '', undefined, q.partial ? 'warn' : 'info');
  render();
  await fill(tb, place ? place.scrollTop : init ? init.scrollTop : 0);
  if (!current()) return;
  if (init) drawerChanged();   // render() may have saved before the scroll offset was back
  if (place) {
    backTo(tb, place);
    if (q.active >= 0 && highlightOwner() !== 'table') return;   // a search's highlight stays
  }
  if (q.active < 0) { clearHighlights('table'); return; }
  if (!init && !place) grid!.scrollToRow(q.active, 'center', false).catch(() => {});
  showRow(q.active, false);
}

/** Where the reader is in the table, by feature id, since a new file moves the rows. */
interface Place {
  scrollTop: number;
  bar: string | undefined;                                   // the summary bar that has the focus
  control: { id: FeatureId | null; sel: string } | null;     // the row's own control that has it
  range: { ids: (FeatureId | null)[]; keys: string[] } | null;   // the cell range's first and last row and column
}

/** Before the new rows are drawn: `was` are the ones still on screen. */
function placeOf(was: readonly QueryRow[]): Place {
  const idAt = (i: unknown) => was[Number(i)]?.id ?? null;
  const at = document.activeElement as HTMLElement | null;
  const row = drawer!.contains(at) ? at!.closest<HTMLElement>('.td-grid .tabulator-row') : null;
  const range = grid?.getRanges()[0], holder = holderEl();
  const lines = range?.getRows() ?? [], cols = range?.getColumns() ?? [];
  return {
    scrollTop: wantScroll ?? (holder?.clientHeight ? holder.scrollTop : gridScroll),   // gridScroll follows a frame later
    bar: at?.closest<HTMLElement>('.td-bars [data-bar]')?.dataset.bar,
    control: row && { id: idAt(row.dataset.i), sel: at!.matches('.td-zoom-btn') ? '.td-zoom-btn' : 'input[data-i]' },
    range: lines.length && cols.length ? {
      ids: [lines[0], lines[lines.length - 1]].map(r => idAt((r.getData() as GridRow)._i)),
      keys: [cols[0], cols[cols.length - 1]].map(c => c.getField() ?? ''),
    } : null,
  };
}

/** Once the new rows are drawn: the cell range and the focus return to the same features. A control whose row is
 *  gone, or no longer drawn, leaves the focus on the grid. */
function backTo(tb: Table, { bar, control, range }: Place) {
  const rowOf = (id: FeatureId | null) => {
    const i = id === null ? -1 : tb.q.rows.findIndex(r => r.id === id);
    return i < 0 ? null : grid!.getRow(i) || null;
  };
  if (range) {
    const [from, to] = range.ids.map((id, n) => rowOf(id)?.getCell(range.keys[n]) || null);
    if (from && to) grid!.getRanges()[0]?.setBounds(from, to);
  }
  if (bar !== undefined) rove($('.td-bars'), '.td-bar', `[data-bar="${CSS.escape(bar)}"]`, true);
  if (!control) return;
  const el = rowOf(control.id)?.getElement().querySelector<HTMLElement>(control.sel);
  (el?.isConnected ? el : gridFocus()).focus({ preventScroll: true });
}

/** A new file landed for the open table's layer. */
function onFile({ id }: { id: string }) {
  const tb = tbl;
  if (!tb || !TABLE_LOOKS[tb.q.req.layerId] || layerSourceId(tb.q.req.layerId) !== id) return;
  return tb.q.fileLanded();
}

// ─── Rendering ───────────────────────────────────────────────────────────────
function render() {
  const tb = tbl!;
  const { req, seen, rows, total, truncated } = tb.q;
  $('.td-pills').replaceChildren(...(seen ? pillsFor(req.layerId, seen) : []).map(p => Object.assign(document.createElement('span'), { className: 'td-pill', textContent: p })));
  $('.td-count').textContent = truncated
    ? t('table.rowsOf', { n: fmt(rows.length, 0), total: fmt(total, 0) })
    : t('table.rows', { n: fmt(total, 0) });
  renderSummary();
  renderStrip(tb);
  markHeader();
  syncChecks();
  syncUnfilter();
  drawerChanged();
}

function renderSummary() {
  const tb = tbl!;
  const { req, bars, groupBy, sumField, barFilter, rowCount, sort } = tb.q;
  const byCondition = !!TABLE_LOOKS[req.layerId]?.barsFilter;
  const on: readonly string[] = byCondition ? tb.q.pressed : barFilter === null ? [] : [barFilter];
  const uncounted = tb.q.groupUncounted;
  $('.td-total').textContent = fmtPartSum(tb.q.groupTotal, groupBy ? sumField : '', uncounted, rowCount);
  $('.td-total-sub').textContent = t('table.rows', { n: fmt(rowCount, 0) });
  const max = Math.max(...bars.map(b => b.sum), 1);
  const list = $('.td-bars');
  const look = barLook(tb);
  const listed = look?.all ? bars : bars.slice(0, MAX_BARS);
  // The bars are drawn anew: the one with the focus gets it back.
  const held = byCondition
    ? (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.td-bars [data-bar]')?.dataset.bar : undefined;
  list.replaceChildren(...listed.map(b => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'td-bar';
    btn.dataset.bar = b.id;
    btn.setAttribute('aria-pressed', String(on.includes(b.id)));
    btn.disabled = !b.keys.length && !on.includes(b.id);
    btn.innerHTML = `<span class="td-bar-sw"></span><span class="td-bar-name truncate"></span>`
      + `<span class="td-bar-track"><span class="td-bar-fill"></span></span><span class="td-bar-val"></span>`;
    const sw = btn.querySelector('.td-bar-sw') as HTMLElement;
    const icon = look?.icon?.(b.id);
    if (icon) {
      sw.classList.add('td-bar-sw--icon');
      sw.append(svgIcon(icon));
    } else sw.style.background = b.color ?? '#94a3b8';
    (btn.querySelector('.td-bar-fill') as HTMLElement).style.width = `${(Math.max(b.sum, 0) / max) * 100}%`;
    (btn.querySelector('.td-bar-fill') as HTMLElement).style.background = b.color ?? 'var(--accent)';
    btn.querySelector('.td-bar-name')!.textContent = b.label;
    const value = fmtPartSum(b.sum, sumField, b.uncounted, b.count);
    btn.querySelector('.td-bar-val')!.textContent = value;
    btn.title = `${b.label}: ${value} · ${t('table.rows', { n: fmt(b.count, 0) })}`;
    return btn;
  }));
  // A compact layout folds a list with all its bars; a pressed bar below the fold opens it.
  if (look?.all && listed.slice(PHONE_BARS).some(b => on.includes(b.id))) tb.unfolded = true;
  list.classList.toggle('td-bars--all', !!look?.all);
  list.classList.toggle('td-bars--open', !!look?.all && tb.unfolded);
  if (look?.all && !tb.unfolded && listed.length > PHONE_BARS) {
    list.append(Object.assign(document.createElement('button'), {
      type: 'button', className: 'td-link td-bars-more', textContent: t('table.more', { n: listed.length - PHONE_BARS }),
    }));
  }
  rove(list, '.td-bar', `[data-bar="${CSS.escape(held ?? on[0] ?? '')}"]`,
    held !== undefined || list.contains(document.activeElement));
  const more = bars.length - listed.length;
  $('.td-more').textContent = more > 0 ? t('table.more', { n: more }) : '';
  const sumNote = sumField ? TABLE_LOOKS[req.layerId]?.sumNote : undefined;
  $('.td-note').textContent = sumField === 'nameplate_mw' ? t('table.nameplateNote')
    : !sumNote ? ''
    : [uncounted ? t(uncounted === 1 ? 'wf.ahead.sumLeftOut.one' : 'wf.ahead.sumLeftOut', { n: fmt(uncounted, 0) }) : '', t(sumNote)].filter(Boolean).join(' ');
  // The folded one-line summary (compact layouts, style.css): total, rows, a
  // stacked bar of the groups, the bar filter in force, the sort column (the
  // footer's "sorted by" is hidden there) and "by <field>".
  $('.td-fold-total').textContent = $('.td-total').textContent;
  $('.td-fold-rows').textContent = $('.td-total-sub').textContent;
  const whole = bars.reduce((a, b) => a + Math.max(b.sum, 0), 0) || 1;
  $('.td-fold-bar').replaceChildren(...listed.map(b => {
    const seg = document.createElement('span');
    seg.style.width = `${(Math.max(b.sum, 0) / whole) * 100}%`;
    seg.style.background = b.color ?? '#94a3b8';
    return seg;
  }));
  $('.td-fold-bar').hidden = !bars.length;
  const names = [...bars.filter(b => on.includes(b.id)).map(b => b.label),
    ...(byCondition ? on.filter(id => !bars.some(b => b.id === id)) : [])];
  const named = names.length > 2 ? `${names.slice(0, 2).join(', ')} ${t('table.more', { n: names.length - 2 })}` : names.join(', ');
  $('.td-fold-filter').textContent = named ? `${labelOf(req.layerId, groupBy)}: ${named}` : '';
  $('.td-fold-sort').textContent = sort ? `${sort.desc ? '▼' : '▲'} ${labelOf(req.layerId, sort.field)}` : '';
  paintUnsort();
  $('.td-fold-by').textContent = groupBy
    ? `${t('table.byField', { field: labelOf(req.layerId, groupBy) })} ${$('.td-fold').getAttribute('aria-expanded') === 'true' ? '▾' : '▸'}` : '';
}

/** The "Original order" buttons show while the sort is not the opening one; one that goes while it has the focus
 *  hands it to the grid. */
function paintUnsort() {
  for (const b of drawer!.querySelectorAll<HTMLElement>('.td-unsort')) {
    const held = b === document.activeElement;
    b.hidden = !tbl?.q.resorted;
    if (held && b.hidden) gridFocus().focus({ preventScroll: true });
  }
}

// ─── The grid (Tabulator) ────────────────────────────────────────────────────
// Keybindings moves the range with the arrow keys. Enter, Space and Ctrl+C
// are this module's, taken before SelectRange (whose Enter would start an
// editor no column has). The
// copy is this module's own (copyRange): Tabulator's clipboard module writes
// every copied value into an HTML table through innerHTML, so it is left out.
Tabulator.registerModule([
  FormatModule, FrozenColumnsModule, InteractionModule, KeybindingsModule,
  MoveColumnsModule, ResizeColumnsModule, SelectRangeModule,
]);

/** A grid row: its index in tbl.q.rows, then each field's raw value under its
 *  position (`f0`…), never its name (a dot in a name is a path to Tabulator). */
type GridRow = Record<string, unknown> & { _i: number };

let grid: Tabulator | null = null;
let gridReady: Promise<void> = Promise.resolve();
let colsKey = '';          // the layer and shown columns the grid's columns were built for
let headKey = '';          // the header control holding the header's one tab stop (data-head)
let movedAt = 0;           // a column drag just ended: the click it ends with is no sort
const widths = new Map<string, number>();   // `layer:field` → a dragged width, for the session

const keyOf = (tb: Table, name: string) => `f${tb.fields.findIndex(f => f.name === name)}`;
const nameOf = (tb: Table, key: string) => tb.fields[Number(key.slice(1))]?.name;
const holderEl = () => drawer?.querySelector<HTMLElement>('.td-grid .tabulator-tableholder') ?? null;
const gridFocus = () => holderEl() ?? $('.td-grid');

// A number column with a long name (nameplate_mw) gets room for it, the sort arrow and the ▾.
const fieldWidth = (f: FieldInfo) => !f.ops.length ? 180 : f.type === 'number' ? (f.name.length > 10 ? 140 : 108) : f.list ? 120 : 130;
// A label of its own gets room for its length, about 6.5 px a letter, beside the arrow and the ▾.
const colWidth = (layerId: string, f: FieldInfo) => {
  const label = labelOf(layerId, f.name);
  return label === f.name ? fieldWidth(f) : Math.max(fieldWidth(f), Math.round(44 + 6.5 * label.length));
};

const shownFields = (tb: Table) => [...tb.shown].map(n => tb.fields.find(f => f.name === n)).filter((f): f is FieldInfo => !!f);

export { clipValue };

function makeGrid(el: HTMLElement): Tabulator {
  const g = new Tabulator(el, {
    height: '100%',
    layout: 'fitData',
    index: '_i',
    ...GRID_RANGE_DEFAULTS,
    movableColumns: true,
    // Ctrl/Cmd+C is copyRange's (no clipboard module); Tab leaves the grid.
    keybindings: { ...GRID_RANGE_DEFAULTS.keybindings, copyToClipboard: false },
    rowHeader: {
      field: '_i', resizable: false, frozen: true, cssClass: 'td-check',
      hozAlign: 'center', headerHozAlign: 'center', width: 34,
      titleFormatter: checkAllCell, formatter: checkCell,
    } as unknown as boolean,
    rowFormatter: paintRow,
    columns: [],
    data: [],
  });
  gridReady = new Promise(resolve => g.on('tableBuilt', () => {
    const head = el.querySelector<HTMLElement>('.tabulator-header');
    if (head) wireHeaderKeys(head);
    resolve();
  }));
  // A click makes the row active and highlights its feature (the camera stays
  // still; the row's arrow and Enter fly); a drag across cells makes a range
  // and clicks no row.
  g.on('rowClick', (ev, row) => {
    if (!tbl || (ev.target as HTMLElement).closest('.td-check')) return;
    activate((row.getData() as GridRow)._i, false);
  });
  // The shown columns take the order the drag left (kept in tm-drawer).
  g.on('columnMoved', () => {
    movedAt = Date.now();
    const tb = tbl;
    if (!tb) return;
    const order = g.getColumns().map(c => nameOf(tb, c.getField() ?? '')).filter((n): n is string => !!n && tb.shown.has(n));
    tb.shown = new Set(order);
    shownCols.set(tb.q.req.layerId, tb.shown);
    colsKey = colsKeyOf(tb);
    drawerChanged();
  });
  g.on('columnResized', col => {
    const name = tbl && nameOf(tbl, col.getField() ?? '');
    if (name) widths.set(`${tbl!.q.req.layerId}:${name}`, col.getWidth());
  });
  g.on('scrollVertical', (top: number) => { gridScroll = top; queueRange(); });
  return g;
}

function checkAllCell(): HTMLElement {
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.className = 'td-check-all';
  box.dataset.head = '';      // first in the header's roving group
  box.tabIndex = headKey === '' ? 0 : -1;
  box.setAttribute('aria-label', t('table.checkAll'));
  keepFromGrid(box);
  box.addEventListener('change', () => {
    const tb = tbl;
    if (!tb) return;
    tb.q.checked = new Set(box.checked ? tb.q.rows.map(r => r.id).filter((x): x is FeatureId => x !== null) : []);
    repaintChecks();
  });
  return box;
}

function checkCell(cell: CellComponent): HTMLElement {
  const i = (cell.getData() as GridRow)._i;
  const id = tbl?.q.rows[i]?.id ?? null;
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.tabIndex = -1;
  box.dataset.i = String(i);
  box.checked = id !== null && !!tbl?.q.checked.has(id);
  box.disabled = id === null;
  box.setAttribute('aria-label', t('table.checkRow'));
  keepFromGrid(box);
  box.addEventListener('change', () => toggleCheck([i]));
  return box;
}

function paintRow(row: RowComponent) {
  const i = (row.getData() as GridRow)._i;
  const el = row.getElement();
  const tb = tbl;
  const id = tb?.q.rows[i]?.id;
  el.classList.add('td-row');
  el.dataset.i = String(i);
  el.classList.toggle('td-row--active', !!tb && tb.q.active === i);
  el.setAttribute('aria-selected', String(id !== null && id !== undefined && !!tb?.q.checked.has(id)));
  // Tabulator reuses row elements: the class given last time goes first.
  if (el.dataset.look) el.classList.remove(el.dataset.look);
  el.dataset.look = (tb && TABLE_LOOKS[tb.q.req.layerId]?.rowClass?.(tb.q.rows[i]?.props ?? {})) || '';
  if (el.dataset.look) el.classList.add(el.dataset.look);
}

const colsKeyOf = (tb: Table) => `${tb.q.req.layerId}|${[...tb.shown].join(',')}`;

/** The narrow frozen column of per-row "Zoom to" arrows, after the check column. */
function zoomColumn(): ColumnDefinition {
  return {
    title: '', field: '_i', frozen: true, resizable: false, headerSort: false, movable: false,
    cssClass: 'td-zoom', hozAlign: 'center', width: 30,
    titleFormatter: () => Object.assign(document.createElement('span'), { className: 'td-zoom-head' }),
    formatter: zoomCell,
  } as ColumnDefinition;
}

function zoomCell(cell: CellComponent): HTMLElement {
  const i = (cell.getData() as GridRow)._i;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'td-zoom-btn';
  btn.tabIndex = -1;
  btn.textContent = '↗';
  btn.title = t('table.zoomTo');
  btn.setAttribute('aria-label', t('table.zoomTo'));
  keepFromGrid(btn);
  btn.addEventListener('click', () => activate(i, true));
  return btn;
}

function columnsOf(tb: Table): ColumnDefinition[] {
  const looks = TABLE_LOOKS[tb.q.req.layerId]?.cells;
  return [zoomColumn(), ...shownFields(tb).map(f => ({
    title: f.name,
    field: keyOf(tb, f.name),
    width: widths.get(`${tb.q.req.layerId}:${f.name}`) ?? looks?.[f.name]?.width ?? colWidth(tb.q.req.layerId, f),
    hozAlign: f.type === 'number' ? 'right' : 'left',
    cssClass: f.type === 'number' ? 'td-num' : undefined,
    titleFormatter: () => headCell(tb, f),
    formatter: (cell: CellComponent) => looks?.[f.name]?.render(cell.getValue(), tb.q.rows[(cell.getData() as GridRow)._i]?.props ?? {})
      ?? document.createTextNode(cellText(f, cell.getValue())) as unknown as HTMLElement,
    headerClick: (ev: UIEvent) => {
      if ((ev.target as HTMLElement).closest('.td-filter-btn') || Date.now() - movedAt < 400) return;
      tbl?.q.sortBy(f.name);
    },
  } as ColumnDefinition))];
}

/** A header: the sort button (its click reaches Tabulator's headerClick, so
 *  a hold-and-drag still moves the column), the arrow, and the ▾ filter of a
 *  field the schema gives operators. */
function headCell(tb: Table, f: FieldInfo): HTMLElement {
  const head = document.createElement('span');
  head.className = 'td-head-cell';
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'td-sort';
  b.dataset.sort = f.name;
  b.dataset.head = f.name;
  // Born with the header's one tab stop or without it: Tabulator may build
  // a header after markHeader has run.
  b.tabIndex = headKey === f.name ? 0 : -1;
  b.textContent = labelOf(tb.q.req.layerId, f.name);
  if (f.description) b.title = f.description;
  const arrow = document.createElement('span');
  arrow.className = 'td-sort-arrow';
  arrow.setAttribute('aria-hidden', 'true');
  head.append(b, arrow);
  if (tb.canFilter && filterKind(f)) {
    const fb = document.createElement('button');
    fb.type = 'button';
    fb.className = 'td-filter-btn';
    fb.dataset.filter = f.name;
    fb.dataset.head = `${f.name}▾`;
    fb.tabIndex = headKey === fb.dataset.head ? 0 : -1;
    fb.setAttribute('aria-haspopup', 'dialog');
    fb.textContent = '▾';
    keepFromGrid(fb);
    fb.addEventListener('click', () => toggleFilter(f.name, fb));
    head.append(fb);
  }
  return head;
}

/** Labels, sort arrows, aria-sort and the ▾ marks, repainted in place (a rebuild
 *  would drop the button an open filter popover hangs from). */
function markHeader() {
  const tb = tbl;
  if (!tb || !grid) return;
  const where = tb.q.conditions();
  for (const col of grid.getColumns()) {
    const name = nameOf(tb, col.getField() ?? '');
    if (!name) continue;
    const el = col.getElement();
    const on = tb.q.sort?.field === name;
    const label = labelOf(tb.q.req.layerId, name);
    const sort = el.querySelector('.td-sort');
    if (sort) sort.textContent = label;
    el.setAttribute('aria-sort', on ? (tb.q.sort!.desc ? 'descending' : 'ascending') : 'none');
    const arrow = el.querySelector('.td-sort-arrow');
    if (arrow) arrow.textContent = on ? (tb.q.sort!.desc ? '▼' : '▲') : '';
    const fb = el.querySelector<HTMLElement>('.td-filter-btn');
    if (!fb) continue;
    const conds = where.filter(c => c.field === name);
    fb.classList.toggle('td-filter-btn--on', conds.length > 0);
    fb.title = conds.length ? t('table.filtered', { list: conds.map(conditionLabel).join(' · ') }) : t('table.filter', { field: label });
    fb.setAttribute('aria-label', fb.title);
    fb.setAttribute('aria-expanded', String(filterOpen === name));
  }
  const head = headerEl();
  if (head) rove(head, '[data-head]', `[data-head="${CSS.escape(headKey)}"]`, head.contains(document.activeElement));
}

const headerEl = () => drawer?.querySelector<HTMLElement>('.td-grid .tabulator-header') ?? null;

/** The header is one tab stop: ←→ Home End move over its sort and ▾ buttons,
 *  Enter / Space press one, ↓ enters the rows and Alt+↓ opens the column's
 *  filter. Kept from Tabulator, whose keys would move the cell range. */
function wireHeaderKeys(head: HTMLElement) {
  // SelectRange makes the header a tab stop of its own; its buttons are the one stop.
  head.tabIndex = -1;
  head.addEventListener('focusin', (ev) => {
    const k = (ev.target as HTMLElement).dataset.head;
    if (k !== undefined) headKey = k;
  });
  head.addEventListener('keydown', (ev) => {
    const at = (ev.target as HTMLElement).closest<HTMLElement>('[data-head]');
    if (!at || !/^(Arrow|Home$|End$)/.test(ev.key)) return;
    ev.stopPropagation();
    if (ev.key === 'ArrowDown' && ev.altKey) {
      ev.preventDefault();
      at.closest('.tabulator-col')?.querySelector<HTMLElement>('.td-filter-btn')?.click();
    } else if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      gridFocus().focus();
    } else {
      roveKey(ev, head, '[data-head]', 'ArrowLeft', 'ArrowRight');
    }
  });
}

/** Put the table's rows in the grid (its columns first, when the layer or the
 *  shown columns changed), then scroll to `scrollTop` (null: stay). A grid
 *  out of view takes the offset when it shows (showGrid). */
async function fill(tb: Table, scrollTop: number | null) {
  await gridReady;
  if (tbl !== tb || !grid) return;
  if (colsKeyOf(tb) !== colsKey) setGridColumns(tb);
  const data = tb.q.rows.map((r, i) => {
    const o: GridRow = { _i: i };
    tb.fields.forEach((f, c) => { o[`f${c}`] = r.props[f.name]; });
    return o;
  });
  await grid.replaceData(data);
  if (tbl !== tb) return;
  markHeader();
  syncChecks();
  const holder = holderEl();
  if (scrollTop !== null && holder) {
    gridScroll = scrollTop;
    if (holder.clientHeight) { holder.scrollTop = scrollTop; wantScroll = null; } else wantScroll = scrollTop;
  }
  queueRange();
}

function setGridColumns(tb: Table) {
  closeFilter();
  grid!.setColumns(columnsOf(tb));
  colsKey = colsKeyOf(tb);
  markHeader();
}

/** The table pane came into view: lay the grid out again (it was measured
 *  hidden) and give it the offset it was waiting for. */
function showGrid() {
  if (!grid || !tbl) return;
  grid.redraw();
  const holder = holderEl();
  if (holder && wantScroll !== null && holder.clientHeight) { holder.scrollTop = wantScroll; wantScroll = null; }
  queueRange();
}

let rangeFrame = 0;
function queueRange() {
  if (rangeFrame) return;
  rangeFrame = requestAnimationFrame(() => { rangeFrame = 0; writeRange(); });
}

/** The footer's "first–last · sorted by field" over the rows in view. */
function writeRange() {
  const tb = tbl;
  if (!tb || !grid || !drawer) return;
  const at = grid.getRows('visible').map(r => (r.getData() as GridRow)._i);
  const range = at.length ? `${fmt(Math.min(...at) + 1, 0)}–${fmt(Math.max(...at) + 1, 0)}` : '0';
  const { req, sort } = tb.q;
  $('.td-range').textContent = sort ? t('table.rangeSorted', { range, field: labelOf(req.layerId, sort.field) }) : range;
}

/** The range as tab-separated text: a line of field names, then each row's
 *  raw values (clipValue); null when there is no range of data cells. */
function rangeTsv(): { text: string; rows: number; cols: number } | null {
  const tb = tbl;
  const range = grid?.getRanges()[0];
  if (!tb || !range) return null;
  const keys = range.getColumns().map(c => c.getField() ?? '').filter(k => /^f\d+$/.test(k));
  const rows = range.getRows();
  if (!keys.length || !rows.length) return null;
  const text = tsvOf(keys.map(k => nameOf(tb, k)), rows.map(r => { const d = r.getData() as GridRow; return keys.map(k => clipValue(d[k])); }));
  return { text, rows: rows.length, cols: keys.length };
}

/** Ctrl/Cmd+C on the grid: the range to the clipboard as TSV (text only),
 *  then the status line says how much. Inside the keypress, so the copy
 *  command needs no permission; the async Clipboard API is the fallback. */
function copyRange(): boolean {
  const tsv = rangeTsv();
  if (!tsv) return false;
  copyText(tsv.text, () => setStatus('table.copied', { rows: fmt(tsv.rows, 0), cols: fmt(tsv.cols, 0) }));
  return true;
}

/** The rows the range spans (row indexes), top to bottom. */
function rangeRows(): number[] {
  return grid?.getRanges()[0]?.getRows().map(r => (r.getData() as GridRow)._i) ?? [];
}

// One tab stop for a group of controls (the header row, the bars): the one
// matching `current` (else the first not disabled) gets tabIndex 0, the rest -1. `focus`
// moves focus there — a rebuild after Enter-to-sort keeps it on the header.
function rove(box: HTMLElement, items: string, current: string, focus = false) {
  const all = [...box.querySelectorAll<HTMLElement>(items)];
  const on = box.querySelector<HTMLElement>(current) ?? all.find(el => !(el as HTMLButtonElement).disabled);
  for (const el of all) el.tabIndex = el === on ? 0 : -1;
  if (focus) on?.focus();
}

// ←→ (or ↑↓) Home End move focus within a roving group; returns the control
// focused, or null when the key is not a move.
function roveKey(ev: KeyboardEvent, box: HTMLElement, items: string, prev: string, next: string): HTMLElement | null {
  const all = [...box.querySelectorAll<HTMLElement>(items)]
    .filter(el => !(el as HTMLButtonElement).disabled && getComputedStyle(el).display !== 'none');
  const i = all.indexOf(document.activeElement as HTMLElement);
  const rtl = getComputedStyle(box).direction === 'rtl' && prev === 'ArrowLeft';
  const step = ev.key === (rtl ? next : prev) ? -1 : ev.key === (rtl ? prev : next) ? 1 : 0;
  const to = ev.key === 'Home' ? 0 : ev.key === 'End' ? all.length - 1 : step && i >= 0 ? i + step : -1;
  const el = all[Math.max(0, Math.min(all.length - 1, to))];
  if (to < 0 || !el) return null;
  ev.preventDefault();
  for (const x of all) x.tabIndex = x === el ? 0 : -1;
  el.focus();
  return el;
}

function cellText(f: FieldInfo, v: unknown): string {
  if (v === null || v === undefined || v === '') return '';
  if (f.list && typeof v === 'string') return v.split('|').filter(Boolean).join(' ');
  if (f.type === 'number' && typeof v !== 'object') {
    const n = Number(v);
    if (f.unit === 'kV' && n <= 0) return '';   // unknown
    if (Number.isFinite(n)) return n.toLocaleString(getLocale(), {
      ...(Math.abs(n) < 1 ? { maximumSignificantDigits: 2 } : { maximumFractionDigits: 1 }), useGrouping: !/year/i.test(f.name) });
  }
  return String(v);
}

// "◉ Select n"; a compact layout shows the ◉ only (style.css), so the
// button's name is the whole label.
function setSelectLabel(text: string) {
  const b = $<HTMLButtonElement>('.td-select');
  b.replaceChildren('◉', Object.assign(document.createElement('span'), { className: 'td-select-label', textContent: ` ${text}` }));
  b.setAttribute('aria-label', text);
}

function syncChecks() {
  const tb = tbl!;
  const n = tb.q.checked.size;
  const all = drawer!.querySelector<HTMLInputElement>('.td-check-all');
  const withId = tb.q.rows.filter(r => r.id !== null).length;
  if (all) { all.checked = n > 0 && n === withId; all.indeterminate = n > 0 && n < withId; }
  const count = n || (tb.q.truncated ? 0 : withId);
  const sel = $<HTMLButtonElement>('.td-select');
  setSelectLabel(t('table.select', { n: fmt(count, 0) }));
  sel.disabled = !count || count > MAX_SELECTION_IDS;
  sel.title = count > MAX_SELECTION_IDS || (!n && tb.q.truncated)
    ? t('table.selectCap', { n: MAX_SELECTION_IDS }) : t('table.selectTitle');
  const copy = $<HTMLButtonElement>('.td-copy');
  copyOffer = null;
  const mode = copyHere(tb.q.req.layerId);
  const lines = !!mode && mode.noun === 'line';
  copy.hidden = !mode || (!n && compact());   // a phone shows it once a row is checked
  copy.textContent = t(lines ? 'line.copyChecked' : 'table.copyChecked', { n: fmt(n, 0) });
  copy.disabled = !n || n > MAX_COPY_ITEMS;
  copy.title = n > MAX_COPY_ITEMS ? t(lines ? 'line.reason.too-many' : 'copy.reason.too-many')
    : t(lines ? 'line.copyCheckedTitle' : 'table.copyCheckedTitle');
}

// "Copy N checked to My Data": the checked rows into one new My Data layer
// (user-data/copy-rows.ts: exact GeoJSON geometry, a point layer's exact point, or a
// layer's full geometry from its GeoParquet files); the button then says how it went, or offers
// the GeoJSON download when the copy is too big (the next click downloads,
// until the checks change). Shown only once copyAvailable answers true for the
// layer, so a layer or host that cannot copy never shows it.
let copyOffer: (() => void) | null = null;
const copyModes = new Map<string, { noun: 'line' | 'feature' } | false>();

function copyHere(layerId: string): { noun: 'line' | 'feature' } | false {
  const known = copyModes.get(layerId);
  if (known !== undefined) return known;
  copyModes.set(layerId, false);
  void import('../user-data/copy-rows.js').then(async m => {
    const mode = m.copyMode(layerId);
    const ok = await m.copyAvailable(layerId);
    if (ok === null) { copyModes.delete(layerId); return; }
    copyModes.set(layerId, ok && mode !== 'none' ? { noun: m.copyNoun(layerId) } : false);
    if (ok && tbl?.q.req.layerId === layerId) syncChecks();
  }, () => copyModes.delete(layerId));
  return false;
}

function onCopyClick() {
  if (!copyOffer) { void copyChecked(); return; }
  const download = copyOffer;
  download();
  if (tbl) syncChecks();
}

async function copyChecked() {
  const tb = tbl!;
  const owner = layerById(tb.q.req.layerId);
  const rows = tb.q.rows.filter(r => r.id !== null && tb.q.checked.has(r.id));
  if (!owner || !rows.length) return;
  const btn = $<HTMLButtonElement>('.td-copy');
  btn.disabled = true;
  btn.textContent = t('line.copying');
  const known = copyModes.get(owner.id);
  const lines = !!known && known.noun === 'line';
  try {
    const m = await import('../user-data/copy-rows.js');
    const r = await m.copyRows(owner.id, rows,
      t(lines ? 'line.copyLayer' : 'table.copyLayer', { layer: t(owner.titleKey), n: fmt(rows.length, 0) }),
      state.map?.getZoom());
    showCopyResult(btn, r, false, lines ? 'line' : 'feature', owner.id);
    if (r.kind === 'download') copyOffer = () => downloadCopy(r);
  } catch {
    btn.textContent = t('line.copyFailed', { reason: t(lines ? 'line.reason.offline' : 'copy.reason.failed') });
  }
}

// ─── Column filters (the layer's `where`) ────────────────────────────────────
// A header's ▾ opens a popover over the field's schema: a closed domain's
// values (checkboxes; `in`, or `contains_any` on a region list), a range's
// bounds (≥ / ≤), codes typed as a list, or true / false. Apply replaces the
// field's conditions in the layer's `where` (map-api.ts setWhere: the link's
// validator, one url:write, one undo step) and Clear removes them; a refusal
// is shown in the popover and changes nothing. A popover is a dialog: focus
// moves into it, Esc or a press outside closes it and focus returns to its ▾.
type FilterKind = 'values' | 'codes' | 'range' | 'bool';
const MANY_VALUES = 10;     // a longer value list gets a search box

export function filterKind(f: FieldInfo): FilterKind | null {
  if (f.type === 'boolean') return f.ops.includes('=') ? 'bool' : null;
  if (f.list) return f.ops.includes('contains_any') ? (f.values ? 'values' : 'codes') : null;
  if (f.values && f.ops.includes('in')) return 'values';
  if (f.ops.includes('>=') && f.ops.includes('<=')) return 'range';
  return f.ops.includes('in') ? 'codes' : null;
}

let filterOpen: string | null = null;     // the field whose popover is open
let filterBtnEl: HTMLElement | null = null;
let applyingFilter = false;               // our own setWhere: its url:write reloads nothing

/** The layer's `where` changed: a table that follows the view, or is drawn as the map draws, reloads. */
function onViewWhere() {
  syncUnfilter();
  const tb = tbl;
  if (tb?.q.req.layerId === 'wildfire-ahead') renderStrip(tb);   // it speaks of the board's condition
  if (tb && !applyingFilter && tb.q.viewChanged()) closeFilter();
}

function syncUnfilter() {
  if (drawer) $('.td-unfilter').hidden = !tbl?.q.narrowed();
}

/** Show all rows: drop the summary bar, the selection-only request and the
 *  layer's column conditions (map-api setWhere, one undo step), and let an
 *  isolating selection keep its features while the others show again. */
function showAllRows() {
  const tb = tbl;
  if (!tb) return;
  const { layerId } = tb.q.req;
  closeFilter();
  tb.q.showAll(() => {
    if (state.where[layerId]?.length) writeWhere(layerId, []);
    if (tb.q.isolated() && state.sel) commitSelection({ ...state.sel, mode: 'keep' });
  });
  gridFocus().focus({ preventScroll: true });
}

function closeFilter(refocus = false) {
  if (!drawer || filterOpen === null) return;
  const pop = $('.td-filterpop');
  pop.hidden = true;
  pop.replaceChildren();
  filterOpen = null;
  const back = filterBtnEl;
  filterBtnEl = null;
  back?.setAttribute('aria-expanded', 'false');
  if (refocus && back?.isConnected) back.focus();
}

function toggleFilter(name: string, btn: HTMLElement) {
  if (filterOpen === name) { closeFilter(true); return; }
  closeFilter();
  const tb = tbl;
  const f = tb?.fields.find(x => x.name === name);
  const kind = f && filterKind(f);
  if (!tb || !f || !kind) return;
  filterOpen = name;
  filterBtnEl = btn;
  btn.setAttribute('aria-expanded', 'true');
  const pop = $('.td-filterpop');
  const cur = tb.q.conditions().filter(c => c.field === name);
  const title = h('div', 'td-fp-title', labelOf(tb.q.req.layerId, name));
  title.id = 'td-fp-title';
  pop.setAttribute('aria-labelledby', 'td-fp-title');
  const body = h('div', 'td-fp-body');
  const err = h('div', 'td-fp-err');
  err.setAttribute('role', 'alert');
  let read: () => Condition[];
  const op = f.list ? 'contains_any' : 'in';
  // The control fills from the conditions it can show; Apply keeps the field's others as they are.
  const has = (...ops: string[]) => cur.find(c => ops.includes(c.op));
  const eq = cur.length === 1 ? has('=') : undefined;
  const lower = eq ?? has('>=', '>'), upper = eq ?? has('<=', '<');
  const listed = has('=', 'in', 'contains', 'contains_any');
  const truth = has('=', '!=');   // a boolean != is the other value
  const shown = kind === 'range' ? [lower, upper] : kind === 'bool' ? [truth] : [listed];
  const kept = cur.filter(c => !shown.includes(c));
  const curValues = [listed?.value ?? []].flat().map(String);
  if (kind === 'values') {
    const picked = new Set(curValues);
    const list = h('div', 'td-fp-list');
    const boxes = f.values!.map(v => {
      const label = h('label', 'td-fp-opt');
      const box = Object.assign(document.createElement('input'), { type: 'checkbox', value: v, checked: picked.has(v) });
      label.append(box, h('span', '', v));
      return label;
    });
    list.append(...boxes);
    if (boxes.length > MANY_VALUES) {
      const search = Object.assign(document.createElement('input'), { type: 'search', className: 'td-fp-search', placeholder: t('table.filterSearch') });
      search.setAttribute('aria-label', t('table.filterSearch'));
      search.addEventListener('input', () => {
        const q = search.value.trim().toLowerCase();
        for (const b of boxes) b.hidden = !!q && !b.textContent!.toLowerCase().includes(q);
      });
      body.append(search);
    }
    body.append(list);
    read = () => {
      const vals = boxes.map(b => b.querySelector('input')!).filter(b => b.checked).map(b => b.value);
      return vals.length ? [{ field: name, op, value: vals }] : [];
    };
  } else if (kind === 'codes') {
    const input = Object.assign(document.createElement('input'), { type: 'text', className: 'td-fp-text', value: curValues.join(', '), placeholder: t('table.filterList') });
    input.setAttribute('aria-label', t('table.filterList'));
    body.append(input);
    read = () => {
      const vals = input.value.split(',').map(v => v.trim()).filter(Boolean);
      const typed = f.type === 'number' ? vals.map(Number) : vals;
      return typed.length ? [{ field: name, op, value: typed }] : [];
    };
  } else if (kind === 'range') {
    const bound = (key: string, c: Condition | undefined) => {
      const input = Object.assign(document.createElement('input'), {
        type: f.type === 'number' ? 'number' : 'text', className: 'td-fp-num', value: c ? String(c.value) : '',
      });
      input.setAttribute('step', 'any');
      const label = h('label', 'td-fp-bound');
      label.append(h('span', '', t(key)), input);
      body.append(label);
      return input;
    };
    const lo = bound('table.filterMin', lower);
    const hi = bound('table.filterMax', upper);
    const limit = (input: HTMLInputElement, c: Condition | undefined, op: '>=' | '<='): Condition[] => {
      const s = input.value.trim();
      if (!s) return [];
      if (c && c !== eq && s === String(c.value)) return [c];
      return [{ field: name, op, value: f.type === 'number' ? Number(s) : s }];
    };
    read = () => [...limit(lo, lower, '>='), ...limit(hi, upper, '<=')];
  } else {
    const sel = document.createElement('select');
    sel.className = 'td-fp-bool';
    sel.setAttribute('aria-label', labelOf(tb.q.req.layerId, name));
    const now = !truth ? '' : String(truth.op === '=' ? truth.value : !truth.value);
    sel.append(new Option(t('table.filterAny'), ''), new Option('true', 'true'), new Option('false', 'false'));
    sel.value = now;
    body.append(sel);
    // Unchanged, the condition stays as written: != also keeps a row without the field.
    read = () => !sel.value ? [] : truth && sel.value === now ? [truth]
      : [{ field: name, op: '=', value: sel.value === 'true' }];
  }
  const note = h('p', 'td-fp-note', t('table.filterNote'));
  if (tb.q.partial) note.append(' ', h('strong', '', t('table.filterTiles')));
  const actions = h('div', 'td-fp-actions');
  const cancel = h('button', 'td-btn td-fp-cancel', t('table.cancel'));
  cancel.type = 'button';
  cancel.addEventListener('click', () => closeFilter(true));
  const clear = h('button', 'td-btn td-fp-clear', t('table.filterClear'));
  clear.type = 'button';
  clear.hidden = !cur.length;
  clear.addEventListener('click', () => applyFilter(name, [], err));
  const apply = h('button', 'td-btn td-fp-apply', t('table.filterApply'));
  apply.type = 'button';
  apply.addEventListener('click', () => applyFilter(name, [...kept, ...read()], err));
  actions.append(cancel, clear, apply);
  pop.replaceChildren(title, body, err, note, actions);
  pop.hidden = false;
  placeFilter(btn);
  (pop.querySelector<HTMLElement>('input, select') ?? apply).focus();
}

/** Replace the field's conditions in the layer's `where` with `conds`. */
function applyFilter(name: string, conds: Condition[], err: HTMLElement) {
  const tb = tbl;
  if (!tb) return;
  const reason = tb.q.filterField(name, conds, next => writeWhere(tb.q.req.layerId, next));
  if (reason !== null) { err.textContent = t('table.filterRefused', { reason }); return; }
  closeFilter(true);
}

/** Make `next` the layer's `where` (one url:write, one undo step); or why it was refused, with nothing changed. */
function writeWhere(layerId: string, next: Condition[]): string | null {
  applyingFilter = true;
  try {
    const r = setWhere(layerId, next);
    return r.ok ? null : r.reason;
  } finally { applyingFilter = false; }
}

/** A summary bar was pressed. `multi`: Ctrl or Cmd held. */
function pressBar(tb: Table, id: string, multi: boolean) {
  const { layerId } = tb.q.req;
  const reason = tb.q.pressBar(id, multi, next => writeWhere(layerId, next));
  if (reason !== null) { setStatus('table.filterRefused', { reason }, 'error'); return; }
  if (TABLE_LOOKS[layerId]?.barsFilter) closeFilter();
  repaintChecks();   // the press cleared them, while the rows on screen stay until the answer
}

function placeFilter(btn: HTMLElement) {
  const p = $('.td-filterpop');
  p.style.cssText = '';
  if (compact()) return;
  const d = drawer!.getBoundingClientRect();
  const b = btn.getBoundingClientRect();
  const w = 260;
  p.style.top = `${Math.max(0, b.bottom - d.top + 2)}px`;
  p.style.left = `${Math.max(4, Math.min(b.right - d.left - w, d.width - w - 4))}px`;
  p.style.maxHeight = `${Math.max(160, d.bottom - b.bottom - 8)}px`;
}

function wireFilterPop() {
  const p = $('.td-filterpop');
  p.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closeFilter(true); }
    else if (ev.key === 'Enter' && (ev.target as HTMLElement).matches('input[type=text], input[type=number], input[type=search]')) {
      ev.preventDefault();
      p.querySelector<HTMLButtonElement>('.td-fp-apply')?.click();
    }
  });
  document.addEventListener('pointerdown', (ev) => {
    const at = ev.target as Node;
    if (!p.hidden && !p.contains(at) && !filterBtnEl?.contains(at)) closeFilter();
  }, true);
  window.addEventListener('resize', () => { if (!p.hidden && filterBtnEl) placeFilter(filterBtnEl); });
}

// ─── Columns panel ───────────────────────────────────────────────────────────
// A disclosure (button aria-expanded → a group of fieldsets, one per rank of
// orderFields(), native checkboxes): Tab walks it, Space toggles, Esc closes it
// and returns focus to the button without closing the drawer; focus leaving
// it or a press outside closes it. Above the drawer on a desktop, over the
// drawer's body on a compact screen (CSS). A toggle redraws the header and
// rows only, unless it hides the sort column: then the rows re-sort by the
// sum field when that is shown, else load unsorted.
const COMPACT = '(max-width: 640px), (max-height: 500px)';
const compact = () => typeof matchMedia === 'function' && matchMedia(COMPACT).matches;

function syncColsButton() {
  const tb = tbl;
  const n = tb ? `${tb.shown.size}/${tb.fields.length}` : '';
  const b = $('.td-cols');
  $('.td-cols-n').textContent = n;
  b.setAttribute('aria-label', `${t('table.columns')} ${n}`.trim());
}

function renderColPanel() {
  const tb = tbl;
  if (!tb) return;
  const pin = TABLE_DEFAULT_COLUMNS[tb.q.req.layerId] ?? [];
  const suggested = tb.fields.filter(f => pin.includes(f.name)).sort((a, b) => pin.indexOf(a.name) - pin.indexOf(b.name));
  const rest = tb.fields.filter(f => !suggested.includes(f));
  const groups = [-1, ...RANK_KEYS.keys()].map(rank => {
    const key = rank < 0 ? 'table.colGroupSuggested' : RANK_KEYS[rank];
    const fs = rank < 0 ? suggested : rest.filter(f => rankOf(f, tb.idField) === rank);
    if (!fs.length) return null;
    const set = document.createElement('fieldset');
    const legend = document.createElement('legend');
    legend.textContent = t(key);
    set.append(legend, ...fs.map(f => {
      const label = document.createElement('label');
      label.className = 'td-col';
      if (f.description) label.title = f.description;
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.dataset.col = f.name;
      const name = document.createElement('span');
      name.textContent = labelOf(tb.q.req.layerId, f.name);
      label.append(input, name);
      return label;
    }));
    return set;
  }).filter((x): x is HTMLFieldSetElement => !!x);
  $('.td-colpanel-groups').replaceChildren(...groups);
  syncColPanel();
}

function syncColPanel() {
  const tb = tbl;
  if (!tb) return;
  for (const input of drawer!.querySelectorAll<HTMLInputElement>('.td-colpanel [data-col]')) {
    input.checked = tb.shown.has(input.dataset.col!);
    // The last shown column stays.
    input.disabled = input.checked && tb.shown.size === 1;
  }
}

function setShown(next: Set<string>) {
  const tb = tbl;
  if (!tb || !next.size) return;
  // A sort column that was hidden before keeps its sort.
  const sortShown = !!tb.q.sort && tb.shown.has(tb.q.sort.field);
  tb.shown = next;
  shownCols.set(tb.q.req.layerId, next);
  syncColsButton();
  syncColPanel();
  drawerChanged();
  if (!(sortShown && tb.q.columnsShown(next)) && grid) setGridColumns(tb);
}

function placeColPanel() {
  const p = $('.td-colpanel');
  p.style.cssText = '';
  if (compact()) return;
  const d = drawer!.getBoundingClientRect();
  const b = $('.td-cols').getBoundingClientRect();
  const c = mapContainer()!.getBoundingClientRect();
  p.style.bottom = `${d.bottom - b.top + 4}px`;
  p.style.maxHeight = `${Math.max(160, b.top - c.top - 12)}px`;
  if (getComputedStyle(drawer!).direction === 'rtl') p.style.left = `${b.left - d.left}px`;
  else p.style.right = `${d.right - b.right}px`;
}

function showColPanel(open: boolean, refocus = false) {
  const p = $('.td-colpanel');
  const b = $('.td-cols');
  if (open === !p.hidden) return;
  p.hidden = !open;
  b.setAttribute('aria-expanded', String(open));
  if (open) {
    renderColPanel();
    placeColPanel();
    p.querySelector<HTMLInputElement>('[data-col]:not(:disabled)')?.focus();
  } else if (refocus) b.focus();
}

function wireColPanel() {
  const p = $('.td-colpanel');
  const b = $('.td-cols');
  b.addEventListener('click', () => showColPanel(!!p.hidden));
  p.addEventListener('change', (ev) => {
    const input = ev.target as HTMLInputElement;
    if (!tbl || !input.dataset.col) return;
    const next = new Set(tbl.shown);
    if (input.checked) next.add(input.dataset.col); else next.delete(input.dataset.col);
    setShown(next);
  });
  $('.td-cols-default').addEventListener('click', () => {
    if (tbl) setShown(new Set(defaultColumns(tbl.q.req.layerId, tbl.fields, tbl.idField)));
  });
  $('.td-cols-all').addEventListener('click', () => { if (tbl) setShown(new Set(tbl.fields.map(f => f.name))); });
  p.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') { ev.preventDefault(); showColPanel(false, true); }
  });
  p.addEventListener('focusout', (ev) => {
    const to = ev.relatedTarget as Node | null;
    if (to && !p.contains(to) && to !== b) showColPanel(false);
  });
  document.addEventListener('pointerdown', (ev) => {
    const at = ev.target as Node;
    if (!p.hidden && !p.contains(at) && !b.contains(at)) showColPanel(false);
  }, true);
  window.addEventListener('resize', () => { if (!p.hidden) placeColPanel(); });
}

// ─── Camera ──────────────────────────────────────────────────────────────────
type BBox = [number, number, number, number];
const union = (a: BBox, b: BBox): BBox => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];

function bbox(g: GeoJSON.Geometry | null | undefined): BBox | null {
  if (!g) return null;
  if (g.type === 'GeometryCollection') {
    const bs = g.geometries.map(bbox).filter((b): b is BBox => !!b);
    return bs.length ? bs.reduce(union) : null;
  }
  const b: BBox = [Infinity, Infinity, -Infinity, -Infinity];
  const walk = (c: unknown): void => {
    if (typeof (c as number[])[0] === 'number') {
      const [x, y] = c as number[];
      b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y);
    } else (c as unknown[]).forEach(walk);
  };
  walk(g.coordinates);
  return Number.isFinite(b[0]) ? b : null;
}

// Fit the camera to `b` above the drawer and clear of the layer panel. A
// point (or a lone small feature) is flown to at ≥ z9; nothing zooms past 13.
function fitTo(b: BBox, point: boolean) {
  const map = state.map;
  if (!map) return;
  map.fitBounds([[b[0], b[1]], [b[2], b[3]]], {
    padding: drawerPadding(), maxZoom: point ? Math.max(map.getZoom(), 9) : 13, duration: 600,
  });
}

/** The loaded tile pieces of feature `id` (all tiles it is cut across). */
function tilePieces(layerId: string, id: FeatureId | null): GeoJSON.Feature[] {
  const map = state.map;
  const entry = layerById(layerId);
  if (!map || !entry || id === null) return [];
  const sources = new Map<string, string | undefined>();
  for (const m of entry.mapLayerIds) {
    const l = map.getLayer(m) as { source?: string; sourceLayer?: string } | undefined;
    if (l?.source) sources.set(l.source, l.sourceLayer);
  }
  const out: GeoJSON.Feature[] = [];
  for (const [source, sourceLayer] of sources) {
    try {
      for (const f of map.querySourceFeatures(source, sourceLayer ? { sourceLayer } : {})) {
        if (featureId(layerId, f) === id) out.push({ type: 'Feature', geometry: f.geometry, properties: { ...f.properties } });
      }
    } catch { /* source still loading */ }
  }
  return out;
}

/** Highlight row `i`'s feature, and with `fly` fit the camera to it. A columns-file row carries only a point
 *  on its feature: its loaded tile feature is used when there is one; else the highlight is cleared (the
 *  point is never drawn as the feature), the camera goes to the point and the highlight is retried once at
 *  the map's next `idle`. */
function showRow(i: number, fly: boolean, retry = true) {
  const tb = tbl;
  const row = tb?.q.rows[i];
  if (!tb || !row) return;
  const pieces = row.pointOnly ? tilePieces(tb.q.req.layerId, row.id) : [row.feature];
  if (pieces.length) setHighlightFeatures(pieces, 'table'); else clearHighlights('table');
  if (fly) {
    const boxes = (pieces.length ? pieces : [row.feature]).map(f => bbox(f.geometry)).filter((b): b is BBox => !!b);
    const g = (pieces[0] ?? row.feature).geometry?.type;
    if (boxes.length) fitTo(boxes.reduce(union), !pieces.length || g === 'Point' || g === 'MultiPoint');
  }
  if (fly && retry && row.pointOnly && !pieces.length) {
    state.map?.once('idle', () => { if (tbl === tb && tb.q.rows[tb.q.active] === row) showRow(tb.q.active, false, false); });
  }
}

// ─── Interaction ─────────────────────────────────────────────────────────────
/** Make row `i` the active one (outlined, its feature highlighted); `fly`
 *  also fits the camera to it. */
function activate(i: number, fly: boolean) {
  const tb = tbl;
  if (!tb || !tb.q.rows[i] || !grid) return;
  const was = tb.q.active;
  tb.q.active = i;
  // The rows on screen now; one drawn later reads tb.q.active in paintRow.
  for (const k of [was, i]) { const row = k >= 0 && grid.getRow(k); if (row) row.getElement().classList.toggle('td-row--active', k === i); }
  showRow(i, fly);
  drawerChanged();
}

/** Check rows `is` (uncheck them when every one is checked already). */
function toggleCheck(is: number[]) {
  const tb = tbl!;
  const ids = is.map(i => tb.q.rows[i]?.id).filter((x): x is FeatureId => x !== null && x !== undefined);
  if (!ids.length) return;
  const on = ids.some(id => !tb.q.checked.has(id));
  for (const id of ids) if (on) tb.q.checked.add(id); else tb.q.checked.delete(id);
  repaintChecks();
}

/** The check boxes and row marks on screen, from tb.q.checked (rows drawn later
 *  read it in their formatters). */
function repaintChecks() {
  const tb = tbl;
  if (!tb || !drawer) return;
  for (const box of drawer.querySelectorAll<HTMLInputElement>('.td-grid .tabulator-row input[data-i]')) {
    const id = tb.q.rows[Number(box.dataset.i)]?.id;
    const on = id !== null && id !== undefined && tb.q.checked.has(id);
    box.checked = on;
    box.closest('.tabulator-row')?.setAttribute('aria-selected', String(on));
  }
  syncChecks();
  drawerChanged();
}

function selectRows() {
  const tb = tbl!;
  const ids = tb.q.checked.size ? [...tb.q.checked] : tb.q.rows.map(r => r.id).filter((x): x is FeatureId => x !== null);
  if (!ids.length) return;
  if (ids.length > MAX_SELECTION_IDS) { setStatus('table.selectCap', { n: MAX_SELECTION_IDS }, 'warn'); return; }
  const err = commitSelection({
    mode: state.sel?.mode ?? 'isolate',
    ids: { ...(state.sel?.ids ?? {}), [tb.q.req.layerId]: ids },
  });
  setStatus(err ? 'table.error' : '', err ? { reason: err } : undefined, err ? 'error' : 'info');
}

function exportCsv() {
  const tb = tbl!;
  const { req, seen, rows, total, truncated } = tb.q;
  const entry = layerById(req.layerId)!;
  const fields = tb.fields.map(f => f.name);
  // One note row says what the rows are: the pills, the bar narrowing them,
  // and the row cap when the table holds the first QUERY_MAX_ROWS only.
  const notes = [...(seen ? pillsFor(req.layerId, seen, false) : []),
    ...(seen?.bar ? [seen.bar] : []),
    ...(truncated ? [t('table.rowsOf', { n: fmt(rows.length, 0), total: fmt(total, 0) })] : [])];
  // A table with a strip says its sentences too, one note row each, as they read now.
  const input = namedStrip(tb);
  const said = input && input !== STRIP_FAILED ? stripFor(req.layerId, input, new Date())?.parts : undefined;
  // The BOM tells Excel the file is UTF-8 (names with accents, the © credit).
  downloadFile('\uFEFF' + toCsv(rows.map(r => r.props), fields, entry.data!.credit,
    [...(said ?? (state.liveFcMeta[layerSourceId(req.layerId)]?.sample ? [t('wf.strip.sample')] : [])),
      ...(notes.length ? [t('table.csvFilters', { list: notes.join(' · ') })] : [])]), `${req.layerId}.csv`, 'text/csv');
}

function mapContainer() { return document.querySelector<HTMLElement>('.map-container'); }

function open(quiet = false) {
  // A table the chat asked for leaves the conversation in view (and focus in it).
  const chatting = paneOpen('ask') && panel('ask').contains(document.activeElement);
  openPane('table');
  setStatus('');
  paintStrip($('.td-strip'), tbl?.q.req.layerId ?? '', null);
  gridScroll = 0;
  wantScroll = null;
  // Nothing of a previous table shows while this one loads.
  closeFilter();
  colsKey = '';
  void gridReady.then(() => { if (!colsKey) { grid?.setColumns([]); void grid?.clearData(); } });
  for (const sel of ['.td-bars', '.td-pills']) $(sel).replaceChildren();
  for (const sel of ['.td-count', '.td-total', '.td-total-sub', '.td-more', '.td-note', '.td-range',
    '.td-fold-total', '.td-fold-rows', '.td-fold-filter', '.td-fold-sort', '.td-fold-by']) $(sel).textContent = '';
  $('.td-fold-bar').replaceChildren();
  for (const b of drawer!.querySelectorAll<HTMLElement>('.td-unsort')) b.hidden = true;
  $('.td-unfilter').hidden = true;
  const select = $<HTMLButtonElement>('.td-select');
  setSelectLabel(t('table.select', { n: 0 }));
  select.disabled = true;
  $('.td-copy').hidden = true;
  if (!chatting && !quiet) gridFocus().focus({ preventScroll: true });
}

/** Wire the table's controls on the drawer's root (drawer.ts calls it once, when the drawer exists). */
function mount(root: HTMLElement) {
  drawer = root;
  grid = makeGrid($('.td-grid'));
  // The range follows the keys (Tabulator); a one-row range makes that row
  // active. Enter flies to it, Space checks the range's rows.
  let keyFrame = 0;
  // Capture: these keys are taken before Tabulator's own listeners.
  $('.td-grid').addEventListener('keydown', (ev) => {
    // A row's own control (check box, zoom button) keeps its Enter; SelectRange never sees it.
    if (ev.key === 'Enter' && (ev.target as HTMLElement).closest('.tabulator-tableholder')) ev.stopPropagation();
    if (!tbl || (ev.target as HTMLElement).closest('input, select, button')) return;
    if (isCopyKey(ev)) {
      if (copyRange()) { ev.preventDefault(); ev.stopPropagation(); }
      return;
    }
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.stopPropagation();
      const at = rangeRows();
      if (!at.length) return;
      ev.preventDefault();
      if (ev.key === 'Enter') activate(at[0], true); else toggleCheck(at);
    }
  }, true);
  $('.td-grid').addEventListener('keydown', (ev) => {
    if (!tbl || (ev.target as HTMLElement).closest('input, select, button')) return;
    if (!/^(Arrow(Up|Down)|Page(Up|Down)|Home|End)$/.test(ev.key)) return;
    cancelAnimationFrame(keyFrame);
    keyFrame = requestAnimationFrame(() => {
      const at = rangeRows();
      if (at.length === 1 && at[0] !== tbl?.q.active) activate(at[0], false);
    });
  });
  wireFilterPop();
  $('.td-bars').addEventListener('keydown', (ev) => { roveKey(ev, $('.td-bars'), '.td-bar', 'ArrowUp', 'ArrowDown'); });
  // Ctrl or Cmd with Enter or Space is the keyboard's Ctrl-click. A browser may send no click for it, or one
  // without the modifier, so the key is taken here and its click stopped, on keyup too for Space.
  let spaceTaken = false;
  $('.td-bars').addEventListener('keydown', (ev) => {
    const id = (ev.target as HTMLElement).closest<HTMLElement>('[data-bar]')?.dataset.bar;
    if (id === undefined || !tbl || !(ev.ctrlKey || ev.metaKey) || (ev.key !== 'Enter' && ev.key !== ' ')
      || !TABLE_LOOKS[tbl.q.req.layerId]?.barsFilter) return;
    ev.preventDefault();
    spaceTaken = ev.key === ' ';
    if (!ev.repeat) pressBar(tbl, id, true);
  });
  $('.td-bars').addEventListener('keyup', (ev) => {
    if (ev.key === ' ' && spaceTaken) { ev.preventDefault(); spaceTaken = false; }
  });
  $('.td-bars').addEventListener('click', (ev) => {
    if (tbl && (ev.target as HTMLElement).closest('.td-bars-more')) {
      tbl.unfolded = true;
      renderSummary();
      // The button is gone: focus goes to the first bar it brought out.
      const next = [...$('.td-bars').querySelectorAll<HTMLButtonElement>('.td-bar')].slice(PHONE_BARS).find(x => !x.disabled);
      if (next) rove($('.td-bars'), '.td-bar', `[data-bar="${CSS.escape(next.dataset.bar!)}"]`, true);
      showGrid();
      return;
    }
    const b = (ev.target as HTMLElement).closest<HTMLElement>('[data-bar]');
    if (!b || !tbl) return;
    pressBar(tbl, b.dataset.bar!, ev.ctrlKey || ev.metaKey);
  });
  $('.td-fold').addEventListener('click', () => {
    const fold = $('.td-fold');
    const open = fold.getAttribute('aria-expanded') !== 'true';
    fold.setAttribute('aria-expanded', String(open));
    $('.td-summary').classList.toggle('td-summary--open', open);
    if (tbl) renderSummary();
    showGrid();
  });
  $('.td-cols-done').addEventListener('click', () => showColPanel(false, true));
  $('.td-unfilter').addEventListener('click', showAllRows);
  for (const b of root.querySelectorAll('.td-unsort')) b.addEventListener('click', () => {
    tbl?.q.originalOrder();
    paintUnsort();
  });
  const regroup = () => {
    tbl?.q.groupInto($<HTMLSelectElement>('.td-groupby').value, $<HTMLSelectElement>('.td-sum').value);
  };
  $('.td-groupby').addEventListener('change', regroup);
  $('.td-sum').addEventListener('change', regroup);
  $('.td-select').addEventListener('click', selectRows);
  $('.td-copy').addEventListener('click', onCopyClick);
  wireColPanel();
  $('.td-csv').addEventListener('click', exportCsv);
  $('.td-refresh').addEventListener('click', () => tbl?.q.refresh());
  // Runs after ui.ts's handler has re-translated the data-i18n* nodes; what
  // is left is built from data: pills, counts, the Select label, the header.
  // A `where` set elsewhere (the row chip's ×, Undo, a story, the chat)
  // reloads a table that follows the view.
  on('url:write', onViewWhere);
  on('view:applied', onViewWhere);
  on('layer:data', onFile);
  on('lang:changed', () => {
    if (!tbl) return;
    closeFilter();
    root.querySelector('.td-check-all')?.setAttribute('aria-label', t('table.checkAll'));
    const { layerId } = tbl.q.req;
    for (const o of root.querySelectorAll<HTMLOptionElement>('.td-groupby option, .td-sum option'))
      o.text = o.value ? labelOf(layerId, o.value) : t('table.count');
    syncColsButton();
    if (!$('.td-colpanel').hidden) renderColPanel();
    if (status) setStatus(status.key, status.params, status.kind);
    render();
    queueRange();
  });
}

// ─── Save and restore (this tab's sessionStorage) ────────────────────────────
// The table's part of tm-drawer (drawer.ts): its request, sort, grouping, bar
// filter, columns, checks, active row and scroll. A restore writes no link and
// adds no undo step: the selection stays the link's (`sel`), and checked rows
// come back as table checks only.
let gridScroll = 0;                // the grid's scroll offset, kept while the grid is out of view
let wantScroll: number | null = null;   // a restored offset for a grid not yet in view

function tableSnapshot(tb: Table): TableSnapshot {
  // A restore still loading keeps what it was asked to bring back.
  if (tb.init) return tb.init;
  const { q } = tb;
  const req = { ...q.req };
  delete req.focusId;
  const checked = [...q.checked];
  return {
    req, sort: q.sort, groupBy: q.groupBy, sumField: q.sumField, barFilter: q.barFilter,
    shown: [...tb.shown],
    checked: checked.length <= MAX_SELECTION_IDS ? checked : [],
    active: q.rows[q.active]?.id ?? null,
    scrollTop: Math.round(wantScroll ?? gridScroll),
  };
}

/** A restore's first half: whether the snapshot's layer is queryable now; a
 *  vector-tile layer's rows are the loaded tiles, so it waits for the map. */
export async function prepareRestore(s: TableSnapshot): Promise<boolean> {
  const d = describe(s.req.layerId);
  const qd = d.ok && d.result.queryable ? d.result : null;
  if (qd?.kind === 'pmtiles') await mapIdle();
  return !!qd;
}

/** A restore's second half: the table as the snapshot left it, no focus
 *  moved; synchronous up to its first wait (the table is in view on return). */
export function startRestore(s: TableSnapshot): Promise<void> {
  return openTable(s.req, s);
}

bindTable({
  isOpen: () => !!tbl,
  onShow: showGrid,
  focusTarget: () => gridFocus(),
  close: dropTable,
  sizePromptPending: () => !!sizeAnswer,
  mount,
});
registerSnapshotPart('table', () => tbl && !(tbl.q.req.ids && tbl.q.req.ids.length > MAX_SELECTION_IDS) ? tableSnapshot(tbl) : null);
