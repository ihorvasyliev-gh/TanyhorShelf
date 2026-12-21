// Недельная сводка: что закрыли и что добавили за неделю, билеты на ближайшие дни
// и одна запись, которая давно ждёт. Уходит в воскресенье вечером (см. cron.js),
// а по команде /digest её можно получить в любой момент.
import { tg, esc, trimTo } from './telegram.js';
import { kvGet, kvSet } from './kv.js';
import { TYPES, parseMeta, formatDate, ratingsOf, plural } from './items.js';
import { dublinParts, addDays } from './dates.js';

const DAY = 86400_000;
const NEW_LIMIT = 15;
const DONE_LIMIT = 8;
const WEEKDAYS = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const TYPE_ORDER = Object.keys(TYPES);
const DONE_VERB = {
  movie: 'посмотрели', series: 'посмотрели', anime: 'посмотрели', video: 'посмотрели', book: 'прочитали',
  game: 'прошли', purchase: 'купили', event: 'сходили', place: 'побывали', other: 'сделали',
};

/** ['посмотрели', 'прочитали', 'купили'] → 'посмотрели, прочитали и купили'. */
export function joinWords(words) {
  if (words.length < 2) return words[0] || '';
  return `${words.slice(0, -1).join(', ')} и ${words[words.length - 1]}`;
}

/** '2026-12-14', '2026-12-20' → '14–20 декабря'; через месяц: '28 декабря – 3 января'. */
export function weekRange(from, to) {
  const [, fm, fd] = from.split('-').map(Number);
  const [, tm, td] = to.split('-').map(Number);
  if (fm === tm) return `${fd}–${td} ${MONTHS_GEN[tm - 1]}`;
  return `${fd} ${MONTHS_GEN[fm - 1]} – ${td} ${MONTHS_GEN[tm - 1]}`;
}

/** «Сегодня, 19:30», «Завтра», «Ср, 23 декабря, 20:00». */
export function ticketWhen(m, today) {
  const d = m.ticket_date;
  const weekday = WEEKDAYS[new Date(`${d}T12:00:00Z`).getUTCDay()];
  const day = d === today ? 'Сегодня' : d === addDays(today, 1) ? 'Завтра' : `${weekday}, ${formatDate(d, false)}`;
  return m.ticket_time ? `${day}, ${m.ticket_time}` : day;
}

/** «2 месяца», «больше года»: сколько запись лежит на полке. */
export function waitingFor(createdAt, now = new Date()) {
  const days = Math.floor((now - Date.parse(createdAt)) / DAY);
  const months = Math.floor(days / 30);
  if (months < 1) return `${days}\u00a0${plural(days, ['день', 'дня', 'дней'])}`;
  if (months < 12) return `${months}\u00a0${plural(months, ['месяц', 'месяца', 'месяцев'])}`;
  const years = Math.floor(days / 365);
  return years < 2 ? 'больше года' : `${years}\u00a0${plural(years, ['год', 'года', 'лет'])}`;
}

/** Имя бота для ссылок t.me/<бот>?start=i_12: запоминаем после первого getMe. */
export async function botUsername(env, db) {
  const saved = await kvGet(db, 'bot_username').catch(() => null);
  if (saved) return saved;
  const me = await tg(env, 'getMe', {}).catch(() => null);
  const name = me?.ok ? me.result?.username : null;
  if (name) await kvSet(db, 'bot_username', name).catch(() => {});
  return name || null;
}

/**
 * Название записи ссылкой: нажали — бот присылает карточку, как по /i_12.
 * Без имени бота ведём на запись на сайте, а без сайта оставляем команду /i_12 в конце строки.
 */
function linker(bot, siteUrl) {
  const site = siteUrl ? siteUrl.replace(/\/$/, '') : '';
  return (it) => {
    const title = esc(trimTo(it.title, 60));
    if (bot) return { title: `<a href="https://t.me/${bot}?start=i_${it.id}">${title}</a>`, tail: '' };
    if (site) return { title: `<a href="${esc(site)}/#item=${it.id}">${title}</a>`, tail: '' };
    return { title, tail: `  /i_${it.id}` };
  };
}

