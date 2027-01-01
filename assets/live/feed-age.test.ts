// The colour level of the live-feed age chips, at its exact edges.
import { describe, it, expect } from 'vitest';
import { chipLevel } from './feed-age.js';

const FRESH = 60 * 60_000, MAX = 6 * 60 * 60_000;

describe('chipLevel', () => {
  it('changes one millisecond past each limit', () => {
    expect([0, FRESH, FRESH + 1, MAX, MAX + 1].map(age => chipLevel(age, FRESH, MAX)))
      .toEqual(['fresh', 'fresh', 'aging', 'aging', 'stale']);
  });

  it('takes a pull time slightly ahead of the clock as fresh', () => {
    expect(chipLevel(-60_000, FRESH, MAX)).toBe('fresh');
  });

  it('takes an age that cannot be read as stale', () => {
    expect(chipLevel(null, FRESH, MAX)).toBe('stale');
  });

  it('never shows a degraded feed as fresh, and keeps a stale one stale', () => {
    expect([0, FRESH + 1, MAX + 1, null].map(age => chipLevel(age, FRESH, MAX, true)))
      .toEqual(['aging', 'aging', 'stale', 'stale']);
  });
});
