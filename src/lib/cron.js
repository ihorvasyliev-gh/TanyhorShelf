// Работа по расписанию: напоминания о билетах, новые сезоны, «появилось на стриминге»,
// «вышел в прокат», недельная сводка и автонастройка бота после деплоя.
// Запускается из GitHub Actions раз в час (GET /cron) и заодно при сообщениях боту,
// если давно не запускалась. Повторный запуск безопасен: каждое напоминание уходит один раз.
import { tg, allowedUsers, esc } from './telegram.js';
import { kvGet, kvSet } from './kv.js';
import { autoSetup } from './setup.js';
import { tmdbDetails } from './sources.js';
import { parseMeta, updateItem, shortLine, ticketLine, formatDate } from './items.js';
import { sendCard } from './bot.js';

const TZ = 'Europe/Dublin';
const HOUR = 3600_000;

/** Дата и время по Дублину: { date: '2026-12-19', hour: 20, weekday: 'Sat' }. */
export function dublinParts(now = new Date()) {
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23',
  });
  const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute), weekday: p.weekday };
}

/** Местное время в Дублине → момент в UTC (учитывает летнее время). */
export function dublinToUtc(date, time = '00:00') {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const p = dublinParts(new Date(guess));
  const [gy, gmo, gd] = p.date.split('-').map(Number);
  const shown = Date.UTC(gy, gmo - 1, gd, p.hour, p.minute);
  return new Date(guess - (shown - guess));
}

function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

function makeCtx(env, siteUrl) {
  return { env, db: env.DB, siteUrl, users: allowedUsers(env), later: [] };
}

async function toAll(ctx, fn) {
  for (const id of ctx.users.keys()) {
    await fn(id).catch((err) => console.log(`cron send ${id} failed: ${err}`));
  }
}

// ---------- билеты ----------

export async function ticketReminders(ctx, now = new Date()) {
  const { date: today, hour } = dublinParts(now);
  const tomorrow = addDays(today, 1);
  const { results } = await ctx.db.prepare(
    "SELECT * FROM items WHERE json_extract(meta, '$.ticket_date') IN (?, ?)",
  ).bind(today, tomorrow).all();
  let sent = 0;
  for (const it of results) {
    const m = parseMeta(it.meta);
    const reminded = m.reminded && typeof m.reminded === 'object' ? { ...m.reminded } : {};
    const when = ticketLine(m);
    const what = it.type === 'event' ? 'билеты' : `кино${m.venue ? `, ${m.venue}` : ''}`;
    let header = null;
    let key = null;
    if (m.ticket_date === tomorrow && hour >= 10 && !reminded[`d:${tomorrow}`]) {
      key = `d:${tomorrow}`;
      header = `⏰ Завтра ${what}: ${esc(when)}`;
    } else if (m.ticket_date === today && m.ticket_time) {
      const left = dublinToUtc(today, m.ticket_time) - now;
      if (left > 0.25 * HOUR && left <= 3.5 * HOUR && !reminded[`h:${today} ${m.ticket_time}`]) {
        key = `h:${today} ${m.ticket_time}`;
        const hours = Math.max(1, Math.round(left / HOUR));
        header = `⏰ Через ${hours} ${hours === 1 ? 'час' : hours < 5 ? 'часа' : 'часов'} ${what}: ${esc(when)}`;
      }
    } else if (m.ticket_date === today && !m.ticket_time && hour >= 9 && !reminded[`t:${today}`]) {
      key = `t:${today}`;
      header = `⏰ Сегодня ${what}`;
    }
    if (!key) continue;
    reminded[key] = true;
    // Храним только отметки для текущей даты билетов: при смене даты напомним заново.
    for (const k of Object.keys(reminded)) if (!k.includes(m.ticket_date)) delete reminded[k];
    const updated = await updateItem(ctx.db, it.id, { meta: JSON.stringify({ ...m, reminded }) });
    await toAll(ctx, (id) => sendCard(ctx, id, updated, { header }));
    sent += 1;
  }
  return sent;
}

// ---------- новые сезоны, стриминг, прокат ----------

/** Проверяет несколько записей из TMDB (по кругу, давно не проверенные первыми) и сообщает о новостях. */
export async function tmdbChecks(ctx, now = new Date(), limit = 6) {
  if (!ctx.env.TMDB_TOKEN) return { checked: 0, notified: 0 };
  const today = dublinParts(now).date;
  const { results } = await ctx.db.prepare(
    `SELECT * FROM items WHERE source LIKE 'tmdb:%'
     ORDER BY COALESCE(json_extract(meta, '$.checked_at'), '') ASC, id ASC LIMIT ?`,
  ).bind(limit).all();
  let checked = 0;
  let notified = 0;
  for (const it of results) {
    const src = /^tmdb:(movie|tv):(\d+)$/.exec(it.source || '');
    if (!src) continue;
    const fresh = await tmdbDetails(ctx.env, src[1], src[2]).catch(() => null);
    const old = parseMeta(it.meta);
    const meta = { ...old, ...(fresh?.meta || {}), checked_at: now.toISOString() };
    if (fresh && !fresh.meta?.watch) delete meta.watch;
    checked += 1;
    const news = [];
    if (fresh && old.checked_at && it.status !== 'done') {
      const fm = fresh.meta || {};
      if (src[1] === 'tv' && fm.last_season && old.last_season && fm.last_season > old.last_season) {
        news.push(`📺 Вышел ${fm.last_season} сезон`);
      }
      const had = Array.isArray(old.watch?.stream) && old.watch.stream.length;
      if (it.status === 'want' && !had && fm.watch?.stream?.length) {
        news.push(`📺 Теперь можно посмотреть: ${fm.watch.stream.join(', ')}`);
      }
      const lastCheck = String(old.checked_at).slice(0, 10);
      if (src[1] === 'movie' && it.status === 'want' && fm.release_date && fm.release_date > lastCheck && fm.release_date <= today) {
        news.push('🍿 Вышел в прокат');
      }
    }
    const updated = await updateItem(ctx.db, it.id, { meta: JSON.stringify(meta) });
    if (news.length) {
      const header = news.map(esc).join('\n');
      await toAll(ctx, (id) => sendCard(ctx, id, updated, { header }));
      notified += 1;
    }
  }
  return { checked, notified };
}

