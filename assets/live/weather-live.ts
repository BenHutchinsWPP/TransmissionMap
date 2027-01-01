// ─── Live weather raster: refresh loop + variable switch + age chip ──────────
// Role: keep the GFS-derived weather mosaic (baked by scripts/fetch_weather_live.py)
//       current while the map is open — swap the `weather-live` image source's
//       picture, reload the hover LUT, and render the legend age chip
//       (#weatherAge in index.html). Also owns the variable dropdown's effect:
//       setWeatherVar() swaps which baked file the image/LUT point at.
// Age: the chip text reports the model run's age (`run_utc` — when NOAA ran
//       the GFS cycle; falls back to `generated_utc` if absent), NOT the
//       scrubbed step's valid time (the timebar label owns that). The pull
//       clock rides in the title attribute. The fresh/aging/stale coloring
//       still watches `generated_utc` — a healthy feed always shows a run
//       4–10.5 h old (cycles publish ~3.5–4.5 h after cycle time), so run age
//       says nothing about pipeline health; only pull age tells us the feed
//       died.
// Failed loads: a picture that fails to load shows as no picture, and a wind
//       field that fails as no particles. The chip names the variable as down
//       (amber), and the 60 s timer tries the load again.
// Why not initLiveStaleness(): that factory setData()s a GeoJSONSource. This is a
//       raster. Wired by hand instead, like odin-outages.ts — the shared poll loop
//       (live-poll.ts: interval + return-to-page), own chip — but with only a
//       console warning (never a blocking modal) when the feed goes stale: a stale
//       weather field is cosmetic, not a safety call like a fire perimeter.
//       On-map staleness signal (isStale(), > MAX_AGE_MS): the age chip turns
//       red and the timebar label drops relative day names for a dated one
//       ("9/5 3 PM CDT", tinted), so an old bake can't read as live.
// Deps: i18n (t, for the play button label and the age chip), state-bus (on 'layer:visibility' and 'style:weather'), state (map, layerVisibility, weatherVar),
//       constants (weatherLiveUrl, WEATHER_WASH_OPACITY), style-overrides (effectiveOverride), raster-probes
//       (setWeatherLutStep, ensureRasterLut, updateRasterArrow), registry/conditions (WEATHER_VARIABLES, for the
//       feed-down label), feed-age (pullAgeMs, chipLevel and fmtAgeShort, for the age chip),
//       diag-log.ts (recordDiagEvent — records refetch failures for the
//       diagnostics panel), live-poll.ts (pollWhileVisible).
//       Dynamically import()s weather-particles.ts (the
//       lazy chunk boundary — see that file's header) to start/stop the wind
//       particle animation; never a static import, or the chunk split breaks.
//       Passes the view's opacity override on to it (setParticleOpacity), so
//       the particles fade with the wash.
// Wired from ui/ui.ts init() via initWeatherLive(); setWeatherVar() is called
// from ui/layer-controls.ts when the dropdown in the layer row changes.
// The wash opacity folds in the view's opacity override
// (state.styleOverrides["weather-live"]); style-overrides.ts emits
// 'style:weather' when it changes (it never calls this module), and
// initWeatherLive() subscribes. The wash's border-line layers are faded by
// style-overrides.ts itself.
// Follows the layer's visibility through the 'layer:visibility' bus event
// that visibility.ts's setLayerVisibility() emits.

import type { ImageSource } from 'maplibre-gl';
import { state } from '../state.js';
import { weatherLiveUrl, WEATHER_WASH_OPACITY } from '../constants.js';
import { ensureRasterLut, setWeatherLutStep, updateRasterArrow } from '../raster-probes.js';
import { chipLevel, fmtAgeShort, pullAgeMs } from './feed-age.js';
import { WEATHER_VARIABLES } from '../../src/registry/conditions.js';
import { recordDiagEvent } from '../diag-log.js';
import { pollWhileVisible } from './live-poll.js';
import { on } from '../state-bus.js';
import { effectiveOverride } from '../style-overrides.js';
import { t } from '../../src/i18n/index.js';

