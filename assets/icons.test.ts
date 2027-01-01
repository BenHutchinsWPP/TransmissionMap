// @vitest-environment jsdom
// The wildfire state icons (icons.ts FIRE_ICON_DEFS): shape alone tells the five
// apart, and the Fire: Incidents icons keep their drawings.
import { describe, it, expect } from 'vitest';
import { ICON_SVG } from './icons.js';

const NAMES = ['wildfire-changed', 'wildfire-same', 'wildfire-nodata', 'wildfire-gone', 'wildfire-plain'];
const ORANGE = '#ea580c';
const DARK = '#0f172a';

function parse(name: string): Element {
  const doc = new DOMParser().parseFromString(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${ICON_SVG[name]}</svg>`, 'image/svg+xml');
  expect(doc.querySelector('parsererror'), name).toBeNull();
  return doc.documentElement;
}

/** The dark ring's stroke width. */
const ringWidth = (name: string) =>
  Number(parse(name).querySelector(`circle[stroke="${DARK}"]`)?.getAttribute('stroke-width'));

describe('wildfire state icons', () => {
  it('are five different drawings, each valid SVG', () => {
    for (const n of NAMES) expect(parse(n).querySelector('path'), n).not.toBeNull();
    expect(new Set(NAMES.map(n => ICON_SVG[n])).size).toBe(5);
  });

  it('only "no newer data" is dashed', () => {
    expect(NAMES.filter(n => ICON_SVG[n].includes('stroke-dasharray'))).toEqual(['wildfire-nodata']);
  });

  it('the dashes close the ring with 6 to 8 equal gaps', () => {
    const ring = parse('wildfire-nodata').querySelector('[stroke-dasharray]')!;
    const [dash, gap] = ring.getAttribute('stroke-dasharray')!.split(' ').map(Number);
    const gaps = 2 * Math.PI * Number(ring.getAttribute('r')) / (dash + gap);
    expect(Math.abs(gaps - Math.round(gaps))).toBeLessThan(0.01);
    expect(Math.round(gaps)).toBeGreaterThanOrEqual(6);
    expect(Math.round(gaps)).toBeLessThanOrEqual(8);
  });

  it('only "no longer listed" lacks the orange flame', () => {
    expect(NAMES.filter(n => !ICON_SVG[n].includes(ORANGE))).toEqual(['wildfire-gone']);
  });

  it('only the bare flame has no circle', () => {
    expect(NAMES.filter(n => !parse(n).querySelector('circle'))).toEqual(['wildfire-plain']);
  });

  it('the changed ring is at least 1 unit heavier than the unchanged one', () => {
    expect(ringWidth('wildfire-same')).toBeGreaterThanOrEqual(1);
    expect(ringWidth('wildfire-changed') - ringWidth('wildfire-same')).toBeGreaterThanOrEqual(1);
  });

  it('every ring and its halo stay inside the 24 x 24 box', () => {
    for (const n of NAMES) for (const c of parse(n).querySelectorAll('circle')) {
      const reach = Number(c.getAttribute('r')) + Number(c.getAttribute('stroke-width') ?? 0) / 2;
      expect(reach, n).toBeLessThanOrEqual(12);
    }
  });

  it('leaves the Fire: Incidents icons as they are', () => {
    const flame = (fill: string) => `<path d="M12 2C9 6 5 9 5 15a7 7 0 0 0 14 0c0-4-2-7-5-10 0 3-1 5-3 6 1-3 1-6 1-9z" fill="${fill}" stroke="#fff" stroke-width="1.2" stroke-linejoin="round"/>`;
    expect(ICON_SVG['fire-incident-low']).toBe(flame('#cc0000'));
    expect(ICON_SVG['fire-incident-high']).toBe(flame('#f1c40f'));
    expect(ICON_SVG['fire-incident-full']).toBe(flame('#2ecc71'));
  });
});
