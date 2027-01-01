// The years of the fire history rows and outlines, which scripts/build_wildfire_history_lines.py cuts (YEARS,
// RECENT_LAST): MTBS up to HISTORY_MTBS_LAST, NIFC after it, preliminary. HISTORY_SPAN holds them as the variables of
// the translated sentences. Pure data, no imports.

export const HISTORY_FIRST = 1984;
export const HISTORY_MTBS_LAST = 2024;
export const HISTORY_LAST = 2026;

export const HISTORY_SPAN = { first: HISTORY_FIRST, last: HISTORY_LAST, from: HISTORY_MTBS_LAST + 1 };
