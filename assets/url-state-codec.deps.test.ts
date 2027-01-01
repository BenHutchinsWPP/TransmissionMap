// The link codec and the view-setting record it reads (src/registry/view-settings.ts)
// take facts from records, never the legend UI, filters or state: importing them,
// parsing and formatting must not touch ./state.js, ./ui/ui-legends.js or
// ./filters.js, and the record imports nothing from assets/.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const boom = vi.hoisted(() => (name: string) => () => { throw new Error(`url-state-codec reached ${name}`); });
vi.mock('./state.js', boom('state.js'));
vi.mock('./ui/ui-legends.js', boom('ui/ui-legends.js'));
vi.mock('./filters.js', boom('filters.js'));

describe('url-state-codec dependencies', () => {
  it('imports, parses and formats without state, ui-legends or filters', async () => {
    const { parseUrlState, formatUrlState, defaultView } = await import('./url-state-codec.js');
    const parsed = parseUrlState(new URLSearchParams('v=U&mw=100-500'));
    expect([...parsed.legendFilters!.kv]).toEqual(['unknown']);
    expect(parsed.mwFilter).toEqual({ min: 100, max: 500 });
    expect(formatUrlState(defaultView())).toEqual([]);
  });

  it('imports, parses and formats the view settings without them', async () => {
    const { parseViewSettings, formatViewSettings, defaultViewSettings } = await import('../src/registry/view-settings.js');
    expect(parseViewSettings(new URLSearchParams('mw=100-500'), [])).toEqual({ mwFilter: { min: 100, max: 500 } });
    expect(formatViewSettings(defaultViewSettings(), { gm: '', lang: '' })).toEqual([]);
  });

  it('keeps the view-setting record free of imports from assets/', () => {
    const source = readFileSync(new URL('../src/registry/view-settings.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/from\s+['"][^'"]*assets\//);
  });
});
