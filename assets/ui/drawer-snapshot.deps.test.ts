// The drawer snapshot check reads plain param facts only: importing it and
// parsing a card must not touch the template validator, the catalogue or the
// dataset core.
import { existsSync } from 'node:fs';
import { describe, it, expect, vi } from 'vitest';

const boom = vi.hoisted(() => (name: string) => () => { throw new Error(`drawer-snapshot reached ${name}`); });
vi.mock('../templates/show-template.js', boom('show-template.js'));
vi.mock('../templates/template-accepts.js', boom('template-accepts.js'));
vi.mock('../templates/catalogue.js', boom('catalogue.js'));
vi.mock('../query/dataset-core.js', boom('dataset-core.js'));

describe('drawer-snapshot dependencies', () => {
  it('imports and parses a card without the validator, the catalogue or the dataset core', async () => {
    for (const path of ['../templates/show-template.ts', '../templates/template-accepts.ts', '../templates/catalogue.ts', '../query/dataset-core.ts']) {
      expect(existsSync(new URL(path, import.meta.url)), path).toBe(true);
    }
    const { parseDrawerSnapshot, DRAWER_SNAPSHOT_VERSION } = await import('./drawer-snapshot.js');
    const card = { templateId: 'ranking', layer: 'eia-generators', params: { top: 10 }, title: 'Top states' };
    const parsed = parseDrawerSnapshot({ v: DRAWER_SNAPSHOT_VERSION, viz: { layer: null, cards: [card] } });
    expect(parsed!.viz!.cards).toEqual([card]);
  });
});
