// utils.ts: isGzipUrl reads the path's extension, with or without a ?v= token;
// csvCell puts a ' before a text a spreadsheet would run, and leaves one plain negative number.
import { describe, it, expect } from 'vitest';
import { csvCell, isGzipUrl } from './utils.js';

describe('isGzipUrl', () => {
  it('is true for .gz with or without a query or fragment', () => {
    expect(isGzipUrl('https://h/x.geojson.gz')).toBe(true);
    expect(isGzipUrl('https://h/x.geojson.gz?v=abc')).toBe(true);
    expect(isGzipUrl('x.i16.gz#a')).toBe(true);
  });
  it('is false for other files', () => {
    expect(isGzipUrl('https://h/x.geojson')).toBe(false);
    expect(isGzipUrl('https://h/x.geojson?v=abc')).toBe(false);
    expect(isGzipUrl('https://h/x.gzip')).toBe(false);
  });
});

describe('csvCell', () => {
  it.each(['-5', '-97.5', '-1.2e-7', '-1E+5'])('leaves the plain negative number %j', (v) => {
    expect(csvCell(v)).toBe(v);
  });
  it.each([
    '=1+1', '+5', '+1', '@SUM(A1)', '-1+2', '-5-3', '-', '--5', '-A1', '-5%', '-5 ', '-.5', '-5.', '-1e',
    "-2+3+cmd|' /C calc'!A0", '-5;=1', '-5\t=1',
  ])('guards %j', (v) => {
    expect(csvCell(v)).toBe("'" + v);
  });
  it.each(['-5\n', '\r-5'])('guards and quotes %j', (v) => {
    expect(csvCell(v)).toBe(`"'${v}"`);
  });
  it('guards a tab before a number', () => {
    expect(csvCell('\t-5')).toBe("'\t-5");
  });
});
