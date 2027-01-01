# Map Experiences — guided grid stories

> *Read this before adding or editing a curated map view. The one thing you
> must not skip: **a legend filter only narrows layers that are already on**, so
> every filter in a preset needs its base layers in `layersOn` or the story
> renders an empty map. `experiences.test.ts` enforces that for fuel.*

An **experience** is a hand-built view of the map — camera, layers, filters,
basemap, 3D — paired with a short narrative explaining the engineering behind
it. Users reach them from `File ▸ Experiences` or from a `?exp=<slug>` link.

## The four files

| File | Role |
|---|---|
| `src/registry/experiences.ts` | The catalogue. Pure data, no side effects, no MapLibre. |
| `src/registry/experiences.test.ts` | Validates every id, bucket and basemap code against the live registry. |
| `assets/experiences.ts` | Runtime controller: renders a preset as `UrlStateData` — the shape a shared link parses to — hands it to `view-state.ts`'s `applyView()`, tracks the active story. No DOM. |
| `assets/ui/ui-experiences.ts` | Gallery dialog + floating story card. Lazy chunk. |

The last two are reached only by dynamic `import()` — from `ui-menubar.ts` on
the File-menu click, and from `ui.ts` when the hash carries `exp` — which keeps
the narratives out of the initial bundle.

## Applying a preset

A preset reaches the map in the same shape a shared link parses to, so a story
and a pasted link restore a view identically:

1. `experienceUrlState(preset)` renders the preset's `state` as `UrlStateData`
   — the codec's `defaultView()` with the preset's fields laid over it.
2. `applyExperience()` hands that to `applyView()` (`assets/view-state.ts`),
   along with the camera, which travels beside the view rather than inside it.
   `applyView()` is the one path a whole view takes onto a **live** map — the
   Reset button is `applyView({})`. A cold boot is the other path: `ui.ts`
   calls `readUrlState()` (`assets/url-state.ts`), which hands the parsed hash
   to `seedView()` before the map is built, and `initMap()` renders from it —
   its load handler paints the link's `where`/`style` with `paintLinkedView()`.

> **The silent footgun: a new field on `MapExperience.state` has to be
> representable in the link.** A preset that can't be written to the URL is a
> story whose link shows a different map. Every plain view setting
> (`src/registry/view-settings.ts`) is already a preset field, and
> `experienceUrlState()` copies the ones a preset names, so a new setting needs
> no story code. Any other new field needs parse/format in
> `assets/url-state-codec.ts` (see [url-state.md](url-state.md)) and a line in
> `experienceUrlState()`. `assets/experiences.test.ts` § 1 round-trips every
> catalogue entry through the codec and fails on a field the codec can't carry.

An entry does not pair `terrain3d` with `projection: 'globe'`;
`src/registry/experiences.test.ts` checks it.

A preset may also carry `where` (field conditions) and `style` (opacity / size /
colour overrides), both keyed by registry layer id — the link's `vx` param (see
[url-state.md](url-state.md)) — and `area`, the map-wide Area filter
(`{ kind: 'ba', codes: ['ERCO'] }`, the link's `af` param; kinds and codes in
`src/registry/area-filter.ts`) — and `sel`, a selection of features
(`{ mode: 'isolate' | 'keep', ids: { 'eia-generators': ['1:1'] } }`, the link's
`vx` `sel` section). `isolate` draws only the listed features of each listed
layer; `keep` draws them on top of what the filters show. The ids are each
layer's stable ids (`data.id`, read with `featureId()` in
`assets/feature-id.ts`): a number on an OSM or native-id layer, at most 500 in
all. Like every other field they are replaced wholesale, so the next story or
Reset clears them. A layer an area cannot reach (a boundary or raster layer)
draws whole and its panel row says so.

`applyView(data, camera)`, in order:

1. Resolve `data` over `defaultView()`. The codec omits any value that equals
   its default, so a field the incoming view wants at its default is simply
   absent from `data`; resolving supplies it. This is also why a story leaves
   the next one clean — nothing carries over.
2. Write the state-only fields (filters, gen mode, MW, year, colour-by modes,
   smoke opacity, region), then `switchBasemap()`, `switchProjection()`,
   `setWeatherVar()`, `setNriHazard()`.
