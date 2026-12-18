// Работа с таблицей items и оформление карточек для бота.
import { esc, trimTo, button } from './telegram.js';

export const TYPES = {
  movie:    { one: 'Фильм',   icon: '🎬' },
  series:   { one: 'Сериал',  icon: '📺' },
  anime:    { one: 'Аниме',   icon: '🌸' },
  book:     { one: 'Книга',   icon: '📚' },
  game:     { one: 'Игра',    icon: '🎮' },
  purchase: { one: 'Покупка', icon: '🛍️' },
  event:    { one: 'Событие', icon: '🎟️' },
  place:    { one: 'Место',   icon: '🍽️' },
  other:    { one: 'Другое',  icon: '✨' },
};

export const STATUSES = ['want', 'in_progress', 'done'];

const DONE = { movie: 'Посмотрено', series: 'Посмотрено', anime: 'Посмотрено', book: 'Прочитано', game: 'Пройдено', purchase: 'Куплено', event: 'Сходили', place: 'Были' };
const PROGRESS = { movie: 'Смотрим', series: 'Смотрим', anime: 'Смотрим', book: 'Читаю', game: 'Играю', purchase: 'Выбираем', event: 'Есть билеты', place: 'Забронировали' };

const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

/** '2027-03-14' → '14 марта 2027' (год можно опустить). */
export function formatDate(iso, withYear = true) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) return '';
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}${withYear ? ` ${m[1]}` : ''}`;
}

/** Строка «когда и где» для события. */
export function eventLine(meta, { withYear = true } = {}) {
  const when = [
    meta.date ? formatDate(meta.date, withYear) : '',
    meta.end_date && meta.end_date !== meta.date ? `– ${formatDate(meta.end_date, withYear)}` : '',
  ].filter(Boolean).join(' ');
  const time = meta.time ? `, ${meta.time}` : '';
  const where = [meta.venue, meta.city].filter(Boolean).join(', ');
  return [when ? `${when}${time}` : '', where].filter(Boolean).join(' · ');
}

/** Ссылка «добавить в Google Календарь» для билетов (время местное, Дублин). */
export function calendarUrl(item, m) {
  if (!m.ticket_date) return null;
  const d = m.ticket_date.replace(/-/g, '');
  let dates;
  if (m.ticket_time) {
    const [h, min] = m.ticket_time.split(':').map(Number);
    const minutes = m.runtime ? Number(m.runtime) + 20 : 120; // в кино ещё реклама перед фильмом
    const end = new Date(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8), h, min + minutes));
    const pad = (n) => String(n).padStart(2, '0');
    const endStr = `${end.getUTCFullYear()}${pad(end.getUTCMonth() + 1)}${pad(end.getUTCDate())}T${pad(end.getUTCHours())}${pad(end.getUTCMinutes())}00`;
    dates = `${d}T${pad(h)}${pad(min)}00/${endStr}`;
  } else {
    const next = new Date(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8) + 1));
    dates = `${d}/${next.toISOString().slice(0, 10).replace(/-/g, '')}`;
  }
  const q = new URLSearchParams({
    action: 'TEMPLATE', text: calendarTitle(item), dates, ctz: 'Europe/Dublin',
    location: [m.venue, m.city].filter(Boolean).join(', '),
    details: [item.url ? `${item.type === 'event' ? 'Билеты' : 'Ссылка'}: ${item.url}` : '', item.description || ''].filter(Boolean).join('\n\n').slice(0, 900),
  });
  return `https://calendar.google.com/calendar/render?${q}`;
}

export function calendarTitle(item) {
  return ['movie', 'anime'].includes(item.type) ? `Кино: ${item.title}` : item.title;
}

/** Можно ли отметить билеты: события и новые фильмы в прокате. */
export function canHaveTickets(item, m = parseMeta(item.meta)) {
  if (item.type === 'event') return item.status !== 'want' || Boolean(m.ticket_date);
  if (item.type !== 'movie' && item.type !== 'anime') return false;
  if (m.ticket_date) return true;
  return item.status !== 'done' && Number(item.year) >= new Date().getUTCFullYear() - 1;
}

/** «25 июля 2027, 19:30» для билетов. */
export function ticketLine(m) {
  if (!m.ticket_date) return '';
  return `${formatDate(m.ticket_date)}${m.ticket_time ? `, ${m.ticket_time}` : ''}`;
}

export function statusLabel(type, status) {
  if (status === 'done') return DONE[type] || 'Готово';
  if (status === 'in_progress') return PROGRESS[type] || 'В процессе';
  return 'Хочу';
}