// ---------- недельная сводка ----------

function isoWeek(date) {
  const d = new Date(`${date}T12:00:00Z`);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((d - firstThursday) / 86400000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/** Воскресенье вечером: что добавили и посмотрели за неделю, ближайшие билеты и что давно лежит. */
export async function weeklyDigest(ctx, now = new Date()) {
  if (/^(off|no|false|0)$/i.test(String(ctx.env.DIGEST || '').trim())) return false;
  const p = dublinParts(now);
  if (p.weekday !== 'Sun' || p.hour < 18) return false;
  const week = isoWeek(p.date);
  if (await kvGet(ctx.db, 'digest_week') === week) return false;
  await kvSet(ctx.db, 'digest_week', week);

  const since = new Date(now - 7 * 24 * HOUR).toISOString();
  const added = (await ctx.db.prepare('SELECT * FROM items WHERE created_at >= ? ORDER BY created_at').bind(since).all()).results;
  const done = (await ctx.db.prepare("SELECT * FROM items WHERE json_extract(meta, '$.done_at') >= ? ORDER BY json_extract(meta, '$.done_at')").bind(since).all()).results;
  const soon = (await ctx.db.prepare(
    "SELECT * FROM items WHERE json_extract(meta, '$.ticket_date') BETWEEN ? AND ? ORDER BY json_extract(meta, '$.ticket_date'), json_extract(meta, '$.ticket_time')",
  ).bind(p.date, addDays(p.date, 7)).all()).results;
  const old = await ctx.db.prepare("SELECT * FROM items WHERE status = 'want' AND created_at < ? ORDER BY created_at ASC LIMIT 1")
    .bind(new Date(now - 30 * 24 * HOUR).toISOString()).first();
  if (!added.length && !done.length && !soon.length) return false;

  const list = (items) => items.slice(0, 8).map((it) => `• ${esc(shortLine(it))}${it.added_by ? ` — ${esc(it.added_by)}` : ''}  /i_${it.id}`);
  const lines = ['<b>📚 Неделя на полке</b>'];
  if (added.length) lines.push('', `<b>Добавили (${added.length})</b>`, ...list(added));
  if (done.length) lines.push('', `<b>Посмотрели, прочитали, купили (${done.length})</b>`, ...list(done));
  if (soon.length) {
    lines.push('', '<b>Билеты на неделю</b>', ...soon.map((it) => `• ${esc(formatDate(parseMeta(it.meta).ticket_date, false))} — ${esc(it.title)}  /i_${it.id}`));
  }
  if (old) lines.push('', `Давно лежит: ${esc(shortLine(old))}  /i_${old.id}`);
  if (ctx.siteUrl) lines.push('', `<a href="${esc(ctx.siteUrl)}">Вся полка</a>`);
  await toAll(ctx, (id) => tg(ctx.env, 'sendMessage', {
    chat_id: id, text: lines.join('\n'), parse_mode: 'HTML', link_preview_options: { is_disabled: true },
  }));
  return true;
}

// ---------- запуск ----------

/**
 * Один проход. minGapMin — не чаще, чем раз в столько минут (защищает от лишних запусков,
 * поэтому /cron можно открывать без пароля).
 */
export async function runCron(env, siteUrl, { minGapMin = 20, now = new Date() } = {}) {
  if (!env.DB || !env.TELEGRAM_BOT_TOKEN) return { ok: false, error: 'not configured' };
  const last = await kvGet(env.DB, 'cron_last');
  if (last && now - Date.parse(last) < minGapMin * 60_000) return { ok: true, skipped: true, last };
  await kvSet(env.DB, 'cron_last', now.toISOString());

  const ctx = makeCtx(env, siteUrl);
  const out = { ok: true, at: now.toISOString() };
  const step = async (name, fn) => {
    try {
      out[name] = await fn();
    } catch (err) {
      console.log(`cron ${name} failed: ${err && err.stack || err}`);
      out[name] = { error: String(err && err.message || err) };
    }
  };
  await step('setup', async () => (await autoSetup(env, siteUrl))?.ok ?? 'up to date');
  await step('reminders', () => ticketReminders(ctx, now));
  await step('tmdb', () => tmdbChecks(ctx, now));
  await step('digest', () => weeklyDigest(ctx, now));
  await Promise.allSettled(ctx.later);
  return out;
}
