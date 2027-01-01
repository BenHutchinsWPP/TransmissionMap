// ─── Legend cards of the wildfire views ──────────────────────────────────────
// One card per wildfire view layer, built from CARDS on the layer's first
// switch-on and shown while it is on. A layer the registry does not hold
// (development drafts in a production build) gets no card. The state words
// come from statusIcon, so card, table and map share one flame per state;
// states with the same flame stand in one row, and the fires listed last have a row with the dashed ring; the Near-term card's two rows
// are the alert kinds beside their outlines; the Past card has one row, the brown stretch with the years of the
// record, and the past perimeters' card three, one outline, a preliminary (dashed) one and several overlapping.
// Texts carry data-i18n, which the language switch translates in place. The title's chip, on a card with an `age`, gives the age of the
// file's data (the fire sources, or the weather alerts) and names a source that is down or whose state the file does
// not give; the board's is green only when every fire was measured too, the Near-term one only when every row is on
// the map with its line miles (it counts those that are not). It says so when
// the file's age is not known. It is written anew at each
// updateWildfireLegends(), each new file and each minute.
// A further card, `line-fires-legend`, stands while a line with recorded fires is shown on the map (the Line tab),
// with a perimeter row while outlines are drawn.
// Deps: ../state.js, ../icons.js (ICON_SVG), ./wildfire-cells.js (statusIcon),
// ../utils/utils.js (escapeHtml), ../state-bus.js (on 'layer:data'),
// ../layers/layer-data.js (liveFeed), ../live/feed-age.js (relAge, feedIssue, pullAgeMs, chipLevel),
// ../live/wildfire-board-staleness.js (BOARD_LIVE, AHEAD_MS), ../live/wildfire-ahead-staleness.js
// (AHEAD_LIVE), ../layers/fire-history-outlines.js (followedLine), src/registry/index.js (layerById), src/registry/fire-history-years.js, src/i18n/index.js (t).
// Loaded by: ui-legends.ts (updateLegends).

import { state } from '../state.js';
import { on } from '../state-bus.js';
import { liveFeed } from '../layers/layer-data.js';
import { chipLevel, feedIssue, pullAgeMs, relAge } from '../live/feed-age.js';
import type { LiveStalenessConfig } from '../live/live-staleness.js';
import { BOARD_LIVE, AHEAD_MS } from '../live/wildfire-board-staleness.js';
import { AHEAD_LIVE } from '../live/wildfire-ahead-staleness.js';
import { ICON_SVG } from '../icons.js';
import { statusIcon } from './wildfire-cells.js';
import { followedLine } from '../layers/fire-history-outlines.js';
import { escapeHtml } from '../utils/utils.js';
import { layerById } from '../../src/registry/index.js';
import { HISTORY_FIRST, HISTORY_LAST } from '../../src/registry/fire-history-years.js';
import { t } from '../../src/i18n/index.js';

/** `mark` is constant markup; `words` stand as they are, `key` is translated, `after` follows it untranslated. */
type Row = { mark: string } & ({ words: string } | { key: string; after?: string });
/** `freshMin`: up to this age in minutes the chip is green; `feeds`: the sources named when they are down. */
interface Age { live: LiveStalenessConfig; freshMin: number; feeds: string[]; tipKey: string }
interface Card { layerId: string; titleKey: string; rows: Row[]; age?: Age }

const flame = (icon: string) =>
  `<svg class="legend-icon" viewBox="0 0 24 24" aria-hidden="true">${ICON_SVG[icon]}</svg>`;
// The yellow of near-stretch.ts's casing, with a line of no set voltage on it.
const LIT_LINE = '<span class="legend-swatch" style="height:9px;background:linear-gradient(#fff200 3px,#475569 3px 6px,#fff200 6px)"></span>';

