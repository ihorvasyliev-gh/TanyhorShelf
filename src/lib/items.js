// Работа с таблицей items и оформление карточек для бота.
import { esc, trimTo, button } from './telegram.js';
import { searchList, wantersOf } from '../../public/lib/search.js';

export { wantersOf };

export const TYPES = {
  movie:    { one: 'Фильм',   icon: '🎬' },
  series:   { one: 'Сериал',  icon: '📺' },
  anime:    { one: 'Аниме',   icon: '🌸' },
  book:     { one: 'Книга',   icon: '📚' },
  game:     { one: 'Игра',    icon: '🎮' },
  video:    { one: 'Видео',   icon: '▶️' },
  purchase: { one: 'Покупка', icon: '🛍️' },
  event:    { one: 'Событие', icon: '🎟️' },
  place:    { one: 'Место',   icon: '🍽️' },
  other:    { one: 'Другое',  icon: '✨' },
};

export const STATUSES = ['want', 'in_progress', 'done'];

const DONE = { movie: 'Посмотрено', series: 'Посмотрено', anime: 'Посмотрено', book: 'Прочитано', game: 'Пройдено', video: 'Посмотрено', purchase: 'Куплено', event: 'Сходили', place: 'Были' };
const PROGRESS = { movie: 'Смотрим', series: 'Смотрим', anime: 'Смотрим', book: 'Читаю', game: 'Играю', video: 'Смотрим', purchase: 'Выбираем', event: 'Есть билеты', place: 'Забронировали' };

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

// ---------- правки, общие для бота и сайта ----------

/** Оценки по людям: { Игорь: 8, Таня: 6 }. Старая общая оценка без имени остаётся, пока никто не оценил. */
export function ratingsOf(item) {
  const m = parseMeta(item.meta);
  return m.ratings && typeof m.ratings === 'object' ? m.ratings : {};
}

/** Оценка name (1–10 или null, чтобы стереть) → поля для updateItem; rating — среднее для сортировки. */
export function ratingFields(item, name, value) {
  const meta = parseMeta(item.meta);
  const ratings = { ...ratingsOf(item) };
  if (value == null) delete ratings[name];
  else ratings[name] = Math.max(1, Math.min(10, Math.round(Number(value))));
  const vals = Object.values(ratings).map(Number).filter((n) => n >= 1 && n <= 10);
  if (Object.keys(ratings).length) meta.ratings = ratings;
  else delete meta.ratings;
  return {
    rating: vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null,
    meta: JSON.stringify(meta),
  };
}

/** Смена статуса: запоминаем, когда отметили «готово» (для недельной сводки). */
export function statusFields(item, status) {
  const meta = parseMeta(item.meta);
  if (status === 'done' && item.status !== 'done') meta.done_at = new Date().toISOString();
  if (status !== 'done') delete meta.done_at;
  return { status, meta: JSON.stringify(meta) };
}

/** «Тоже хочу»: name добавляется в список желающих или убирается из него. */
export function toggleWantFields(item, name) {
  const meta = parseMeta(item.meta);
  const wants = Array.isArray(meta.wants) ? meta.wants.slice() : [];
  const i = wants.indexOf(name);
  if (i >= 0) wants.splice(i, 1);
  else wants.push(name);
  if (wants.length) meta.wants = wants;
  else delete meta.wants;
  return { meta: JSON.stringify(meta) };
}

/** Прогресс: { season, episode } для сериалов, { page } или { percent } для книг; { next: true } — следующая серия. */
export function progressFields(item, p) {
  const meta = parseMeta(item.meta);
  const old = meta.progress || {};
  let progress;
  if (p.next) progress = { season: old.season || 1, episode: (old.episode || 0) + 1 };
  else if (p.season || p.episode) progress = { season: p.season || old.season || 1, episode: p.episode || 0 };
  else if (p.page) progress = { page: p.page };
  else if (p.percent != null) progress = { percent: p.percent };
  if (progress) meta.progress = progress;
  const fields = { meta: JSON.stringify(meta) };
  if (progress && item.status === 'want') fields.status = 'in_progress';
  return fields;
}

/** «2 сезон, 5 серия», «стр. 120», «45%». */
export function progressText(m = {}) {
  const p = m.progress;
  if (!p) return '';
  if (p.episode) return `${p.season || 1} сезон, ${p.episode} серия`;
  if (p.page) return `стр. ${p.page}${m.pages ? ` из ${m.pages}` : ''}`;
  if (p.percent != null) return `${p.percent}%`;
  return '';
}

/** «Игорь 8 · Таня 6» или «8/10», если оценка ещё общая. */
export function ratingText(item) {
  const r = ratingsOf(item);
  const names = Object.keys(r);
  if (names.length) return names.map((n) => `${n} ${r[n]}`).join(' · ');
  return item.rating ? `${item.rating}/10` : '';
}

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

