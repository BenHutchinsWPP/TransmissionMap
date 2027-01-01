// ─── Table looks by layer (Wildfire) ────────────────────────────────────────
// What the shared table (ui-table.ts) draws its own way for one layer, by
// layer id: a column's width and cell element, its label, the group-by bars of one field (icon,
// order, whether all are listed), and a row's class. The Wildfire table ("wildfire-board") shows a fire's
// state as its map flame and the words, its times in Pacific time, and "size unknown" for a size not reported; the
// Near-term table ("wildfire-ahead") has its times, labels and the note on its sums,
// and the Past table ("fire-history-lines") its labels, a bar for
// every year, newest first, and bars that filter the map. statusIcon matches the map layer's
// icon-image (assets/layers/map-layers-conditions.ts). Cells are elements
// holding text nodes; the only markup is the ICON_SVG body. Styles: style.css,
// under [data-layer="wildfire-board"].
// Deps: ../icons.js (ICON_SVG), ../utils/pacific-time.js (fmtPacific), src/i18n (t).
// Loaded by: ui-table.ts.

import { ICON_SVG } from '../icons.js';
import { fmtPacific } from '../utils/pacific-time.js';
import { t } from '../../src/i18n/index.js';

export interface TableLook {
  // Without a width the column keeps the table's own; a null element keeps its own text.
  cells?: Record<string, { width?: number; render(value: unknown, props: Record<string, unknown>): HTMLElement | null }>;
  bars?: {
    field: string;                            // the rest counts only while the table is grouped by it
    icon?(key: string): string | undefined;   // SVG body from ICON_SVG
    order?: 'values' | 'down';                // the schema's value order, or years newest first with none left out
    all?: true;                               // every bar is listed
  };
  barsFilter?: true;   // a bar sets a condition, for every grouping; the map follows unless the table has a question of its own
  rowClass?(props: Record<string, unknown>): string;
  labels?: Record<string, string>;  // field → i18n key, one label per field
  sumNote?: string;                 // i18n key of the note under the summary while a field is summed
}

export const statusIcon: Record<string, string> = {
  'Line now inside': 'wildfire-changed',
  'Nearer': 'wildfire-changed',
  'New on the list': 'wildfire-changed',
  'No longer listed': 'wildfire-gone',
  'Farther': 'wildfire-changed',
  'No change': 'wildfire-same',
  'No newer data': 'wildfire-nodata',
  'Cannot compare': 'wildfire-plain',
};

/** A decorative icon element from an ICON_SVG body. */
export function svgIcon(body: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = body;
  return svg;
}

/** The status words beside the flame the map draws for the row. */
function statusCell(value: unknown, props: Record<string, unknown>): HTMLElement {
  const cell = document.createElement('span');
  cell.className = 'td-wf-state';
  const words = String(value ?? '');
  if (!words) return cell;
  const icon = props.quiet === true ? 'wildfire-nodata'
    : Object.hasOwn(statusIcon, words) ? statusIcon[words] : 'wildfire-plain';
  cell.append(svgIcon(ICON_SVG[icon]), document.createTextNode(words));
  return cell;
}

/** A time of the data, in Pacific time with its zone; the row itself keeps the ISO text. */
function timeCell(value: unknown): HTMLElement {
  const cell = document.createElement('span');
  const iso = String(value ?? '');
  if (iso) cell.textContent = fmtPacific(iso, new Date(), { zone: true });
  return cell;
}
const TIME = { width: 150, render: timeCell };

/** A size not reported, in words; a size is left to the table. */
function sizeCell(value: unknown): HTMLElement | null {
  if (value !== null && value !== undefined && value !== '') return null;
  return Object.assign(document.createElement('span'), { textContent: t('wf.cell.sizeUnknown') });
}

export const TABLE_LOOKS: Record<string, TableLook> = {
  'wildfire-board': {
    cells: { status: { width: 140, render: statusCell }, earlier_utc: TIME, data_utc: TIME, acres: { render: sizeCell } },
    bars: { field: 'status', order: 'values', icon: key => Object.hasOwn(statusIcon, key) ? ICON_SVG[statusIcon[key]] : undefined },
    rowClass: props => props.status === 'No longer listed' ? 'td-row--gone' : '',
    labels: {
      status: 'wf.col.status', fire: 'wf.col.fire', nearest_mi: 'wf.col.nearestMi', earlier_mi: 'wf.col.earlierMi',
      earlier_utc: 'wf.col.earlierUtc', nearest_kv: 'wf.col.nearestKv', owner: 'wf.col.owner',
      measured_from: 'wf.col.measuredFrom', data_utc: 'wf.col.dataUtc', band: 'wf.col.band', acres: 'wf.col.acres',
      contained_pct: 'wf.col.contained', quiet: 'wf.col.quiet', small: 'wf.col.small', state: 'wf.col.usState', order: 'wf.col.order', fire_id: 'wf.col.fireId',
      near_key: 'wf.col.nearKey',
    },
  },
  'wildfire-ahead': {
    cells: { starts_utc: TIME, ends_utc: TIME, issued_utc: TIME },
    sumNote: 'wf.ahead.sumNote',
    labels: {
      product: 'wf.col.product', office: 'wf.col.office', starts_utc: 'wf.col.starts', ends_utc: 'wf.col.ends',
      issued_utc: 'wf.col.issued', mi_200: 'wf.col.mi200', mi_500: 'wf.col.mi500', ba_miles: 'wf.col.baMiles',
      alert_id: 'wf.col.alertId',
    },
  },
  'fire-history-lines': {
    bars: { field: 'year', order: 'down', all: true },
    barsFilter: true,
    labels: {
      year: 'wf.col.year', fire: 'wf.col.fire', miles: 'wf.col.milesInside', line: 'wf.col.line',
      nominal_kv: 'wf.col.voltage', operator: 'wf.col.operator', states: 'wf.col.stateName', ba: 'wf.col.ba',
      miles_inside: 'wf.col.milesThisFire', fire_acres: 'wf.col.fireAcres', source: 'wf.col.source',
      counties: 'wf.col.county', nerc: 'wf.col.nerc', line_id: 'wf.col.lineId', fire_id: 'wf.col.fireId',
      lines_date: 'wf.col.linesDate',
    },
  },
};

/** What a table shows for a field: the layer's own label, else the field name. */
export function labelOf(layerId: string, field: string): string {
  const key = TABLE_LOOKS[layerId]?.labels?.[field];
  return key ? t(key) : field;
}
