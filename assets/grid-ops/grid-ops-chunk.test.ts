// @vitest-environment jsdom
// Grid Operations when its reader (a lazy chunk) does not load: the hour bar
// says so in place of "Loading", and Diagnostics gets an entry.
import { it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.doMock('./eia930-read.js', () => { throw new Error('404'); });

const { state } = await import('../state.js');
const { t } = await import('../../src/i18n/index.js');
const { getDiagLog, clearDiagLog } = await import('../diag-log.js');
const { setGridView, GRID_LAYER } = await import('./grid-ops.js');

const unhandled = vi.fn();
const status = () => document.querySelector<HTMLElement>('.gridops-status')!;

beforeEach(() => {
  document.body.innerHTML = '<div id="gridOpsTimebar"><span class="gridops-status" hidden></span></div>';
  state.layerVisibility[GRID_LAYER] = true;
  clearDiagLog();
  process.on('unhandledRejection', unhandled);
});
afterEach(() => { process.off('unhandledRejection', unhandled); });

it('says the hour could not be read and records why', async () => {
  setGridView(null, 'ba', 'bubble');
  expect(status().textContent).toBe(t('gridOps.loading'));
  await vi.waitFor(() => expect(getDiagLog()).toHaveLength(1));
  expect(getDiagLog()[0]).toMatchObject({ source: 'layer', detail: expect.stringContaining(GRID_LAYER) });
  expect(status().textContent).toBe(t('gridOps.offline'));
  expect(status().hidden).toBe(false);
  await new Promise(r => setTimeout(r, 0));   // an unhandled rejection is reported after the microtasks
  expect(unhandled).not.toHaveBeenCalled();
});
