// ─── Live-feed age and status text ────────────────────────────────────────────
// Role: how old a pull is, the colour level that age gives a legend chip, and
//       which part of a feed is down, as short text for every live-feed
//       display. No DOM and no state; the words of relAge and feedIssue come
//       from the active locale.
// Used by: freshness-gate.ts (pullAgeMs, and the age in the stale modal),
//       live-staleness.ts, nws-zone-join.ts and layers/layer-data.ts (pullAgeMs),
//       odin-outages.ts, weather-live.ts, ui/ui-legends.ts and ui/wildfire-legend.ts
//       (legend age chips: pullAgeMs, chipLevel), diagnostics.ts (fmtAge, feedIssue).
// Deps: src/i18n (t) only. diagnostics.test.ts mocks the feed modules by path, so
//       this file imports none of them.

import { t } from '../../src/i18n/index.js';

// Age of a pull in ms. null: its time is missing, unreadable, or more than 10 min
// ahead of the reader's clock. From 0 to 10 min ahead: negative.
export function pullAgeMs(utc: string | null | undefined): number | null {
  const age = Date.now() - Date.parse(utc ?? '');
  return Number.isNaN(age) || age < -10 * 60_000 ? null : age;
}

// Colour level of a legend age chip. Up to and including freshMs is fresh, up to
// and including maxAgeMs (the feed's stale cutoff) is aging. null, an age that
// cannot be read, is stale. A degraded feed is never fresh.
export function chipLevel(ageMs: number | null, freshMs: number, maxAgeMs: number, degraded = false): 'fresh' | 'aging' | 'stale' {
  if (ageMs === null || ageMs > maxAgeMs) return 'stale';
  return ageMs > freshMs || degraded ? 'aging' : 'fresh';
}

// Age → short human string ("42m", "3h 5m", "2d 1h"). Shared by the stale-data
// modals (freshness-gate.ts) and diagnostics.ts.
export function fmtAge(ms: number): string {
  const totalMin = Math.round(ms / 60_000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h >= 24) { const d = Math.floor(h / 24); return `${d}d ${h % 24}h`; }
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

// Largest-unit-only variant ("42m", "3h", "2d") for the legend age chips,
// where every character widens the whole legend. Detail belongs in the title.
export function fmtAgeShort(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 60) return `${min}m`;
  const h = Math.round(min / 60);
  return h < 24 ? `${h}h` : `${Math.round(h / 24)}d`;
}

// The texts of a legend age chip: the short age and the pull time for its title.
export function relAge(tsIso: string): { short: string; abs: string } {
  const then = Date.parse(tsIso);
  if (Number.isNaN(then)) return { short: "", abs: "" };
  // Show the pull time in the viewer's local timezone (e.g. "Pulled Jun 28, 7:30 AM PDT").
  const abs = t("age.pulled", { time: new Date(then).toLocaleString(undefined, {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
  }) });
  const min = Math.max(0, Math.round((Date.now() - then) / 60000));
  // Compact on purpose — the chip widens the whole legend; the verbose pull
  // time lives in the title attribute.
  const short = min < 1 ? t("age.now") : fmtAgeShort(Date.now() - then);
  return { short, abs };
}

// " 3h" since a subfeed's last successful pull, "" when unknown. Shared by
// the legend age chips (ui-legends.ts) and any other per-feed status display.
export function downFor(lastOk: string | null | undefined): string {
  const t = lastOk ? Date.parse(lastOk) : NaN;
  return Number.isNaN(t) ? "" : ` ${fmtAgeShort(Date.now() - t)}`;
}

// Compact text for a degraded feed ("CA perim down 3h"), or null when ok.
// `feed` is one of the wildfire subfeed keys (perimeters_us, perimeters_ca,
// incidents, smoke); unrecognized keys fall back to the raw feed name.
export function feedIssue(feed: string, status: string, lastOk?: string | null): string | null {
  if (status === "ok") return null;
  const key = { perimeters_us: "feed.usPerim", perimeters_ca: "feed.caPerim",
                incidents: "feed.incidents", smoke: "feed.smoke" }[feed];
  const name = key ? t(key) : feed;
  const m = status.match(/^fallback-(\d+)d$/);
  return m ? `${name} ${t("age.old", { age: `${m[1]}d` })}` : t("age.feedDown", { name, age: downFor(lastOk) });
}
