// ─── A moment in Pacific time ───────────────────────────────────────────────
// "today 12:40", "Mon 21:15" within six days, else "Mon 6 Jul 21:15", with the year when it is not this year's;
// `zone` adds "PDT" or "PST". Days and years are Pacific ones, whatever the viewer's zone. English reads day then
// month; other languages keep their own order. Text that is not a date comes back as it is.
//
// Deps: src/i18n/index.js (t, getLocale).

import { t, getLocale } from '../../src/i18n/index.js';

const ZONE = 'America/Los_Angeles';
const SIX_DAYS_MS = 6 * 24 * 3_600_000;

const part = (opts: Intl.DateTimeFormatOptions, locale: string) =>
  new Intl.DateTimeFormat(locale, { timeZone: ZONE, ...opts });

function dayText(at: Date, withYear: boolean): string {
  const locale = getLocale();
  const opts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short', ...(withYear && { year: 'numeric' }) };
  if (locale !== 'en') return part(opts, locale).format(at);
  const of = Object.fromEntries(part(opts, 'en-US').formatToParts(at).map(p => [p.type, p.value]));
  return [of.weekday, of.day, of.month, of.year].filter(Boolean).join(' ');
}

const pacificYear = (when: Date) => part({ year: 'numeric' }, 'en-US').format(when);

export function fmtPacific(at: Date | string, now = new Date(), { zone = false } = {}): string {
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return String(at);
  let time = part({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, 'en-US').format(when);
  if (zone) time += ` ${part({ timeZoneName: 'short' }, 'en-US').formatToParts(when).find(p => p.type === 'timeZoneName')?.value}`;
  const date = part({ year: 'numeric', month: '2-digit', day: '2-digit' }, 'en-CA');
  if (date.format(when) === date.format(now)) return t('wf.today', { time });
  if (Math.abs(now.getTime() - when.getTime()) < SIX_DAYS_MS)
    return `${part({ weekday: 'short' }, getLocale()).format(when)} ${time}`;
  return `${dayText(when, pacificYear(when) !== pacificYear(now))} ${time}`;
}
