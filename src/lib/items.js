// Работа с таблицей items и оформление карточек для бота.
import { esc, trimTo, button } from './telegram.js';
import { searchList, wantersOf, norm } from '../../public/lib/search.js';
import { facts, whenText, shortDate, today, cleanDescription } from '../../public/lib/catalog.js';
import { googleCalendarUrl } from '../../public/lib/calendar.js';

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

/** Билет: { date, time, venue } или null, чтобы убрать. venue: undefined — не менять. */
export function ticketFields(item, t) {
  const meta = parseMeta(item.meta);
  const isEvent = item.type === 'event';
  if (t) {
    meta.ticket_date = t.date;
    meta.ticket_time = t.time || null;
    if (t.venue) meta.venue = t.venue;
    else if (t.venue === '') delete meta.venue;
  } else {
    delete meta.ticket_date;
    delete meta.ticket_time;
  }
  const fields = { meta: JSON.stringify(meta) };
  // У события «Есть билеты» — это и есть статус «в процессе».
  if (isEvent && t && item.status === 'want') fields.status = 'in_progress';
  if (isEvent && !t && item.status === 'in_progress') fields.status = 'want';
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
  } else {
    const twin = await findTwin(db, data);
    if (twin) return { item: twin, duplicate: true };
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
    .prepare(`INSERT INTO items (${COLS.join(', ')}) VALUES (${COLS.map(() => '?').join(', ')}) ON CONFLICT DO NOTHING RETURNING *`)
    .bind(...COLS.map((c) => row[c]))
    .first();
  if (item) return { item, duplicate: false };
  // Пока мы искали, такую же запись успели добавить (двойной тап или второй человек).
  return { item: await db.prepare('SELECT * FROM items WHERE source = ?').bind(data.source).first(), duplicate: true };
}

/**
 * Запись «как есть» без источника, которая уже лежит на полке: тот же тип и название.
 * Купленное и посмотренное не считаем: «купить кофе» можно и второй раз.
 */
export async function findTwin(db, data) {
  const title = norm(data.title);
  if (!title) return null;
  const { results } = await db.prepare("SELECT * FROM items WHERE type = ? AND source IS NULL AND status <> 'done'").bind(TYPES[data.type] ? data.type : 'other').all();
  const m = data.meta || {};
  const differs = (a, b) => a && b && a !== b;
  return results.find((it) => {
    if (norm(it.title) !== title || differs(it.year, data.year) || differs(it.url, data.url)) return false;
    const im = parseMeta(it.meta);
    return !differs(im.date, m.date) && !differs(norm(im.city), norm(m.city)) && !differs(im.author, m.author);
  }) || null;
}

export function getItem(db, id) {
  return db.prepare('SELECT * FROM items WHERE id = ?').bind(id).first();
}

export function updateItem(db, id, fields, { ifMeta } = {}) {
  const keys = Object.keys(fields);
  const guard = ifMeta === undefined ? [] : [ifMeta];
  return db
    .prepare(`UPDATE items SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?${guard.length ? ' AND meta IS ?' : ''} RETURNING *`)
    .bind(...keys.map((k) => fields[k]), id, ...guard)
    .first();
}

/**
 * Правка, которая зависит от того, что уже записано (оценки, серия, «тоже хочу»): change(item) → поля.
 * Если запись успели поменять (двое ставят оценку разом, быстрые тапы «➕ Серия»), считаем заново от свежей.
 * null — записи больше нет.
 */
export async function changeItem(db, item, change) {
  let cur = item;
  for (let i = 0; cur && i < 6; i++) {
    const updated = await updateItem(db, cur.id, change(cur), { ifMeta: cur.meta ?? null });
    if (updated) return updated;
    cur = await getItem(db, cur.id);
  }
  return cur && updateItem(db, cur.id, change(cur));
}

export function deleteItem(db, id) {
  return db.prepare('DELETE FROM items WHERE id = ?').bind(id).run();
}

/**
 * Удалить так, чтобы можно было вернуть: копия записи два дня лежит в pending.
 * Возвращает номер для restoreItem. Сохранённые картинки убирает cleanImages, когда копии уже нет.
 */