const COLS = ['type', 'title', 'original_title', 'year', 'description', 'poster_url', 'url', 'price', 'status', 'note', 'meta', 'source', 'added_by', 'added_by_tg'];

/** Добавить запись. Возвращает { item, duplicate }. */
export async function insertItem(db, data, user) {
  if (data.source) {
    const existing = await db.prepare('SELECT * FROM items WHERE source = ?').bind(data.source).first();
    if (existing) return { item: existing, duplicate: true };
  }
  const row = {
    type: TYPES[data.type] ? data.type : 'other',
    title: trimTo(data.title || 'Без названия', 300),
    original_title: data.original_title || null,
    year: data.year || null,
    description: data.description ? trimTo(data.description, 2000) : null,
    poster_url: data.poster_url || null,
    url: data.url || null,
    price: data.price || null,
    status: STATUSES.includes(data.status) ? data.status : 'want',
    note: data.note || null,
    meta: data.meta && Object.keys(data.meta).length ? JSON.stringify(data.meta) : null,
    source: data.source || null,
    added_by: user.name,
    added_by_tg: user.id,
  };
  const item = await db
    .prepare(`INSERT INTO items (${COLS.join(', ')}) VALUES (${COLS.map(() => '?').join(', ')}) RETURNING *`)
    .bind(...COLS.map((c) => row[c]))
    .first();
  return { item, duplicate: false };
}

export function getItem(db, id) {
  return db.prepare('SELECT * FROM items WHERE id = ?').bind(id).first();
}

export function updateItem(db, id, fields) {
  const keys = Object.keys(fields);
  return db
    .prepare(`UPDATE items SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ? RETURNING *`)
    .bind(...keys.map((k) => fields[k]), id)
    .first();
}

export function deleteItem(db, id) {
  return db.prepare('DELETE FROM items WHERE id = ?').bind(id).run();
}

export async function listItems(db, { type = null, status = null, limit = 15, offset = 0 } = {}) {
  const where = [];
  const args = [];
  if (type) { where.push('type = ?'); args.push(type); }
  if (status) { where.push('status = ?'); args.push(status); }
  const sql = `SELECT id, type, title, year, status, meta FROM items ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`;
  const { results } = await db.prepare(sql).bind(...args, limit, offset).all();
  return results;
}

/** Билеты (события и кино), ближайшие сверху; прошедшие не показываем. */
export async function upcomingTickets(db, today = new Date().toISOString().slice(0, 10)) {
  const { results } = await db.prepare(
    `SELECT id, type, title, year, status, meta FROM items
     WHERE json_extract(meta, '$.ticket_date') >= ?
     ORDER BY json_extract(meta, '$.ticket_date'), json_extract(meta, '$.ticket_time') LIMIT 30`,
  ).bind(today).all();
  return results;
}

// ---------- варианты выбора для кнопок ----------

export async function savePending(db, chatId, payload) {
  await db.prepare("DELETE FROM pending WHERE created_at < strftime('%Y-%m-%dT%H:%M:%SZ','now','-2 days')").run();
  const row = await db
    .prepare('INSERT INTO pending (chat_id, payload) VALUES (?, ?) RETURNING id')
    .bind(chatId, JSON.stringify(payload))
    .first();
  return row.id;
}

export function updatePending(db, id, payload) {
  return db.prepare('UPDATE pending SET payload = ? WHERE id = ?').bind(JSON.stringify(payload), id).run();
}

export function deletePending(db, id) {
  return db.prepare('DELETE FROM pending WHERE id = ?').bind(id).run();
}

/** Последний вопрос «на какую дату билеты» в этом чате за полчаса. */
export async function findTicketQuestion(db, chatId) {
  const row = await db.prepare(
    `SELECT id, payload FROM pending WHERE chat_id = ? AND payload LIKE '{"ticket":%'
     AND created_at > strftime('%Y-%m-%dT%H:%M:%SZ','now','-30 minutes') ORDER BY id DESC LIMIT 1`,
  ).bind(chatId).first();
  return row ? { id: row.id, ...JSON.parse(row.payload) } : null;
}

export async function loadPending(db, id) {
  const row = await db.prepare('SELECT payload FROM pending WHERE id = ?').bind(id).first();
  return row ? JSON.parse(row.payload) : null;
}

// ---------- карточка ----------

export function parseMeta(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(raw) || {}; } catch { return {}; }
}

function plural(n, [one, few, many]) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

export function shortLine(item) {
  const t = TYPES[item.type] || TYPES.other;
  if (item.type === 'event') {
    const m = parseMeta(item.meta);
    return `${t.icon} ${item.title}${m.date ? ` (${formatDate(m.date)})` : ''}`;
  }
  const year = item.year ? ` (${item.year})` : '';
  return `${t.icon} ${item.title}${year}`;
}

