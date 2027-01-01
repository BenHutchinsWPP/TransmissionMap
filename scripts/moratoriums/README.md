# Data center moratorium pipeline

Builds the `dc-moratoriums` layer (see [`docs/layers/dc-moratoriums.md`](../../docs/layers/dc-moratoriums.md))
and refreshes it every week. Two parts:

| Part | Where | What it does |
|---|---|---|
| Build | `build*.py`, `sync.py`, `rebuild.sh` | Turns the Moratorium Nation snapshot plus TransmissionMap research CSVs into the four published files |
| Weekly refresh | `refresh/`, `.github/workflows/moratorium-refresh.yml` | Searches for new and changed measures, verifies each against its source page, rebuilds, and publishes to `data-moratoriums`: a direct commit by default, or a pull request to review first |

The map reads the published files from the root of the `data-moratoriums`
branch. Each weekly run commits there directly, with the week's report as the
commit message, so a week goes live without review and is undone with
`git revert` followed by a `rebuild_only` dispatch. Dispatching with `publish: pull_request` opens a pull request
instead, and merging it publishes to the branch; a `rebuild_only` dispatch then uploads
the merged `dc_moratoriums.geojson` to the R2 bucket. Every run uploads the branch tip, so any
push to `data-moratoriums` made outside a run, and a failed upload, reach the map with the next run or a `rebuild_only` dispatch.

## Directory layout

Every script takes `--work WORK` (env `DCM_WORK`), `--dataset DATASET` and
`--build BUILD`.

| Name | Default | Holds |
|---|---|---|
| `WORK/inputs/` | | `research/`, `additions.csv`, `state_additions.csv`, `territories/`, `county_names.csv`, `upstream.sha`, `upstream_as_of`, `refresh_state.json`, `refresh_ledger.json` |
| `WORK/upstream` | | Moratorium Nation clone at the commit in `inputs/upstream.sha` |
| `WORK/census` | | `cb_2023_us_{county,place,cousub}_500k.zip` (Census cartographic boundaries) |
| `DATASET` | `WORK/dataset` | Published files: `README.md`, `moratoriums.csv`, `events.csv` (append-only), `dc_moratoriums.geojson`. On the runner this is the `data-moratoriums` checkout root |
| `BUILD` | `WORK/build` | Intermediates and logs: upstream-schema `moratoriums.csv`, `research_additions.csv`, `state_actions.csv`, `qa_research.csv`, `logs/`, `run_report.json`, `pr_body.md` |

`rebuild.sh` runs `build.py`, `build_research.py`, `build_state.py`, `sync.py`
and `build_layer.py` in that order. `build_territories.py` is a one-off that
writes `inputs/territories/{retail,ba}.geojson.gz` from HIFLD and EIA sources
(needs `pyarrow`); `rebuild.sh` does not run it.

## `data-moratoriums` branch

```
README.md  moratoriums.csv  events.csv  dc_moratoriums.geojson     published (what the map reads)
inputs/
  research/2026-10-07/{,pass2/,pass3/}     the first research passes
  research/weekly/<date>/                  one folder per refresh run (CSVs + notes.md)
  additions.csv  state_additions.csv
  territories/{retail,ba}.geojson.gz       pre-simplified service areas
  county_names.csv                         county_fips,state,county_name
  upstream.sha                             pinned Moratorium Nation commit
  upstream_as_of                           that snapshot's date (build.py's TODAY, for expiry status)
  refresh_state.json                       row id -> last_queried: rotates follow-up checks and starts each row's search window
  refresh_ledger.json                      what later runs remember (refresh/ledger.py): rejected claims, pages read,
                                           refusing hosts, discovery query dates; entries kept 180 days
```

The branch has real history. `events.csv` is only ever appended to, and the
workflow checks that the base file is a byte prefix of the new one.

## Weekly workflow

`.github/workflows/moratorium-refresh.yml` runs on the 1st and 15th of each
month at 09:23 UTC and on
`workflow_dispatch`. The YAML must be on `main` for either to work.

| `mode` | What happens |
|---|---|
| `research` (schedule default) | Live Brave search, model extraction, quote check, rebuild, publish |
| `dry_run` | Fixture search and stub model in a temporary copy; prints the PR body; no push. `research` falls back to this, with a notice, when a search or model key is missing |
| `rebuild_only` | No search, no model. With no refresh PR open it rebuilds as of the geojson's own `generated_utc` and must show no diff (the reproducibility check); with one open it rebuilds as of the run date and force-pushes `refresh/weekly` |

Dispatch inputs: `mode`; `publish` (`direct`, the default and what the
schedule uses, commits to `data-moratoriums`; `pull_request` opens or updates
the rolling refresh PR); `max_requests` (Brave request cap, default 220);
`models` (optional `triage,escalation,review` model ids, blank parts keep the
default; sets `DCM_TRIAGE_MODEL`, `DCM_ESCALATION_MODEL` and `DCM_REVIEW_MODEL`).

