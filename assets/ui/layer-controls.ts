// ─── Layer-row controls: one description per input ───────────────────────────
// The inputs on a layer row that show one view setting: which layer's row, the
// markup, the options, what it shows, what a pick does. CONTROLS lists them; the
// row HTML, the handlers and the repaint loop over it.
//   layerControlsHtml(entry)  the row's controls, with no value; reads no state.
//   syncLayerControls(entry)  paints their values from state (panel-mirror.ts syncPanel).
//   wireLayerControls()       the handlers, delegated on document since
//                       renderPanel() rebuilds the rows. Call once.
// A pick that leaves the setting as it was stops there; any other repaints its
// row's controls and writes the URL once.
// Adding a control: its setting in src/registry/view-settings.ts, a flag on
// LayerDef, a description here with both names in the types above CONTROLS.
// Deps: state.ts, state-bus.ts, view-settings.ts (the options), conditions.ts and
//       colors/route-constraints.ts (their labels), each setting's setter,
//       grid-ops/ba-graph.ts (numbersShown), ui-legends.ts, utils.ts (escapeHtml),
//       i18n. Never panel-mirror.ts, which imports this module.
// Imported by: ui-layer-rows.ts, panel-mirror.ts, ui.ts.

import { state } from '../state.js';
import { emit } from '../state-bus.js';
import type { LayerDef } from '../../src/types.js';
import { viewSettingValues } from '../../src/registry/view-settings.js';
import { WEATHER_VARIABLES } from '../../src/registry/conditions.js';
import { concernById, concernGroupKey } from '../../src/colors/route-constraints.js';
import { setColorBy } from '../style-overrides.js';
import { setWeatherVar } from '../live/weather-live.js';
import { nriHazardLabel, setNriHazard } from '../fema-nri.js';
import { setGridGroup, setGridGlyph, setGridNumbers } from '../grid-ops/grid-ops.js';
import { numbersShown } from '../grid-ops/ba-graph.js';
import { setRouteConcern } from '../route-constraints.js';
import { refreshWeatherRampBlock, updateLegends } from './ui-legends.js';
import { escapeHtml } from '../utils/utils.js';
import { t } from '../../src/i18n/index.js';

interface Base {
  /** The LayerDef flag of the row that carries it; inputs sharing one share a block, in list order. */
  flag: 'ogfStatusLayer' | 'westtecColorLayer' | 'weatherVarLayer' | 'nriHazardLayer' | 'gridOpsLayer' | 'routeConcernLayer';
  attr: `data-${string}`;
  /** i18n key: the aria-label, or a checkbox's words. */
  text: string;
  /** Its setter writes the URL itself. */
  emits?: true;
}
interface Choice extends Base {
  kind: 'buttons' | 'select';
  key: 'ogfColorBy' | 'westtecColorBy' | 'weatherVar' | 'nriHazard' | 'gridGroup' | 'gridGlyph' | 'routeConcern';
  option: (value: string) => string;
  /** i18n key of the option group a value sits in. */
  group?: (value: string) => string;
  set: (value: string) => void;
}
interface Check extends Base {
  kind: 'checkbox';
  key: 'gridNumbers';
  shown: () => boolean;
  set: (on: boolean) => void;
}
type Control = Choice | Check;