// Variables that animate wind particles: Wind itself, the Temp & Wind
// combined view (temp wash + particles on top), and Windstream (particles
// only, no color wash).
const PARTICLE_VARS = new Set(["wind", "tempwind", "windstream"]);
// Length of the A/B crossfade between two images (paintImage).
export const WEATHER_FADE_MS = 300;
// MapLibre's image-source `coordinates` 4-tuple: NW, NE, SE, SW.
type ImageCorners = [[number, number], [number, number], [number, number], [number, number]];
// 1×1 transparent GIF: the A/B crossfade target for `noWash` variables.
const BLANK_PIXEL = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
// The Temp & Wind companion hover probe (see raster-probes.ts) — its wind LUT
// shares the main probe's invalidate/ensure lifecycle in refetch().
const WIND_PROBE_ID = "weather-live-wind";

// Baked-file id for the current selection — combined views (`file:` on the
// WEATHER_VARIABLES entry) borrow another variable's raster.
function fileVar(): string {
  const v = WEATHER_VARIABLES.find(w => w.id === state.weatherVar);
  return v?.file ?? state.weatherVar;
}

// True when the last bake failed for a variable the view shows: its picture,
// or the wind its particles follow.
function shownVarDown(): boolean {
  return feedStatus?.[fileVar()] === "failed"
    || (PARTICLE_VARS.has(state.weatherVar) && feedStatus?.wind === "failed");
}

// The step the map shows. A failed variable has no step files from this bake,
// and older ones may still be served, so its view stays on the base step;
// stepIdx keeps the bar's own position for the other variables.
const shownIdx = () => shownVarDown() ? baseIdx : stepIdx;

// True for a variable that shows particles/hover cursor but no color wash
// (Windstream) — see BLANK_PIXEL above.
function noWash(): boolean {
  return !!WEATHER_VARIABLES.find(w => w.id === state.weatherVar)?.noWash;
}

// Lazily loaded on first need; keeps the particle canvas code out of the
// initial bundle (see assets/live/weather-particles.ts header).
let particlesModule: typeof import('./weather-particles.js') | undefined;
// `${generatedUtc}:${weatherVar}` the particles are animating against, plus
// the step suffix. Tracked separately so a step change within the same bake
// hot-swaps the field (updateWindField — trails/positions survive, which is
// what keeps playback smooth) while a new bake or variable switch restarts.
let particleBakeKey: string | undefined;
let particleSuffix: string | undefined;
// True while the last wind field asked for has failed to load.
let windFailed = false;

// Starts/stops/restarts/retargets the particle animation to match current
// visibility + selected variable + painted field. Safe to call
// unconditionally after any visibility, variable, or data change — it no-ops
// when nothing relevant moved. A field that fails to load clears both keys, so
// the next call tries it again.
async function syncWindParticles(): Promise<void> {
  const shouldRun = isVisible() && PARTICLE_VARS.has(state.weatherVar);
  if (!shouldRun) {
    if (particleBakeKey !== undefined) {
      particlesModule?.stopWindParticles();
      particleBakeKey = undefined;
      particleSuffix = undefined;
    }
    if (windFailed) { windFailed = false; renderWeatherAge(); }
    return;
  }
  const bakeKey = `${generatedUtc}:${state.weatherVar}`;
  const suffix = steps[shownIdx()]?.suffix ?? "";
  if (bakeKey === particleBakeKey && suffix === particleSuffix) return;
  const sameBake = bakeKey === particleBakeKey;
  particleBakeKey = bakeKey;
  particleSuffix = suffix;
  particlesModule ??= await import('./weather-particles.js');
  if (particleBakeKey !== bakeKey) return;  // switched off or retargeted during the import
  particlesModule.setParticleOpacity(styleOpacity());
  // generatedUtc rides along as the cache-busting query so the particle field
  // and the wash always come from the same bake.
  const loaded = sameBake
    ? await particlesModule.updateWindField(suffix, generatedUtc ?? "")
    : await particlesModule.startWindParticles(suffix, generatedUtc ?? "");
  if (particleBakeKey !== bakeKey || particleSuffix !== suffix) return;
  if (loaded === false) {
    if (!windFailed) recordDiagEvent('live', `weather-live: wind field failed to load (step "${suffix}")`);
    windFailed = true;
    particleBakeKey = undefined;
    particleSuffix = undefined;
    renderWeatherAge();
  } else if (windFailed) {
    windFailed = false;
    renderWeatherAge();
  }
}

const REGISTRY_ID = "weather-live";

