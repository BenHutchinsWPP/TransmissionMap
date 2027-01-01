# Adding a live layer

A **live layer** is one whose data changes on a timescale of minutes-to-hours
and is refetched by the browser while the map is open. This doc is the *delta*
on top of [`adding-a-layer.md`](adding-a-layer.md) — read that first for the
registry/builder/legend basics, then come back here for the parts a live layer
adds. The end-of-doc checklist is the definition of done.

Existing live layers, to copy from: **wildfire** (`wildfire-data.yml`),
**NWS alerts + ODIN outages** (`alerts-outages.yml` — two feeds, one workflow),
**NEXRAD radar** (no pipeline — see Shape B).

## Pick a shape first

| | **Shape A — baked feed** | **Shape B — direct external service** |
|---|---|---|
| Data path | GitHub Action → orphan `data` branch and the `live-wpptx-org` bucket (`live.wpptx.org`) → browser | browser → upstream server directly |
| Use when | upstream has no CORS, needs a key, is slow, needs merging/reprojecting, or you want *your* color ramp | upstream already serves CORS-clean tiles in a usable style |
| Example | `wildfire_live.geojson` | NEXRAD (`iem-nexrad`) + ECCC GeoMet radar WMS |
| Cost | a workflow + a fetch script | a URL in `constants.ts` |

Shape B is far cheaper — take it if it works. You lose control of the color
ramp and you can't reliably probe pixel values, so anything that needs a
legend swatch matching the raster, or a `RASTER_PROBES` readout, wants Shape A.

Everything under "Backend" below is Shape A only. **Both shapes** need
everything under "Frontend".

---

## Backend (Shape A only)

### 1. Fetch script — `scripts/fetch_<name>.py`

- Takes `-o <output path>`, writes that file atomically.
- **Must stamp `generated_utc`** (ISO-8601 Z, the *pull* time).
  - GeoJSON: on the first feature's properties, and on the FeatureCollection.
  - Non-GeoJSON (e.g. a raster): write a JSON sidecar carrying it.
- **If the upstream has its own valid time, stamp `valid_utc` too — and drive
  the age pill off _that_.** See the two-clocks rule below.
