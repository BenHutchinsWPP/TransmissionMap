// ─── ODIN live county-outage feature-state join + refresh ─────────────────────
// Role: fetch the geometry-less ODIN snapshot (FIPS → [customers_out,
//       incident_count, utilities?]) and join it onto the SHARED
//       `county_boundaries` vector source (owned by layers/layer-init.ts,
//       promoteId=GEOID) via MapLibre feature-state, under the namespaced keys
//       `odin_out`/`odin_n`/`odin_utils` so other county-keyed layers can share
//       the same per-feature state bag. MapLibre paints county tiles that load later with
//       the state it holds (measured 2026-12-24, maplibre-gl 6.14.0), so a
//       snapshot is not written again as tiles load, only on the first `idle`
//       after a WebGL context restore, which rebuilds the style without its
//       feature-state.
//       Refreshes every 15 min while the layer is visible, and on return-to-page
//       (live-poll.ts); a request without an answer is aborted after 2 min.
//       When the page wakes, the held snapshot's age is judged right after that
//       request goes out.
//       The feed has a freshness gate (freshness-gate.ts), which decides every
//       paint: a snapshot older than 6 h, or without a readable time, is held but
//       not painted until the reader accepts it in #odinStaleDialog (built by
//       stale-dialog.ts in initOdinOutages). When a snapshot passes 6 h, or the
//       layer is switched on over one that has, it is unpainted, the feed is
//       asked, and without a fresh answer within 10 s the layer is switched off
//       and the dialog says why. A layer the gate switched off stays polled and
//       returns with a fresh snapshot (freshness-gate.ts).
// Source of truth for age = the snapshot's `generated_utc` (the legend chip too).
// Deps: state (map, layerVisibility), constants (DATA, COUNTY_SRC*), diag-log.ts (recordDiagEvent —
//       records refetch failures for the diagnostics panel), freshness-gate.ts
//       (the safety rule), live-poll.ts (pollWhileVisible — the refresh loop),
//       feed-age.ts (pullAgeMs, chipLevel), state-bus.ts (on 'layer:visibility' — asks the
//       feed as the layer switches on), stale-dialog.ts (the modal's DOM), i18n (t,
//       for the legend age chip = #odinAge in index.html).
//       The map source/layers are built by layers/map-layers-conditions.ts
//       (planOdinOutages); the click popup reads numbers from the feature-state set here, and
//       click-resolve.ts hit-tests with outageFeatureLit().
//       Also owns the popup's incident-report ‹ › pager: the per-outage records
//       ride in the SAME snapshot (`records` map, keyed by FIPS), derived
//       server-side from the same fetch as the county aggregates, so the cards
//       and the header/utility totals always reconcile. Rendered as standard
//       cards into the .odin-raw shell that popup-format.ts emits — no live call
//       to ODIN from the browser.
// Wired from ui/ui.ts init() via initOdinOutages().

import { state } from '../state.js';
import { DATA, COUNTY_SRC as SRC, COUNTY_SRC_LAYER as SRC_LAYER } from '../constants.js';
import { escapeHtml } from '../utils/utils.js';
import { recordDiagEvent } from '../diag-log.js';
import { on } from '../state-bus.js';
import { chipLevel, pullAgeMs } from './feed-age.js';
import { freshnessGate, type FreshnessGate } from './freshness-gate.js';
import { pollWhileVisible } from './live-poll.js';
import { staleDialog } from './stale-dialog.js';
import { t } from '../../src/i18n/index.js';

const REGISTRY_ID = "odin-outages";

// The stale modal's DOM ids; initOdinOutages() builds the dialog before it looks them up.
export const ODIN_STALE = {
  feed: "odin" as const,
  dialogId: "odinStaleDialog",
  ageElId: "odinStaleAge",
  reenableId: "odinStaleReenable",
  dismissId: "odinStaleDismiss",
};

// 15-minute poll — the CI feed refreshes on a similar cadence; picks up a new
// snapshot within a quarter-hour.
const REFRESH_MS = 15 * 60_000;
// Above this pull age the snapshot is treated as unsafe and NOT painted.
const MAX_AGE_MS = 6 * 60 * 60_000;   // 6 hours
// A request without an answer is aborted after this, so the next poll can run.
const ABORT_MS = 2 * 60_000;