/** «🎬 Дюна · 2021 · ⭐ Игорь 8» — иконка, название ссылкой и подробности через точку. */
function line(link, it, extra = []) {
  const t = TYPES[it.type] || TYPES.other;
  const m = parseMeta(it.meta);
  const when = it.type === 'event' ? (m.date ? formatDate(m.date) : '') : (it.year ? String(it.year) : '');
  const { title, tail } = link(it);
  return [`${t.icon} ${title}`, esc(when), ...extra].filter(Boolean).join(' · ') + tail;
}

const byType = (a, b) => (TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type))
  || String(b.created_at || '').localeCompare(String(a.created_at || ''));

/** Длинный список прячем в сворачиваемую цитату, чтобы сводка оставалась короткой. */
function quote(lines) {
  return `<blockquote${lines.length > 5 ? ' expandable' : ''}>${lines.join('\n')}</blockquote>`;
}

/**
 * Текст и кнопки сводки за 7 дней до now. null — если за неделю ничего не было и билетов нет.
 * ctx: { env, db, siteUrl }; chatId > 0 — личка, там полка открывается прямо в Telegram.
 */
export async function buildDigest(ctx, now = new Date(), { chatId = 1 } = {}) {
  const p = dublinParts(now);
  const since = new Date(now - 7 * DAY).toISOString();
  const added = (await ctx.db.prepare('SELECT * FROM items WHERE created_at >= ? ORDER BY created_at').bind(since).all()).results;
  const done = (await ctx.db.prepare(
    "SELECT * FROM items WHERE json_extract(meta, '$.done_at') >= ? ORDER BY json_extract(meta, '$.done_at') DESC",
  ).bind(since).all()).results;
  const nowTime = `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
  const tickets = (await ctx.db.prepare(
    "SELECT * FROM items WHERE json_extract(meta, '$.ticket_date') BETWEEN ? AND ? ORDER BY json_extract(meta, '$.ticket_date'), json_extract(meta, '$.ticket_time')",
  ).bind(p.date, addDays(p.date, 7)).all()).results.filter((it) => {
    const m = parseMeta(it.meta);
    return !(m.ticket_date === p.date && m.ticket_time && m.ticket_time <= nowTime);
  });
  if (!added.length && !done.length && !tickets.length) return null;

  // Каждую неделю — другая давняя запись, а не одна и та же самая старая.
  const monthAgo = new Date(now - 30 * DAY).toISOString();
  const oldCount = (await ctx.db.prepare("SELECT COUNT(*) AS n FROM items WHERE status = 'want' AND created_at < ?")
    .bind(monthAgo).first())?.n || 0;
  const old = oldCount
    ? await ctx.db.prepare("SELECT * FROM items WHERE status = 'want' AND created_at < ? ORDER BY created_at ASC, id ASC LIMIT 1 OFFSET ?")
      .bind(monthAgo, Math.floor(now / (7 * DAY)) % oldCount).first()
    : null;

  const link = linker(await botUsername(ctx.env, ctx.db), ctx.siteUrl);
  const lines = [
    '📚 <b>Неделя на полке</b>',
    `<i>${weekRange(addDays(p.date, -6), p.date)}</i>`,
  ];

  if (done.length) {
    const verbs = [...new Set(done.map((it) => DONE_VERB[it.type] || DONE_VERB.other))];
    const head = joinWords(verbs);
    const rows = done.slice(0, DONE_LIMIT).map((it) => {
      const stars = Object.entries(ratingsOf(it)).map(([name, n]) => `${name} ${n}`).join(', ')
        || (it.rating ? `${it.rating}/10` : '');
      return line(link, it, stars ? [`⭐ ${esc(stars)}`] : []);
    });
    if (done.length > DONE_LIMIT) rows.push(`<i>и ещё ${done.length - DONE_LIMIT}</i>`);
    lines.push('', `✅ <b>${head[0].toUpperCase()}${head.slice(1)}</b> · ${done.length}`, ...rows);
  }

  // Новое — то, что добавили за неделю и ещё не закрыли: закрытое уже есть строкой выше.
  const doneIds = new Set(done.map((it) => it.id));
  const fresh = added.filter((it) => !doneIds.has(it.id)).sort(byType);
  if (fresh.length) {
    const rows = fresh.slice(0, NEW_LIMIT).map((it) => line(link, it));
    if (fresh.length > NEW_LIMIT) {
      const more = `и ещё ${fresh.length - NEW_LIMIT}`;
      rows.push(ctx.siteUrl ? `<a href="${esc(ctx.siteUrl)}">${more} на сайте</a>` : `<i>${more}</i>`);
    }
    lines.push('', `🆕 <b>Новое на полке</b> · ${fresh.length}`, quote(rows));
    const by = new Map();
    for (const it of added) if (it.added_by) by.set(it.added_by, (by.get(it.added_by) || 0) + 1);
    if (by.size) {
      const who = [...by].sort((a, b) => b[1] - a[1]).map(([name, n]) => `${esc(name)} ${n}`).join(', ');
      lines.push(`<i>Добавили за неделю: ${who}</i>`);
    }
  }

  if (tickets.length) {
    lines.push('', '🎟️ <b>Билеты на неделю</b>');
    for (const it of tickets) {
      const m = parseMeta(it.meta);
      const { title, tail } = link(it);
      const icon = it.type === 'event' ? '🎫' : '🍿';
      // Название кинотеатра не рвём между строк: «Arc Cinema» переносится целиком.
      const venue = m.venue ? esc(m.venue).replace(/ /g, '\u00a0') : '';
      lines.push(`${icon} <b>${esc(ticketWhen(m, p.date))}</b> — ${[title, venue].filter(Boolean).join(' · ')}${tail}`);
    }
  }

  if (old) {
    lines.push('', '🕰️ <b>Давно ждёт</b>', line(link, old, [`ждёт ${waitingFor(old.created_at, now)}`]));
  }

  const keyboard = ctx.siteUrl
    ? { inline_keyboard: [[chatId > 0
      ? { text: '📚 Открыть полку', web_app: { url: ctx.siteUrl } }
      : { text: '🌐 Открыть сайт', url: ctx.siteUrl }]] }
    : undefined;
  return { text: lines.join('\n'), keyboard };
}

function send(ctx, chatId, digest) {
  return tg(ctx.env, 'sendMessage', {
    chat_id: chatId,
    text: digest.text,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    ...(digest.keyboard ? { reply_markup: digest.keyboard } : {}),
  });
}

/** Сводка по запросу (/digest) в этот чат. false — если за неделю было пусто. */
export async function sendDigest(ctx, chatId, now = new Date()) {
  const digest = await buildDigest(ctx, now, { chatId });
  if (!digest) return false;
  await send(ctx, chatId, digest);
  return true;
}

function isoWeek(date) {
  const d = new Date(`${date}T12:00:00Z`);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((d - firstThursday) / 86400000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/** Воскресенье, после 18:00 по Дублину, один раз за неделю: сводка всем из ALLOWED_USERS. */
export async function weeklyDigest(ctx, now = new Date()) {
  if (/^(off|no|false|0)$/i.test(String(ctx.env.DIGEST || '').trim())) return false;
  const p = dublinParts(now);
  if (p.weekday !== 'Sun' || p.hour < 18) return false;
  const week = isoWeek(p.date);
  if (await kvGet(ctx.db, 'digest_week') === week) return false;
  await kvSet(ctx.db, 'digest_week', week);

  const digest = await buildDigest(ctx, now);
  if (!digest) return false;
  for (const id of ctx.users.keys()) {
    await send(ctx, id, digest).catch((err) => console.log(`digest send ${id} failed: ${err}`));
  }
  return true;
}