// The feed is rebaked every ~3h; poll the small (~300 B) meta JSON more often so
// a new bake (or a variable switch) lands within minutes.
const REFRESH_MS = 10 * 60_000;
// Stale threshold, measured against generated_utc (did the pipeline die), NOT
// valid_utc (which is always "now" by construction). MUST stay larger than the
// worst-case gap between successful workflow runs — the insurance `schedule:`
// cron in .github/workflows/weather-data.yml, NOT the cron-job.org cadence.
// Change one, change the other.
const MAX_AGE_MS = 12 * 60 * 60_000;

let runUtc: string | undefined;
let step: number | undefined;
let generatedUtc: string | undefined;

// Age of the loaded bake and the cutoff it is judged against, for the
// diagnostics panel (diagnostics.ts). Same generatedUtc and MAX_AGE_MS the
// stale guard uses, so the two cannot disagree. held: a bake's meta has
// loaded, which always fills `steps`. ageMs is null before the
// first successful load and for a time that cannot be read (pullAgeMs).
export function weatherFreshness(): { held: boolean; ageMs: number | null; maxAgeMs: number } {
  return { held: steps.length > 0, ageMs: pullAgeMs(generatedUtc), maxAgeMs: MAX_AGE_MS };
}
// The bake refreshes every ~3 h, so a healthy feed sits anywhere in 0–3.5 h;
// only beyond that does the chip go amber.
const FRESH_MS = 210 * 60_000;
// The chip's colour level; no bake loaded counts as stale.
const level = (degraded = false) => chipLevel(pullAgeMs(generatedUtc), FRESH_MS, MAX_AGE_MS, degraded);
// True once the last successful bake is older than MAX_AGE_MS (or no bake has
// loaded at all). Drives both the red age chip and the timebar's date label —
// one predicate so the two can never disagree.
function isStale(): boolean {
  return level() === "stale";
}

let feedStatus: Record<string, string> | undefined;
let varsMeta: Record<string, WeatherMetaVar> | undefined;
// `${generated_utc}:${weatherVar}:${shownIdx()}` of what's currently painted —
// lets a var/step switch force a repaint even when generated_utc hasn't moved.
let paintedKey: string | undefined;
let inflight = false;
// Time-slider state: the baked forecast steps from meta.steps (suffix "" is
// the base "now" step) and which one is displayed. Deliberately NOT in the
// URL — a scrub position is a moment's exploration, not share-state.
let steps: WeatherMetaStep[] = [];
let stepIdx = 0;
let baseIdx = 0;    // index of the suffix-"" base step — the failed-var pin target
let defaultIdx = 0; // last auto-selected index — how a refresh tells "parked" from "scrubbed"

interface WeatherMetaVar {
  width: number; height: number; bbox: [number, number, number, number];
  scale: number; nodata: number; units?: string;
}
interface WeatherMetaStep { step: number; valid_utc: string; suffix: string }
interface WeatherMeta {
  run_utc?: string;
  step?: number;
  valid_utc?: string;
  generated_utc?: string;
  feed_status?: Record<string, string>;
  vars?: Record<string, WeatherMetaVar>;
  steps?: WeatherMetaStep[];
}

function isVisible(): boolean {
  return !!state.layerVisibility[REGISTRY_ID];
}

// Index of the step whose valid time is nearest t (0 when steps is empty).
function nearestStepIdx(t: number): number {
  let best = 0;
  for (let i = 1; i < steps.length; i++) {
    if (Math.abs(Date.parse(steps[i].valid_utc) - t)
      < Math.abs(Date.parse(steps[best].valid_utc) - t)) best = i;
  }
  return best;
}

// ── A/B crossfade painter ─────────────────────────────────────────────────────
// "weather-live" and "weather-live-b" are twin image source/layer pairs (see
// planWeatherLive in map-layers-conditions.ts). Each new image is painted onto
// the hidden partner and the pair's raster-opacity crossfades — a lone
// updateImage() swaps the texture with a hard pop. The fade is driven
// per-frame here rather than by paint-spec transitions: two LINEAR fades dip
// to ~0.54 combined coverage mid-fade (both layers near half opacity), which
// flashes the light basemap through as white. Fading the incoming layer
// linearly and giving the outgoing one the complement curve
// b = 1 − (1−W)/(1−a) keeps combined coverage 1−(1−a)(1−b) pinned at W the
// whole way. Fire-and-forget: `paintSeq` discards a paint (or a running
// fade) that a faster scrub has superseded.
const B_ID = "weather-live-b";
let frontIsB = false;
let paintSeq = 0;
let fading = false;   // a crossfade is in flight: it owns both layers' opacity