Pipeline per run: seed pages and planned queries, search, fetch, extract,
verify, review, write `inputs/research/weekly/<date>/`, rebuild, publish check,
publish. Discovery queries and the seed pages search from the previous run's date
(the latest earlier weekly folder) less two days, so no day between runs goes
unsearched; with no earlier run they reach back 18 days. A follow-up query
searches from the row's last check, the later of its `last_verified` and its
`last_queried` in `refresh_state.json`, less the same two days, and at most
90 days back, so a row searched last run is not searched over the same days
again. Three models split the work:

| Role | Default | What it does |
|---|---|---|
| Triage | Claude Haiku 5.5 | Reads every fetched page and fills the extraction schema |
| Escalation | Claude Sonnet 5.5 | Re-reads a page when an item that would change the dataset (a new measure, or a change that moves a tracked row) has confidence below 0.7, or is a ban, a utility measure or a change to an upstream row; a page that only confirms a tracked row is not re-read |
| Review | Claude Opus 5.5 | Judges each change before it is written (below) |

Before review, an item must quote the page (at least 40 characters, found in
the full fetched text) and name its jurisdiction as whole words in the page's
opening or within 1,500 characters of the quote. The review model's page
excerpt is centred on the quote, located the same way the quote check finds it.

Review (`refresh/review.py`, `refresh/prompts/review.md`): every new row and
every change to a tracked row first passes code checks (a new state-level
measure the dataset already holds; a change whose page names a different level
of government than the row it changes), then the review model reads the
tracked row, the proposed values, the quote, the page around it and the
state's other measures, and accepts it or names what fails: a different place,
a duplicate, something proposed rather than done, an unsupported or vaguer
date, a wrong status, not a qualifying measure, or a weak source overriding a
specific one. A rejected change is not written: it is listed with its reasons
under "Rejected in review" in the report and in that run's `notes.md`. A
change the model could not review (error, refusal, wall clock or cap) is
rejected too. A new measure the reading model rated below 0.6 confidence is
rejected without a model call, unless a later page of the run reports the same
measure at 0.6 or above with dates and a status that agree: the row and its
review are then built from that page, the first page stays as a further source,
and a date only the first page gave, or gave more precisely, becomes a lead.
When that later page says the measure replaces a tracked moratorium, the
replacement is written, as when the page is read first. A change the review model rejected is recorded
in `inputs/refresh_ledger.json` with the sha of its page; the same change from
the same page is rejected again on later runs with the first run's reasons and
no model call (and is not escalated), while a page whose text changed is
reviewed afresh. Two rules apply before review: a `pending`
measure gets no end date, and a change never replaces a tracked date with a
vaguer form of it.

The publish check (`refresh/pr.py check`) compares the rebuilt files with the
`data-moratoriums` tip and stops the run, before any push, when a header
changed, `events.csv` lost history, `moratoriums.csv` rows or geojson features
fell by more than 2% (`MAX_SHRINK`), or an upstream `nm-` row disappeared. A
deliberate cut that large (many `DROP` lines at once, or a pin bump that
retires upstream rows) is rebuilt and committed by hand instead.

A direct publish is a plain push, so it never overwrites a `data-moratoriums`
that moved during the run (a DROP edit, a pin bump, a local rebuild). When the
push is rejected that way, the workflow resets the checkout to the new tip,
puts back this run's own inputs (its weekly folder, `refresh_state.json`,
`refresh_ledger.json`), rebuilds, runs the publish check again and pushes
once more (`pr.py rebase`); a second rejection fails the run.

A run uses one UTC date for `--as-of`, the weekly folder and the branch name,
and replaces that date's weekly folder, so the workflow refuses a second
`research` run on a date `data-moratoriums` already has; run it again the next
UTC day.

In `pull_request` mode, one rolling branch, `refresh/weekly`, is reset to the
`data-moratoriums` tip each run. If a refresh PR is open its weekly folders are carried over first,
and the run fails if the PR changed anything outside `inputs/research/weekly/`
or the four published files, since a rebuild would overwrite it. A closed PR is
not carried over. Because carried-over rows are re-synced each run, their
`events.csv` `recorded_at` is the latest run's date.

### Secrets and settings

