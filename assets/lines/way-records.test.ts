// The records of a chain's ways from the columns file: which row groups are read, when the read stops, and the
// refusals. The footer is made by hand, pruneGroups is the real one, readGroups records what it was asked for.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ColumnsRow } from '../columns/columns-read.js';

const file = vi.hoisted(() => ({
  columns: [] as string[],
  snapshot: undefined as string | undefined,
  md: null as unknown,
  groups: [] as ColumnsRow[][],
  asked: [] as { groups: number[]; columns: string[] }[],
  yielded: 0,
  fail: null as null | object,
  forgotten: 0,
}));
vi.mock('../columns/columns-read.js', async () => {
  const real = await vi.importActual<typeof import('../columns/columns-read.js')>('../columns/columns-read.js');
  return {
    pruneGroups: real.pruneGroups,
    forgetIndex: () => { file.forgotten++; },
    columnsEntry: vi.fn(async () => ({ ok: true, result: { columns: file.columns, snapshot: file.snapshot } })),
    columnsMeta: vi.fn(async () => file.md),
    readGroups: vi.fn(async function* (_e: unknown, groups: number[], columns: string[]) {
      file.asked.push({ groups, columns });
      if (file.fail) throw file.fail;
      for (const g of groups) for (const r of file.groups[g]) { file.yielded++; yield r; }
    }),
  };
});

const { wayRecords } = await import('./way-records.js');

// Micro-degrees, as the file's statistics are: west of the ways, around them, east of them.
const group = (lo: number, hi: number) => ({ num_rows: 3n, columns: [
  { meta_data: { path_in_schema: ['px'], statistics: { min_value: lo, max_value: hi } } },
  { meta_data: { path_in_schema: ['py'], statistics: { min_value: 39_000_000, max_value: 41_000_000 } } },
] });
const row = (id: number, properties: Record<string, unknown>): ColumnsRow =>
  ({ type: 2, id, properties, measures: {}, at: 0 });
const full = { nominal_kv: 230, is_undergrnd: 0, countries: '|USA|' };
const way = (fid: number, x: number) =>
  ({ fid, geometry: { type: 'LineString' as const, coordinates: [[x, 40], [x + 0.1, 40.1]] } });

beforeEach(() => {
  file.columns = ['fid', 'name', 'nominal_kv', 'is_undergrnd', 'countries', 'px', 'py'];
  file.md = {
    row_groups: [group(-125_000_000, -123_000_000), group(-121_000_000, -120_000_000), group(-100_000_000, -90_000_000)],
    schema: [{ name: 'px', type: 'INT32' }, { name: 'py', type: 'INT32' }],
    key_value_metadata: [],
  };
  file.groups = [[row(1, full)], [row(11, full), row(12, { countries: '|CAN|USA|' }), row(13, full)], [row(2, full)]];
  file.snapshot = undefined; file.asked = []; file.yielded = 0; file.fail = null; file.forgotten = 0;
});

describe('wayRecords', () => {
  it('reads only the group whose statistics meet the box of the ways, and only the four columns', async () => {
    const r = await wayRecords([way(11, -120.5), way(12, -120.4)]);
    expect(file.asked).toEqual([{ groups: [1], columns: ['fid', 'nominal_kv', 'is_undergrnd', 'countries'] }]);
    expect(r.ok && [...r.records]).toEqual([
      ['11', full],
      ['12', { nominal_kv: null, is_undergrnd: null, countries: '|CAN|USA|' }],
    ]);
  });

  it('gives the date of the file, null when the index names none', async () => {
    expect(await wayRecords([way(11, -120.5)])).toMatchObject({ snapshot: null });
    file.snapshot = '2026-11-30';
    expect(await wayRecords([way(11, -120.5)])).toMatchObject({ snapshot: '2026-11-30' });
  });

  it('stops as soon as every way is found', async () => {
    await wayRecords([way(11, -120.5)]);
    expect(file.yielded).toBe(1);
  });

  it('says missing for a way the groups do not hold', async () => {
    expect(await wayRecords([way(11, -120.5), way(99, -120.4)])).toEqual({ ok: false, reason: 'missing' });
  });

  it('says unavailable when a column is lacking', async () => {
    file.columns = ['fid', 'nominal_kv', 'countries'];
    expect(await wayRecords([way(11, -120.5)])).toEqual({ ok: false, reason: 'unavailable' });
    expect(file.asked).toEqual([]);
  });

  it('says failed on a throw', async () => {
    file.fail = new Error('offline');
    expect(await wayRecords([way(11, -120.5)])).toEqual({ ok: false, reason: 'failed' });
    expect(file.forgotten).toBe(0);
  });

  it('forgets the index of a build that is gone, so that the next try finds the new file', async () => {
    file.fail = Object.assign(new Error(), { reason: 'stale-build' });
    expect(await wayRecords([way(11, -120.5)])).toEqual({ ok: false, reason: 'failed' });
    expect(file.forgotten).toBe(1);
  });
});