const pair = () => frontIsB ? { frontId: B_ID, backId: REGISTRY_ID } : { frontId: REGISTRY_ID, backId: B_ID };

// The latest picture address that failed to load, and its variable's file id;
// both unset once a picture loads.
let failedUrl: string | undefined;
let failedVar: string | undefined;

// Crossfades to the picture at `url`, or to a blank one when it fails to load.
export async function paintImage(url: string, coords?: ImageCorners): Promise<void> {
  const map = state.map;
  if (!map) return;
  const { frontId, backId } = pair();
  const back = map.getSource(backId) as ImageSource | undefined;
  if (!back || !map.getLayer(frontId)) return;
  const seq = ++paintSeq;
  // Warm the HTTP cache so updateImage()'s own fetch resolves immediately —
  // otherwise the fade starts before the texture exists and pops anyway.
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.src = url;
  const loadingVar = fileVar();
  let failed = false;
  // decode() can reject once for a good picture, so ask twice; a missing or damaged one rejects both.
  await img.decode().catch(() => img.decode()).catch(() => { failed = true; });
  if (seq !== paintSeq || !state.map) return;
  if (failed) {
    paintedKey = undefined; // the next paintCurrent() loads it again
    if (!failedUrl) recordDiagEvent('live', `weather-live: picture failed to load: ${url}`);
    failedUrl = url;
    failedVar = loadingVar;
  } else {
    failedUrl = undefined;
    failedVar = undefined;
  }
  renderWeatherAge();
  // A superseded fade stopped mid-frame with `back` still partly visible:
  // settle the pair first, or updateImage() swaps a showing texture (a pop).
  if (fading) {
    fading = false;
    applyWeatherOpacity();
  }
  back.updateImage({ url: failed ? BLANK_PIXEL : url, ...(coords ? { coordinates: coords } : {}) });
  frontIsB = !frontIsB;

  const start = performance.now();
  fading = true;
  const fade = (now: number) => {
    if (seq !== paintSeq) return;
    if (!state.map?.getLayer(backId)) { fading = false; return; }
    // Clamped at both ends: a rAF callback can carry a timestamp a few ms
    // earlier than the performance.now() taken just before scheduling it (the
    // timestamp is the frame's start), which would otherwise drive the opacity
    // slightly negative and MapLibre rejects the paint value.
    const t = Math.max(0, Math.min(1, (now - start) / WEATHER_FADE_MS));
    const [a, b] = crossfadeOpacities(t);
    state.map.setPaintProperty(backId, "raster-opacity", a);
    state.map.setPaintProperty(frontId, "raster-opacity", b);
    if (t < 1) requestAnimationFrame(fade);
    else fading = false;
  };
  requestAnimationFrame(fade);
}

// The wash's combined opacity W: the base value times the view's opacity
// override (style-overrides.ts), cached and refreshed on 'style:weather' so
// every fade frame reads it for free.
let washW = WEATHER_WASH_OPACITY;
const styleOpacity = () => effectiveOverride(REGISTRY_ID).opacity ?? 1;
function refreshWashOpacity() {
  washW = WEATHER_WASH_OPACITY * styleOpacity();
  particlesModule?.setParticleOpacity(styleOpacity());
}

/** One crossfade frame at progress t ∈ [0,1]: [incoming, outgoing] opacity,
 *  combined coverage 1−(1−a)(1−b) = W throughout. */
export function crossfadeOpacities(t: number): [number, number] {
  const W = washW;
  const a = W * t;
  return [a, Math.max(0, 1 - (1 - W) / (1 - a))];
}

/** Repaint the settled A/B pair at the current W. Runs on 'style:weather'
 *  (style-overrides.ts emits it when the override changes) and at init; a
 *  running fade picks W up on its next frame, so it is skipped then. */
function applyWeatherOpacity() {
  const map = state.map;
  const { frontId, backId } = pair();
  if (fading || !map?.getLayer(frontId) || !map.getLayer(backId)) return;
  map.setPaintProperty(frontId, "raster-opacity", washW);
  map.setPaintProperty(backId, "raster-opacity", 0);
}

