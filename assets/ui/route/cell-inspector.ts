// ─── The cell inspector ──────────────────────────────────────────────────────
// Role: what the Route pane says about one 250 m cell of the map. Inspect on or off
//       (state.routeInspect changes in the same tick; while on, a map tap opens no
//       feature popup), a one-line hover preview (`.rp-itip`, debounced; none on a
//       `hover: none` device), a card pinned by a click or tap (`.rp-icard`, docked above
//       the drawer on a phone, following its height), the last reply's cell as a cache,
//       late replies dropped by two counters, and Esc (closes the card first, then turns
//       Inspect off). A "hole" point (outside the similar-cost areas) is read even with
//       Inspect off, prefixed with the threshold. It builds both elements in the map
//       container. The pane says which points are holes, builds the request and passes
//       in the worker call.
// Deps: drawer.ts (drawerPadding), state.ts (map, routePick, routeInspect), route/grid.ts
//       (albersForward), route/inspect.ts (textOf, fmtX, presentFacts), colors/route-constraints.ts
//       (palettes), utils/utils-dom.ts (h), i18n (t), route/route.ts and src/outcome.ts (types only).
// Consumers: ui-route.ts.

import { drawerPadding } from '../drawer.js';
import { state } from '../../state.js';
import { t } from '../../../src/i18n/index.js';
import { h } from '../../utils/utils-dom.js';
import { albersForward } from '../../route/grid.js';
import { fmtX, presentFacts, textOf, type Fact } from '../../route/inspect.js';
import { CONCERNS, CONSTRAINT_PALETTE, LAND_MANAGER_PALETTE } from '../../../src/colors/route-constraints.js';
import type { InspectRequest, InspectResult } from '../../route/route.js';
import type { Outcome } from '../../../src/outcome.js';

const INSPECT_DEBOUNCE_MS = 120;
const INSPECT_DOCK = '(max-width: 640px), (hover: none)';

/** A spot on the map: the part of a MapPointerEvent the inspector reads. */
interface Spot { lngLat: { lng: number; lat: number }; point: { x: number; y: number } }
type At = { x: number; y: number };

export interface CellInspectorDeps {
  panel: Element;                                                    // the drawer panel whose height a docked card follows
  request(lngLat: [number, number]): InspectRequest | null;          // null: nothing to ask here
  inspectCell(req: InspectRequest): Promise<Outcome<InspectResult>>;
  busy(): boolean;                                                   // a solve of ours runs: nothing is asked
  threshold(): number;                                               // read at each render, a fraction (0.10)
  changed(): void;                                                   // Inspect went on or off: repaint the menu item
}

export interface CellInspector {
  readonly on: boolean;
  set(on: boolean): void;
  toggle(): void;
  /** The pointer is over `at`; call only while on, or over a hole. */
  hover(at: Spot, hole: boolean): void;
  /** A click or tap: pins the cell's card. */
  tap(at: Spot, hole: boolean): void;
  /** Drops the queued preview and hides the shown one. */
  hide(): void;
  /** Hides the preview, closes the card and forgets the cached cell; Inspect stays as it is. */
  reset(): void;
  /** Draws the pinned card again in the current language and threshold. */
  relabel(): void;
  dispose(): void;
}

const noHover = () => typeof matchMedia === 'function' && matchMedia('(hover: none)').matches;

const cellKeyOf = (req: InspectRequest, cell: readonly number[]) =>
  JSON.stringify([req.preset, req.lineType, req.presetPatch ?? null, req.bufferM ?? null, cell]);

/** `el` near `at`, kept in the map's visible part: left of the layer panel, above the drawer. */
function placeNear(el: HTMLElement, at: At): void {
  const box = state.map?.getContainer(), pad = drawerPadding();
  const maxX = (box?.clientWidth ?? 0) - pad.right + 28, maxY = (box?.clientHeight ?? 0) - pad.bottom + 32;
  el.style.left = '0px';            // measured unwrapped by the previous position
  el.style.top = '0px';
  const tw = el.offsetWidth, th = el.offsetHeight;
  let left = at.x + 16, top = at.y + 16;
  if (maxX > 0 && left + tw > maxX) left = Math.max(4, at.x - 16 - tw);
  if (maxY > 0 && top + th > maxY) top = at.y - 16 - th >= 4 ? at.y - 16 - th : Math.max(4, maxY - th);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
}

/** The class colour a fact maps to, from the Routing constraints palettes; undefined where it has none. */
function swatchFor(f: Fact): string | undefined {
  const hit = (r: { band: string; bit?: number; values?: number[]; mask?: number }) =>
    r.band === f.band && (r.bit !== undefined ? r.bit === f.bit : f.value !== undefined && !!r.values?.includes(f.value & (r.mask ?? 0xff)));
  for (const c of CONCERNS) {
    const k = c.classes?.find((x) => x.rules.some(hit));
    if (k) return k.colour;
  }
  for (const c of CONCERNS) if (c.rule && hit(c.rule)) return c.colour;
  if (f.band === 'agency') return LAND_MANAGER_PALETTE.find((c) => c.rules.some(hit))?.colour;
  for (const c of CONSTRAINT_PALETTE) if (c.rules.some(hit)) return c.colour;
  return undefined;
}