export async function removeItem(db, item, chatId = 0) {
  const undo = await savePending(db, chatId, { undo: { ...item, meta: item.meta && typeof item.meta === 'object' ? JSON.stringify(item.meta) : item.meta } });
  await deleteItem(db, item.id);
  return undo;
}

const ALL_COLS = ['id', ...COLS, 'rating', 'created_at', 'updated_at'];

/** Вернуть удалённое на то же место. null — если уже нельзя (прошло два дня или такое добавили заново). */
export async function restoreItem(db, undoId) {
  const old = (await loadPending(db, undoId))?.undo;
  if (!old) return null;
  const item = await db
    .prepare(`INSERT INTO items (${ALL_COLS.join(', ')}) VALUES (${ALL_COLS.map(() => '?').join(', ')}) ON CONFLICT DO NOTHING RETURNING *`)
    .bind(...ALL_COLS.map((c) => old[c] ?? null))
    .first();
  await deletePending(db, undoId);
  return item;
}

/** Картинки записей, которых нет ни на полке, ни среди тех, что ещё можно вернуть. */
export function cleanImages(db) {
  return db.prepare(
    `DELETE FROM images WHERE item_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM items WHERE items.id = images.item_id)
     AND NOT EXISTS (SELECT 1 FROM pending WHERE payload LIKE '{"undo":%' AND json_extract(payload, '$.undo.id') = images.item_id
       AND created_at > strftime('%Y-%m-%dT%H:%M:%SZ','now','-2 days'))`,
  ).run();
}

