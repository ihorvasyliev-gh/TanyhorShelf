// Словарь полки для сайта: типы, разделы, подписи статусов, даты и короткие строки под обложками.
import { wantersOf } from './search.js';

export const TYPES = {
  movie:    { label: 'Фильмы',  one: 'Фильм',   icon: 'film' },
  series:   { label: 'Сериалы', one: 'Сериал',  icon: 'tv' },
  anime:    { label: 'Аниме',   one: 'Аниме',   icon: 'anime' },
  book:     { label: 'Книги',   one: 'Книга',   icon: 'book' },
  game:     { label: 'Игры',    one: 'Игра',    icon: 'game' },
  video:    { label: 'Видео',   one: 'Видео',   icon: 'video' },
  purchase: { label: 'Покупки', one: 'Покупка', icon: 'bag' },
  event:    { label: 'События', one: 'Событие', icon: 'ticket' },
  place:    { label: 'Места',   one: 'Место',   icon: 'place' },
  other:    { label: 'Другое',  one: 'Другое',  icon: 'other' },
};

/** Разделы: полки на главной и вкладки. Внутри раздела можно выбрать тип. */
export const GROUPS = {
  watch: { label: 'Посмотреть', types: ['movie', 'series', 'anime'] },
  read:  { label: 'Почитать',   types: ['book'] },
  play:  { label: 'Поиграть',   types: ['game'] },
  go:    { label: 'Сходить',    types: ['event', 'place'] },
  buy:   { label: 'Купить',     types: ['purchase'] },
  video: { label: 'Видео',      types: ['video'] },
  other: { label: 'Другое',     types: ['other'] },
};

export const groupOf = (type) => Object.keys(GROUPS).find((g) => GROUPS[g].types.includes(type)) || 'other';

/** Фильмы, сериалы и аниме: для них показываем, где посмотреть. */
export const WATCH_TYPES = new Set(['movie', 'series', 'anime']);

const DONE = {
  movie: 'Посмотрено', series: 'Посмотрено', anime: 'Посмотрено', video: 'Посмотрено',
  book: 'Прочитано', game: 'Пройдено', purchase: 'Куплено', event: 'Сходили', place: 'Были',
};
const PROGRESS = {
  movie: 'Смотрим', series: 'Смотрим', anime: 'Смотрим', video: 'Смотрим',
  book: 'Читаю', game: 'Играю', purchase: 'Выбираем', event: 'Есть билеты', place: 'Забронировали',
};

export function statusText(type, status) {
  if (status === 'done') return DONE[type] || 'Готово';
  if (status === 'in_progress') return PROGRESS[type] || 'В процессе';
  return 'Хочу';
}

// ---------- мелочи ----------

export function plural(n, [one, few, many]) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

export const count = (n, forms) => `${n}\u00a0${plural(n, forms)}`;

export function formatRuntime(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return (h ? `${h}\u00a0ч${m ? ` ${m}\u00a0мин` : ''}` : `${m}\u00a0мин`);
}

/** Ссылки и таймкоды из описаний роликов только мешают читать. */
export function cleanDescription(text) {
  return String(text || '')
    .split('\n')
    .map((l) => l.replace(/https?:\/\/\S+/g, '').trim())
    .filter((l) => l && !/[:：]$/.test(l))
    .join('\n')
    .trim();
}

// ---------- даты ----------

const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const WEEKDAYS = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Сегодня по Дублину: полка живёт по местному времени, где бы её ни открыли. */
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin' }).format(new Date());

const daysBetween = (from, to) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 864e5);

/** '2026-12-24' → '24 декабря' (год только если он другой). */
export function shortDate(iso) {
  const m = ISO.exec(iso || '');
  if (!m) return '';
  return `${Number(m[3])}\u00a0${MONTHS[Number(m[2]) - 1]}${m[1] === today().slice(0, 4) ? '' : ` ${m[1]}`}`;
}

/** Корешок билета: { day: '24', month: 'дек' }. */
export function stubDate(iso) {
  const m = ISO.exec(iso || '');
  return m ? { day: String(Number(m[3])), month: MONTHS[Number(m[2]) - 1].slice(0, 3) } : { day: '', month: '' };
}

/** «сегодня в 17:05», «завтра», «в пятницу в 19:30», «24 декабря в 20:00». */
export function whenText(date, time) {
  const n = daysBetween(today(), date);
  const weekday = WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()].replace(/а$/, 'у');
  const day = n === 0 ? 'сегодня' : n === 1 ? 'завтра' : n > 1 && n < 7 ? `${weekday === 'вторник' ? 'во' : 'в'} ${weekday}` : shortDate(date);
  return `${day}${time ? ` в\u00a0${time}` : ''}`;
}

function rangeText(from, to) {
  if (!from) return '';
  if (!to || to === from) return shortDate(from);
  const a = ISO.exec(from);
  const b = ISO.exec(to);
  if (a && b && a[1] === b[1] && a[2] === b[2]) return `${Number(a[3])}–${shortDate(to)}`;
  if (a && b && a[1] === b[1]) return `${Number(a[3])} ${MONTHS[Number(a[2]) - 1]} – ${shortDate(to)}`;
  return `${shortDate(from)} – ${shortDate(to)}`;
}

