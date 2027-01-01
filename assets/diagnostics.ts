// ─── Diagnostics ("things aren't loading") — logic only ───────────────────────
// Role: the check catalogue behind the Diagnostics panel. Probes every host the
//       app depends on, reports the browser capabilities the layers need, and
//       reads live-feed freshness, then formats a plain-text report for a
//       support email. Pure logic: no DOM, no rendering — a separate module
//       owns the modal and consumes DIAG_CHECKS / runDiagnostics /
//       buildDiagReport / DIAG_ENV.
// A browser cannot tell a blocked request from a host being down from a CORS
//       rejection — all three surface as `TypeError: Failed to fetch`. Every
//       detail string here is worded to say what was observed, never to name a
//       cause. `timeout` and `unexpected body` are hints, not proof.
// The required/optional host probes below cover the same hosts enumerated in
//       docs/network-allowlist.md — update both together, except the analytics
//       beacon's two, which a visitor never needs. The canvas probes
//       (CDNs, Google Fonts) are the hosts only the model-written canvas frame
//       (public/canvas.html) loads from; its CSP is built by scripts/build_sandbox.mjs.
// Deps: state (live feed caches), layers/layer-data.ts (liveFeed — the same
//       pull time + subfeed status the legend age chips read), constants (DATA, tile URLs, GLYPHS_URL,
//       GEOCODER_URL, ESRI_TOKEN, OPENROUTER_ORIGIN, PUDL_BASE_URL — the same constants CSP_HOSTS is built from), diag-log.ts (getDiagLog),
//       live-staleness.ts (liveAgeMs), feed-age.ts (fmtAge, feedIssue), wildfire-staleness.ts +
//       nws-staleness.ts (WILDFIRE_LIVE/NWS_LIVE: the configs the kill-switches run on, so
//       this panel can never disagree with them), odin-outages.ts +
//       weather-live.ts (odinFreshness/weatherFreshness — those two feeds keep
//       their own snapshot and cutoff rather than using state.sourcesData),
//       session-snapshot.ts (pageLifecycle — the report's "Page load" line:
//       navigation type, wasDiscarded, dev server, and whether the previous page
//       in this tab ended with pagehide; recorded at boot, not in diag-log).

import { state } from './state.js';
import {
  DATA, GLYPHS_URL, GEOCODER_URL, ESRI_TOKEN,
  OSM_TILE_URL, AERIAL_TILE_URL, USGS_AERIAL_TILE_URL, OFM_STYLE_URLS,
  RADAR_TILE_URL, GEOMET_RADAR_TILE_TEMPLATE, TERRAIN_TILE_URL, ELEVATION_3DEP_URL, OPENROUTER_ORIGIN,
  PUDL_BASE_URL,
} from './constants.js';
import { getDiagLog } from './diag-log.js';
import { liveFeed } from './layers/layer-data.js';
import { liveAgeMs } from './live/live-staleness.js';
import { fmtAge, feedIssue } from './live/feed-age.js';
import { WILDFIRE_LIVE } from './live/wildfire-staleness.js';
import { NWS_LIVE } from './live/nws-staleness.js';
import { odinFreshness } from './live/odin-outages.js';
import { weatherFreshness } from './live/weather-live.js';
import { pageLifecycle, type PageLifecycle } from './session-snapshot.js';

export type DiagStatus = 'ok' | 'warn' | 'fail' | 'skip';
export type DiagGroup = 'capability' | 'required' | 'optional' | 'live';

// What a check body returns. runDiagnostics stamps id/label/group onto it to
// make a DiagResult, so no check has to carry its own identity around.
interface DiagOutcome {
  status: DiagStatus;
  detail: string;
}

export interface DiagCheck {
  id: string;
  label: string;
  group: DiagGroup;
  run: () => Promise<DiagOutcome>;
}

export type DiagResult = Omit<DiagCheck, 'run'> & DiagOutcome;

// In dev DATA_ORIGIN is "" (constants.ts), so the layer-host probes hit
// localhost rather than the layer host and legitimately differ from production.
export const DIAG_ENV: string = import.meta.env.PROD ? 'production' : 'dev';

export const PROBE_TIMEOUT_MS = 5_000;

// ─── Probe primitives ─────────────────────────────────────────────────────────

export interface FetchProbeResult {
  // The Response, when one arrived at all. Body is left unread so callers can
  // stream it (or discard it) themselves.
  response: Response | null;
  status: number;                          // 0 when no response arrived
  detail: string;
}