// The see-through brown of the Past view's stretches, over a line of no set voltage.
const HISTORY_STRETCH = '<span class="legend-swatch" style="height:9px;background:linear-gradient(#7c2d1280 3px,#475569 3px 6px,#7c2d1280 6px)"></span>';

const area = (border: string, fill: string) =>
  `<span class="legend-swatch" style="height:11px;box-sizing:border-box;border:2px ${border};background:${fill}"></span>`;

const CARDS: Card[] = [
  {
    layerId: 'wildfire-board', titleKey: 'layer.wildfireBoard',
    // Fresh for the 3 h after which the strip above the table says the rows are out of date.
    age: { live: BOARD_LIVE, freshMin: 180, feeds: ['perimeters_us', 'perimeters_ca', 'incidents', 'lines'], tipKey: 'wf.legend.ageTip' },
    rows: [
      ...[...new Set(Object.values(statusIcon))].map(icon => ({
        mark: flame(icon),
        words: Object.keys(statusIcon).filter(status => statusIcon[status] === icon).join(', '),
      })),
      { mark: flame('wildfire-nodata'), key: 'wf.legend.quiet' },
      { mark: LIT_LINE, key: 'wf.legend.line' },
    ],
  },
  {
    layerId: 'wildfire-ahead', titleKey: 'layer.wildfireAhead',
    age: { live: AHEAD_LIVE, freshMin: 60, feeds: [], tipKey: 'wf.legend.aheadTip' },
    rows: [
      { mark: area('solid #86198f', '#f5d0fe'), words: 'Red Flag Warning' },
      { mark: area('dashed #92400e', '#fde68a'), words: 'Fire Weather Watch' },
    ],
  },
  {
    layerId: 'fire-history-lines', titleKey: 'layer.fireHistoryLines',
    rows: [{ mark: HISTORY_STRETCH, key: 'wf.legend.history', after: `, ${HISTORY_FIRST}–${HISTORY_LAST}` }],
  },
  {
    layerId: 'fire-history-fires', titleKey: 'layer.fireHistoryFires',
    rows: [
      { mark: area('solid #7c2d12', '#7c2d122e'), key: 'wf.legend.perimeter' },
      { mark: area('dashed #7c2d12', '#7c2d122e'), key: 'wf.legend.preliminary' },
      { mark: area('solid #7c2d12', '#7c2d1266'), key: 'wf.legend.perimeters' },
    ],
  },
];

const swatch = (background: string) => `<span class="legend-swatch" style="height:9px;background:${background}"></span>`;
// The marks of line-fires-map.ts; the first row is the outlines'.
const LINE_FIRES: Card = {
  layerId: 'line-fires', titleKey: 'wf.line.title',
  rows: [
    { mark: area('solid #7c2d12', '#7c2d122e'), key: 'wf.legend.perimeter' },
    { mark: swatch('linear-gradient(transparent 3px,#facc15 3px 6px,transparent 6px)'), key: 'wf.legend.lineChosen' },
    { mark: swatch('repeating-linear-gradient(90deg,#0f172a 0 5px,#facc15 5px 8px) center / 100% 3px no-repeat'), key: 'wf.legend.lineInside' },
  ],
};

const translated = (key: string) => `<span data-i18n="${key}">${escapeHtml(t(key))}</span>`;

function build({ titleKey, rows, age }: Card, id: string): HTMLElement {
  const el = document.createElement('div');
  el.id = id;
  el.className = 'legend collapsed';
  el.dataset.collapsible = '';
  el.innerHTML = `<div class="legend-title"><button class="collapse-btn" type="button" aria-label="${escapeHtml(t('legend.toggle'))}" data-i18n-aria-label="legend.toggle">▸</button><span class="legend-title-label" data-i18n="${titleKey}">${escapeHtml(t(titleKey))}</span>${age ? '<span class="legend-age"></span>' : ''}</div>
    <div class="legend-items collapsible-content">${rows.map(r =>
      `<div class="legend-item">${r.mark}${'words' in r ? `<span>${escapeHtml(r.words)}</span>`
        : r.after ? `<span>${translated(r.key)}${escapeHtml(r.after)}</span>` : translated(r.key)}</div>`).join('')}</div>`;
  return el;
}

