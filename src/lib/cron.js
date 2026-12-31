// Работа по расписанию: напоминания о билетах, новые сезоны, «появилось на стриминге»,
// «вышел в прокат», недельная сводка и автонастройка бота после деплоя.
// Запускается из GitHub Actions раз в час (GET /cron) и заодно при сообщениях боту,
// если давно не запускалась. Повторный запуск безопасен: каждое напоминание уходит один раз.
import { allowedUsers, esc } from './telegram.js';
import { kvGet, kvSet } from './kv.js';
import { autoSetup, needsSetup } from './setup.js';
import { tmdbDetails } from './sources.js';
import { parseMeta, updateItem, ticketLine, cleanImages } from './items.js';
import { detailsForBare, applyFresh } from './add.js';
import { sendCard } from './bot.js';
import { dublinParts, dublinToUtc, addDays } from './dates.js';
import { weeklyDigest } from './digest.js';

export { dublinParts, dublinToUtc };

const HOUR = 3600_000;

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

// ---------- пустые карточки ----------

/**
 * Дозаполняет записи, которые попали на полку без данных из каталога: аниме, которого раньше не находили,
 * и названия из списков, которых в TMDB ещё не было. Берёт только точное совпадение по названию,
 * не нашлось — пробует снова через день.
 */
export async function fillBare(ctx, now = new Date(), limit = 6) {
  if (!ctx.env.TMDB_TOKEN) return 0;
  const { results } = await ctx.db.prepare(
    `SELECT * FROM items WHERE source IS NULL AND url IS NULL
       AND (type = 'anime' OR (type IN ('movie', 'series') AND json_extract(meta, '$.unmatched') = 1))
       AND COALESCE(json_extract(meta, '$.looked_at'), '') < ?
     ORDER BY COALESCE(json_extract(meta, '$.looked_at'), '') ASC, id ASC LIMIT ?`,
  ).bind(new Date(now - 24 * HOUR).toISOString(), limit).all();
  let filled = 0;
  for (const it of results) {
    const fresh = await detailsForBare(ctx.env, it);
    if (fresh && await applyFresh(ctx.db, it, fresh, { skipClash: true })) filled += 1;
    else await updateItem(ctx.db, it.id, { meta: JSON.stringify({ ...parseMeta(it.meta), looked_at: now.toISOString() }) });
  }
  return filled;
}

// ---------- запуск ----------

/**
 * Один проход. minGapMin — не чаще, чем раз в столько минут (защищает от лишних запусков,
 * поэтому /cron можно открывать без пароля).
 */
export async function runCron(env, siteUrl, { minGapMin = 20, now = new Date() } = {}) {
  if (!env.DB || !env.TELEGRAM_BOT_TOKEN) return { ok: false, error: 'not configured' };
  const last = await kvGet(env.DB, 'cron_last');
  // Сразу после деплоя настройку бота не откладываем, даже если проход был только что.
  const recent = last && now - Date.parse(last) < minGapMin * 60_000;
  if (recent && !await needsSetup(env, siteUrl)) return { ok: true, skipped: true, last };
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
  await step('filled', () => fillBare(ctx, now));
  await step('images', async () => (await cleanImages(env.DB))?.meta?.changes ?? 0);
  await Promise.allSettled(ctx.later);
  return out;
}