The workflow has three jobs. `plan` (no token) decides the mode from the
dispatch inputs, the schedule and whether each key is set, and the UTC run
date. `research` (read-only token: `contents: read`, `pull-requests: read`)
holds the search, model and contact secrets, runs the carry-over and
`run.py`, and uploads only what `run.py` wrote: `run_report.json`,
`inputs/refresh_state.json`, `inputs/refresh_ledger.json` and
`inputs/research/weekly/<run date>/`. `publish` (`contents: write`,
`pull-requests: write`, environment `moratoriums-publish`) runs on a fresh VM
with fresh checkouts, none of the research secrets and no research job
output: it works the mode out again, requires the run date to be today or
yesterday (UTC), and checks the artifact as untrusted input
(`refresh/artifact.py`, whose header lists every rule) before copying it in. A retry on a moved tip checks the hand-off again
against the new tip. The hand-off is named for the run attempt, so re-running
publish alone needs research re-run too. It downloads Census itself, then
rebuilds, checks and publishes. Report and row text in the PR body and commit
message is defanged (`pr.py`: no mentions, entities, issue references, autolinks,
links other than the source links, images, HTML, code spans or table-cell breaks). `rebuild_only` runs `publish`
alone; `dry_run` ends in `research`.

| Name | Where | Job | Needed for |
|---|---|---|---|
| `BRAVE_API_KEY` | Actions secret | `research` (`plan`, `publish`: set or not) | Search (`research`) |
| `ANTHROPIC_API_KEY` or `OPENROUTER_API_KEY` | Actions secret | `research` (`plan`, `publish`: set or not) | Model extraction; Anthropic is used when both are set |
| `DCM_CONTACT` | Actions secret, optional | `research` | E-mail added to the fetcher's User-Agent on SEC requests only (every request names the repo URL). SEC EDGAR's full-text search requires an e-mail address, so set one for the SEC seed pages to be read |
| `moratoriums-publish` | Settings > Environments, deployment branches: `main` only | `publish` | The job that holds the write token; a run dispatched from another branch cannot publish |
| Allow GitHub Actions to create and approve pull requests | Settings > Actions > General > Workflow permissions | `publish` | Opening the PR (a 403 from `gh` names this setting) |

Set a spend cap on each provider key (Brave, OpenRouter, Anthropic) in the
provider's console; the run's own caps (below) bound one run, the provider
cap bounds a leaked key.

Python is 3.12 with exact pins in `requirements-refresh.txt`, installed with
`--require-hashes`, so dependencies are pinned too; the file's header says how
to regenerate the hashes. Bump the pins together, then dispatch `rebuild_only`
and confirm no diff. The unit tests stay stdlib-only.

The workflow's third-party actions are pinned to commit SHAs. No checkout
keeps the job token: only the steps that push `data-moratoriums` or
`refresh/weekly` receive it, in their own environment, and those steps are in
the `publish` job, which never fetches or parses web pages.

### Caps and cost

