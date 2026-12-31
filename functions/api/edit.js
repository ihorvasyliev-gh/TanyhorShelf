// POST /api/edit — правка полки с сайта, открытого внутри Telegram (Mini App).
// Кто правит, подтверждает сам Telegram: заголовок X-Telegram-Init-Data подписан токеном бота.
// Тело: { id, action, value }.
// action: whoami | add | status | rate | note | want | progress | ticket | type | delete | restore.
import { authorize, json } from '../../src/lib/webapp.js';
import { allowedUsers, trimTo } from '../../src/lib/telegram.js';
import {
  TYPES, STATUSES, getItem, updateItem, changeItem, removeItem, restoreItem, ratingFields, statusFields, toggleWantFields, progressFields,
  ticketFields, parseMeta,
} from '../../src/lib/items.js';
import { ensurePicture } from '../../src/lib/pictures.js';
import { addPicked } from '../../src/lib/add.js';
import { notifyOthers } from '../../src/lib/bot.js';

const out = (item) => (item ? { ...item, meta: parseMeta(item.meta) } : null);

export async function onRequestPost({ request, env, waitUntil }) {
  if (!env.DB || !env.TELEGRAM_BOT_TOKEN) return json({ ok: false, error: 'База или бот не настроены.' }, 503);
  const user = await authorize(request, env);
  if (!user) return json({ ok: false, error: 'Нет доступа: откройте полку из бота.' }, 403);
  const { name } = user;

  const body = await request.json().catch(() => ({}));
  const action = String(body.action || '');
  if (action === 'whoami') return json({ ok: true, name });
  if (action === 'add') return add({ request, env, waitUntil }, user, body.value);

  if (action === 'restore') {
    const item = Number.isInteger(body.value) ? await restoreItem(env.DB, body.value) : null;
    return item ? json({ ok: true, item: out(item), name }) : json({ ok: false, error: 'Вернуть уже не получится.' }, 410);
  }

  const id = Number(body.id);
  const item = Number.isInteger(id) && id > 0 ? await getItem(env.DB, id) : null;
  if (!item) return json({ ok: false, error: 'Этой записи на полке уже нет.' }, 404);

  let fields = null; // или функция (item) → поля, если правка зависит от того, что уже записано
  if (action === 'status' && STATUSES.includes(body.value)) fields = (it) => statusFields(it, body.value);
  else if (action === 'type' && TYPES[body.value]) fields = { type: body.value };
  else if (action === 'rate') {
    const n = body.value == null ? null : Number(body.value);
    if (n != null && !(n >= 1 && n <= 10)) return json({ ok: false, error: 'Оценка от 1 до 10.' }, 400);
    fields = (it) => ratingFields(it, name, n);
  } else if (action === 'note') {
    const note = String(body.value ?? '').trim();
    fields = { note: note ? trimTo(note, 500) : null };
  } else if (action === 'want') fields = (it) => toggleWantFields(it, name);
  else if (action === 'progress') {
    const v = body.value || {};
    fields = (it) => progressFields(it, v.next ? { next: true } : {
      season: Number(v.season) || undefined, episode: Number(v.episode) || undefined,
      page: Number(v.page) || undefined, percent: v.percent != null ? Number(v.percent) : undefined,
    });
  } else if (action === 'ticket') {
    const v = body.value;
    if (v && !validTicket(v)) return json({ ok: false, error: 'Проверьте дату и время билета.' }, 400);
    fields = (it) => ticketFields(it, v ? { date: v.date, time: v.time || null, venue: trimTo(String(v.venue || '').trim(), 60) } : null);
  } else if (action === 'delete') {
    return json({ ok: true, deleted: id, undo: await removeItem(env.DB, item) });
  }
  if (!fields) return json({ ok: false, error: 'Непонятное действие.' }, 400);
  const updated = typeof fields === 'function' ? await changeItem(env.DB, item, fields) : await updateItem(env.DB, id, fields);
  if (!updated) return json({ ok: false, error: 'Этой записи на полке уже нет.' }, 404);
  return json({ ok: true, item: out(updated), name });
}

function validTicket({ date, time }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || Number.isNaN(Date.parse(date))) return false;
  return !time || /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
}

/** Новая запись из приложения. Обложку ищем и второго человека уведомляем уже после ответа, чтобы не ждать. */
async function add({ request, env, waitUntil }, user, value) {
  const res = await addPicked(env, env.DB, value, user).catch((err) => {
    console.log(`add failed: ${err && err.stack || err}`);
    return { error: 'Не получилось добавить, попробуйте ещё раз.' };
  });
  if (res.error) return json({ ok: false, error: res.error }, 422);
  if (!res.duplicate) {
    const ctx = { env, db: env.DB, siteUrl: env.SITE_URL || new URL(request.url).origin, users: allowedUsers(env), later: [] };
    const rest = (async () => {
      const item = await ensurePicture(ctx, res.item);
      notifyOthers(ctx, user.id, user, item);
      await Promise.allSettled(ctx.later);
    })().catch((err) => console.log(`after add failed: ${err}`));
    if (typeof waitUntil === 'function') waitUntil(rest);
    else await rest;
  }
  return json({ ok: true, item: out(res.item), duplicate: res.duplicate, name: user.name });
}