export function eventRange(m) {
  const when = rangeText(m.date, m.end_date);
  return when && m.time ? `${when}, ${m.time}` : when;
}

export const hasUpcomingTicket = (item) => Boolean(item.meta?.ticket_date && item.meta.ticket_date >= today());

/** Событие уже прошло. */
export function isPast(item) {
  const m = item.meta || {};
  const last = m.ticket_date || m.end_date || m.date || '';
  return item.type === 'event' && last !== '' && last < today();
}

const ticketKey = (it) => `${it.meta?.ticket_date || '9999'} ${it.meta?.ticket_time || '99:99'}`;
export const byTicket = (a, b) => ticketKey(a).localeCompare(ticketKey(b));

/** События: ближайшие сверху, прошедшие в конце. */
export function byEvent(a, b) {
  if (isPast(a) !== isPast(b)) return isPast(a) ? 1 : -1;
  const start = (m = {}) => m.ticket_date || m.date || '9999';
  return start(a.meta).localeCompare(start(b.meta));
}

// ---------- запись → короткие строки ----------

export function progressText(m = {}) {
  const p = m.progress;
  if (!p) return '';
  if (p.episode) return `${p.season > 1 || m.seasons > 1 ? `${p.season || 1}\u00a0сезон, ` : ''}${p.episode}\u00a0серия`;
  if (p.page) return `стр.\u00a0${p.page}${m.pages ? ` из ${m.pages}` : ''}`;
  if (p.percent != null) return `${p.percent}%`;
  return '';
}

/** Сколько пройдено, 0…1, или null. Серии считаем, только если сезон один: общего счёта по сезонам в базе нет. */
export function progressShare(m = {}) {
  const p = m.progress;
  if (!p) return null;
  if (p.percent != null) return Math.min(1, p.percent / 100);
  if (p.page && m.pages) return Math.min(1, p.page / m.pages);
  if (p.episode && m.episodes && !(m.seasons > 1)) return Math.min(1, p.episode / m.episodes);
  return null;
}

/** Одна строка под обложкой: только то, что помогает выбрать. */
export function caption(item) {
  const m = item.meta || {};
  if (hasUpcomingTicket(item)) return whenText(m.ticket_date, m.ticket_time);
  if (item.status === 'in_progress') {
    const p = progressText(m);
    if (p) return p;
  }
  switch (item.type) {
    case 'event': return rangeText(m.date, m.end_date) || [m.venue, m.city].filter(Boolean).join(', ');
    case 'place': return [String(m.cuisine || '').split(',')[0], m.city].filter(Boolean).join(' · ') || item.price || '';
    case 'purchase': return [item.price, m.site].filter(Boolean).join(' · ');
    case 'book': return m.author || (item.year ? String(item.year) : '');
    case 'video': return [m.author, m.runtime && formatRuntime(m.runtime)].filter(Boolean).join(' · ');
    case 'game': return [item.year, item.price].filter(Boolean).join(' · ');
    default: {
      const size = m.runtime ? formatRuntime(m.runtime)
        : m.seasons > 1 ? count(m.seasons, ['сезон', 'сезона', 'сезонов'])
          : m.episodes ? count(m.episodes, ['серия', 'серии', 'серий']) : '';
      return [item.year, size].filter(Boolean).join(' · ');
    }
  }
}

/** Строка фактов в открытой карточке. */
export function facts(item) {
  const m = item.meta || {};
  const out = [(TYPES[item.type] || TYPES.other).one];
  if (item.type === 'event') {
    const range = eventRange(m);
    if (range) out.push(range);
    return out;
  }
  if (item.year) out.push(String(item.year));
  if (m.author) out.push(m.author);
  if (m.developer) out.push(m.developer);
  if (m.seasons) out.push(count(m.seasons, ['сезон', 'сезона', 'сезонов']));
  if (m.episodes) out.push(count(m.episodes, ['серия', 'серии', 'серий']));
  if (m.runtime) out.push(formatRuntime(m.runtime));
  if (m.pages) out.push(`${m.pages}\u00a0стр.`);
  if (item.price) out.push(item.price);
  return out;
}

/** [['Игорь', 8], ['Таня', 6]]; старая общая оценка — без имени. */
export function ratings(item) {
  const r = item.meta?.ratings;
  if (r && typeof r === 'object' && Object.keys(r).length) return Object.entries(r);
  return item.rating ? [['', item.rating]] : [];
}

export const bothWant = (item) => item.status === 'want' && wantersOf(item).length > 1;

/** Когда запись «закрыли» (для порядка на полке «Готово»). */
export const doneAt = (item) => String(item.meta?.done_at || item.updated_at || item.created_at || '');

/** Дальше отмечать нечего: в сериале один сезон, и последняя серия уже отмечена. */
export function isLastEpisode(meta, episode = meta?.progress?.episode || 0) {
  return meta?.seasons === 1 && meta.episodes > 0 && episode >= meta.episodes;
}