export function createCellInspector(deps: CellInspectorDeps): CellInspector {
  const itip = h('div', 'rp-tip rp-itip');     // the hover preview (one line)
  itip.hidden = true;
  itip.setAttribute('aria-hidden', 'true');
  const icard = h('div', 'rp-icard');          // the pinned card
  icard.hidden = true;
  icard.id = 'rp-icard';
  icard.setAttribute('role', 'dialog');
  icard.setAttribute('aria-labelledby', 'rp-ic-head');
  icard.tabIndex = -1;
  state.map?.getContainer().append(itip, icard);

  let inspectOn = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0, pinSeq = 0;
  let last: { key: string; out: Outcome<InspectResult> } | null = null;
  let grid: InspectResult['grid'] | null = null;
  let pin: { out: Outcome<InspectResult>; at: At; hole: boolean } | null = null;
  let dockRo: ResizeObserver | undefined;      // keeps the docked card above a resized drawer
  let escOff: (() => void) | undefined;        // removes the Esc listener

  function set(on: boolean): void {
    if (inspectOn === on) return;
    inspectOn = on;
    state.routeInspect = on;
    if (!on) { hide(); closeCard(); }
    syncEsc();
    deps.changed();
  }

  /** Esc: closes the pinned card first; with none open it turns Inspect off. Listening only while either is up. */
  function syncEsc(): void {
    escOff?.();
    escOff = undefined;
    if (!inspectOn && icard.hidden) return;
    const esc = (e: KeyboardEvent) => {
      // Pick mode, a dialog or an open menu / list box handles its own Esc first.
      if (e.key !== 'Escape' || state.routePick) return;
      if (document.querySelector('.rp-mapmenu:not([hidden])') || (e.target instanceof Element && e.target.closest('dialog, [role="menu"], [role="listbox"]'))) return;
      e.preventDefault();
      e.stopPropagation();
      if (!icard.hidden) closeCard(); else set(false);
    };
    window.addEventListener('keydown', esc, true);
    escOff = () => window.removeEventListener('keydown', esc, true);
  }

  /** Closes the pinned card; Inspect stays as it is. */
  function closeCard(): void {
    pinSeq++;
    pin = null;
    dockRo?.disconnect();
    if (icard.hidden) return;
    icard.hidden = true;
    icard.replaceChildren();
    syncEsc();
  }

  /** Drops a queued request (a newer hover replaces it) without hiding the shown preview. */
  function dropQueued(): void {
    clearTimeout(timer);
    seq++;
  }

  function hide(): void {
    dropQueued();
    itip.hidden = true;
  }

  /** The cell the last reply covers, when `req` falls in it. */
  function cachedFor(req: InspectRequest): Outcome<InspectResult> | null {
    if (!grid || !last) return null;
    const [x, y] = albersForward(req.lngLat[0], req.lngLat[1]);
    return last.key === cellKeyOf(req, [Math.floor((x - grid.x0) / grid.cell), Math.floor((grid.y0 - y) / grid.cell)]) ? last.out : null;
  }

  function keepReply(req: InspectRequest, out: Outcome<InspectResult>): void {
    if (!out.ok) return;
    grid = out.result.grid;
    last = { key: cellKeyOf(req, out.result.cell), out };
  }

  function hover(e: Spot, hole: boolean): void {
    if (noHover()) { itip.hidden = true; return; }
    dropQueued();
    if (deps.busy()) { itip.hidden = true; return; }
    const req = deps.request([e.lngLat.lng, e.lngLat.lat]);
    if (!req) return;
    const at = { x: e.point.x, y: e.point.y };
    const hit = cachedFor(req);
    if (hit) { renderInspect(hit, at, hole); return; }
    const my = seq;
    timer = setTimeout(() => {
      void deps.inspectCell(req).then((out) => {
        keepReply(req, out);
        if (my === seq && (inspectOn || hole)) renderInspect(out, at, hole);
      });
    }, INSPECT_DEBOUNCE_MS);
  }

  function tap(e: Spot, hole: boolean): void {
    if (!inspectOn && !hole) return;
    if (deps.busy()) return;
    const req = deps.request([e.lngLat.lng, e.lngLat.lat]);
    if (!req) return;
    const at = { x: e.point.x, y: e.point.y };
    const my = ++pinSeq;
    const hit = cachedFor(req);
    if (hit) { renderCard(hit, at, hole); return; }
    void deps.inspectCell(req).then((out) => {
      keepReply(req, out);
      if (my === pinSeq) renderCard(out, at, hole);
    });
  }

  /** The cell's cause line, with the threshold in front on the similar-cost "hole" path. */
  function headlineOf(r: InspectResult, hole: boolean): string {
    const head = textOf(r.explain.head ?? r.explain.cause, t);
    return hole ? t('route.insp.hole', { pct: Math.round(deps.threshold() * 100), cause: head }) : head;
  }

  /** Hover preview: one line, the cause and its routing factor. */
  function renderInspect(out: Outcome<InspectResult>, at: At, hole: boolean): void {
    if (noHover()) { itip.hidden = true; return; }
    itip.replaceChildren(h('b', 'rp-it-cause', out.ok ? headlineOf(out.result, hole) : t('route.insp.err', { reason: out.reason })));
    itip.hidden = false;
    placeNear(itip, at);
  }

  /** Pinned card: what is here, the rules applied, the raw values folded. Text only. */
  function renderCard(out: Outcome<InspectResult>, at: At, hole: boolean): void {
    pin = { out, at, hole };
    itip.hidden = true;
    icard.replaceChildren();
    const close = h('button', 'rp-ic-x', '×');
    close.type = 'button';
    close.setAttribute('aria-label', t('route.insp.close'));
    close.addEventListener('click', () => closeCard());
    const head = h('b', 'rp-ic-head', out.ok ? headlineOf(out.result, hole) : t('route.insp.err', { reason: out.reason }));
    head.id = 'rp-ic-head';
    icard.append(close, head);
    if (out.ok) {
      const { explain: e, decoded, inMask } = out.result;
      if (inMask === false) icard.append(h('div', 'rp-it-note', t('route.insp.outside')));
      const chips = h('div', 'rp-ic-chips');
      chips.append(e.barrier ? h('span', 'rp-ic-chip rp-ic-chip--block', t('route.insp.chipBlocked')) : h('span', 'rp-ic-chip', t('route.insp.chipRoute', { x: fmtX(e.routeW) })));
      chips.append(h('span', 'rp-ic-chip rp-ic-chip--cost', t('route.insp.chipCost', { x: fmtX(e.costX) })));
      icard.append(chips);

      icard.append(h('div', 'rp-it-h', t('route.insp.here')));
      const facts = presentFacts(decoded);
      if (!facts.length) icard.append(h('div', 'rp-ic-none', t('route.insp.hereNone')));
      else {
        const ul = h('ul', 'rp-ic-facts');
        for (const f of facts) {
          const li = h('li');
          const sw = h('span', 'rp-ic-sw');
          const col = swatchFor(f);
          if (col) sw.style.background = col; else sw.classList.add('rp-ic-sw--none');
          li.append(sw, h('span', '', textOf(f.label, t)));
          ul.append(li);
        }
        icard.append(ul);
      }

      if (e.rows.length || e.exempted.length) {
        icard.append(h('div', 'rp-it-h', t('route.insp.rulesTitle')));
        const ul = h('ul', 'rp-ic-rules');
        const named = (label: string, note?: string) => (note && note.toLowerCase() !== label.toLowerCase() ? `${label} — ${note}` : label);
        const rows = [...e.rows].sort((a, b) => Number(b.winsRoute) - Number(a.winsRoute));
        for (const r of rows) {
          const li = h('li', r.winsRoute ? 'rp-it-win' : 'rp-it-lose');
          li.append(h('span', '', named(textOf(r.label, t), r.note)), h('span', 'rp-ic-x2', `×${fmtX(r.r)}${r.c !== 1 ? ` · ${t('route.insp.costX', { x: fmtX(r.c) })}` : ''}`));
          ul.append(li);
        }
        for (const x of e.exempted) {
          const li = h('li', 'rp-it-exempt');
          const name = h('span');
          name.append(h('s', '', named(textOf(x.label, t), x.note)), h('span', '', ` (${x.exceptLabel})`));
          li.append(name);
          ul.append(li);
        }
        icard.append(ul);
      }

      const raw = h('details', 'rp-ic-raw');
      raw.append(h('summary', '', t('route.insp.raw')));
      const dl = h('dl', 'rp-it-bands');
      for (const d of decoded) dl.append(h('dt', '', textOf(d.label, t)), h('dd', '', d.text.map((x) => textOf(x, t)).join(', ')));
      raw.append(dl);
      icard.append(raw);
    }
    const dock = typeof matchMedia === 'function' && matchMedia(INSPECT_DOCK).matches;
    icard.classList.toggle('rp-icard--dock', dock);
    dockRo?.disconnect();
    dockRo = undefined;
    const wasHidden = icard.hidden;
    icard.hidden = false;
    if (dock) {
      icard.style.left = ''; icard.style.top = ''; icard.style.bottom = `${drawerPadding().bottom}px`;
      // The docked card rides above the drawer: follow its height as it is dragged.
      if (typeof ResizeObserver === 'function') {
        dockRo = new ResizeObserver(() => { icard.style.bottom = `${drawerPadding().bottom}px`; });
        dockRo.observe(deps.panel);
      }
    }
    else { icard.style.bottom = ''; placeNear(icard, at); }
    syncEsc();
    if (wasHidden) icard.focus({ preventScroll: true });
  }

  function reset(): void {
    hide();
    closeCard();
    last = null;
  }

  return {
    get on() { return inspectOn; },
    set,
    toggle: () => set(!inspectOn),
    hover,
    tap,
    hide,
    reset,
    relabel: () => { if (pin) renderCard(pin.out, pin.at, pin.hole); },
    dispose: () => {
      set(false);
      reset();
      dockRo?.disconnect();
      itip.remove();
      icard.remove();
    },
  };
}
