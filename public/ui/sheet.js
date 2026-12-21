// Окна: на телефоне выезжают снизу и закрываются смахиванием вниз, на компьютере стоят по центру.
import { h, icon } from './dom.js';

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const handlers = new WeakMap();

export function setupSheet(dialog, { onChange, onClose }) {
  handlers.set(dialog, { onChange, onClose });
  dialog.replaceChildren(
    h('div', { class: 'sheet__grip', 'aria-hidden': 'true' }),
    h('button', { type: 'button', class: 'sheet__close', 'aria-label': 'Закрыть', onclick: () => closeSheet(dialog) }, icon('close', 20)),
    h('div', { class: 'sheet__body' }),
  );
  dialog.addEventListener('click', (e) => { if (e.target === dialog) closeSheet(dialog); });
  dialog.addEventListener('cancel', (e) => { e.preventDefault(); closeSheet(dialog); });
  dialog.addEventListener('close', () => { onClose(); onChange(); });
  swipeToClose(dialog);
}

/** Показать окно. draw(dialog) заполняет .sheet__body; у открытого окна прокрутка остаётся на месте. */
export function openSheet(dialog, draw) {
  const body = dialog.querySelector('.sheet__body');
  const fresh = !dialog.open;
  const top = body.scrollTop;
  draw(dialog);
  body.scrollTop = fresh ? 0 : top;
  if (!fresh) return;
  dialog.classList.remove('is-closing');
  dialog.style.removeProperty('--drag');
  dialog.showModal();
  // Фокус на самом окне, а не на первой кнопке: рамка вокруг крестика никому не нужна.
  dialog.tabIndex = -1;
  dialog.focus({ preventScroll: true });
  body.scrollTop = 0;
  handlers.get(dialog).onChange();
}

export function closeSheet(dialog) {
  if (!dialog.open || dialog.classList.contains('is-closing')) return;
  if (calm()) return dialog.close();
  dialog.classList.add('is-closing');
  setTimeout(() => {
    dialog.close();
    dialog.classList.remove('is-closing');
    dialog.style.removeProperty('--drag');
  }, 180);
}

function swipeToClose(dialog) {
  let from = null;
  let shift = 0;
  dialog.addEventListener('touchstart', (e) => {
    const body = dialog.querySelector('.sheet__body');
    const field = e.target.closest('input, textarea, .shelf__row');
    from = e.touches.length === 1 && body.scrollTop <= 0 && !field && matchMedia('(max-width: 699px)').matches
      ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
    shift = 0;
  }, { passive: true });
  dialog.addEventListener('touchmove', (e) => {
    if (!from) return;
    const dy = e.touches[0].clientY - from.y;
    const dx = Math.abs(e.touches[0].clientX - from.x);
    if (!shift && (dy < 8 || dx > dy)) {
      if (dy < -4 || dx > 12) from = null; // листают содержимое, а не закрывают окно
      return;
    }
    e.preventDefault();
    shift = Math.max(1, dy);
    dialog.classList.add('is-dragged');
    dialog.style.setProperty('--drag', `${shift}px`);
  }, { passive: false });
  const end = () => {
    if (!shift) return;
    dialog.classList.remove('is-dragged');
    if (shift > 110) closeSheet(dialog);
    else dialog.style.setProperty('--drag', '0px');
    from = null;
    shift = 0;
  };
  dialog.addEventListener('touchend', end);
  dialog.addEventListener('touchcancel', end);
}