// A single utility's rollup within a county:
// [displayName, customers_out, incident_count, earliest_start_iso?].
// The 4th slot is null/absent when no incident in the group reported a start time.
type OdinUtil = [string, number, number, (string | null)?];

// The held snapshot: the gate decides when it is painted.
// Third tuple slot (per-utility breakdown) is absent in older snapshots.
let snapshot: Record<string, [number, number, OdinUtil[]?]> = {};
// Per-county incident records for the popup pager, shipped in the SAME snapshot
// so the cards and the choropleth/utility totals come from one instant and can
// never disagree (they're derived from the same upstream fetch, server-side).
// Keyed by FIPS, in metersaffected-desc order. Absent in older snapshots.
let records: Record<string, Record<string, unknown>[]> = {};
// FIPS we currently have feature-state on, so a refresh can clear counties that
// dropped out of the new snapshot (else restored counties stay lit forever).
let appliedFips = new Set<string>();
let generatedUtc: string | undefined;
let held = false;              // a snapshot has landed, dated or not
let inflight = false;
let gate: FreshnessGate;       // made by initOdinOutages()

// Age of the held snapshot and the cutoff it is judged against, for the
// diagnostics panel (diagnostics.ts). held: a snapshot has landed. ageMs is null
// before the first successful pull and for a time that cannot be read (pullAgeMs).
export function odinFreshness(): { held: boolean; ageMs: number | null; maxAgeMs: number } {
  return { held, ageMs: pullAgeMs(generatedUtc), maxAgeMs: MAX_AGE_MS };
}

// Apply the whole in-memory snapshot as feature-state, if the gate allows it.
// Idempotent.
function applyJoin() {
  if (!gate.mayDraw() || !state.map?.getSource(SRC)) return;
  for (const fips of appliedFips) {
    if (!(fips in snapshot)) clearFips(fips);   // dropped out of the new snapshot
  }
  for (const fips in snapshot) {
    const v = snapshot[fips];
    state.map.setFeatureState(
      { source: SRC, sourceLayer: SRC_LAYER, id: fips },
      { odin_out: v[0], odin_n: v[1], odin_utils: v[2] ?? null },
    );
  }
  appliedFips = new Set(Object.keys(snapshot));
}

// A county is painted only once applyJoin() has written `odin_out` for it; the
// fill (layers/map-layers-conditions.ts planOdinOutages) leaves a null
// `odin_out` transparent. click-resolve.ts uses this to drop hit-test matches
// on transparent counties.
export function outageFeatureLit(featureState: Record<string, unknown> | undefined): boolean {
  return featureState?.odin_out != null;
}

// Drop only OUR keys — the county's feature-state bag is shared with any other
// county-keyed layer, so a bare removeFeatureState(target) would wipe theirs too.
function clearFips(fips: string) {
  if (!state.map) return;
  const target = { source: SRC, sourceLayer: SRC_LAYER, id: fips };
  state.map.removeFeatureState(target, "odin_out");
  state.map.removeFeatureState(target, "odin_n");
  state.map.removeFeatureState(target, "odin_utils");
}

// Unpaint everything we've painted. The snapshot stays held, so accepting it can
// paint it again.
function clearJoin() {
  for (const fips of appliedFips) clearFips(fips);
  appliedFips = new Set();
}

async function refetch(): Promise<void> {
  if (!state.map || !state.map.getSource(SRC) || inflight) return;
  inflight = true;
  const abort = new AbortController();
  const abortTimer = setTimeout(() => abort.abort(), ABORT_MS);
  try {
    const resp = await fetch(DATA.odin_outages, { cache: "no-cache", signal: abort.signal });
    if (!resp.ok) throw new Error(`${resp.status} ${resp.statusText}`);
    const data = await resp.json();
    const gen = data.generated_utc as string | undefined;
    // A snapshot without a readable time never replaces one that has it.
    if (pullAgeMs(gen) === null && pullAgeMs(generatedUtc) !== null) {
      throw new Error("no readable generated_utc");
    }
    snapshot = (data.counties || {}) as typeof snapshot;
    records = (data.records || {}) as typeof records;
    generatedUtc = gen;
    held = true;
  } catch (err) {
    console.warn("[TransmissionMap] ODIN refresh failed", err);
    recordDiagEvent('live', `odin-outages: ${err}`);
  } finally {
    clearTimeout(abortTimer);
    inflight = false;
  }
  gate.settled();
  applyJoin();
  renderOdinAge();
}

