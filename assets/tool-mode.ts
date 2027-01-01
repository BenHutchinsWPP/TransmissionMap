// ─── Tool mutual-exclusion mediator ───────────────────────────────────────────
// Neutral module breaking the measure ↔ user-data-draw cycle. Each tool assigns
// its own hook here (measure, draw/edit, route endpoint pick, map selection); the other tool calls it without a direct import.
// No imports → no cycle. Assignment happens in initMeasure / initDraw, when a route pick starts,
// and when the lazy select-tool.ts loads.

export const toolHooks = {
  deactivateMeasure: () => {},
  exitEdit: () => {},
  deactivateRoutePick: () => {},
  deactivateSelect: () => {},
};