/** Все записи полки, свежие первыми (для поиска и подбора: данных немного). */
export async function allItems(db, limit = 3000) {
  const { results } = await db
    .prepare('SELECT * FROM items ORDER BY created_at DESC, id DESC LIMIT ?')
    .bind(limit)
    .all();
  return results;
}

/**
 * Поиск по полке: окончания, опечатки, раскладка, транслит, актёры и жанры,
 * фильтры словами («комедии хочу», «Таня книги», «90-е»). names — имена из ALLOWED_USERS.
 */
export async function searchItems(db, query, limit = 15, { names = [], titleOnly = false, parsed = null } = {}) {
  const items = await allItems(db);
  return searchList(items, query, { names, titleOnly, parsed }).slice(0, limit);
}

/** Сколько записей со статусом «Хочу» в каждой категории. */
export async function wantTypeCounts(db) {
  const { results } = await db
    .prepare("SELECT type, COUNT(*) AS cnt FROM items WHERE status = 'want' GROUP BY type")
    .all();
  const counts = {};
  for (const r of results) counts[r.type] = Number(r.cnt) || 0;
  return counts;
}

/** Случайная запись из «Хочу» (опционально по категории, без повторения excludeId). */
export async function pickRandomWant(db, { type = null, excludeId = null } = {}) {
  const where = ["status = 'want'"];
  const args = [];
  if (type && type !== 'all' && TYPES[type]) { where.push('type = ?'); args.push(type); }
  const { results } = await db
    .prepare(`SELECT * FROM items WHERE ${where.join(' AND ')} LIMIT 500`)
    .bind(...args)
    .all();
  if (!results.length) return { item: null, total: 0 };
  const pool = excludeId && results.length > 1
    ? results.filter((it) => it.id !== Number(excludeId))
    : results;
  const item = pool[Math.floor(Math.random() * pool.length)];
  return { item, total: results.length };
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

/** Последний вопрос «пришлите ссылку, где смотреть» в этом чате за 10 минут. */
export async function findWatchQuestion(db, chatId) {
  const row = await db.prepare(
    `SELECT id, payload FROM pending WHERE chat_id = ? AND payload LIKE '{"watchFor":%'
     AND created_at > strftime('%Y-%m-%dT%H:%M:%SZ','now','-10 minutes') ORDER BY id DESC LIMIT 1`,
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

export function plural(n, [one, few, many]) {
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

export function canRefresh(item) {
  return Boolean(item?.url || /^(tmdb|gbooks|steam|youtube|link):/.test(item?.source || ''));
}

const WATCH_TYPES = new Set(['movie', 'series', 'anime']);

/** Фильм, сериал или аниме: для них показываем, где посмотреть. */
export function canWatch(item) {
  return WATCH_TYPES.has(item?.type);
}

/** «Netflix, Prime Video» или «аренда: Apple TV» — где посмотреть легально в Ирландии. */
export function watchText(m = {}) {
  const w = m.watch;
  if (!w) return '';
  if (Array.isArray(w.stream) && w.stream.length) return w.stream.join(', ');
  if (Array.isArray(w.rent) && w.rent.length) return `аренда: ${w.rent.join(', ')}`;
  return '';
}

/** Ссылка «где смотреть»: своя ссылка, страница TMDB с сервисами или поиск JustWatch по названию. */
export function watchUrl(item, m = {}) {
  if (m.watch_url) return m.watch_url;
  if (m.watch?.link) return m.watch.link;
  const q = item.original_title || item.title;
  return q ? `https://www.justwatch.com/ie/search?q=${encodeURIComponent(q)}` : null;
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
  const stars = ratingText(item);
  if (stars) details.push(`⭐ ${esc(stars)}`);
  if (m.tmdb_rating) details.push(`TMDB ${m.tmdb_rating}`);
  if (m.cuisine) details.push(esc(m.cuisine));
  if (m.place_rating) details.push(`★ ${esc(m.place_rating)}`);
  if (details.length) lines.push(details.join(' · '));
  if (Array.isArray(m.genres) && m.genres.length) lines.push(esc(m.genres.join(', ')));
  const people = [m.director ? `реж. ${m.director}` : '', Array.isArray(m.cast) && m.cast.length ? m.cast.slice(0, 3).join(', ') : '']
    .filter(Boolean).join(' · ');
  if (people) lines.push(`🎭 ${esc(people)}`);
  const progress = progressText(m);
  if (progress && item.status === 'in_progress') lines.push(`📍 ${esc(progress)}`);
  const wanters = wantersOf(item);
  if (item.status === 'want' && wanters.length > 1) lines.push(`👍 Хотят: ${esc(wanters.join(', '))}`);
  const watchLine = watchText(m);
  if (watchLine) lines.push(`📺 ${esc(watchLine)}`);

  if (item.description) lines.push('', esc(trimTo(item.description, 350)));
  if (item.note) lines.push('', `📝 ${esc(item.note)}`);

  const links = [];
  const linkName = (item.type === 'game' || item.type === 'video') && m.site
    ? m.site
    : { purchase: 'магазин', event: 'билеты', place: 'сайт', game: 'магазин', video: 'видео' }[item.type] || 'источник';
  if (item.url) links.push(`<a href="${esc(item.url)}">${esc(linkName)}</a>`);
  if (m.maps_url) links.push(`<a href="${esc(m.maps_url)}">карта</a>`);
  const watch = canWatch(item) ? watchUrl(item, m) : null;
  if (watch) links.push(`<a href="${esc(watch)}">где смотреть</a>`);
  const cal = calendarUrl(item, m);
  if (cal) links.push(`<a href="${esc(cal)}">в календарь</a>`);
  if (siteUrl) {
    const itemUrl = item.id ? `${siteUrl.replace(/\/$/, '')}/#item=${item.id}` : siteUrl;
    links.push(`<a href="${esc(itemUrl)}">полка</a>`);
  }
  const by = item.added_by ? `добавил(а) ${esc(item.added_by)}` : '';
  lines.push('', [by, links.join(' · ')].filter(Boolean).join(' · '));
  return lines.join('\n');
}

/** Кнопки оценки от 1 до 10 (после «посмотрели» и по кнопке «Оценить»). */
export function ratingKeyboard(id) {
  const row = (from) => Array.from({ length: 5 }, (_, i) => button(String(from + i), `rt:${id}:${from + i}`));
  return { inline_keyboard: [row(1), row(6), [button('Пропустить', `rt:${id}:x`)]] };
}

/** Можно ли искать похожее через TMDB. */
export function canSuggestSimilar(item) {
  return /^tmdb:(movie|tv):\d+$/.test(item?.source || '');
}

/**
 * Кнопки под карточкой. mode: 'main' | 'type' | 'confirm-delete'.
 * viewer — имя того, в чьём личном чате карточка (для «Тоже хочу»), extraRows — дополнительные ряды.
 */
export function cardKeyboard(item, mode = 'main', { randomType = null, viewer = null, extraRows = [] } = {}) {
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
  const statusRow = STATUSES.map((s) => {
    const label = statusLabel(item.type, s);
    return button(item.status === s ? `● ${label}` : label, `st:${id}:${s}`);
  });
  const tools = [button('🏷 Тип', `tm:${id}`)];
  if (canRefresh(item)) tools.push(button('🔄 Обновить', `rf:${id}`));
  tools.push(button('🗑 Удалить', `dl:${id}`));

  // Подтверждение удаления встаёт на место тех же кнопок, а «Да, удалить» — ровно туда, где была «Удалить»:
  // быстрый второй тап по тому же месту попадает в подтверждение, а не в соседнюю кнопку.
  const toolsRow = mode === 'confirm-delete'
    ? [button('↩️ Отмена', `v:${id}`), button('🗑 Да, удалить', `dy:${id}`)]
    : tools;
  const rows = [statusRow, toolsRow];
  const extraRow = [];
  if (canHaveTickets(item)) {
    const label = item.type === 'event' ? '📅 Дата билетов' : '🎫 Билеты в кино';
    extraRow.push(button(label, `tk:${id}`));
  }
  if (canWatch(item)) extraRow.push(button('📺 Где смотреть', `wl:${id}`));
  if (extraRow.length) rows.push(extraRow);
  const more = [];
  if (item.status === 'done') more.push(button('⭐ Оценить', `ra:${id}`));
  if (item.status === 'in_progress' && (item.type === 'series' || item.type === 'anime')) more.push(button('➕ Серия', `pg:${id}`));
  if (canSuggestSimilar(item)) more.push(button('🎯 Похожее', `sm:${id}`));
  if (viewer && item.status === 'want' && item.added_by && viewer !== item.added_by) {
    const mine = wantersOf(item).includes(viewer);
    more.push(button(mine ? '✓ Тоже хочу' : '👍 Тоже хочу', `tw:${id}`));
  }
  if (more.length) rows.push(more);
  if (item.type === 'video') rows.push([button('🔍 Распознать, что внутри', `rv:${id}`)]);
  if (!item.poster_url) rows.push([button('🖼 Найти картинку', `pi:${id}`)]);
  if (randomType) rows.push([button('🎲 Другой вариант', `rd:${randomType}:${id}`)]);
  for (const r of extraRows) rows.push(r);
  return { inline_keyboard: rows };
}
