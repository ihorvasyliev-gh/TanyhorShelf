// Обложки и карточки. Обложка стоит на полке в своих пропорциях: постер высокий, ролик широкий, товар квадратный.
import { TYPES, caption, progressShare, isPast, bothWant, hasUpcomingTicket } from '../lib/catalog.js';
import { h, icon, safeUrl } from './dom.js';
import { wantersOf } from '../lib/search.js';

const CLOTHS = 6; // сколько цветов «ткани» у нарисованных обложек, см. .cover--drawn в style.css
const ratios = new Map(); // адрес картинки → ширина/высота, чтобы при перерисовке обложки не прыгали

function guessRatio(item) {
  const m = item.meta || {};
  if (item.type === 'video' && !m.is_short) return 16 / 9;
  if (m.poster_kind === 'wide') return 16 / 9;
  if (item.type === 'purchase') return 1;
  return 2 / 3;
}

function setRatio(box, ratio) {
  const r = Math.max(0.5, Math.min(1.9, ratio));
  box.style.setProperty('--ratio', r.toFixed(3));
  box.classList.toggle('cover--wide', r > 0.8);
}

/** Обложка без картинки: переплёт с названием. */
function drawn(box, item) {
  const m = item.meta || {};
  box.classList.add('cover--drawn');
  box.dataset.cloth = (Number(item.id) || 0) % CLOTHS; // соседи по полке обычно разного цвета
  setRatio(box, 2 / 3);
  const words = String(item.title).split(/\s+/);
  const longest = Math.max(...words.map((w) => w.length));
  const size = longest > 11 || item.title.length > 34 ? 's' : longest > 8 || item.title.length > 18 ? 'm' : 'l';
  box.replaceChildren(
    icon((TYPES[item.type] || TYPES.other).icon, 18),
    h('span', { class: `cover__title cover__title--${size}` }, item.title),
    h('span', { class: 'cover__foot' }, m.author || m.city || (item.type !== 'event' && item.year) || ''),
  );
}

export function cover(item, { lazy = true } = {}) {
  const box = h('span', { class: `cover cover--${item.type}`, 'aria-hidden': 'true' });
  const url = safeUrl(item.poster_url);
  if (!url) {
    drawn(box, item);
    return box;
  }
  setRatio(box, ratios.get(url) || guessRatio(item));
  const img = h('img', { alt: '', decoding: 'async', referrerPolicy: 'no-referrer', loading: lazy ? 'lazy' : 'eager' });
  img.addEventListener('load', () => {
    if (!img.naturalWidth) return;
    ratios.set(url, img.naturalWidth / img.naturalHeight);
    setRatio(box, img.naturalWidth / img.naturalHeight);
  });
  img.addEventListener('error', () => drawn(box, item));
  img.src = url;
  box.append(img);
  return box;
}

const PEOPLE_TONES = 4;
/** Кружок с первой буквой имени; цвет закреплён за именем по порядку имён на полке. */
export function avatar(name, names) {
  const i = Math.max(0, names.indexOf(name)) % PEOPLE_TONES;
  return h('span', { class: 'avatar', 'data-tone': i, title: name }, name.slice(0, 1).toUpperCase());
}

/** Карточка: обложка на полке и подпись под ней. */
export function card(item, { names, onOpen, action = null }) {
  const type = TYPES[item.type] || TYPES.other;
  const share = item.status === 'in_progress' ? progressShare(item.meta) : null;
  const face = cover(item);
  if (share != null) face.append(h('span', { class: 'cover__bar', style: { '--share': share } }));
  if (item.status === 'done' && item.rating) face.append(h('span', { class: 'cover__score' }, icon('star', 12), String(item.rating)));
  if (bothWant(item)) {
    face.append(h('span', { class: 'cover__people' }, wantersOf(item).map((n) => avatar(n, names))));
  }
  const line = caption(item);
  const cls = ['card', `is-${item.status}`, isPast(item) && 'is-past'].filter(Boolean).join(' ');
  const label = [item.title, type.one, line, bothWant(item) && 'хотите оба'].filter(Boolean).join(', ');
  return h('article', { class: cls, 'data-id': item.id },
    h('button', { type: 'button', class: 'card__open', 'aria-label': label, onclick: () => onOpen(item) },
      h('span', { class: 'card__stand' }, face),
      h('span', { class: 'card__title' }, item.title),
      line && h('span', { class: `card__sub${hasUpcomingTicket(item) ? ' card__sub--soon' : ''}` }, line)),
    action);
}