// ── Legend age chip ("updated 12 min ago") ────────────────────────────────────
function renderOdinAge() {
  const el = document.getElementById("odinAge");
  if (!el) return;
  const { ageMs, maxAgeMs } = odinFreshness();
  if (ageMs === null) { el.textContent = ""; return; }
  const min = Math.max(0, Math.round(ageMs / 60_000));
  el.textContent = min < 1 ? t("age.updatedNow") : t("age.updated", {
    age: min < 60 ? `${min} min` : min < 1440 ? `${Math.round(min / 60)}h` : `${Math.round(min / 1440)}d`,
  });
  el.className = `legend-age legend-age--${chipLevel(ageMs, 60 * 60_000, maxAgeMs)}`;
}

// ── Per-outage incident reports (popup ‹ › pager) ─────────────────────────────
// The per-outage records (cause, metersaffected, ERT…) ride along in the SAME
// snapshot as the county rollups (see `records`), fetched once server-side by
// scripts/fetch_odin_outages.py. So expanding "View incident reports" in a
// county popup reads already-loaded, same-instant data — no per-browser call to
// ODIN, and the card totals always reconcile with the header/utility totals
// (both derived from these records). The pager shell (.odin-raw / .odin-raw-btn
// / .odin-raw-body) is emitted by popup-format.ts; clicks land here via
// document-level delegation.
//
// The shipped fields (from CARD_FIELDS in the fetch script): name, cause,
// causekind, metersaffected, reportedstarttime,
// estimatedrestorationtime, statuskind.

// "cause" is free text from each utility's outage system; these placeholder
// values carry no information and are hidden (the row is omitted instead).
const JUNK_CAUSE = /^(null|not available)$/i;

