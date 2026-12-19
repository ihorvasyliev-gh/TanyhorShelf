// POST /api/edit — правка полки с сайта, открытого внутри Telegram (Mini App).
// Кто правит, подтверждает сам Telegram: заголовок X-Telegram-Init-Data подписан токеном бота.
// Тело: { id, action, value }. action: whoami | status | rate | note | want | progress | delete.
import { validateInitData } from '../../src/lib/webapp.js';
import { allowedUsers, trimTo } from '../../src/lib/telegram.js';
import {
  STATUSES, getItem, updateItem, deleteItem, ratingFields, statusFields, toggleWantFields, progressFields, parseMeta,
} from '../../src/lib/items.js';
import { deleteImages } from '../../src/lib/pictures.js';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

const out = (item) => (item ? { ...item, meta: parseMeta(item.meta) } : null);

export async function onRequestPost({ request, env }) {
  if (!env.DB || !env.TELEGRAM_BOT_TOKEN) return json({ ok: false, error: 'not configured' }, 503);
  const auth = await validateInitData(request.headers.get('X-Telegram-Init-Data') || '', env.TELEGRAM_BOT_TOKEN);
  const name = auth ? allowedUsers(env).get(Number(auth.user.id)) : null;
  if (!name) return json({ ok: false, error: 'Нет доступа: откройте полку из бота.' }, 403);

  const body = await request.json().catch(() => ({}));
  const action = String(body.action || '');
  if (action === 'whoami') return json({ ok: true, name });

  const id = Number(body.id);
  const item = Number.isInteger(id) && id > 0 ? await getItem(env.DB, id) : null;
  if (!item) return json({ ok: false, error: 'Запись уже удалена.' }, 404);

  let fields = null;
  if (action === 'status' && STATUSES.includes(body.value)) fields = statusFields(item, body.value);
  else if (action === 'rate') {
    const n = body.value == null ? null : Number(body.value);
    if (n != null && !(n >= 1 && n <= 10)) return json({ ok: false, error: 'Оценка от 1 до 10.' }, 400);
    fields = ratingFields(item, name, n);
  } else if (action === 'note') {
    const note = String(body.value ?? '').trim();
    fields = { note: note ? trimTo(note, 500) : null };
  } else if (action === 'want') fields = toggleWantFields(item, name);
  else if (action === 'progress') {
    const v = body.value || {};
    fields = progressFields(item, v.next ? { next: true } : {
      season: Number(v.season) || undefined, episode: Number(v.episode) || undefined,
      page: Number(v.page) || undefined, percent: v.percent != null ? Number(v.percent) : undefined,
    });
  } else if (action === 'delete') {
    await deleteItem(env.DB, id);
    await deleteImages(env.DB, id).catch(() => null);
    return json({ ok: true, deleted: id });
  }
  if (!fields) return json({ ok: false, error: 'Непонятное действие.' }, 400);
  const updated = await updateItem(env.DB, id, fields);
  return json({ ok: true, item: out(updated), name });
}
