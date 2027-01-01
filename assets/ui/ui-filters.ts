// ─── Layer + legend filter wiring, MW/year/smoke controls ──────────────────────
// Each handler writes state, applies it and commits with 'url:write'. A range
// slider paints live on 'input' and commits once on 'change' (drag end, or one
// keyboard step), so one drag is one undo step however slow it is; a year
// drag that switched the filter on or stopped playback also commits on
// pointer release, since one released at its start value fires no 'change'. Smoke
// paint comes from map-layers-conditions.js. The controls' values (active
// buttons, the year, MW and smoke sliders, the play button) are painted from
// state by panel-mirror.js — syncPanel and its one-control helpers — which
// also sets them all at init, before this wiring runs. The layer and year
// sub-panels open from items in a row's ⋯ menu (layer-menu.ts), which show
// whether their panel is open as aria-checked. A row's `where` chip × clears
// the layer's conditions through panel-mirror.js commitWhere (one url:write).
// A row's view-setting inputs (colour-by, weather variable, hazard, Grid
// Operations, routing concern) are wired by layer-controls.ts.
// Year playback stops when its layer goes off ('layer:visibility').
import { state } from '../state.js';
import { LEGEND_FILTERS_BY_KEY, syncLegendMaster, updateLegends } from './ui-legends.js';
import { emit, on } from '../state-bus.js';
import { mwPosToMw, mwToPos, applyGeneratorFilters } from '../filters.js';
import { MW_SLIDER_MAX } from '../../src/colors/ramps.js';
import { facetAllIds } from '../../src/colors/facets.js';
import { layerById } from '../../src/registry/index.js';
import { applySmokeOpacity } from '../layers/map-layers-conditions.js';
import { applyGenMode } from '../visibility.js';
import {
  syncPanel, updateYearSliderUI, updateYearPlayBtn, updateMwSliderUI, updateSmokeOpacityUI, MW_POS_GAP, commitWhere,
} from './panel-mirror.js';

export function wireLayerFilterPanels() {
  document.addEventListener("click", (e) => {
    const x = (e.target as Element)?.closest<HTMLElement>("[data-where-clear]");
    if (x) commitWhere(x.dataset.whereClear!, []);
  });

  document.addEventListener("change", (e) => {
    const cb = (e.target as Element)?.closest<HTMLInputElement>("input[type=checkbox][data-filter-layer]");
    if (!cb) return;
    const active = state.layerFilters[cb.dataset.filterLayer!];
    if (!active) return;
    cb.checked ? active.add(cb.dataset.bucketId!) : active.delete(cb.dataset.bucketId!);
    applyGeneratorFilters();  // only generator layers have status chips
    emit('url:write');
  });

  document.addEventListener("click", (e) => {
    const btn = (e.target as Element)?.closest<HTMLElement>("[data-filter-toggle]");
    if (!btn) return;
    const panel = document.getElementById(`filter-panel-${btn.dataset.filterToggle}`);
    if (!panel) return;
    panel.hidden = !panel.hidden;
    btn.setAttribute("aria-checked", String(!panel.hidden));
  });
}

export function wireLegendFilters() {
  document.addEventListener("change", (e) => {
    const cb = (e.target as Element)?.closest<HTMLInputElement>("input.legend-filter-cb[data-legend-key]");
    if (!cb) return;
    const cfg = LEGEND_FILTERS_BY_KEY[cb.dataset.legendKey!];
    if (!cfg) return;
    const set = state.legendFilters[cfg.key];
    cb.checked ? set.add(cb.dataset.bucketId!) : set.delete(cb.dataset.bucketId!);
    syncLegendMaster(cfg);
    cfg.apply();
    emit('url:write');
  });

  document.addEventListener("change", (e) => {
    const cb = (e.target as Element)?.closest<HTMLInputElement>("input.legend-master-cb[data-legend-key]");
    if (!cb) return;
    const cfg = LEGEND_FILTERS_BY_KEY[cb.dataset.legendKey!];
    if (!cfg) return;
    state.legendFilters[cfg.key] = cb.checked ? new Set(facetAllIds(cfg)) : new Set();
    document.querySelectorAll<HTMLInputElement>(`input.legend-filter-cb[data-legend-key="${cfg.key}"]`)
      .forEach(c => { c.checked = cb.checked; });
    cfg.apply();
    emit('url:write');
  });
}