// "Jul 10, 2:51 PM (4h ago)" — compact local time + relative age for card
// rows. Future times (ERTs) read "(in 7h)"; a blown ERT just reads "(2h ago)".
function fmtCardTime(iso: unknown): string | null {
  if (typeof iso !== "string") return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const abs = d.toLocaleString(undefined,
    { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const min = Math.round((Date.now() - d.getTime()) / 60_000);
  const n = Math.abs(min);
  const span = n < 60 ? `${n}m` : n < 1440 ? `${Math.round(n / 60)}h` : `${Math.round(n / 1440)}d`;
  return `${abs} (${min < 0 ? `in ${span}` : `${span} ago`})`;
}

// estimatedrestorationtime is always the embedded-JSON string {"ert": "<ISO>"}.
function parseErt(v: unknown): string | null {
  if (typeof v !== "string") return null;
  try { return fmtCardTime(JSON.parse(v).ert); } catch { return null; }
}

function renderRaw(wrap: HTMLElement) {
  const body = wrap.querySelector<HTMLElement>(".odin-raw-body");
  const recs = records[wrap.dataset.fips || ""] || [];
  if (!body) return;
  if (!recs.length) {
    body.innerHTML = `<div class="popup-row">No incident records returned.</div>`;
    return;
  }
  const i = Math.min(Number(wrap.dataset.idx) || 0, recs.length - 1);
  const rec = recs[i];

  // Standard card: utility + customers-out header, then rows omitted when the
  // utility didn't report that field (fill rates are 12–64% — sparse is normal).
  const rowIf = (key: string, val: unknown) =>
    val == null || val === "" ? "" :
    `<div class="popup-row"><span class="popup-key">${key}</span> ` +
    `<span class="popup-val">${escapeHtml(val)}</span></div>`;
  const numOrNull = (v: unknown) => typeof v === "number" ? v.toLocaleString() : null;
  const cause = [rec.cause, rec.causekind].find(
    (v): v is string => typeof v === "string" && !!v.trim() && !JUNK_CAUSE.test(v.trim()));
  const util = String(rec.name || "Unknown utility").replace(/,\d+$/, "");
  const rows =
    `<div class="odin-raw-head"><span class="odin-raw-util">${escapeHtml(util)}</span>` +
    `<span class="odin-raw-out">${numOrNull(rec.metersaffected) ?? "?"} out</span></div>` +
    rowIf("Cause", cause) +
    rowIf("Status", rec.statuskind) +
    rowIf("Started", fmtCardTime(rec.reportedstarttime)) +
    rowIf("Est. rest.", parseErt(rec.estimatedrestorationtime));
  const disabled = recs.length < 2 ? " disabled" : "";
  // Nav sits BELOW the card, and the card area has a CSS min-height, so the
  // ‹ › buttons stay put while paging across cards with more/fewer rows.
  body.innerHTML =
    `<div class="odin-raw-card">${rows}</div>` +
    `<div class="odin-raw-nav">` +
    `<button type="button" class="odin-raw-prev"${disabled} aria-label="Previous report">‹</button>` +
    `<span>Report ${i + 1} / ${recs.length}</span>` +
    `<button type="button" class="odin-raw-next"${disabled} aria-label="Next report">›</button>` +
    `</div>`;
}

// No network: the records already rode in with the snapshot. Just reveal them.
function loadRaw(wrap: HTMLElement, btn: HTMLElement) {
  btn.style.display = "none";
  wrap.dataset.idx = "0";
  renderRaw(wrap);
}

function isVisible(): boolean {
  return !!state.layerVisibility[REGISTRY_ID];
}

export function initOdinOutages() {
  if (!state.map) return;
  staleDialog(ODIN_STALE);
  // Poll only while something is on screen — on the interval and on return-to-page.
  // Started before the gate, so that on a minute both timers share, the request
  // goes out before a warning makes the poll inactive.
  pollWhileVisible({
    intervalMs: REFRESH_MS, active: () => gate.pollActive(), run: refetch,
    onWake: () => gate.check(),
  });
  gate = freshnessGate({
    ...ODIN_STALE,
    layerIds: [REGISTRY_ID],
    maxAgeMs: MAX_AGE_MS,
    held: () => (held ? { utc: generatedUtc } : undefined),
    clear: clearJoin,
    draw: applyJoin,
    ask: () => void refetch(),
  });

  // The first fetch when the county source did not exist yet as the layer came
  // on (refetch() needs it): the feed is asked once the source has loaded.
  state.map.on("sourcedata", (e) => {
    const ev = e as { sourceId?: string; isSourceLoaded?: boolean };
    if (ev.sourceId !== SRC || !ev.isSourceLoaded) return;
    if (!held && isVisible()) void refetch();
  });

  // The restored style takes feature-state from its first idle on.
  state.map.on("webglcontextrestored", () => { state.map?.once("idle", applyJoin); });

  // Enabling the layer's panel checkbox fetches immediately (in parallel with
  // tile loading) rather than waiting on the first `sourcedata`.
  document.addEventListener("change", (e) => {
    const cb = (e.target as Element | null)?.closest<HTMLInputElement>(
      `input[type=checkbox][data-layer-id="${REGISTRY_ID}"]`);
    if (cb?.checked) void refetch();
  });

  // Every switch-on — the checkbox, Undo, a link, a story — asks the feed. The
  // request goes out in the event's own turn, ahead of the gate's age check.
  on('layer:visibility', ({ id, visible }) => {
    if (visible && id === REGISTRY_ID) void refetch();
  });

  // Raw-report pager inside the county popup (shell emitted by popup-format.ts).
  document.addEventListener("click", (e) => {
    const el = (e.target as Element | null)?.closest<HTMLElement>(
      ".odin-raw-btn, .odin-raw-prev, .odin-raw-next");
    const wrap = el?.closest<HTMLElement>(".odin-raw");
    if (!el || !wrap) return;
    if (el.classList.contains("odin-raw-btn")) { loadRaw(wrap, el); return; }
    const recs = records[wrap.dataset.fips || ""] || [];
    if (recs.length < 2) return;
    const n = recs.length;
    const cur = Number(wrap.dataset.idx) || 0;
    wrap.dataset.idx = String(
      el.classList.contains("odin-raw-next") ? (cur + 1) % n : (cur - 1 + n) % n);
    renderRaw(wrap);
  });

  // URL-restored default-on (or already-visible) at load time.
  if (isVisible()) void refetch();

  // Keep the displayed age accurate while the page sits open.
  setInterval(renderOdinAge, 60_000);
}
