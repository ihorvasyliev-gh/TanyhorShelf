// Мелкие помощники для разметки. Строки из базы попадают в страницу только как текст, не как HTML.
import { ICONS } from '../lib/icons.js';

/** h('button', { class: 'btn', onclick }, 'Текст', узел, null) → элемент. */
export function h(tag, props = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'style') for (const [p, val] of Object.entries(v)) n.style.setProperty(p, val);
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k in n && !k.startsWith('aria') && k !== 'list' && k !== 'type') n[k] = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...children.flat().filter((c) => c != null && c !== false && c !== ''));
  return n;
}

/** Иконка из нашего набора (разметка постоянная, из lib/icons.js). */
export function icon(name, size = 20) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [k, v] of Object.entries({
    class: 'icon', viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.75, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true',
  })) s.setAttribute(k, v);
  s.innerHTML = ICONS[name] || '';
  return s;
}

export function button(cls, label, onclick, { icon: ic = null, ...props } = {}) {
  return h('button', { type: 'button', class: cls, onclick, ...props }, ic && icon(ic, 18), label && h('span', {}, label));
}

/** Ссылка наружу; null, если адрес не http(s). */
export function link(href, cls, label, ic = null) {
  const url = safeUrl(href);
  if (!url) return null;
  return h('a', { class: cls, href: url, target: '_blank', rel: 'noopener noreferrer' }, ic && icon(ic, 18), h('span', {}, label));
}

export function safeUrl(value) {
  if (!value) return null;
  try {
    const u = new URL(value, location.origin);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

let toastTimer = null;
/** Короткое сообщение внизу. action: { label, run } — кнопка рядом, например «Вернуть». */
export function toast(text, action = null) {
  const t = document.querySelector('#toast');
  const hide = () => {
    clearTimeout(toastTimer);
    if (t.hidePopover && t.matches(':popover-open')) t.hidePopover();
    t.hidden = true;
  };
  hide();
  t.replaceChildren(h('span', {}, text));
  if (action) t.append(h('button', { type: 'button', class: 'toast__act', onclick: () => { hide(); action.run(); } }, action.label));
  t.hidden = false;
  // popover — чтобы сообщение было поверх открытой карточки и не пропадало вместе с ней.
  if (t.showPopover) t.showPopover();
  toastTimer = setTimeout(hide, action ? 7000 : 2800);
}
