// fmtPacific: its forms, and Pacific days and hours for a viewer whose own zone is another.
// Deps: ./pacific-time.js, src/i18n/index.js (setLocale).
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { fmtPacific } from './pacific-time.js';
import { setLocale } from '../../src/i18n/index.js';

const own = process.env.TZ;
beforeAll(() => {
  process.env.TZ = 'Asia/Tokyo';
  expect(new Date('2026-07-14T12:00:00Z').getTimezoneOffset()).toBe(-540);
});
afterAll(() => {
  if (own === undefined) delete process.env.TZ;
  else process.env.TZ = own;
});
afterEach(() => setLocale('en'));

const at = (iso: string, now: string, zone = false) => fmtPacific(iso, new Date(now), { zone });

describe('fmtPacific', () => {
  it('splits today from yesterday at Pacific midnight in July', () => {
    const now = '2026-07-15T07:30:00Z';
    expect(at('2026-07-15T06:50:00Z', now, true)).toBe('Tue 23:50 PDT');
    expect(at('2026-07-15T07:05:00Z', now, true)).toBe('today 00:05 PDT');
  });

  it('splits today from yesterday at Pacific midnight in January', () => {
    const now = '2027-01-13T08:30:00Z';
    expect(at('2027-01-13T07:50:00Z', now, true)).toBe('Tue 23:50 PST');
    expect(at('2027-01-13T08:05:00Z', now, true)).toBe('today 00:05 PST');
  });

  it('names the weekday within six days, then the day and month, then the year too', () => {
    const now = '2026-07-14T20:00:00Z';
    expect(at('2026-07-14T19:40:00Z', now)).toBe('today 12:40');
    expect(at('2026-07-14T04:15:00Z', now)).toBe('Mon 21:15');
    expect(at('2026-07-07T04:15:00Z', now)).toBe('Mon 6 Jul 21:15');
    expect(at('2026-07-07T04:15:00Z', now, true)).toBe('Mon 6 Jul 21:15 PDT');
    expect(at('2025-07-08T04:15:00Z', now)).toBe('Mon 7 Jul 2025 21:15');
    expect(at('2026-07-07T04:15:00Z', '2027-01-12T20:00:00Z', true)).toBe('Mon 6 Jul 2026 21:15 PDT');
  });

  it('takes the year from the Pacific calendar', () => {
    expect(at('2027-01-01T07:00:00Z', '2027-02-01T20:00:00Z')).toBe('Thu 31 Dec 2026 23:00');
    expect(at('2027-01-01T09:00:00Z', '2027-02-01T20:00:00Z')).toBe('Fri 1 Jan 01:00');
  });

  it('takes a Date as well as text', () => {
    expect(fmtPacific(new Date('2027-01-12T20:40:00Z'), new Date('2027-01-12T21:00:00Z'), { zone: true })).toBe('today 12:40 PST');
  });

  it('keeps another language\'s own order', () => {
    setLocale('fr');
    expect(at('2026-07-07T04:15:00Z', '2026-07-14T20:00:00Z')).toBe('lun. 6 juil. 21:15');
  });

  it('hands back text that is not a date', () => {
    for (const text of ['soon', '<img src=x onerror=alert(1)>']) expect(fmtPacific(text)).toBe(text);
  });
});