/** Страница списка: свежие сверху, а всё посмотренное, прочитанное и купленное — в конце. */
export async function listItems(db, { type = null, status = null, limit = 15, offset = 0 } = {}) {
  const where = [];
  const args = [];
  if (type) { where.push('type = ?'); args.push(type); }
  if (status) { where.push('status = ?'); args.push(status); }
  const sql = `SELECT id, type, title, year, status, meta FROM items ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY status = 'done', created_at DESC, id DESC LIMIT ? OFFSET ?`;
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

/** Что есть на полке по категориям: { movie: { total, open } }, open — ещё не посмотрено и не куплено. */
export async function typeCounts(db) {
  const { results } = await db
    .prepare("SELECT type, COUNT(*) AS total, SUM(status <> 'done') AS open FROM items GROUP BY type")
    .all();
  return Object.fromEntries(results.map((r) => [r.type, { total: Number(r.total) || 0, open: Number(r.open) || 0 }]));
}

/** Что смотрим, читаем и играем прямо сейчас. */
export async function currentItems(db, limit = 3) {
  const { results } = await db
    .prepare("SELECT * FROM items WHERE status = 'in_progress' AND type <> 'event' ORDER BY updated_at DESC, id DESC LIMIT ?")
    .bind(limit)
    .all();
  return results;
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

/**
 * Забрать выбор себе: кнопку часто нажимают дважды, а Telegram присылает нажатия одновременно.
 * Первому — { pending }, остальным — { pending: null, taken: true }; taken: false — выбор уже устарел.
 */
export async function claimPending(db, id) {
  const row = await db
    .prepare("UPDATE pending SET payload = json_set(payload, '$.taken', 1) WHERE id = ? AND json_extract(payload, '$.taken') IS NULL RETURNING payload")
    .bind(id).first();
  if (row) return { pending: JSON.parse(row.payload), taken: false };
  return { pending: null, taken: Boolean(await loadPending(db, id)) };
}

/** Не получилось: пусть кнопку можно будет нажать ещё раз. */
export function releasePending(db, id) {
  return db.prepare("UPDATE pending SET payload = json_remove(payload, '$.taken') WHERE id = ?").bind(id).run();
}

/** Галочка в списке. Меняем только её: две строки часто снимают почти одновременно. Возвращает весь список или null. */
export async function toggleListRow(db, id, i) {
  const at = `$.list[${Number(i)}].on`;
  const row = await db
    .prepare(`UPDATE pending SET payload = json_set(payload, ?, json(CASE WHEN json_extract(payload, ?) THEN 'false' ELSE 'true' END))
      WHERE id = ? AND json_extract(payload, '$.taken') IS NULL AND json_extract(payload, ?) IS NOT NULL RETURNING payload`)
    .bind(at, at, id, at).first();
  return row ? JSON.parse(row.payload).list : null;
}

export function deletePending(db, id) {
  return db.prepare('DELETE FROM pending WHERE id = ?').bind(id).run();
}

/** Последний вопрос бота в этом чате, на который ждём ответ обычным сообщением: key — первое поле его записи. */
async function findQuestion(db, chatId, key, minutes) {
  const row = await db.prepare(
    `SELECT id, payload FROM pending WHERE chat_id = ? AND payload LIKE ?
     AND created_at > strftime('%Y-%m-%dT%H:%M:%SZ','now',?) ORDER BY id DESC LIMIT 1`,
  ).bind(chatId, `{"${key}":%`, `-${minutes} minutes`).first();
  return row ? { id: row.id, ...JSON.parse(row.payload) } : null;
}

/** «На какую дату билеты» — за полчаса. */
export const findTicketQuestion = (db, chatId) => findQuestion(db, chatId, 'ticket', 30);
/** «Пришлите ссылку, где смотреть» — за 10 минут. */
export const findWatchQuestion = (db, chatId) => findQuestion(db, chatId, 'watchFor', 10);
/** «Как вам? Ваша оценка от 1 до 10» — за 10 минут. */
export const findRateQuestion = (db, chatId) => findQuestion(db, chatId, 'rateFor', 10);

export function clearRateQuestions(db, chatId) {
  return db.prepare("DELETE FROM pending WHERE chat_id = ? AND payload LIKE '{\"rateFor\":%'").bind(chatId).run();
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
  // Фильм, сериал или аниме без источника поищем в каталоге по названию.
  return Boolean(item?.url || /^(tmdb|gbooks|steam|youtube|link):/.test(item?.source || '') || canWatch(item));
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

const LINK_NAME = { purchase: 'магазин', event: 'билеты', place: 'сайт', game: 'магазин', video: 'видео' };

/** «✅ Посмотрено · ⭐ Игорь 8 · Таня 6», «▶️ Смотрим · 2 сезон, 5 серия», «👍 Хотят: Игорь, Таня». */
function stateLine(item, m) {
  const label = statusLabel(item.type, item.status);
  const wanters = wantersOf(item);
  const parts = [];
  if (item.status === 'done') parts.push(`✅ ${label}`);
  else if (item.status === 'want') parts.push(wanters.length > 1 ? `👍 Хотят: ${wanters.join(', ')}` : '');
  // У события с датой «Есть билеты» уже сказано строкой про билет.
  else if (item.type !== 'event') parts.push(`▶️ ${label}`, progressText(m));
  else if (!m.ticket_date) parts.push(`🎫 ${label}`);
  const stars = ratingText(item);
  if (stars) parts.push(`⭐ ${stars}`);
  return parts.filter(Boolean).join(' · ');
}

const upFirst = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** Текст карточки в HTML-разметке Telegram. Ссылки «где смотреть», «в календарь» и «открыть» — кнопками под ней. */
export function cardText(item, { header, maxDescription = 700 } = {}) {
  const t = TYPES[item.type] || TYPES.other;
  const m = parseMeta(item.meta);
  const isEvent = item.type === 'event';
  const lines = header ? [header, ''] : [];

  lines.push(`<b>${esc(item.title)}</b>`);
  if (item.original_title) lines.push(`<i>${esc(item.original_title)}</i>`);
  const about = isEvent ? [t.one, eventLine(m)] : facts({ ...item, meta: m });
  lines.push(`${t.icon} ${esc(about.filter(Boolean).join(' · '))}`);
  if (item.type === 'place') {
    const where = [m.address, m.city].filter(Boolean).join(', ');
    if (where) lines.push(`📍 ${esc(where)}`);
  }
  const taste = [
    Array.isArray(m.genres) ? m.genres.join(', ') : '', m.cuisine,
    m.tmdb_rating ? `TMDB ${m.tmdb_rating}` : '', m.place_rating ? `★ ${m.place_rating}` : '',
  ].filter(Boolean).join(' · ');
  if (taste) lines.push(esc(taste));
  const people = [m.director ? `реж. ${m.director}` : '', Array.isArray(m.cast) ? m.cast.slice(0, 3).join(', ') : ''].filter(Boolean).join(' · ');
  if (people) lines.push(`🎭 ${esc(people)}`);

  const ours = [];
  if (m.ticket_date) {
    const when = upFirst(whenText(m.ticket_date, m.ticket_time));
    ours.push(`🎫 <b>${esc(when)}</b>${!isEvent && m.venue ? ` · ${esc(m.venue)}` : ''}`);
  }
  const state = stateLine(item, m);
  if (state) ours.push(esc(state));
  if (item.status !== 'done' && watchText(m)) ours.push(`📺 ${esc(watchText(m))}`);
  if (item.note) ours.push(`📝 ${esc(item.note)}`);
  if (ours.length) lines.push('', ...ours);

  const description = maxDescription ? trimTo(cleanDescription(item.description), maxDescription) : '';
  if (description) lines.push('', `<blockquote expandable>${esc(description)}</blockquote>`);

  const footer = [];
  if (item.added_by) footer.push(esc([item.added_by, item.created_at && shortDate(item.created_at.slice(0, 10))].filter(Boolean).join(', ')));
  const linkName = (['game', 'video'].includes(item.type) && m.site) || LINK_NAME[item.type]
    || (/themoviedb\.org/.test(item.url || '') ? 'TMDB' : 'источник');
  if (item.url) footer.push(`<a href="${esc(item.url)}">${esc(linkName)}</a>`);
  if (m.maps_url) footer.push(`<a href="${esc(m.maps_url)}">карта</a>`);
  if (footer.length) lines.push(...(description ? [] : ['']), footer.join(' · '));
  return lines.join('\n');
}

/** Длина текста без разметки: так её считает Telegram. */
const visibleLength = (html) => html.replace(/<[^>]+>/g, '').replace(/&(?:lt|gt|amp);/g, '&').length;

/** Карточка, которая точно влезет: подпись к фото — до 1024 знаков, сообщение — до 4096. */
export function fitCardText(item, { header, limit = 1024 } = {}) {
  for (const maxDescription of [700, 450, 250, 120, 0]) {
    const text = cardText(item, { header, maxDescription });
    if (visibleLength(text) <= limit) return text;
  }
  return cardText({ ...item, note: null, title: trimTo(item.title, 200) }, { header, maxDescription: 0 });
}

/** Можно ли искать похожее через TMDB. */
export function canSuggestSimilar(item) {
  return /^tmdb:(movie|tv):\d+$/.test(item?.source || '');
}

/** Telegram не принимает сообщение целиком, если адрес в кнопке ему не нравится, поэтому сомнительные не ставим. */
function linkButton(text, url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) && u.hostname.includes('.') && u.href.length < 2000 ? { text, url: u.href } : null;
  } catch {
    return null;
  }
}

/** Кнопка, которая открывает запись на полке: в личке — прямо внутри Telegram, в группе — ссылкой. */
export function openButton(siteUrl, { itemId = null, isPrivate = true, text = '📚 Открыть' } = {}) {
  if (!siteUrl) return null;
  const site = siteUrl.replace(/\/$/, '');
  if (isPrivate) return { text, web_app: { url: itemId ? `${site}/?item=${itemId}` : site } };
  return linkButton(text, itemId ? `${site}/#item=${itemId}` : site);
}

const inPairs = (buttons) => {
  const rows = [];
  for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
  return rows;
};

/** Оценка от 1 до 10 на месте кнопок карточки: после «Посмотрено» и по кнопке «Оценить». */
function ratingRows(item, viewer) {
  const mine = viewer ? ratingsOf(item)[viewer] : null;
  const row = (from) => Array.from({ length: 5 }, (_, i) => from + i)
    .map((n) => button(n === mine ? `● ${n}` : String(n), `rt:${item.id}:${n}:c`));
  const last = mine
    ? [button('Убрать оценку', `rt:${item.id}:0:c`), button('← Назад', `rt:${item.id}:x:c`)]
    : [button('Пропустить', `rt:${item.id}:x:c`)];
  return [row(1), row(6), last];
}

/** Нижний ряд карточки. «Да, удалить» встаёт ровно туда, где была «Удалить»: второй быстрый тап попадает в неё. */
export function toolsRow(item, { siteUrl = null, isPrivate = true, confirm = false } = {}) {
  if (confirm) return [button('↩️ Отмена', `v:${item.id}`), button('🗑 Да, удалить', `dy:${item.id}`)];
  return [
    openButton(siteUrl, { itemId: item.id, isPrivate }),
    button('⋯ Ещё', `mr:${item.id}`),
    button('🗑 Удалить', `dl:${item.id}`),
  ].filter(Boolean);
}

/**
 * Кнопки под карточкой. mode: 'main' | 'more' | 'type' | 'rate' | 'confirm-delete'.
 * viewer — имя того, в чьём личном чате карточка (для «Тоже хочу» и своей оценки), extraRows — дополнительные ряды.
 */
export function cardKeyboard(item, mode = 'main', { randomType = null, viewer = null, extraRows = [], siteUrl = null, isPrivate = true } = {}) {
  const id = item.id;
  const m = parseMeta(item.meta);
  const extra = [...(randomType ? [[button('🎲 Другой вариант', `rd:${randomType}:${id}`)]] : []), ...extraRows];

  if (mode === 'type') {
    const types = Object.entries(TYPES).map(([k, v]) => button(`${k === item.type ? '● ' : `${v.icon} `}${v.one}`, `ty:${id}:${k}`));
    return { inline_keyboard: [...inPairs(types), [button('← Назад', `mr:${id}`)], ...extra] };
  }
  if (mode === 'rate') return { inline_keyboard: [...ratingRows(item, viewer), ...extra] };
  if (mode === 'more') {
    const more = [button('🏷 Сменить тип', `tm:${id}`)];
    if (canRefresh(item)) more.push(button('🔄 Обновить', `rf:${id}`));
    if (canWatch(item)) more.push(button('🔗 Своя ссылка', `wl:${id}`));
    if (item.status !== 'done' && canSuggestSimilar(item)) more.push(button('🎯 Похожее', `sm:${id}`));
    return { inline_keyboard: [...inPairs(more), [button('← Назад', `v:${id}`)], ...extra] };
  }

  const statusRow = STATUSES.map((s) => {
    const label = statusLabel(item.type, s);
    return button(item.status === s ? `● ${label}` : label, `st:${id}:${s}`);
  });

  // Только то, что имеет смысл сейчас: остальное — под «Ещё».
  const now = [];
  if (item.status === 'done') now.push(button('⭐ Оценить', `ra:${id}`));
  if (item.status === 'in_progress' && ['series', 'anime'].includes(item.type)) now.push(button('➕ Серия', `pg:${id}`));
  if (viewer && item.status === 'want' && item.added_by && viewer !== item.added_by) {
    now.push(button(wantersOf(item).includes(viewer) ? '✓ Тоже хочу' : '👍 Тоже хочу', `tw:${id}`));
  }
  if (canHaveTickets(item, m)) now.push(button(m.ticket_date ? '🎫 Изменить дату' : '🎫 Билеты', `tk:${id}`));
  if (m.ticket_date && m.ticket_date >= today()) {
    now.push(linkButton('📅 В календарь', googleCalendarUrl({ ...item, title: trimTo(item.title, 80), description: null }, m)));
  }
  if (canWatch(item) && item.status !== 'done') now.push(linkButton('📺 Где смотреть', watchUrl(item, m)));
  if (item.status === 'done' && canSuggestSimilar(item)) now.push(button('🎯 Похожее', `sm:${id}`));
  if (item.type === 'video') now.push(button('🔍 Что внутри?', `rv:${id}`));
  if (!item.poster_url) now.push(button('🖼 Найти картинку', `pi:${id}`));

  return {
    inline_keyboard: [
      statusRow, ...inPairs(now.filter(Boolean)),
      toolsRow(item, { siteUrl, isPrivate, confirm: mode === 'confirm-delete' }), ...extra,
    ],
  };
}
