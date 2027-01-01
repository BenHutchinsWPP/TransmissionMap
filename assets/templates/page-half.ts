// ─── Page half: what one archetype does on the page ──────────────────────────
// Role: the types of the seam between show-template.ts and a catalogue entry's
//       `page` loader (page/*.ts): the input a half reads, the parts it
//       changes, its title and its summary figures. Types only.
//
// Deps: types only — dataset-core.ts (ShapeOpts, ShapeRow, ShapeResult),
//       field-roles.ts (RoleField), area-filter.ts (AreaFilter), src/outcome.ts, county-overlay.ts (CountyLegend),
//       template-accepts.ts (ResolvedArgs), payload.ts, summary.ts (Figures).

import type { ShapeOpts, ShapeRow, ShapeResult } from '../query/dataset-core.js';
import type { RoleField } from '../../src/registry/field-roles.js';
import type { AreaFilter } from '../../src/registry/area-filter.js';
import type { Outcome } from '../../src/outcome.js';
import type { CountyLegend } from '../county-overlay.js';
import type { ResolvedArgs } from './template-accepts.js';
import type { TemplatePayload } from './payload.js';
import type { Figures } from './summary.js';

export interface PageInput {
  r: ResolvedArgs;
  /** The read the rows come from (the month read when there was one): scope, totals, measure, timeBin. */
  shaped: ShapeResult;
  /** Every row, its keys folded into legend buckets. */
  rows: readonly ShapeRow[];
  /** The features read, folded; points to 5 decimals. */
  features?: readonly GeoJSON.Feature[];
  byFields: readonly RoleField[];
  /** The legend folds' names so far (`value.<field>.<key>`), nothing else. */
  labels: Readonly<Record<string, string>>;
  /** `value.<field>.<code>` → each region's name; nothing for a field that is no area kind. A half takes
   *  this and the two functions below from here, never from their modules: those imports split the boot chunks. */
  regionNames: (field: string, codes: Iterable<string>) => Promise<Record<string, string>>;
  /** Reads a second layer (dataset-query.ts). */
  shapeRows: (layerId: string, o: ShapeOpts) => Promise<Outcome<ShapeResult>>;
  /** The US Area read beside a US-only `layer2`, or null (template-accepts.ts). */
  coverageArea: (layer: string, layer2: string) => AreaFilter | null;
  /** The card's title in the language of the call. */
  title: () => string;
}
export interface PageOverlay { colours: Record<string, string>; legend: () => CountyLegend }
/** What a half changes. A part left out keeps the shared path's own value. */
export interface PageParts {
  rows?: ShapeRow[];
  features?: GeoJSON.Feature[];
  centres?: TemplatePayload['centres'];
  /** The shared path adds the layer's credit and rounds the points. */
  second?: { layer: string; features: GeoJSON.Feature[] };
  totalOnce?: TemplatePayload['totalOnce'];
  labels?: Record<string, string>;
  colours?: Record<string, Record<string, string>>;
  /** The scope line instead of "whole layer" / "area". */
  coverage?: string;
  usOnly?: true;
  overlay?: PageOverlay;
}
/** Names in the current language; `fields` are the by fields' labels, in order. */
export interface TitleNames { layer: string; value: string; fields: readonly string[] }
export interface PageHalf {
  parts(x: PageInput): Promise<Outcome<PageParts>>;
  title?(r: ResolvedArgs, n: TitleNames): string;
  /** From the payload as sent (after capPayload). Replaces the group figures; a half that wants both spreads groupFigures(p). */
  figures?(p: TemplatePayload): Figures;
}
