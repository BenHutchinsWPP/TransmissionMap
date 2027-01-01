# Weather Forecast

**Live weather fields** worldwide — temperature, wind, humidity, dew point, cloud cover, and pressure — rebuilt every ~3 hours. Panel group: **Conditions**. Continuous raster; each variable has its own hover readout, formatted to the display units chosen in File ▸ Settings (see [settings.md](../settings.md)); humidity and cloud cover are always %. Internally stored in SI units (Celsius, m/s, %, mb) at 0.25° resolution; displayed at upsampled 2× finer resolution (0.125°) as a lossy WebP.

## Source

| | |
|---|---|
| **Provider** | [NOAA/NCEP GFS](https://registry.opendata.aws/noaa-gfs-bdp-pds/) 0.25° via AWS Open Data anonymous mirror (bucket `noaa-gfs-bdp-pds`) |
| **Dataset** | GFS 0.25°; forecast cycles: 00, 06, 12, 18 UTC (published ~3.5–4.5 h after cycle time); hourly output steps f000–f120 |
| **Coverage** | Global 0.25° grid; map display spans −180…180, −85…85 (the display raster is warped to Web Mercator) |
| **Variables** | 2 m temperature (`2t`), 2 m dew point (`2d`), 10 m u-wind (`10u`), 10 m v-wind (`10v`), 10 m gust wind (`10fg`), total cloud cover (`tcc`), mean sea level pressure (`msl`) |
| **Vintage** | Live forecast — each cycle (00/06/12/18 UTC) is published ~3.5–4.5 h after cycle time; the base step is the hour nearest "now". Three stamps: `run_utc` (model cycle — the age chip text), `valid_utc` (the forecast valid time — shown on the timebar) and `generated_utc` (when we pulled the cycle — the stale check and chip coloring). |
| **License** | **Public domain** — US government work, 17 U.S.C. § 105. No API key required. |
| **Attribution** | NOAA/NCEP GFS (courtesy credit; no attribution required) |
| **Served** | Per-variable rasters: `<var>.webp` (2× cubic-upsampled display), `<var>.i16.gz` (native 0.25° int16 LUT, SI×10, nodata −32768, gzipped) · Per non-base time-slider step: `<var>_<step>h.webp`, `<var>_<step>h.i16.gz`, `wind_uv_<step>h.png` · Plus: `wind_uv.png` (u/v offset-encoded for particle animation), `meta.json` (run/step/valid/generated times + feed status + `steps`, shared across all variables) — on the orphan **`data`** branch |
| **Built by** | `scripts/fetch_weather_live.py`, run every ~3 h by `.github/workflows/weather-data.yml` |
| **Download origin** | AWS S3 bucket `noaa-gfs-bdp-pds`: `s3://noaa-gfs-bdp-pds/gfs.{YYYYMMDD}/{HH}/atmos/` · Per-variable GRIBs fetched via HTTP range-request from the anonymous mirror (no key). |

## Download pack

No download pack. This is a live feed rebuilt every ~3 h — a frozen ZIP would be wrong
within the hour. GFS is freely accessible via AWS Open Data at
`https://registry.opendata.aws/noaa-gfs-bdp-pds/` (no key, public domain). Or take the pre-built served files from the `data` branch.

## Processing

`scripts/fetch_weather_live.py` (per-variable, ~2–5 s each; uses `eccodes` + `numpy` +
`scipy` + `pillow`, all pip-installable on a bare runner):

- **GRIB fetch:** The script queries the AWS S3 bucket via HTTP range-requests to fetch
  each variable's GRIB record. It reads only the bytes needed — no full file download.
  Data arrives in GFS native grid (0.25°).
- **Per-variable processing:** Each variable (temp, wind, humidity, pressure, etc.) is
  decoded from GRIB to a float array and converted to display-domain SI units (°C for
  temp/dew point, m/s for wind, % for cloud, mb for pressure). Relative humidity is
  derived from 2 m temperature and dew point using the Magnus formula.
- **Int16 LUT:** Raw SI values are packed as `int16 = round(value × 10)` on the native
  0.25° grid, with nodata set to **−32768**. Saved as gzipped `.i16.gz` binary —
  the browser fetches the grid whole, with no range-request path as the tiles have.
  (Scaling by 10 keeps single-decimal precision for hover readout without floats.)
- **Display image:** The global field, cropped to −85…85° latitude, is upsampled **2× with
  cubic resampling** on the native lat/lon grid (~0.125°, ~14 km), then colorized using the
  per-variable `RAMP` in the script, which **must stay identical to the matching ramp in
  `src/colors/ramps.ts`** (each file carries a comment pointing at the other). The
  colorized rows are then resampled to Web Mercator spacing so the lon/lat-cornered image
  registers on the map. Saved as lossy WEBP (q85), served as MapLibre **`image` sources**.
- **Wind particle animation:** For u/v winds, additionally exports `wind_uv.png` at native
  0.25° — u in R, v in G, each clamped to [−40, 40] m/s and linearly scaled onto 0…255
  (`uv_min`/`uv_max` in `meta.json`); alpha 0 marks nodata. It feeds the lazy-loaded
  particle animation in `assets/live/weather-particles.ts`.
- **Metadata sidecar:** A shared `meta.json` carries:
  - `run_utc` / `step` (forecast cycle and output step)
  - `valid_utc` (the time the forecast describes)
  - `generated_utc` (when we fetched it)
  - `feed_status` (per-variable `"ok"` / `"failed"` map, e.g. `{"temp":"ok","wind":"failed"}`)
  - `vars` (per-variable `{width, height, bbox, scale, nodata, units}`; wind also carries `uv_min`/`uv_max`)
  - `steps` (the time-slider list `[{step, valid_utc, suffix}]`)
- **Degrades, never crashes:** a failed GRIB fetch marks that variable `"failed"` in
  `feed_status` and leaves its previous output files in place; variables whose inputs
  all succeeded still publish, and a forecast step needs only the inputs of those
  variables. When no variable could be baked, only `feed_status` changes, so the 12 h
  check keeps counting from the last real pull. The script exits 0 when it baked at least one
  variable. When it baked none it exits 1 after writing `feed_status`, so the workflow tries
  again; an unexpected error also exits 1 and leaves `meta.json` as it was. The search for a
  cycle asks for no older one after `SELECT_BUDGET_S`, so three tries on a host that does not
  answer end within the job's time limit and `feed_status` is still pushed. The age chip surfaces
  both a stale bake (>12 h) and per-variable feed failures. A view that uses a failed
  variable (Temp & Wind uses wind too) shows the base step only, without the time slider.
  In the browser, a picture or wind field that fails to load is left blank, the chip says
  that variable is down, and the load is retried each minute.

## Cadence and staleness

### The map shows the latest forecast available

NOAA/NCEP publishes forecast cycles **~3.5–4.5 h after the cycle time** (e.g., the 00 UTC
cycle lands around 03:30–04:30 UTC). Each cycle spans 120+ hours ahead at hourly steps
f000–f120. The layer therefore stamps **three clocks**:

| Stamp | Meaning |
|---|---|
| `run_utc` | when NOAA ran the model cycle — **this is what the age chip text shows** (`run 5h ago`) |
| `generated_utc` | when the workflow pulled/processed the cycle — what the stale check and the chip's fresh/aging/stale coloring watch |
| `valid_utc` | the forecast valid time per step — shown on the timebar label, not the chip |

The age chip text reads `run_utc` (fallback: `generated_utc` if a pre-run_utc
meta is ever served) — e.g. `run 5h ago`; with neither stamp (no usable bake on
record) it names only the variables that are down, in red; the pull clock + model run cycle
ride in the hover title. A healthy feed always shows a run 4–10.5 h old
(publication lag + up to 6 h between cycles), which is why the chip's
**coloring** stays on `generated_utc`: run age can't distinguish a healthy
feed from a dead one. The scrubbed step's valid time lives on the timebar
label.

| | |
|---|---|
| Upstream cadence | NOAA/NCEP GFS 00/06/12/18 UTC cycles, published ~3.5–4.5 h after cycle time, hourly steps f000–f120 |
| Primary trigger | `workflow_dispatch`, fired **every 3 h** (`:22`) by cron-job.org |
| Insurance cron | `schedule: 48 */6 * * *` — **6 h**, disaster insurance if cron-job.org dies |
| Frontend poll | 10 min while the layer is on, and at once on return to the tab (at most once per 60 s; `assets/live/live-poll.ts`) — the ~300 B meta JSON only; raster reload only when `generated_utc` moves. A refetch keeps a scrubbed timebar where the user left it |
| Now-tracking | 60 s tick: a display parked on the auto-selected step advances to the step nearest wall-clock "now" (flip lands at half past the hour); a scrubbed-away position or running playback is never touched |
| Stale threshold | **12 h** (`MAX_AGE_MS` in `assets/live/weather-live.ts`) — must stay **larger than the 6 h insurance cron**. Change one, change the other. |
| On stale | Console warning + red age chip. **No blocking modal** — a stale forecast is advisory, not a safety call like a fire perimeter. The layer keeps displaying. |

## Raster values

**Temperature** — pixel value = 2 m air temperature. Displayed in the preferred temperature unit (°F by default).

| Quantity | Typical range | Notes |
|---|---|---|
| Temperature | −30 … 45 °C | Ramp clips outside this range to end colors. Legend ends follow the unit preference (−22 … 113+ °F by default). |
| Wind speed | 0 … 30+ m/s | 10 m wind; displayed in the preferred speed unit (mph by default). |
| Wind gust | 0 … 30+ m/s | 10 m gust wind; displayed in the preferred speed unit (mph by default). |
| Relative humidity | 0 … 100 % | Derived from temperature and dew point (Magnus). |
| Dew point | −40 … 30 °C | 2 m dew point; shares the temperature ramp and unit preference. |
| Cloud cover | 0 … 100 % | Total cloud cover (0 = clear, 100 = overcast). |
| Pressure | 960 … 1050+ mb | Mean sea level pressure; typically 950–1020 mb. Displayed in mb or inHg by preference. |

**Temp & Wind** — combined view: the temperature wash (same raster and ramp as
Temperature) with the wind particle animation drawn on top; no extra baked
files. The cursor bubble reports both values (Temperature + Wind lines).

**Windstream** — flow-only view: the wind particle animation and hover cursor
(both borrowed from Wind's baked files) with no color wash — the map shows
only the moving flow lines over the basemap. No extra baked files.

## Caveats

- **Forecast model, not observations.** GFS is a forecast model. Values are
  predictions, not thermometer/anemometer readings at your cursor. For current conditions,
  refer to official NWS (US) or ECCC (Canada) products.
- **Upsampled display.** Native resolution 0.25° (~28 km); displayed at 2× cubic upsampling
  (~14 km). Fine detail is interpolation, not forecast detail — terrain-driven local gradients
  are smoothed. The factor is 2 rather than 4 to keep the worldwide frame a
  reasonable size.
- Public domain — no attribution required, though a courtesy credit to NOAA/NCEP GFS is appreciated.