export function wireMwFilter() {
  const genMwBtn   = document.getElementById("genMwFilterBtn");
  const genMwPanel = document.getElementById("genMwFilterPanel");
  if (genMwBtn && genMwPanel) {
    genMwBtn.addEventListener("click", () => {
      genMwPanel.hidden = !genMwPanel.hidden;
      genMwBtn.classList.toggle("section-filter-btn--open", !genMwPanel.hidden);
    });
  }

  const mwSliderMin = document.getElementById("mwSliderMin") as HTMLInputElement | null;
  const mwSliderMax = document.getElementById("mwSliderMax") as HTMLInputElement | null;
  if (mwSliderMin && mwSliderMax) {
    for (const el of [mwSliderMin, mwSliderMax]) {
      el.addEventListener("input", onMwSliderInput);
      el.addEventListener("change", () => emit('url:write'));
    }
  }

  const mwMinInput = document.getElementById("mwMinInput");
  const mwMaxInput = document.getElementById("mwMaxInput");
  if (mwMinInput && mwMaxInput) {
    mwMinInput.addEventListener("change", onMwTextChange);
    mwMaxInput.addEventListener("change", onMwTextChange);
  }
}

export function wireSmokeOpacity() {
  const slider = document.getElementById("smokeOpacitySlider") as HTMLInputElement | null;
  if (!slider) return;
  slider.addEventListener("input", () => {
    state.smokeOpacity = parseInt(slider.value, 10) / 100;
    updateSmokeOpacityUI();
    applySmokeOpacity();
  });
  slider.addEventListener("change", () => emit('url:write'));
}

function onMwSliderInput(e: Event) {
  const minEl = document.getElementById("mwSliderMin") as HTMLInputElement;
  const maxEl = document.getElementById("mwSliderMax") as HTMLInputElement;
  let minPos  = parseInt(minEl.value, 10);
  let maxPos  = parseInt(maxEl.value, 10);

  // Only the moved end is written, and never past the other, which may lie
  // between two slider positions.
  const range = state.mwFilter;
  if (e.target === minEl) {
    minPos = Math.min(minPos, maxPos - MW_POS_GAP);
    minEl.value = String(minPos);
    range.min = Math.min(mwPosToMw(minPos), range.max);
  } else {
    maxPos = Math.max(maxPos, minPos + MW_POS_GAP);
    maxEl.value = String(maxPos);
    range.max = Math.max(mwPosToMw(maxPos), range.min);
  }

  updateMwSliderUI();
  applyGeneratorFilters();
}

function onMwTextChange(e: Event) {
  const input     = e.target as HTMLInputElement;
  const minSlider = document.getElementById("mwSliderMin") as HTMLInputElement;
  const maxSlider = document.getElementById("mwSliderMax") as HTMLInputElement;
  const POS_MAX   = parseInt(minSlider.max, 10); // 4000
  const range     = state.mwFilter;
  const isMin     = input.id === "mwMinInput";

  const typed = parseInt(input.value, 10);
  const mw = isNaN(typed) ? (isMin ? 0 : MW_SLIDER_MAX) : Math.max(0, Math.min(typed, MW_SLIDER_MAX));
  if (isMin) range.min = mw; else range.max = mw;

  // The handles stay apart in position (log) space: when they meet, the other
  // handle is pushed along. Its end changes value only when the typed one passed it.
  let minPos = mwToPos(range.min);
  let maxPos = mwToPos(range.max);
  if (minPos >= maxPos) {
    const passed = range.min > range.max;
    if (isMin) {
      maxPos = Math.min(minPos + MW_POS_GAP, POS_MAX);
      if (passed) range.max = mwPosToMw(maxPos);
    } else {
      minPos = Math.max(maxPos - MW_POS_GAP, 0);
      if (passed) range.min = mwPosToMw(minPos);
    }
  }
  minSlider.value = String(minPos);
  maxSlider.value = String(maxPos);

  updateMwSliderUI();
  applyGeneratorFilters();
  emit('url:write');
}

