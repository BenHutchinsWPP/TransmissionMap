# HIFLD Transmission Lines

HIFLD transmission line segments (US, 69–765 kV).

## Source

| | |
|---|---|
| **Provider** | DHS / CISA — Homeland Infrastructure Foundation-Level Data (HIFLD) |
| **Origin** | Oak Ridge NL (ORNL), Los Alamos NL (LANL), Idaho NL (INL), NGA |
| **License** | Public domain — US federal work, [17 U.S.C. § 105](https://www.law.cornell.edu/uscode/text/17/105) |
| **Attribution** | "HIFLD / DHS CISA" |
| **Download origin** | [SeerAI HIFLD Archive](https://source.coop/repositories/seerai/hifld/description/) (source.coop), GeoParquet — **manually placed** at `data/raw/hifld/transmission_lines.parquet` |
| **Served** | `data/layers/hifld_transmission_lines.pmtiles` — PMTiles, zoom 2–11 |
| **Built by** | `extract_hifld_lines.py` → `data/build/transmission_hifld.gpkg` → `tippecanoe -l hifld_transmission_lines` |
| **Stable id** | `ID`, the publisher ID (string, promoted); see [pipeline.md § Stable ids](../pipeline.md#stable-ids) |
| **Region tags** | `states`, `counties`, `ba`, `nerc`, by `make region-tags` — [pipeline.md § Region tags](../pipeline.md#region-tags-scriptsregion_joinpy) |

> The HIFLD Open portal closed September 16, 2025; datasets have been archived by third parties.
> The SeerAI parquet includes lines down to 69 kV.

## Download pack

`hifld-transmission-lines.zip` — `hifld-transmission-lines.geojson` · `hifld-transmission-lines.csv` · `hifld-transmission-lines.md` · `disclaimer.txt`

## Processing

- **Selected:** all line segments from the SeerAI parquet (~94,600 raw features in source)
- **Row filter:** none on output
- **Column repair:** `VAL_DATE` is a corrupted int32 in the SeerAI parquet → **null-coerced**
- **Columns kept:** `ID`, `VOLTAGE`, `VOLT_CLASS`, `TYPE`, `STATUS`, `OWNER`, `SUB_1`,
  `SUB_2`, `INFERRED`, `VAL_DATE`, plus the region tags `states`, `counties`, `ba`, `nerc`

## Fields

_Counts approximate, from the SeerAI HIFLD archive snapshot (`transmission_lines.parquet`)._

| Field | % filled | Example values |
|---|---:|---|
| `ID` | 100% | `141176` (HIFLD object ID) |
| `VOLTAGE` | 100% | 115 (21k), 138 (14k), 230 (7.1k), 161 (4.5k), 345 (2.5k), 500 (795), 765 (46) |
| `VOLT_CLASS` | 100% | `100-161`, `220-287`, `345`, `500`, `735 And Above` |
| `TYPE` | 100% | "AC; OVERHEAD" (50k), "OVERHEAD" (1.4k), "AC; UNDERGROUND" (281), "DC; OVERHEAD" (5). UNDERGROUND drives dashed rendering + Line placement filter |
| `STATUS` | 100% | "IN SERVICE" (41k), "NOT AVAILABLE" (11k), "INACTIVE" (53), "UNDER CONSTRUCTION" (11), "PROPOSED" (1) |
| `OWNER` | 100% | "MIDWEST ENERGY INC", "WHEAT BELT PUBLIC POWER DIST" |
| `SUB_1`, `SUB_2` | 100% | Terminal substation names. Mostly `UNKNOWN######` / `TAP######` placeholders |
| `INFERRED` | 100% | `N` / `Y` — whether geometry was inferred by HIFLD |
| `VAL_DATE` | 100% | "2014-12-16" — last validation date |

## Caveats

- `SUB_1` / `SUB_2` are dominated by HIFLD's internal placeholders (`UNKNOWN`, `TAP`,
  `DEADEND`, `RISER`, with or without a number). Use them only after filtering those.
- A line is called `SUB_1 → SUB_2` when both ends are real names, else by its `OWNER`
  (`NOT AVAILABLE`, `N/A` and a bare number count as none): the popup title, the click picker, Line tools and
  My Data copies (`src/registry/feature-name.ts`). Search lists the owner.
- SeerAI `SUB_1`/`SUB_2` names are noisier than the original HIFLD export.
- Validation dates run through June 2021.

## Line tools

Exact lengths, copies with full geometry, the fault locator and the elevation profile read this
layer's line GeoParquet (`make line-parquet`, dev-only): see
[../line-tools.md](../line-tools.md) and [../pipeline.md](../pipeline.md) § *Line geometry*.
