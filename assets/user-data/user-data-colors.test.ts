// The colour a drawing's list swatch shows: plain CSS colours pass unchanged,
// any other stored value gives way to the next valid one or the default.
import { describe, it, expect } from 'vitest';
import { drawnFeatureColor } from './user-data-colors.js';

const DEFAULT = '#f97316';
const INJECTION = 'red;position:fixed;background-image:url(https://x.test/a)';
const colorOf = (properties: GeoJSON.GeoJsonProperties) =>
  drawnFeatureColor({ type: 'Feature', properties, geometry: { type: 'Point', coordinates: [0, 0] } });

describe('drawnFeatureColor', () => {
  it.each(['#f97316', '#abc', 'red', 'rgb(1, 2, 3)', 'hsla(10,20%,30%,.5)', 'hsl(120deg 50% 50%)'])(
    'keeps %s', c => { expect(colorOf({ color: c })).toBe(c); });

  it.each([INJECTION, 'url(https://x.test/a)', 'rgb(1,2,3);position:fixed', '', 7, { a: 1 }, null])(
    'gives the default for %j', c => { expect(colorOf({ color: c })).toBe(DEFAULT); });

  it('takes the first valid of color, stroke and marker-color', () => {
    expect(colorOf({ color: INJECTION, stroke: '#123456', 'marker-color': '#abcdef' })).toBe('#123456');
    expect(colorOf({ color: INJECTION, stroke: 5, 'marker-color': '#abcdef' })).toBe('#abcdef');
    expect(colorOf({ stroke: '#123456' })).toBe('#123456');
  });

  it('gives the default without properties', () => { expect(colorOf(null)).toBe(DEFAULT); });
});