// Warms the HTTP cache for a step's assets (webp + wind field when a particle
// variable is up) so the next playback tick / scrub swaps without a network
// stall. URLs must match the painting fetches byte-for-byte or the cache
// entry is wasted.
function preloadStep(i: number) {
  const s = steps[i];
  if (!s) return;
  const warm = (u: string) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.src = u;
  };
  if (!noWash()) {
    warm(`${weatherLiveUrl(`${fileVar()}${s.suffix}.webp`)}?_=${encodeURIComponent(generatedUtc ?? "")}`);
  }
  if (PARTICLE_VARS.has(state.weatherVar)) {
    warm(`${weatherLiveUrl(`wind_uv${s.suffix}.png`)}?_=${encodeURIComponent(generatedUtc ?? "")}`);
  }
}

async function refetch(): Promise<void> {
  if (!state.map?.getSource(REGISTRY_ID) || inflight) return;
  inflight = true;
  try {
    const resp = await fetch(weatherLiveUrl("meta.json"), { cache: "no-cache" });
    if (!resp.ok) throw new Error(`${resp.status} ${resp.statusText}`);
    const meta = await resp.json() as WeatherMeta;
    runUtc = meta.run_utc;
    step = meta.step;
    generatedUtc = meta.generated_utc;
    feedStatus = meta.feed_status;
    varsMeta = meta.vars;
    // Older bakes have no `steps`; synthesize a one-entry list so the rest of
    // the module (and the slider) needs no special case.
    steps = meta.steps?.length
      ? meta.steps
      : [{ step: meta.step ?? 0, valid_utc: meta.valid_utc ?? "", suffix: "" }];
    // Default (and post-refresh, unless the user has scrubbed away) is the
    // step nearest wall-clock NOW — not the bake's suffix-"" base step, which
    // is only "now as of the bake" and drifts hours behind on a stale feed.
    baseIdx = Math.max(0, steps.findIndex(s => s.suffix === ""));
    const nowIdx = nearestStepIdx(Date.now());
    if (stepIdx === defaultIdx || stepIdx >= steps.length) stepIdx = nowIdx;
    defaultIdx = nowIdx;

    // Staleness is measured against when the feed was last baked, not the
    // (always ~current) valid time — a dead pipeline still reports a valid
    // time near "now" forever, since that's how the step is chosen.
    if (isStale()) {
      // Keep painting — an old bake is still broadly right, the chip turns red
      // and the timebar label swaps to a dated one. No modal, unlike the
      // wildfire kill-switch.
      console.warn("[TransmissionMap] weather feed is stale (>12h)", generatedUtc);
    }

    paintCurrent();
  } catch (err) {
    console.warn("[TransmissionMap] weather refresh failed", err);
    recordDiagEvent('live', `weather-live: ${err}`);
    renderWeatherAge();
    renderTimebar();
  } finally {
    inflight = false;
  }
}

// Paints the current bake/variable/step from module state — no meta fetch, so
// scrubs and playback ticks stay network-free. refetch() is the only caller
// that refreshes the state first; repaint() routes var/step changes here and
// falls back to refetch() when no meta has loaded yet.
function paintCurrent(): void {
  if (!steps.length) return;
  const idx = shownIdx();
  const key = `${generatedUtc}:${state.weatherVar}:${idx}`;
  if (key === paintedKey) { renderWeatherAge(); renderTimebar(); void syncWindParticles(); return; }
  paintedKey = key;
  const suffix = steps[idx].suffix;

  const v = varsMeta?.[fileVar()];
  // bbox is [w, s, e, n]; the image source wants NW, NE, SE, SW corners. Reading
  // it from the meta (rather than trusting a constant) means a grid change in
  // the fetch script needs no frontend edit.
  const b = v?.bbox;
  const coords: ImageCorners | undefined = b
    ? [[b[0], b[3]], [b[2], b[3]], [b[2], b[1]], [b[0], b[1]]]
    : undefined;
  // Windstream (and any future noWash variable) crossfades a transparent
  // placeholder instead of real imagery — same code path, no color wash.
  void paintImage(
    noWash()
      ? BLANK_PIXEL
      : `${weatherLiveUrl(`${fileVar()}${suffix}.webp`)}?_=${encodeURIComponent(generatedUtc ?? "")}`,
    coords,
  );
  // Warm the next step (wrapping, matching playback order) for smooth stepping.
  preloadStep((idx + 1) % steps.length);

  // Point the hover LUTs at this bake and step; a grid for any other one stops
  // being sampled, and one still in flight is discarded when it lands. The
  // Temp & Wind companion probe's wind LUT follows the same step and bake.
  setWeatherLutStep(suffix, generatedUtc ?? "");
  void ensureRasterLut(REGISTRY_ID);
  if (state.weatherVar === "tempwind") void ensureRasterLut(WIND_PROBE_ID);
  renderWeatherAge();
  renderTimebar();
  void syncWindParticles();
}