export function wireGenModeToggle() {
  document.addEventListener("click", (e) => {
    const btn = (e.target as Element)?.closest<HTMLElement>(".gen-mode-btn[data-gen-mode-layer]");
    if (!btn) return;
    const id   = btn.dataset.genModeLayer!;
    const mode = btn.dataset.genMode!;
    if (state.genMode[id] === mode) return;
    state.genMode[id] = mode;
    applyGenMode(id);
    syncPanel(id);
    updateLegends();
    emit('url:write');
  });
}

export function wireYearFilter() {
  // Delegated on document: panel-mirror.ts's renderPanel() re-renders the rows
  // (a language or region change), which would orphan any listener bound
  // directly to the button/slider elements.
  document.addEventListener("click", (e) => {
    const t = e.target as Element | null;
    if (t?.closest("#genYearFilterBtn")) {
      const panel = document.getElementById("genYearFilterPanel");
      if (!panel) return;
      panel.hidden = !panel.hidden;
      document.getElementById("genYearFilterBtn")?.setAttribute("aria-checked", String(!panel.hidden));
    } else if (t?.closest("#yearPlayBtn")) {
      toggleYearPlayback();
    } else if (t?.closest("#yearAllBtn")) {
      clearYearFilter();
    }
  });
  document.addEventListener("input", (e) => {
    if ((e.target as Element | null)?.id === "yearSlider") onYearSliderInput(e);
  });
  document.addEventListener("change", (e) => {
    if ((e.target as Element | null)?.id === "yearSlider") commitYearDrag();
  });
  // A drag released at its start value fires no `change`, but one that switched
  // the filter on or stopped playback still changed the view: the release
  // commits it. When `change` does fire too, undo folds the two into one step.
  for (const type of ["pointerup", "pointercancel"]) {
    document.addEventListener(type, () => { if (yearDragPending) commitYearDrag(); });
  }
  on('layer:visibility', ({ id, visible }) => {
    if (!visible && layerById(id)?.yearFilterLayer) stopYearPlayback();
  });
}

let yearDragPending = false;

function commitYearDrag() {
  yearDragPending = false;
  emit('url:write');
}

function onYearSliderInput(e: Event) {
  if (!state.yearFilter.enabled || state.yearPlayback.active) yearDragPending = true;
  state.yearFilter.year    = parseInt((e.target as HTMLInputElement).value, 10);
  state.yearFilter.enabled = true;
  stopYearPlayback();
  updateYearSliderUI();
  applyGeneratorFilters();
}

function clearYearFilter() {
  stopYearPlayback();
  state.yearFilter.enabled = false;
  updateYearSliderUI();
  applyGeneratorFilters();
  emit('url:write');
}

export function stopYearPlayback() {
  const pb = state.yearPlayback;
  if (!pb.active) return;
  clearInterval(pb.interval ?? undefined);
  pb.interval = null;
  pb.active   = false;
  updateYearPlayBtn();
}

function toggleYearPlayback() {
  const pb = state.yearPlayback;
  if (pb.active) { stopYearPlayback(); emit('url:write'); return; }
  state.yearFilter.enabled = true;
  if (state.yearFilter.year >= state.yearFilter.max) state.yearFilter.year = state.yearFilter.min;
  pb.active = true;
  updateYearPlayBtn();
  updateYearSliderUI();
  applyGeneratorFilters();
  emit('url:write');
  pb.interval = setInterval(() => {
    let y = state.yearFilter.year + 1;
    if (y > state.yearFilter.max) y = state.yearFilter.min;
    state.yearFilter.year = y;
    updateYearSliderUI();
    applyGeneratorFilters();
  }, pb.speedMs);
}