/** Текст карточки в HTML-разметке Telegram. */
export function cardText(item, siteUrl, { header } = {}) {
  const t = TYPES[item.type] || TYPES.other;
  const m = parseMeta(item.meta);
  const lines = [];
  if (header) lines.push(header, '');
  const isEvent = item.type === 'event';
  lines.push(`<b>${esc(item.title)}</b>${item.year && !isEvent ? ` (${item.year})` : ''}`);
  if (item.original_title) lines.push(`<i>${esc(item.original_title)}</i>`);
  lines.push(`${t.icon} ${t.one} · ${statusLabel(item.type, item.status)}`);
  if (isEvent && eventLine(m)) lines.push(`📅 ${esc(eventLine(m))}`);
  if (isEvent && m.ticket_date) lines.push(`🎫 Билеты на ${esc(ticketLine(m))}`);
  if (!isEvent && m.ticket_date) lines.push(`🎫 Сеанс: ${esc([ticketLine(m), m.venue].filter(Boolean).join(' · '))}`);
  if (item.type === 'place') {
    const where = [m.address, m.city].filter(Boolean).join(', ');
    if (where) lines.push(`📍 ${esc(where)}`);
  }

  const details = [];
  if (m.author) details.push(esc(m.author));
  if (m.seasons) details.push(`${m.seasons} ${plural(m.seasons, ['сезон', 'сезона', 'сезонов'])}`);
  if (m.episodes) details.push(`${m.episodes} ${plural(m.episodes, ['серия', 'серии', 'серий'])}`);
  if (m.runtime) details.push(`${m.runtime} мин`);
  if (m.pages) details.push(`${m.pages} стр.`);
  if (item.price) details.push(esc(item.price));
  if (m.tmdb_rating) details.push(`TMDB ${m.tmdb_rating}`);
  if (m.cuisine) details.push(esc(m.cuisine));
  if (m.place_rating) details.push(`★ ${esc(m.place_rating)}`);
  if (details.length) lines.push(details.join(' · '));
  if (Array.isArray(m.genres) && m.genres.length) lines.push(esc(m.genres.join(', ')));

  if (item.description) lines.push('', esc(trimTo(item.description, 350)));
  if (item.note) lines.push('', `📝 ${esc(item.note)}`);

  const links = [];
  const linkName = item.type === 'game' && m.site ? m.site : { purchase: 'магазин', event: 'билеты', place: 'сайт', game: 'магазин' }[item.type] || 'источник';
  if (item.url) links.push(`<a href="${esc(item.url)}">${linkName}</a>`);
  if (m.maps_url) links.push(`<a href="${esc(m.maps_url)}">карта</a>`);
  const cal = calendarUrl(item, m);
  if (cal) links.push(`<a href="${esc(cal)}">в календарь</a>`);
  if (siteUrl) links.push(`<a href="${esc(siteUrl)}">полка</a>`);
  const by = item.added_by ? `добавил(а) ${esc(item.added_by)}` : '';
  lines.push('', [by, links.join(' · ')].filter(Boolean).join(' · '));
  return lines.join('\n');
}

/** Кнопки под карточкой. mode: 'main' | 'type' | 'confirm-delete' */
export function cardKeyboard(item, mode = 'main') {
  const id = item.id;
  if (mode === 'type') {
    const rows = [];
    const entries = Object.entries(TYPES);
    for (let i = 0; i < entries.length; i += 3) {
      rows.push(entries.slice(i, i + 3).map(([k, v]) => button(`${v.icon} ${v.one}`, `ty:${id}:${k}`)));
    }
    rows.push([button('← Назад', `v:${id}`)]);
    return { inline_keyboard: rows };
  }
  if (mode === 'confirm-delete') {
    return {
      inline_keyboard: [[button('🗑 Да, удалить', `dy:${id}`), button('Отмена', `v:${id}`)]],
    };
  }
  const statusRow = STATUSES.map((s) => {
    const label = statusLabel(item.type, s);
    return button(item.status === s ? `● ${label}` : label, `st:${id}:${s}`);
  });
  const tools = [button('🏷 Тип', `tm:${id}`), button('🗑 Удалить', `dl:${id}`)];
  if (canHaveTickets(item)) {
    const label = item.type === 'event' ? '📅 Дата билетов' : '🎫 Билеты в кино';
    tools.splice(1, 0, button(label, `tk:${id}`));
  }
  const rows = [statusRow, tools];
  if (!item.poster_url) rows.push([button('🖼 Найти картинку', `pi:${id}`)]);
  return { inline_keyboard: rows };
}