const CONTROLS: readonly Control[] = [
  { flag: 'ogfStatusLayer', key: 'ogfColorBy', kind: 'buttons', attr: 'data-ogf-colorby', text: 'colorby.groupAria',
    option: v => t(`colorby.${v}`), set: v => { setColorBy('ogf-planned-transmission', v); updateLegends(); } },
  { flag: 'westtecColorLayer', key: 'westtecColorBy', kind: 'buttons', attr: 'data-westtec-colorby', text: 'colorby.groupAria',
    option: v => t(`colorby.${v}`), set: v => { setColorBy('westtec-10yr', v); updateLegends(); } },
  { flag: 'weatherVarLayer', key: 'weatherVar', kind: 'select', attr: 'data-weather-var-select', text: 'weather.varAria',
    option: weatherLabel, set: v => { setWeatherVar(v); refreshWeatherRampBlock(); } },
  { flag: 'nriHazardLayer', key: 'nriHazard', kind: 'select', attr: 'data-nri-hazard-select', text: 'layer.hazardAria',
    option: nriHazardLabel, set: setNriHazard },
  { flag: 'gridOpsLayer', key: 'gridGroup', kind: 'select', attr: 'data-grid-group-select', text: 'gridOps.groupAria',
    option: v => t(`gridOps.group.${v}`), set: setGridGroup, emits: true },
  { flag: 'gridOpsLayer', key: 'gridGlyph', kind: 'select', attr: 'data-grid-glyph-select', text: 'gridOps.glyphAria',
    option: v => t(`gridOps.glyph.${v}`), set: setGridGlyph, emits: true },
  { flag: 'gridOpsLayer', key: 'gridNumbers', kind: 'checkbox', attr: 'data-grid-numbers-toggle', text: 'gridOps.numbers',
    shown: () => numbersShown(state.gridNumbers, state.gridGroup), set: setGridNumbers, emits: true },
  { flag: 'routeConcernLayer', key: 'routeConcern', kind: 'select', attr: 'data-route-concern-select', text: 'layer.routeConcernAria',
    option: v => t(concernById(v)!.labelKey), group: v => concernGroupKey(concernById(v)!.group), set: setRouteConcern },
];

function weatherLabel(id: string): string {
  const v = WEATHER_VARIABLES.find(w => w.id === id)!;
  return v.labelKey ? t(v.labelKey) : v.label;
}

export function layerControlsHtml(entry: LayerDef): string {
  const inputs = CONTROLS.filter(c => entry[c.flag]).map(c => inputHtml(c, t(entry.titleKey)));
  return inputs.length ? `
    <div class="gen-mode">
      ${inputs.join('\n      ')}
    </div>` : '';
}

function inputHtml(c: Control, label: string): string {
  const text = escapeHtml(t(c.text, { label }));
  if (c.kind === 'checkbox') return `<label class="grid-numbers"><input type="checkbox" ${c.attr}> ${text}</label>`;
  const values = viewSettingValues(c.key)!;
  if (c.kind === 'buttons') {
    const buttons = values.map(v => `<button type="button" class="gen-mode-btn" ${c.attr}="${v}">${escapeHtml(c.option(v))}</button>`);
    return `<div class="gen-mode-toggle" role="group" aria-label="${text}">
        ${buttons.join('')}
      </div>`;
  }
  const options = (ids: readonly string[]) => ids.map(v => `<option value="${v}">${escapeHtml(c.option(v))}</option>`).join('');
  const { group } = c;
  const body = group
    ? [...new Set(values.map(group))].map(g => `<optgroup label="${escapeHtml(t(g))}">${options(values.filter(v => group(v) === g))}</optgroup>`).join('')
    : options(values);
  return `<select class="weather-var-select" ${c.attr} aria-label="${text}">${body}</select>`;
}

export function syncLayerControls(entry: LayerDef) {
  for (const c of CONTROLS) if (entry[c.flag]) paint(c);
}

function paint(c: Control) {
  document.querySelectorAll<HTMLElement>(`[${c.attr}]`).forEach(el => {
    if (c.kind === 'checkbox') (el as HTMLInputElement).checked = c.shown();
    else if (c.kind === 'buttons') el.classList.toggle('gen-mode-btn--active', el.getAttribute(c.attr) === state[c.key]);
    else (el as HTMLSelectElement).value = state[c.key];
  });
}

export function wireLayerControls() {
  for (const c of CONTROLS) {
    document.addEventListener(c.kind === 'buttons' ? 'click' : 'change', e => {
      const el = (e.target as Element)?.closest<HTMLElement>(`[${c.attr}]`);
      if (el) pick(c, el);
    });
  }
}

function pick(c: Control, el: HTMLElement) {
  const was = state[c.key];
  if (c.kind === 'checkbox') c.set((el as HTMLInputElement).checked);
  else {
    const value = c.kind === 'buttons' ? el.getAttribute(c.attr)! : (el as HTMLSelectElement).value;
    if (value === was) return;
    c.set(value);
  }
  if (state[c.key] === was) return;   // refused
  CONTROLS.filter(x => x.flag === c.flag).forEach(paint);
  if (!c.emits) emit('url:write');
}