3. `setLayerVisibility()` for each layer whose visibility changes — every `off`
   first, then every `on`, so a layer losing its map layers never races one
   claiming them. `setLayerVisibility()` ticks the panel checkbox and emits
   `layer:visibility`, which `weather-live.ts` and `nws-zone-join.ts` follow,
   so a programmatic switch reaches them the same way a click does.
4. `setTerrain3d()` / `setBuildings3d()` / `setHillshade()` where they change.
5. `repaintView()`: `applySmokeOpacity()`, `applyAllFilters()` (which also
   applies the view's `where` conditions), `applyAllGenModes()`, then
   `applyAllStyles()` — the `style` overrides and the colour-by modes. Cold boot runs the same function from
   `map.ts`'s load handler via `paintLinkedView()`. A style key the map cannot
   take (colour on an icon layer) is removed from the view and recorded in the
   Diagnostics log; on cold boot it is also counted in the link's
   dropped-settings notice.
6. `emit('view:applied')` — `assets/ui/panel-mirror.ts` repaints every panel
   control from state (rebuilding the layer rows only when the region or
   language changed) and `ui.ts` rebuilds the legends — then
   `emit('url:write')`.
7. Camera last: `flyTo` (or `jumpTo` for a cold deep link — there is nothing
   to fly from).

`applyExperience()` wraps this with story bookkeeping: `map.stop()` (cancels
whatever the last `flyTo` is still easing), `endExperienceLink()` up
front so the apply's own `url:write` can't be read as the reader editing their
way out of the story being replaced, then the steps above, then
`beginExperience(id)` once the view is live, so the next write records the
pristine snapshot. Both live in `assets/experience-link.ts`.

It **hides** a live layer rather than shutting its feed down: `live-staleness.ts`
gates its refetch on the source existing, not on visibility, so once a story has
switched a live layer on that poller runs for the rest of the session.

## Pristine vs. edited

The active story's id is `activeExperienceId()` (`assets/experience-link.ts`).
`writeUrlState()` hands the param string it is about to write to `noteUrlWrite()`,
which compares it against the pristine snapshot the preset left behind. Matching means the view is still the story, and
`exp` goes on the link. Differing means the reader has edited it: the story card
swaps in a *Modified view — click to restore* badge and `exp` drops off the link.
The camera is outside that comparison, so panning inside a story keeps the link
on the story. See [url-state.md](url-state.md).

Anything that changes a shared param *without the reader asking for it* must call
`rebaselineExperience()` (`assets/experience-link.ts`) first, or the diff reads it as an
edit and the story is falsely marked modified. Callers today: the stale-feed
kill switch in `freshness-gate.ts`, the `lang:changed`
subscription in `url-state.ts`, and the region dropdown's click handler in
`assets/ui/ui.ts`.

## Adding an experience — checklist

```
[ ] Add the entry to EXPERIENCES in src/registry/experiences.ts
[ ] Use REAL layer ids — copy them from src/registry/*.ts, not from memory
[ ] Every legendFilters / layerFilters entry has its base layers in layersOn
[ ] legendFilters values are bucket ids ("hydro"), not URL codes ("h")
[ ] Aerial stories stay at or under AERIAL_MAX_ZOOM
[ ] Category is one of ExperienceCategory and appears in EXPERIENCE_CATEGORY_ORDER
[ ] 2–4 takeaways; keywords for anything the title doesn't already say
[ ] A new MapExperience.state field other than a plain view setting is
    representable in assets/url-state-codec.ts (parseUrlState/formatUrlState) and
    copied in experienceUrlState() — a field the codec doesn't know reaches the
    map from the catalogue but never reaches a shared link; experiences.test.ts
    round-trips every preset through the codec and fails when one appears
[ ] terrain3d is not paired with projection: 'globe'
[ ] An area (state.area) names a kind and codes from src/registry/area-filter.ts;
    its layers are in layersOn, and a layer the area cannot reach is expected to
    draw whole
[ ] A selection (state.sel) uses each layer's stable ids as featureId() returns
    them (numbers on OSM and native-id layers), ≤ 500 in all, on dataset layers
    that are in layersOn
[ ] npm test — experiences.test.ts checks the above against the live registry
```

Nothing else needs touching: the gallery groups by category, derives its
"3D Terrain" / "Live Data" / "Aerial" badges from the preset and the layer
registry, and the story card counts `Story n of N` from the array length.