const NETWORK_DETAIL =
  "could not connect — could be a network block, the host being down, or CORS; a browser can't tell these apart";
const TIMEOUT_DETAIL =
  `timed out after ${PROBE_TIMEOUT_MS / 1000}s — slow link or a proxy holding the connection`;

export async function fetchProbe(url: string, opts: RequestInit = {}): Promise<FetchProbeResult> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
  try {
    const response = await fetch(url, { ...opts, signal: ctrl.signal });
    return {
      response,
      status: response.status,
      detail: response.ok
        ? `reachable (HTTP ${response.status})`
        : `the host answered with HTTP ${response.status}`,
    };
  } catch (err) {
    const aborted = (err as Error | undefined)?.name === 'AbortError';
    return {
      response: null,
      status: 0,
      detail: aborted ? TIMEOUT_DETAIL : NETWORK_DETAIL,
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface ImgProbeResult {
  ok: boolean;
  detail: string;
}

// Tile hosts commonly serve images without CORS headers, so a fetch() probe
// reports a TypeError even when the host is perfectly reachable. <img> is also
// the code path MapLibre uses for raster tiles.
export function imgProbe(url: string): Promise<ImgProbeResult> {
  return new Promise<ImgProbeResult>(resolve => {
    const img = new Image();
    let settled = false;
    const done = (r: ImgProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      resolve(r);
    };
    const timer = setTimeout(() => done({ ok: false, detail: TIMEOUT_DETAIL }), PROBE_TIMEOUT_MS);
    img.onload = () => done({ ok: true, detail: 'a tile image loaded' });
    img.onerror = () => done({ ok: false, detail: NETWORK_DETAIL });
    img.src = url;
  });
}

// ─── Check plumbing ───────────────────────────────────────────────────────────

function mk(status: DiagStatus, detail: string): DiagOutcome {
  return { status, detail };
}

function check(id: string, label: string, group: DiagGroup, run: () => Promise<DiagOutcome>): DiagCheck {
  return { id, label, group, run };
}

// Release a response we are not going to read. Errors here are irrelevant to
// the check's outcome.
function discardBody(r: Response | null): void {
  void r?.body?.cancel().catch(() => { /* stream already closed */ });
}

// Reachability-only probe: any HTTP response means the host answered.
async function hostCheck(url: string, failStatus: DiagStatus, opts?: RequestInit): Promise<DiagOutcome> {
  const p = await fetchProbe(url, opts);
  discardBody(p.response);
  const status: DiagStatus = p.response?.ok ? 'ok' : failStatus;
  return mk(status, `${url} — ${p.detail}`);
}

// A low-zoom tile over the continental US, for the {z}/{x}/{y} basemap
// templates. z4/x3/y6 covers the central US.
const TILE_Z = 4, TILE_X = 3, TILE_Y = 6;

function tileUrl(template: string): string {
  return template
    .replace('{z}', String(TILE_Z))
    .replace('{x}', String(TILE_X))
    .replace('{y}', String(TILE_Y));
}

// Web Mercator bounds of that same tile, for the GeoMet WMS template.
const GEOMET_PROBE_URL = GEOMET_RADAR_TILE_TEMPLATE
  .replace('{layer}', 'RADAR_1KM_RRAI')
  .replace('{bbox-epsg-3857}', '-12523442.71,2504688.54,-10018754.17,5009377.09')
  .replace('{bust}', 'diag');

// One small pinned file per host the chat's canvas frame loads from.
const CANVAS_PROBES: [id: string, label: string, url: string][] = [
  ['cdn-jsdelivr', 'Chat charts and canvases (jsDelivr, optional)', 'https://cdn.jsdelivr.net/npm/vega@6.4.0/package.json'],
  ['cdn-cdnjs', 'Chat canvases (cdnjs, optional)', 'https://cdnjs.cloudflare.com/ajax/libs/d3/7.9.0/d3.min.js'],
  ['cdn-unpkg', 'Chat canvases (unpkg, optional)', 'https://unpkg.com/vega@6.4.0/package.json'],
  ['google-fonts', 'Chat canvas fonts (Google Fonts, optional)', 'https://fonts.googleapis.com/css2?family=Roboto'],
];

// 1×1 WebP.
const WEBP_DATA_URI =
  'data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA';

const CLOCK_SKEW_WARN_MS = 2 * 60_000;

// ─── Live-feed freshness ──────────────────────────────────────────────────────

function subfeedIssues(sourceKey: string): string {
  const { feedStatus, feedLastOk } = liveFeed(sourceKey);
  return Object.entries(feedStatus ?? {})
    .map(([feed, s]) => feedIssue(feed, s, feedLastOk?.[feed]))
    .filter((s): s is string => !!s)
    .join(', ');
}

// A held pull whose age pullAgeMs() (live/feed-age.ts) cannot give.
const ageUnknown = () =>
  mk('warn', 'loaded, but its time is missing, unreadable or more than 10 min ahead of this device\'s clock, so its age is unknown');

function liveCheck(sourceKey: string, maxAgeMs: number): DiagOutcome {
  if (!state.sourcesLoaded[sourceKey]) {
    return mk('skip', 'not turned on this session — enable the layer to check its freshness');
  }
  const age = liveAgeMs(sourceKey);
  if (age === null) return ageUnknown();
  const issues = subfeedIssues(sourceKey);
  const suffix = issues ? ` — subfeeds: ${issues}` : '';
  if (age > maxAgeMs) {
    return mk('fail',
      `data is ${fmtAge(age)} old, past the ${fmtAge(maxAgeMs)} cutoff${suffix}`);
  }
  return mk(issues ? 'warn' : 'ok',
    `data is ${fmtAge(age)} old, within the ${fmtAge(maxAgeMs)} cutoff${suffix}`);
}

// Freshness for the feeds that hold their own snapshot instead of populating
// state.sourcesData. The cutoff comes from the owning module, so this can
// never disagree with the guard that unpaints the layer.
function snapshotCheck(f: { held: boolean; ageMs: number | null; maxAgeMs: number }): DiagOutcome {
  if (!f.held) {
    return mk('skip', 'not loaded this session — turn the layer on to check its freshness');
  }
  if (f.ageMs === null) return ageUnknown();
  return f.ageMs > f.maxAgeMs
    ? mk('fail', `data is ${fmtAge(f.ageMs)} old, past the ${fmtAge(f.maxAgeMs)} cutoff`)
    : mk('ok', `data is ${fmtAge(f.ageMs)} old, within the ${fmtAge(f.maxAgeMs)} cutoff`);
}

// ─── The catalogue ────────────────────────────────────────────────────────────

export const DIAG_CHECKS: DiagCheck[] = [
  // ── Browser capabilities ──
  check('webgl2', 'WebGL2 rendering', 'capability', async () => {
    let gl: unknown;
    try { gl = document.createElement('canvas').getContext('webgl2'); } catch { gl = null; }
    return gl
      ? mk('ok', 'available — the map can render')
      : mk('fail', 'unavailable — the map cannot render without it; hardware acceleration or a GPU driver policy may be involved');
  }),

  check('decompression-stream', 'Gzip decoding (DecompressionStream)', 'capability', async () =>
    'DecompressionStream' in window
      ? mk('ok', 'available — .geojson.gz layers can be decoded')
      : mk('fail', 'unavailable — every .geojson.gz layer needs it to decode')),

  check('webp', 'WebP image decoding', 'capability', async () => {
    const r = await imgProbe(WEBP_DATA_URI);
    return r.ok
      ? mk('ok', 'available — the weather raster can be drawn')
      : mk('fail', 'a 1×1 WebP did not decode — the weather raster needs WebP');
  }),

  check('local-storage', 'Local storage', 'capability', async () => {
    try {
      const k = '__tm_diag__';
      localStorage.setItem(k, '1');
      const back = localStorage.getItem(k);
      localStorage.removeItem(k);
      return back === '1'
        ? mk('ok', 'readable and writable — drawings and settings persist between visits')
        : mk('warn', 'a value written back differently than it was stored — drawings and settings may not persist');
    } catch (err) {
      return mk('warn', `unavailable (${String(err)}) — drawings and settings last only for this session`);
    }
  }),

  check('storage-quota', 'Storage quota', 'capability', async () => {
    try {
      const est = await navigator.storage?.estimate?.();
      if (!est || est.quota == null) return mk('skip', 'this browser does not report a storage estimate');
      const mb = (n: number) => `${Math.round(n / 1e6)} MB`;
      return mk('ok', `${mb(est.usage ?? 0)} used of about ${mb(est.quota)} available for the cached app and saved data`);
    } catch (err) {
      return mk('skip', `storage estimate unavailable (${String(err)})`);
    }
  }),

  check('service-worker', 'Service worker', 'capability', async () =>
    navigator.serviceWorker?.controller
      ? mk('ok', 'controlling this page — the app shell can reload offline')
      : mk('skip', 'not controlling this page — the app shell needs the network to reload')),

  check('clock-skew', 'System clock', 'capability', async () => {
    // Same-origin only: `Date` is not a CORS-safelisted response header, so a
    // cross-origin probe reads back null unless the server opts in.
    const p = await fetchProbe(location.pathname, { method: 'HEAD', cache: 'no-store' });
    discardBody(p.response);
    if (!p.response) return mk('skip', `clock could not be compared — ${p.detail}`);
    const header = p.response.headers.get('Date');
    const server = header ? Date.parse(header) : NaN;
    if (Number.isNaN(server)) return mk('skip', 'the page host sent no readable Date header, so clock skew could not be measured');
    const skew = Date.now() - server;
    const mag = Math.abs(skew);
    if (mag <= CLOCK_SKEW_WARN_MS) {
      return mk('ok', `within ${Math.round(mag / 1000)}s of the page host`);
    }
    return mk('warn',
      `${fmtAge(mag)} ${skew > 0 ? 'ahead of' : 'behind'} the page host — live-feed freshness is measured against this clock, so live layers can hide themselves while the data is actually current`);
  }),

  // ── Required hosts (the app already fetches all of these cross-origin) ──
  check('data-static-host', 'Layer data host (data.wpptx.org)', 'required', () =>
    hostCheck(DATA.usgs_seismic_pga_lut_meta, 'fail')),

  check('data-live-host', 'Live feed host (live.wpptx.org)', 'required', () =>
    // A separate host from the built layers, so it can be unreachable while
    // the layer host is fine.
    hostCheck(DATA.odin_outages, 'fail')),

  check('ofm-style', 'Basemap style (OpenFreeMap)', 'required', () =>
    hostCheck(OFM_STYLE_URLS.light, 'fail')),

  check('ofm-glyphs', 'Map label fonts (OpenFreeMap glyphs)', 'required', () =>
    hostCheck(GLYPHS_URL.replace('{fontstack}', encodeURIComponent('Noto Sans Regular')).replace('{range}', '0-255'), 'fail')),

  check('geocoder', 'Place search (ArcGIS geocoder)', 'required', async () => {
    if (!ESRI_TOKEN) return mk('skip', 'place search is turned off in this build, so there is nothing to probe');
    const params = new URLSearchParams({ f: 'json', singleLine: 'Denver', maxLocations: '1', token: ESRI_TOKEN });
    const url = `${GEOCODER_URL}?${params}`;
    const p = await fetchProbe(url);
    if (!p.response) { discardBody(p.response); return mk('fail', p.detail); }
    // Any parsed JSON means the service answered — including an error object.
    try {
      const data = await p.response.json() as { error?: { code?: number; message?: string } };
      // An error object still proves the host answered, but place search will
      // not work until the key is valid again — so this is a warn, not an ok.
      return data?.error
        ? mk('warn', `reachable, but the service rejected the request: error ${data.error.code ?? ''} (${data.error.message ?? 'no message'}) — place search returns nothing until the key is accepted`)
        : mk('ok', `reachable (HTTP ${p.status}) and returned candidates`);
    } catch {
      return mk('warn', `answered with HTTP ${p.status} but the body was not JSON — a sign-in page or proxy notice can look like this`);
    }
  }),

  check('pmtiles-range', 'Byte-range requests (PMTiles)', 'required', async () => {
    // Range is a CORS-safelisted request header, so no preflight. Only the
    // status matters — reading Content-Range would need the host to expose it.
    // Any PMTiles archive proves the host.
    const url = DATA.osm_transmission_lines;
    const p = await fetchProbe(url, { headers: { Range: 'bytes=0-127' } });
    discardBody(p.response);
    if (!p.response) return mk('fail', `${url} — ${p.detail}`);
    if (p.status === 206) return mk('ok', 'a 128-byte range came back as HTTP 206 — PMTiles layers can load');
    if (p.status === 200) {
      return mk('fail',
        'the whole file came back (HTTP 200) instead of the requested byte range — a Range header dropped somewhere between the browser and the host would look like this, and leaves every PMTiles layer blank while plain GeoJSON layers keep working');
    }
    return mk('fail', `a byte-range request answered with HTTP ${p.status} instead of 206`);
  }),

  check('gzip-integrity', 'Gzip file integrity', 'required', async () => {
    const url = DATA.nrel_hydrothermal_points;
    const p = await fetchProbe(url);
    if (!p.response) return mk('fail', `${url} — ${p.detail}`);
    if (!p.response.ok) { discardBody(p.response); return mk('fail', `${url} — ${p.detail}`); }
    const body = p.response.body;
    if (!body) return mk('skip', 'the response body could not be streamed, so the file signature was not read');
    // Read only the leading bytes and cancel — a stripped Range header would
    // otherwise pull the entire multi-megabyte file.
    const reader = body.getReader();
    try {
      const head: number[] = [];
      while (head.length < 2) {
        const { value, done } = await reader.read();
        if (value) head.push(...value.slice(0, 2));
        if (done) break;
      }
      if (head[0] === 0x1f && head[1] === 0x8b) {
        return mk('ok', 'the file still starts with the gzip signature — .geojson.gz layers decode as built');
      }
      const seen = head.length
        ? head.slice(0, 2).map(b => b.toString(16).padStart(2, '0')).join(' ')
        : 'nothing';
      return mk('fail',
        `the file starts with ${seen} instead of the gzip signature 1f 8b — a decompressing or rewriting proxy between the browser and the host would look like this, and stops every .geojson.gz layer from decoding`);
    } catch (err) {
      return mk('fail', `the file could not be read (${String(err)})`);
    } finally {
      void reader.cancel().catch(() => { /* stream already closed */ });
    }
  }),

  // ── Optional hosts: basemaps, weather imagery and the map chat. The map works without
  //    them, so a failure here is a warn.
  check('osm-tiles', 'OpenStreetMap tiles (optional basemap)', 'optional', async () => {
    const r = await imgProbe(tileUrl(OSM_TILE_URL));
    return mk(r.ok ? 'ok' : 'warn', r.detail);
  }),

  check('esri-aerial', 'Esri aerial imagery (optional basemap)', 'optional', async () => {
    const r = await imgProbe(tileUrl(AERIAL_TILE_URL));
    return mk(r.ok ? 'ok' : 'warn', r.detail);
  }),

  check('usgs-basemap', 'USGS imagery basemap (optional)', 'optional', async () => {
    const r = await imgProbe(tileUrl(USGS_AERIAL_TILE_URL));
    return mk(r.ok ? 'ok' : 'warn', r.detail);
  }),

  check('nexrad-radar', 'NEXRAD radar tiles (optional overlay)', 'optional', async () => {
    const r = await imgProbe(tileUrl(RADAR_TILE_URL));
    return mk(r.ok ? 'ok' : 'warn', r.detail);
  }),

  check('geomet-radar', 'Canadian GeoMet radar (optional overlay)', 'optional', async () => {
    const r = await imgProbe(GEOMET_PROBE_URL);
    return mk(r.ok ? 'ok' : 'warn', r.detail);
  }),

  check('terrain-tiles', '3D terrain and hillshade tiles (optional)', 'optional', async () => {
    const r = await imgProbe(tileUrl(TERRAIN_TILE_URL));
    return mk(r.ok ? 'ok' : 'warn', r.detail);
  }),

  // The line profile's elevation host: the ImageServer's service description (~11 KB).
  check('usgs-3dep', 'USGS 3DEP elevation (optional, line profile)', 'optional', () =>
    hostCheck(`${ELEVATION_3DEP_URL}?f=json`, 'warn')),

  check('moratorium-host', 'Data center moratoriums (moratoriums.wpptx.org, optional)', 'optional', () =>
    hostCheck(DATA.dc_moratoriums, 'warn', { method: 'HEAD' })),

  // The Grid Operations layer's host: a HEAD of PUDL's small BA code table.
  check('pudl', 'EIA-930 hourly data (PUDL, optional, Grid Operations)', 'optional', () =>
    hostCheck(`${PUDL_BASE_URL}core_eia__codes_balancing_authorities.parquet`, 'warn', { method: 'HEAD' })),

  // The map chat's host. A keyless GET of a 48-byte public count: no
  // Authorization header and nothing the visitor typed, so the probe works the
  // same whether or not a key is entered.
  check('openrouter', 'Map chat (OpenRouter, optional)', 'optional', () =>
    hostCheck(`${OPENROUTER_ORIGIN}/api/v1/models/count`, 'warn')),

  // The hosts the map chat's charts and canvases load libraries and fonts from,
  // inside their own sandboxed frame. A HEAD of one small pinned file each.
  ...CANVAS_PROBES.map(([id, label, url]) =>
    check(id, label, 'optional', () => hostCheck(url, 'warn', { method: 'HEAD' }))),

  // ── Live feed freshness: read from state, no refetch ──
  check('wildfire-live', 'Live wildfire feed', 'live', async () =>
    liveCheck(WILDFIRE_LIVE.sourceKey, WILDFIRE_LIVE.maxAgeMs)),

  check('nws-alerts', 'Live NWS alert feed', 'live', async () =>
    liveCheck(NWS_LIVE.sourceKey, NWS_LIVE.maxAgeMs)),

  // ODIN and weather keep their own snapshots rather than state.sourcesData,
  // so each reports its own age against its own cutoff.
  check('odin-outages', 'Live outage feed (ODIN)', 'live', async () =>
    snapshotCheck(odinFreshness())),

  check('weather-live', 'Live weather bake (GFS)', 'live', async () =>
    snapshotCheck(weatherFreshness())),
];

// ─── Runner ───────────────────────────────────────────────────────────────────

// Every check runs concurrently; onResult fires as each settles so rows can
// stream into the panel. A check that throws becomes a `fail` row — one bad
// check never takes down the run.
export function runDiagnostics(onResult: (r: DiagResult) => void): Promise<DiagResult[]> {
  return Promise.all(DIAG_CHECKS.map(async ({ id, label, group, run }) => {
    let outcome: DiagOutcome;
    try {
      outcome = await run();
    } catch (err) {
      outcome = mk('fail', `the check did not complete (${String(err)})`);
    }
    const r: DiagResult = { id, label, group, ...outcome };
    onResult(r);
    return r;
  }));
}

// ─── Report ───────────────────────────────────────────────────────────────────

// Shared with ui/ui-diagnostics.ts so the panel and the report can never list
// a different set of groups, or list them in a different order.
export const GROUP_TITLES: Record<DiagGroup, string> = {
  capability: 'Browser capabilities',
  required: 'Required hosts',
  optional: 'Optional hosts (the map works without these)',
  live: 'Live feed freshness',
};

export const GROUP_ORDER: DiagGroup[] = ['capability', 'required', 'optional', 'live'];

// Strips the value of any token= query parameter, and anything shaped like an
// OpenRouter key (sk-or-…; the chat never puts one in a URL or an error, this
// is a second guard). Applied to the whole report, so it covers probe URLs,
// recorded errors, and the page URL alike — including a `token=undefined`
// produced by a keyless build.
function redactTokens(text: string): string {
  return text.replace(/([?&]token=)[^&\s]*/gi, '$1REDACTED').replace(/sk-or-[\w-]+/g, 'sk-or-REDACTED');
}

const STATUS_TAG: Record<DiagStatus, string> = {
  ok: '[OK]  ',
  warn: '[WARN]',
  fail: '[FAIL]',
  skip: '[SKIP]',
};

const PREVIOUS: Record<PageLifecycle['previous'], string> = {
  pagehide: 'closed normally (pagehide)',
  'no-pagehide': 'stopped without pagehide (killed or discarded)',
  none: 'none',
};

/** How this page load started (recorded at boot, outside the error log, so it lights no badge). */
export function lifecycleLine(l: PageLifecycle): string {
  return `Page load: navigation ${l.navigation}, wasDiscarded ${l.wasDiscarded}, dev server ${l.dev}; previous page: ${PREVIOUS[l.previous]}`;
}

export function buildDiagReport(results: DiagResult[]): string {
  const lines: string[] = [
    'TransmissionMap diagnostics',
    `Generated: ${new Date().toISOString()}`,
    `Build: ${DIAG_ENV}`,
    `Page: ${location.href}`,
    `User agent: ${navigator.userAgent}`,
    lifecycleLine(pageLifecycle()),
    '',
    `Summary: ${(['fail', 'warn', 'ok', 'skip'] as DiagStatus[])
      .map(s => `${results.filter(r => r.status === s).length} ${s}`)
      .join(', ')}`,
  ];

  for (const group of GROUP_ORDER) {
    const rows = results.filter(r => r.group === group);
    if (!rows.length) continue;
    lines.push('', `── ${GROUP_TITLES[group]} ──`);
    for (const r of rows) lines.push(`${STATUS_TAG[r.status]} ${r.label}: ${r.detail}`);
  }

  const log = getDiagLog();
  lines.push('', `── Recorded runtime errors (${log.length}) ──`);
  if (!log.length) lines.push('none recorded this session');
  for (const e of log) lines.push(`${new Date(e.ts).toISOString()} [${e.source}] ${e.detail}`);

  return redactTokens(lines.join('\n'));
}
