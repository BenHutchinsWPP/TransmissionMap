// ─── Template params: the plain facts about what a template is given ──────────
// Role: the param names, the params a card keeps, and the limits, defaults and
//       modes, read by the tool schema, the validator, the drawer and chat
//       snapshot checks, the phrase parser and the gallery form. Constants and
//       types only; it imports nothing, so a snapshot check loads no template
//       code through it.
//
// Deps: none.

export const TEMPLATE_ARGS = ['template', 'layer', 'area', 'where', 'by', 'split', 'measure', 'time', 'top', 'buckets', 'title', 'mode', 'layer2', 'where2', 'within'] as const;
export type TemplateArg = typeof TEMPLATE_ARGS[number];
/** The params a card keeps: every argument but template and layer, which it holds beside them. */
export const KEPT_PARAMS: readonly string[] = TEMPLATE_ARGS.filter(k => k !== 'template' && k !== 'layer');
export const BUCKETS_MIN = 5, BUCKETS_MAX = 40, MAX_TITLE = 120;
export const TOP_MIN = 3, TOP_MAX = 30, TOP_DEFAULT = 10;
/** `within` (km): the bounds, and the default (10 mi). */
export const WITHIN_MIN = 0.1, WITHIN_MAX = 500, WITHIN_DEFAULT = 16.1;
export const MODES = ['additions', 'net'] as const;
export type TimelineMode = typeof MODES[number];
