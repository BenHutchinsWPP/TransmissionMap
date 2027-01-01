# Map selection tool

Draw a rectangle or a lasso on the map to select the features in it.

## Opening it

Press **Select** in the top bar, beside Measure (between 641 and 900 px wide the button is its icon alone). At
640 px wide or less, or 500 px tall or less, use **Tools ▸ Select**.

A card opens on the map with Rectangle / Lasso, Touching / Inside, a layer list and a status line. Rectangle is armed:
drag with one finger or the left button. The wheel and two fingers still zoom, and cancel a drag under way. After a
selection the next drag pans the map; press Rectangle or Lasso to draw again. A lasso closes from its last point to its
first, and an overshoot or a figure of eight leaves no hole.

Opening the card leaves Measure, edit mode and a route endpoint pick. Starting any of those closes the card. Closing
the card keeps the selection.

## Touching and Inside

- **Touching** (the default): any part of the feature lies in the shape, or the shape lies in the polygon.
- **Inside:** all of the feature lies in the shape.

A point is the same under both.

## Which layers and features take part

- A layer takes part when it is on, draws features at this zoom, and has a field schema and stable ids. The layer list
  offers **All shown layers** or one of them. My Data, linked services, rasters and basemap features take no part.
- A layer's features are those the map draws now: legend filters, `where`, Area, zoom tiers and the current selection
  all count. Under an isolating selection, a layer it lists offers only its selected features. Data centers inside a
  cluster bubble are picked too.

## Precision

The shape is tested against the geometry **as drawn at this zoom**, about a screen pixel. A GeoJSON layer is read from
its loaded data; a tiled layer from the loaded tiles. A rectangle on a turned or tilted map selects what it covers on
screen. Near the horizon of a steep tilt the shape is approximate, and on the globe a shape around a pole misses what is
inside it.

Two gaps on tiled layers:

- A feature with a part in a tile that is not loaded, or dropped from a crowded tile at a low zoom, can count as inside.
- A feature the tiles leave out at this zoom is not found.

While tiles are still loading the tool waits; if they do not arrive it asks for the shape again. Moving the map or
switching a layer while a shape is read drops that read.

## The cap

A selection holds up to 500 features over all layers (`MAX_SELECTION_IDS`, `src/registry/view-validate.ts`), the number
a link carries. When a shape holds more, nothing is selected, the earlier selection stays, and the card says how many
were found. A layer that cannot be read, or whose source has not loaded, is named on the card; the others still answer.

## The result

A shape replaces the app's one selection: the layer panel's Selection row (chip), one Undo step, and the link (`sel`,
`docs/url-state.md`) all follow it. The mode stays as it was, or starts as Keep, which hides nothing. The card shows the
selection whatever set it (a link, the table, Undo).

Each layer has a row with its count and:

- **Copy IDs:** one a line, `way/123` for an OSM layer, else the stored id.
- **Show in table**.
- **Copy to My Data:** shown where the layer has a copy. It copies the rows in view, under the copy limits
  (`docs/line-tools.md` § *Copy*). When a tiled layer has fewer rows in view than selected ids, the row says how many.

Below the rows: **Show only these** (switches Isolate and Keep), **Zoom to selection** and **Clear selection**.

While the card is open the selected features carry the yellow highlight (rings on points). A table row's highlight
takes its place until the selection changes.

## Esc

Esc cancels a drag, else disarms the shape, else closes the card. An open menu or dialog, the drawer and text fields
keep their own Esc.

## Not included

Adding to or removing from a selection with modifier keys or per row; My Data and linked-service features; selecting by
an existing polygon, buffer or radius; an Inside check against the full geometry files; drawing a shape by keyboard (the
table's check boxes are the keyboard way); a chat tool, map API call or link parameter for the shape.

## Code

| File | Holds |
|---|---|
| `assets/query/shape-pick.ts` | the outline, the lng/lat rings and world copies, touches / inside for one piece |
| `assets/query/area-pick.ts` | combines the pieces per id over the chosen layers |
| `assets/query/dataset-query.ts` | `drawnPieces`, `pickableLayers` |
| `assets/map-input.ts` | `captureMapDrag` |
| `assets/ui/select-tool.ts`, `select-tool.css` | the card, drawing, commit, highlight; a lazy chunk |
| `assets/ui/select-results.ts` | the result rows and actions |
| `assets/highlights.ts` | the `select` highlight owner |
| `assets/ui/ui-menubar.ts`, `assets/tool-mode.ts` | the button and menu item; `deactivateSelect` |

## Footguns

### Map selection tool (the Select button)

- A tiled feature arrives in pieces: combine per id (any piece for Touching, all for Inside). Do not reuse the
  one-row-per-id read the table uses.
- There is one selection (`state.sel`), committed through `commitSelection()`. The card holds no list of ids.
- A new pointer tool calls `toolHooks.deactivateSelect()` when it starts. View mode must not call it: opening the card
  leaves edit mode that way.
- Keep `select-tool.ts` out of the boot bundle (`assets/lazy-chunks.test.ts`).

## Checklist for changes

- [ ] `npm run typecheck` and `npm test`
- [ ] New text has a key in every file of `src/i18n/locales/`
- [ ] This page matches what the card does
- [ ] On a screen: rectangle and lasso, Touching and Inside, a phone-sized window; on a real phone, one finger draws and
  two zoom
