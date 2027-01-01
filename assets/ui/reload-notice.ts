// ─── Reload notice ───────────────────────────────────────────────────────────
// Role: when a code or language file of the app does not load, a notice at the
//       top offers to reload the page. It stays until Reload or × is pressed, one
//       at a time; nothing reloads by itself, and offline it is not shown.
//       Vite raises `vite:preloadError` on window for a failed dynamic import. The
//       event keeps its default, so the import still rejects for its caller.
// Deps: src/i18n (t). Boot bundle: keep it to that.
// Called from src/main.ts, before init().

import { t } from '../../src/i18n/index.js';

let notice: HTMLElement | null = null;

function button(text: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}

function showNotice() {
  if (notice?.isConnected || !navigator.onLine) return;
  const el = notice = document.createElement('div');
  el.className = 'rotate-hint-toast rotate-hint-toast--top';
  el.setAttribute('role', 'status');
  const text = document.createElement('span');
  text.textContent = t('toast.partFailed');
  const reload = button(t('toast.reload'), () => location.reload());
  reload.className = 'tpl-toast-undo';
  const close = button('×', () => el.remove());
  close.setAttribute('aria-label', t('common.dismiss'));
  el.append(text, reload, close);
  (document.getElementById('rotateHintToast')?.parentElement ?? document.body).append(el);
}

export function initReloadNotice() {
  window.addEventListener('vite:preloadError', showNotice);
}