| Cap | Value (`refresh/config.py`, override with `DCM_<NAME>`) |
|---|---|
| Brave requests (retries count) | 220: planned shares of pending 80, expiring 50, utilities 20, rotating no-end-date 30, discovery 20 reserved (6 of them `data center moratorium <State>` for the less covered half of the states by rows per county, `discovery_state_queries`; the fixed queries take the rest; both rotate, longest unsearched first, from the ledger's `discovery` dates); the rest is retry slack |
| Pages fetched | 300 (`max_pages`), of which 60 (`discovery_pages`) are kept for discovery hits: follow-up queries stop when seeds and follow-ups fill the rest, and slots discovery leaves unused go back to follow-ups |
| Extraction calls / escalation calls | 400 / 40 (`max_llm_calls`, `max_escalation_calls`) |
| Review calls | 60 (`max_review_calls`); a change past the cap is rejected unreviewed |
| Job timeout | 120 minutes; fetch and model calls run 4 at a time; a rate limit (HTTP 429) is retried 5 times, honouring `Retry-After` |

Known pages (`inputs/refresh_ledger.json`, `pages`): every page a run reads is
recorded with the sha of its text, the tracked rows it was read for, and
whether it gave a claim or was a further source of one. A later run does not send a page to the model again
when its text and rows are unchanged and it gave no claim, and does not fetch
one at all (nor give it a page slot) once it has given no claim two runs
running, until 90 days after its last read. A page wanted for a tracked row it
was not read for is always read, and a pending or soon-expiring row's pages
are always fetched, since that is when a council page is updated in place. The report's `ledger` counts both skips.

Seed pages that gave no cited URL three runs running (fetch failures
included) are paused, listed as `paused` in `notes.md`, and tried again 90
days after their last try (`seeds` in the ledger). The report's Seed pages
line counts pages read, failed, paused and the cited URLs kept.

A search hit is fetched only when its title or snippet has one of the
extraction keywords (moratorium, data center, ban, pause, ...) and, for a
follow-up query, names the row it was searched for (whole words, so "Ada"
is not "Canada"); a discovery hit needs the keyword only. A host that
answered every fetch with HTTP 403 is recorded in the ledger (`hosts`) and
its hits are not fetched for 30 days, then tried again. The report's `hits`
counts both.

Every run publishes a commit, because `refresh_state.json` and `notes.md`
change on every run even when nothing new is found. A run stops cleanly at any
cap, including a 90-minute wall clock (`wall_clock_minutes`): searches,
fetches and extraction stop 10 minutes (`review_minutes`) earlier so the review
always has time, and the cap is listed under "Caps hit" in the report. A
follow-up row is stamped in `refresh_state.json` only when its pages were
read: one a cap left unread, or whose fetch failed in a way that may pass
(timeout, network error, HTTP 408, 429 or 5xx), or that drew an extraction
error or a refusal, keeps the row due for the next run. A 403 or 404 does
not hold the row. Brave
bills about $5 per 1,000 requests against a monthly credit, so a full run is
about $1.10 and the two runs a month use about 440 requests. Model cost
depends on the pages found: the first run (2026-10-09, Sonnet reading pages
and Opus escalating, no review) cost $4.12; with Haiku reading pages and Opus
only reviewing, a run is estimated at $1.50 to $2. The report and job summary
show tokens (including cache reads) and an estimated cost from the prices in
`config.py`.

## Reviewing a week

A direct run's report is its commit message on `data-moratoriums` (and
`pr_body.md` in the run's artifact); a pull-request run puts it in the PR body.

1. Read the report: new rows on the map, updated rows (each event with its old and new value), changes rejected in review with their reasons, QA flags, territory warnings, fetch rate, caps hit, cost.
2. Open each source link for the rows. Every new row, and every tracked row a refresh changed, is marked unconfirmed; a new row carries its quote in its notes. To confirm one, add an `updates.csv` line `<file>,<id>,confirmed,,<YYYY-MM-DD>` (the research row's id, the date you checked it) under `inputs/research/weekly/` and rebuild as in step 4.
3. Read `inputs/research/weekly/<date>/notes.md`: leads that failed verification (page unreadable, quote not found, no county), changes rejected in review, seed-page results, and a per-state line of leads, new measures and rejections. Promote a lead or a rejected change by adding a row to that week's CSVs, citing a page.
4. To reject a row, add an `updates.csv` line with `field=DROP` for its id (columns `file,id,field,old,new,source_urls,source_quality,notes`; `file` is the CSV it came from), or delete the row, under `inputs/research/weekly/`: on `data-moratoriums` for a direct run (then rebuild locally with `rebuild.sh` and commit the regenerated files), or in the PR branch then dispatch `mode=rebuild_only`. Do not edit the published CSVs or geojson by hand; the rebuild regenerates them. A dropped row stays dropped: when a later run finds the same measure (same place, type and adoption year) or the same upstream change again, it becomes a `dropped by a reviewer` lead, not a new row. To take back a whole direct week, `git revert` its commit, then dispatch `rebuild_only`.
5. For a pull request, merge it. The map serves the new files from `data-moratoriums`.

## Moving the Moratorium Nation pin

`inputs/upstream.sha` (on `data-moratoriums`) names the upstream commit the
workflow clones, and `inputs/upstream_as_of` beside it is the date of that
snapshot, which `build.py` uses as `TODAY` to infer upstream row status. Change
both in one pull request to `data-moratoriums`, so the sha and its date always
merge together. Then dispatch `rebuild_only` and review the expected diff.
When `upstream_as_of` is absent, `build.py` logs a line and uses 2026-10-03,
the date of the first pin. Upstream column changes fail the build loudly
before any PR opens.

## Model probe

With a key in the environment, `PYTHONPATH=scripts python -m moratoriums.refresh.llm --probe --provider anthropic --out <dir>`
(or `--provider openrouter`) sends one small request and writes the raw reply to `probe_<provider>.json`.
After checking it holds no secrets, it can replace `refresh/fixtures/<provider>_response.json`, which the
parser tests read.

## Local use

```bash
bash scripts/moratoriums/rebuild.sh --work <WORK> --dataset <DATASET> --build <BUILD> [--as-of YYYY-MM-DD]
make test-pipeline
```

`rebuild.sh` needs `WORK/inputs`, `WORK/upstream` and `WORK/census` in place
and `--as-of` defaults to today (UTC). `python -m moratoriums.refresh.run`
runs with `PYTHONPATH=scripts`; `--mode dry_run` uses the fixtures and a stub
model, with no network. `make test-pipeline` runs the stdlib unit tests,
including `scripts/test_dcm_*.py`.

## Footguns

### Moratorium layer data / twice-monthly refresh

- the workflow YAML must be on `main` to run at all; scheduled runs commit straight to `data-moratoriums` (no review; undo a run with `git revert`) — reject a row with an `updates.csv` `DROP` line and a rebuild, never by editing the published CSVs; move the pin in one `data-moratoriums` PR changing `inputs/upstream.sha` and `inputs/upstream_as_of` together