/** The warnings and watches the map does not show whole: without a shape, or drawn without line miles. */
function rowGaps(sourceKey: string): string[] {
  const rows = (state.sourcesData[sourceKey] ?? []) as GeoJSON.Feature[];
  const off = rows.filter(f => !f.geometry).length;
  const uncounted = rows.filter(f => f.geometry && f.properties?.mi_200 === null).length;
  return [...(off ? [t('wf.legend.notOnMap', { n: off })] : []), ...(uncounted ? [t('wf.legend.uncounted', { n: uncounted })] : [])];
}

function paintAge({ layerId, age }: Card) {
  const chip = document.querySelector<HTMLElement>(`#${layerId}-legend .legend-age`);
  if (!age || !chip) return;
  const { generatedUtc, feedStatus, feedLastOk } = liveFeed(age.live.sourceKey);
  if (!generatedUtc || !(Date.now() - Date.parse(generatedUtc) >= -AHEAD_MS)) {
    const landed = !!generatedUtc || !!state.sourcesLoaded[age.live.sourceKey];
    chip.textContent = landed ? t('wf.strip.noAge') : '';
    chip.title = '';
    chip.className = `legend-age${landed ? ' legend-age--aging' : ''}`;
    return;
  }
  const { short, abs } = relAge(generatedUtc);
  const issues = age.feeds.map(f => feedIssue(f, feedStatus?.[f] ?? 'unknown', feedLastOk?.[f])).filter(s => s !== null);
  const gaps = age.live === AHEAD_LIVE ? rowGaps(age.live.sourceKey) : [];
  const partial = issues.length > 0 || gaps.length > 0 || (age.live === BOARD_LIVE && state.liveFcMeta[age.live.sourceKey]?.board?.not_worked_out !== 0);
  chip.textContent = [short, [...issues, ...gaps].join(', ')].filter(Boolean).join(' · ');
  chip.title = abs + t(age.tipKey) + (issues.length ? t('age.degradedTip') : '');
  chip.className = `legend-age legend-age--${chipLevel(pullAgeMs(generatedUtc), age.freshMin * 60_000, age.live.maxAgeMs, partial)}`;
}
const paintAges = () => { for (const card of CARDS) paintAge(card); };
if (CARDS.some(card => layerById(card.layerId))) {
  on('layer:data', ({ id }) => { if (CARDS.some(card => card.age?.live.sourceKey === id)) paintAges(); });
  setInterval(paintAges, 60_000);
}

/** Shows the card of each wildfire view that is on; true when one is shown. */
export function updateWildfireLegends(): boolean {
  let anyShown = false;
  for (const card of CARDS) {
    const id = `${card.layerId}-legend`;
    const visible = !!layerById(card.layerId) && !!state.layerVisibility[card.layerId];
    let el = document.getElementById(id);
    if (visible && !el) {
      el = build(card, id);
      document.getElementById('legendContainer')?.append(el);
    }
    if (el) el.hidden = !visible;
    anyShown ||= visible;
  }
  paintAges();
  return lineFiresCard() || anyShown;
}

function lineFiresCard(): boolean {
  const id = `${LINE_FIRES.layerId}-legend`;
  const visible = !!followedLine()?.length;
  let el = document.getElementById(id);
  if (visible && !el) {
    el = build(LINE_FIRES, id);
    document.getElementById('legendContainer')?.append(el);
  }
  if (!el) return visible;
  el.hidden = !visible;
  const outlines = !!state.layerVisibility['fire-history-fires'] || !!state.map?.getLayer('lt-fires-fill');
  el.querySelector<HTMLElement>('.legend-item')!.hidden = !outlines;
  return visible;
}