- If it merges several upstreams, stamp a `feed_status` map too
  (`{"perimeters_us": "ok", "smoke": "failed"}`). A successful pull with one
  dead upstream must not render as a calm day — the legend surfaces this.
  Alongside it, stamp a top-level `feed_last_ok` map (subfeed → ISO time of
  its last successful pull, the previous output's stamp after a failure) so the
  legend chip can show outage duration ("… down 3h").
  `geo_common.run_sub_feed()` runs one upstream and keeps its last good features
  after a bad pull; `geo_common.write_live_feed()` stamps the two maps and the
  top-level `generated_utc`, then writes the file atomically. The script itself
  stamps `generated_utc` on its features.
- Degrade, don't crash: an upstream that 500s should produce a stamped file
  with that feed marked failed, not an empty file.

### 2. Workflow — `.github/workflows/<name>.yml`

Do not write the body. Call the reusable one:

```yaml
concurrency:
  group: data-branch          # ← see below. NOT optional.
  cancel-in-progress: false

jobs:
  fetch:
    uses: ./.github/workflows/data-feed.yml
    permissions: { contents: write }
    secrets: inherit
    with:
      scripts: scripts/fetch_<name>.py
      outputs: data/layers/<name>.geojson
      endpoints: https://upstream.example.gov   # pre-flight connectivity check
      requirements: ""                          # a hashed requirements file on main, only if the script needs deps
```

Three things that are easy to miss:

- **`concurrency: group: data-branch` is shared across every live workflow.**
  They all force-push the same orphan branch. Two groups means two runs check
  out the same tip and the second `--force-with-lease` is correctly rejected.
  One group, or you get random red runs.
- **The script is read from `origin/main`, not the checked-out `data` ref.**
  It must be merged to main before the workflow can run.
- **Triggers**: primary is `workflow_dispatch` fired by cron-job.org at the
  real cadence. The `schedule:` cron in the file is *disaster insurance* only
  — sparse, so that if cron-job.org dies the feed still refreshes inside the
  kill-switch window instead of silently going stale forever.

`scripts`/`outputs` are whitespace-separated parallel lists — `data-feed.yml`
passes each output to its script's `-o` and `git add`s them all. A feed that
emits **several files** (e.g. a raster: image + `.i16.gz` LUT + `.json` meta)
needs its output to be the **directory** they all land in; the script derives
its filenames from it. `git add <dir>` stages the lot and the
`git diff --cached --quiet` no-op check still works.

`data-feed.yml` uploads a feed's outputs to the `live-wpptx-org` bucket after the
push, at the same path, through `scripts/r2_upload.sh`. A new file extension needs a
Content-Type rule there.

A new fast-cadence feed (~10 min) should usually join `alerts-outages.yml`
(append to its lists) rather than get its own workflow: one cron-job.org
dispatch, one queue slot in the `data-branch` group. Multi-script runs are
failure-isolated — scripts run in parallel with per-attempt timeouts, and
whatever succeeded is pushed before the job reports a failure — but the
caller's insurance `schedule:` must satisfy the *tightest* co-located feed's
staleness window. A feed with its own cadence (hourly wildfire, 6-hourly
weather) keeps its own workflow.

### 3. Orphan-branch bootstrap (once, by hand)

The `data` branch already exists. Just seed your file:

```sh
git checkout data
mkdir -p data/layers
echo '{"type":"FeatureCollection","features":[]}' > data/layers/<name>.geojson
git add data/layers/<name>.geojson
git commit -m "init: <name> data"
git push origin data
git checkout main
```

`data-feed.yml` amends one rolling commit and force-pushes, so the branch never
grows history — steady-state repo cost is one copy of the file.

---

## Frontend

### 4. `assets/constants.ts`

Add the URL to `DATA`. Live feeds are served from `live.wpptx.org` behind
`LIVE_ORIGIN`; the baked pipeline layers from `data.wpptx.org` behind
`DATA_ORIGIN`. In dev both origins are empty, so local dev reads a file
you generated by running the fetch script by hand:

```ts
<name>: LIVE_ORIGIN + "data/layers/<name>.geojson",
```

Keep the path a double-quoted `"data/layers/…"` literal —
`scripts/validate_build.py` scrapes those. Getting the origin wrong is silent:
it 404s only in prod.

### 5. `src/registry/conditions.ts`

Normal `LayerDef`, plus:

```ts
live: true,           // marks it as a live feed
```

Claim a unique `urlCode` — see [`url-state.md`](url-state.md).

### 6. Legend age pill

Every live layer shows how old its data is. In `index.html`, inside the
legend title:

```html
<span class="legend-age" id="<name>Age"></span>
```

Then wire it in `assets/ui/ui-legends.ts` (see the "Live-data age readout"
block). If the feed has a `feed_status` map, add the chip → upstream mapping to
`CHIP_FEEDS` so a degraded upstream is visible.

The chip's colour is `chipLevel(pullAgeMs(utc), freshMs, maxAgeMs, degraded)`
(`assets/live/feed-age.ts`). Its stale edge is the feed's kill-switch cutoff:
pass the exported config's `maxAgeMs` (`<NAME>_LIVE.maxAgeMs`, step 7), never a
literal, so the chip turns red exactly when the kill switch fires. `relAge(utc)`
gives the chip's text and the pull time for its title.

#### Two clocks: pull time vs valid time

A live feed has **two** ages and they are not the same number:

| | meaning | stamp |
|---|---|---|
| **Pull age** | when *we* fetched the file | `generated_utc` |
| **Valid age** | the moment the data actually *describes* | `valid_utc` |

**Show the user whichever one answers "how out-of-date is what I'm looking
at?"** — and be careful, because that is usually valid age.

- **Snapshot feeds** (wildfire perimeters, NWS alerts, ODIN outages): the
  upstream *is* the current state, so pull age is valid age. `generated_utc`
  alone is fine.
- **Model/analysis fields** (temperature): the product has its own valid hour
  and publishes *late*. RTMA lands ~50–60 min after the hour it describes, so a
  file pulled ten seconds ago can hold a 1–2 h old analysis.

This is not hypothetical. The temperature layer originally reported pull age,
and a chip reading **"pulled 12m ago"** was painting Reno at 81 °F — a value
that had been correct 95 minutes earlier, before a gust front dropped the
station 4 °C in six minutes. The pipeline was accurate to 0.2 °F; the *label*
was the bug. Render valid time explicitly, and say how old it is:

> `valid 6:00 PM PDT · 1h old`

Measure staleness (`maxAgeMs`) against `valid_utc` too — not the pull.

### 7. Refresh + staleness kill-switch

For a GeoJSON feed, don't hand-roll this. Use the shared factory:

```ts
// assets/live/<name>-staleness.ts
import { initLiveStaleness, type LiveStalenessConfig } from './live-staleness.js';
import { staleDialog } from './stale-dialog.js';

export const <NAME>_LIVE: LiveStalenessConfig = {
  sourceKey: '<registry id>',
  layerIds:  ['<registry id>'],
  dataUrl:   () => DATA.<name>,
  refreshMs: 15 * 60_000,
  maxAgeMs:  6 * 60 * 60_000,
  dialogId: '<name>StaleDialog', ageElId: '<name>StaleAge',
  reenableId: '…', dismissId: '…',
};

export function init<Name>Staleness() {
  staleDialog({ ...<NAME>_LIVE, feed: '<name>' });   // builds the modal before the factory looks up its ids
  initLiveStaleness(<NAME>_LIVE);
}
```

Export the config: the legend chip (step 6) and `assets/diagnostics.ts` read
its `maxAgeMs`. `layerIds` must list every registry layer on the source — add
the config to `LIVE_CONFIGS` in `assets/live/live-staleness.test.ts`, which checks
that and the dialog ids.

It auto-refetches on an interval and on return-to-page (mobile browsers freeze
background timers) — through `pollWhileVisible()` in `assets/live/live-poll.ts` — and when the page wakes
(shown again, or a sleeping computer back with the page visible) the held data's age is judged right after that
request. When the data is older than `maxAgeMs`, or carries no readable `generated_utc`, the feed's freshness gate
(`assets/live/freshness-gate.ts`) empties the source at once and asks the feed. A fresh answer is drawn; with an old
or failed answer, or none within 10 s, it **auto-hides every layer on that source** and shows a blocking modal until
the user explicitly accepts the risk. A pull that lands that old, with the feed not being asked, hides them at once.
While a layer the gate hid is still off, the feed stays polled, and a fresh pull brings that layer back and closes the
modal. It stays off when the user has switched it since, when a view was applied (Reset, Undo, a story, a link), or when
another layer of its `exclusiveGroup` is on. Code that switches layers off for a view of its own without `applyView()`
also calls `setLayerVisibility(id, false, false)` for those already off, as `assets/ui/wildfire-open.ts` does.
The held features stay in `state.sourcesData`, so tables and age chips still read them. Switching a loaded layer back
on also asks the feed at once. Anything that draws the pull from somewhere other than the source hooks in through
the config's `clear` and `draw`. `staleDialog()` (`assets/live/stale-dialog.ts`) builds the
`<dialog>`; add `stale.<name>.title`, `.body1` (with the `<strong id="<name>StaleAge">`
element) and `.body2` to every locale, and the feed to `StaleDialogCfg['feed']` and to `ORDER` in `stale-dialog.ts`.

The factory does `setData` on a `GeoJSONSource`. **A raster or feature-state
feed can't use it** — write your own fetch, but drive it with the same poll
loop, so it also refreshes the moment a tab comes back:

```ts
import { pollWhileVisible } from './live-poll.js';

pollWhileVisible({ intervalMs: 10 * 60_000, active: isVisible, run: refetch });
```

`run` keeps its own in-flight guard; `active` is "is the layer on?", so a
hidden layer never polls. A feed with its own fetch behind a gate passes
`active: () => gate.pollActive()`, which also covers a layer waiting to return, and
`onWake: () => gate.check()`, so a woken page judges the held pull right after
the request goes out. Pick the staleness response by risk:

- **Safety-relevant** (outages): use the gate, `freshnessGate()`
  (`assets/live/freshness-gate.ts`) — not painted past `maxAgeMs`, layers
  switched off, stale modal until the user accepts the risk or fresh data brings
  the layers back. The feed gives it
  four hooks: `held` (the pull it holds, with its time), `clear` (take it off the
  map and keep it), `draw` (paint it) and `ask` (send a request, or join the one
  in flight). It asks `mayDraw()` before every paint and calls `settled()`
  when a request ends. `odin-outages.ts` is the example.
- **Cosmetic** (a temperature field): copy `weather-live.ts` — keep painting,
  turn the age chip red, console warning only. There's no "wrong evacuation
  decision" risk from a stale temperature field.

A Shape B tile feed polls the same way — see `assets/live/nexrad-radar.ts`, which
also refreshes when its layer is switched on.

### 8. Raster only — hover value readout

A baked-color raster can't be probed for its underlying value, so the pixel
readout rides on a **sidecar LUT**: a flat, gzipped `.i16.gz` grid of scaled integers plus
a `.json` of `{ dims, bbox, scale }`. See `nlr_wind_100m_lut` /
`usgs_seismic_pga_lut` in `constants.ts`, and `RASTER_PROBES` +
`ensureRasterLut` in `assets/raster-probes.ts`. The fetch script emits the LUT
alongside the image; the ramp used to bake the color and the ramp shown in the
legend must be the same one.

### ⚠ The coupling nobody sees

`maxAgeMs` **must be larger than the worst-case gap between successful runs** —
i.e. the insurance `schedule:` cron interval, not the cron-job.org cadence.
Tighten one without the other and the map silently disables the layer and
throws a modal at every visitor. If you change either, change both.

---

## Checklist

Backend (Shape A):

- [ ] `scripts/fetch_<name>.py` — writes atomically, stamps `generated_utc`
- [ ] Stamps `valid_utc` if the upstream has its own valid time, and the age pill uses it
- [ ] Degrades gracefully on upstream failure; stamps `feed_status` if multi-source
- [ ] `.github/workflows/<name>.yml` calls `data-feed.yml`
- [ ] `concurrency: group: data-branch`
- [ ] Sparse `schedule:` cron as insurance; cron-job.org set up as primary
- [ ] Orphan `data` branch seeded with the file
- [ ] Script merged to `main` (workflow reads it from `origin/main`)

Frontend (both shapes):

- [ ] `DATA` entry in `assets/constants.ts` (`LIVE_ORIGIN`, not `DATA_ORIGIN`)
- [ ] Registry entry with `live: true`, unique `urlCode`
- [ ] Layer builder in `assets/layers/map-layers-conditions.ts`, added in `add-all-layers.ts`
- [ ] Legend + age pill (`<span class="legend-age" id="…Age">`), wired in `ui-legends.ts`
- [ ] Chip's stale edge reads the config's `maxAgeMs`, not a literal
- [ ] Refresh loop: `initLiveStaleness(<NAME>_LIVE)` for GeoJSON, `pollWhileVisible()` (`assets/live/live-poll.ts`) around your own fetch otherwise
- [ ] `stale.<name>.*` strings in every locale and `staleDialog()` called from the feed's init (GeoJSON feeds)
- [ ] `layerIds` lists every registry layer on the source (config added to `LIVE_CONFIGS` in `live-staleness.test.ts`)
- [ ] Raster only: `.i16.gz` LUT + `.json` meta emitted, wired into `RASTER_PROBES`
- [ ] `maxAgeMs` > worst-case cron gap
- [ ] Source + licence + attribution in `docs/data-sources.md` and `docs/layers/<name>.md`
- [ ] `npm run typecheck`; `npm test` if you touched tested modules