function repaint(): void {
  if (steps.length) paintCurrent();
  else void refetch();
}

// ── Time slider (bottom bar) ──────────────────────────────────
// #weatherTimebar in index.html: play button + range input over meta.steps +
// a label with the scrubbed step's local day, time and short timezone, and a
// thin marker on the track at the wall-clock "now". Shown only while the
// layer is visible and the bake carries more than one step.
let playTimer: ReturnType<typeof setInterval> | null = null;
let ticksKey: string | undefined; // `${generatedUtc}:${steps.length}` of the rendered tick rail
const PLAY_STEP_MS = 900;

function stopPlayback() {
  if (playTimer != null) { clearInterval(playTimer); playTimer = null; }
  const btn = document.getElementById("weatherPlayBtn");
  if (btn) { btn.textContent = "▶"; btn.setAttribute("aria-label", t("weather.playLabel")); }
}

function togglePlayback() {
  if (playTimer != null) { stopPlayback(); return; }
  const btn = document.getElementById("weatherPlayBtn");
  if (btn) { btn.textContent = "⏸"; btn.setAttribute("aria-label", t("weather.pauseLabel")); }
  playTimer = setInterval(() => {
    setWeatherStep((stepIdx + 1) % steps.length); // wraps back to the start
  }, PLAY_STEP_MS);
}

// Keep a parked display tracking wall-clock time between polls: when "now"
// rolls closer to the next hourly step, advance to it — but never while the
// user has scrubbed away (stepIdx !== defaultIdx) or playback is running.
// Uses the same nearest-step rule as refetch()'s re-selection so the two
// never fight; with hourly steps the flip lands at half past the hour.
function trackNow() {
  if (!isVisible() || playTimer != null || !steps.length) return;
  if (stepIdx !== defaultIdx) return;
  const nowIdx = nearestStepIdx(Date.now());
  if (nowIdx === stepIdx) return;
  stepIdx = defaultIdx = nowIdx;
  paintCurrent();
}

function renderTimebar() {
  const bar = document.getElementById("weatherTimebar");
  if (!bar) return;
  // Hidden for a failed variable too: it has no step files from this bake, and
  // older ones may still be served, so the map shows the base step (shownIdx).
  const show = isVisible() && steps.length > 1 && !shownVarDown();
  bar.style.display = show ? "" : "none";
  // Lets the legends / layers panel yield the bottom strip to the bar via
  // CSS (see .has-timebar rules in style.css) — a layout shift, not z-order.
  bar.parentElement?.classList.toggle("has-timebar", show);
  if (!show) { stopPlayback(); return; }
  const range = bar.querySelector<HTMLInputElement>("input[type=range]");
  const label = bar.querySelector<HTMLElement>(".weather-timebar-label");
  if (!range || !label) return;
  range.max = String(steps.length - 1);
  range.value = String(stepIdx);
  const at = new Date(Date.parse(steps[stepIdx].valid_utc));
  const sameDay = at.toDateString() === new Date().toDateString();
  // A stale bake's steps still claim to be "Today" / "Sat" — relative day names
  // read as live data long after the feed stopped. Spell the date out instead
  // (9/5), and tint the label, so a dead feed is obvious on the map itself.
  const stale = isStale();
  const day = stale
    ? at.toLocaleDateString(undefined, { month: "numeric", day: "numeric" })
    : sameDay ? t("weather.today") : at.toLocaleDateString(undefined, { weekday: "short" });
  // Steps are exactly on the hour, so no minutes; timeZoneName:"short"
  // appends the local zone abbreviation (e.g. "CDT").
  const clock = at.toLocaleTimeString(undefined, { hour: "numeric", timeZoneName: "short" });
  // No "now" suffix — the red track marker is the current-time indicator.
  label.textContent = `${day} ${clock}`;
  label.classList.toggle("weather-timebar-label--stale", stale);
  if (stale) {
    label.title = generatedUtc
      ? `Forecast last updated ${new Date(generatedUtc).toLocaleString()}`
      : "Forecast update time unknown";
  } else {
    label.removeAttribute("title");
  }

  // Hour ticks under the slider: dashed minor tick per step, solid tick with
  // a local-time label every 3rd hour — every 6th on a narrow rail
  // (< 520 px), where 3-hourly labels collide. Rebuilt only when the step
  // list or the label interval changes, not on every scrub.
  const ticks = bar.querySelector<HTMLElement>(".weather-timebar-ticks");
  if (ticks) {
    const labelEvery = ticks.clientWidth < 520 ? 6 : 3;
    const key = `${generatedUtc}:${steps.length}:${labelEvery}`;
    if (key !== ticksKey) {
      ticksKey = key;
      ticks.innerHTML = steps.map((s, i) => {
        const left = ((i / (steps.length - 1)) * 100).toFixed(2);
        const d = new Date(Date.parse(s.valid_utc));
        if (d.getHours() % labelEvery !== 0) return `<span class="wt-tick" style="left:${left}%"></span>`;
        const hour = d.toLocaleTimeString(undefined, { hour: "numeric" });
        return `<span class="wt-tick wt-tick--major" style="left:${left}%">`
          + `<span class="wt-tick-label">${hour}</span></span>`;
      }).join("");
    }
  }

  // Wall-clock "now" marker, positioned in the range input's index space (the
  // thumb and ticks travel by index, and a dropped step can make the step
  // list non-uniform in time): interpolate between the two steps bracketing
  // now. Hidden when now is outside the baked window (e.g. a very stale bake).
  const nowEl = bar.querySelector<HTMLElement>(".weather-timebar-now");
  if (nowEl) {
    const times = steps.map(s => Date.parse(s.valid_utc));
    const nowT = Date.now();
    const k = times.findIndex((t, i) => i + 1 < times.length && nowT >= t && nowT <= times[i + 1]);
    const frac = k >= 0
      ? (k + (nowT - times[k]) / (times[k + 1] - times[k])) / (times.length - 1)
      : -1;
    nowEl.hidden = !(frac >= 0 && frac <= 1);
    // Same coordinate frame as the tick rail (7px side margins compensating
    // for range-thumb travel): left = 7px + frac × (width − 14px).
    if (!nowEl.hidden) {
      nowEl.style.left = `calc(7px + ${(frac * 100).toFixed(2)}% - ${(frac * 14).toFixed(1)}px)`;
    }
  }
}

function setWeatherStep(i: number) {
  const clamped = Math.max(0, Math.min(i, steps.length - 1));
  if (clamped === stepIdx) return;
  stepIdx = clamped;
  paintedKey = undefined; // force a repaint even if generated_utc hasn't moved
  if (isVisible()) repaint();
}

// Called when the variable dropdown in the layer row changes (ui/layer-controls.ts).
// Swaps which baked file the image/LUT point at; a no-op if it's already the
// selected variable.
export function setWeatherVar(v: string) {
  if (state.weatherVar === v) return;
  state.weatherVar = v;
  // Leaving the combined view with the cursor parked would otherwise leave a
  // stale Wind line in the bubble until the next mousemove.
  if (v !== "tempwind") updateRasterArrow(WIND_PROBE_ID, null);
  paintedKey = undefined; // force a repaint even if generated_utc hasn't moved
  if (isVisible()) repaint();
  else void syncWindParticles(); // e.g. switched away from wind while hidden
}

// ── Legend age chip ───────────────────────────────────────────────────────────
// Text reports the model run's age (run_utc, fallback generated_utc) — NOT
// the scrubbed step's valid time, which the timebar label already owns and
// which is ~now by construction anyway. The pull clock rides in the title
// attribute; fresh/aging/stale coloring stays on generated_utc (see module
// header — run age is 4–10.5 h on a healthy feed and can't signal a dead one).
function renderWeatherAge() {
  const el = document.getElementById("weatherAge");
  if (!el) return;
  const pulled = generatedUtc ? Date.parse(generatedUtc) : NaN;
  const run = runUtc ? Date.parse(runUtc) : NaN;
  const then = Number.isNaN(run) ? pulled : run;
  // No stamps: no meta has loaded, or no usable bake is on record and only the variables that are down can be named.
  if (Number.isNaN(then) && !down().length) { el.textContent = ""; el.removeAttribute("title"); return; }
  const age = Number.isNaN(then) ? "" : Number.isNaN(run)
    ? t("age.old", { age: fmtAgeShort(Date.now() - then) })
    : t("age.run", { age: fmtAgeShort(Date.now() - then) });
  el.textContent = [age, down().join(", ")].filter(Boolean).join(" · ");
  const titleParts: string[] = [];
  if (!Number.isNaN(pulled)) {
    titleParts.push(t("age.pulled", { time: new Date(pulled).toLocaleTimeString(undefined, {
      hour: "numeric", minute: "2-digit", timeZoneName: "short",
    }) }));
  }
  if (runUtc) titleParts.push(t("age.modelRun", { run: `${runUtc}${step != null ? ` +${step}h` : ""}` }));
  el.title = titleParts.join(" · ");
  el.className = `legend-age legend-age--${level(down().length > 0)}`;
}

// A dead upstream must not read as calm weather: surface it on the chip,
// naming whichever variable's feed_status isn't "ok", the shown variable whose
// picture failed to load, and wind when its field failed to load.
function down(): string[] {
  const ids = new Set(Object.entries(feedStatus ?? {})
    .filter(([, s]) => s !== "ok")
    .map(([varId]) => varId));
  if (failedUrl && failedVar === fileVar()) ids.add(failedVar);
  if (windFailed) ids.add("wind");
  return [...ids].map((varId) => {
    const v = WEATHER_VARIABLES.find(w => w.id === varId);
    return t("age.feedDown", { name: v ? (v.labelKey ? t(v.labelKey) : v.label) : varId, age: "" });
  });
}

// Applies state.layerVisibility["weather-live"] to particles/timebar/companion
// probe: pulls a fresh image when shown, or stops particles + hides the slider
// + clears the companion probe's bubble line when hidden (visibility.ts only
// clears the main probe's). Runs whenever setLayerVisibility() switches the
// layer, whoever asked — checkbox, Reset, a Map Experience.
function syncWeatherLiveVisibility(): void {
  if (isVisible()) { void refetch(); return; }
  void syncWindParticles();
  renderTimebar();
  updateRasterArrow(WIND_PROBE_ID, null);
}

export function initWeatherLive() {
  if (!state.map) return;

  on('style:weather', () => { refreshWashOpacity(); applyWeatherOpacity(); });
  refreshWashOpacity();
  applyWeatherOpacity();

  // Switching the layer on pulls the image immediately — until then the source
  // is holding the transparent placeholder and nothing has downloaded.
  on('layer:visibility', ({ id }) => { if (id === REGISTRY_ID) syncWeatherLiveVisibility(); });

  document.getElementById("weatherTimebar")
    ?.querySelector<HTMLInputElement>("input[type=range]")
    ?.addEventListener("input", (e) => {
      stopPlayback(); // a manual scrub takes over from the animation
      setWeatherStep(Number((e.target as HTMLInputElement).value));
    });
  document.getElementById("weatherPlayBtn")?.addEventListener("click", togglePlayback);
  // Crossing the ~520 px rail threshold swaps the tick-label interval (3 h ↔ 6 h).
  window.addEventListener("resize", () => { if (isVisible()) renderTimebar(); });

  // Boot paint: addAllLayers() runs async inside the map's `load` handler
  // (after icon loads await), so the source usually doesn't exist yet when
  // this runs and refetch() would silently no-op — leaving the overlay blank
  // until the first poll tick. Wait for an `idle` where the source exists.
  const bootFetch = () => {
    if (!isVisible()) return;
    if (state.map!.getSource(REGISTRY_ID)) { void refetch(); return; }
    state.map!.once('idle', bootFetch);
  };
  bootFetch();

  // Poll while the layer is on — on the interval and on return-to-page. A
  // refetch keeps a scrubbed timebar where the user left it (see refetch()).
  pollWhileVisible({ intervalMs: REFRESH_MS, active: isVisible, run: refetch });
  setInterval(() => {
    renderWeatherAge();
    trackNow();
    if (isVisible() && (failedUrl || windFailed)) paintCurrent();
    if (isVisible()) renderTimebar();
  }, 60_000);
}
