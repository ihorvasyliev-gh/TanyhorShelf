// GET /api/search?q=дюна — что можно добавить на полку. Только для тех, кто открыл полку из бота.
import { authorize, json } from '../../src/lib/webapp.js';
import { searchToAdd } from '../../src/lib/add.js';

export async function onRequestGet({ request, env }) {
  if (!env.DB || !env.TELEGRAM_BOT_TOKEN) return json({ ok: false, error: 'База или бот не настроены.' }, 503);
  if (!await authorize(request, env)) return json({ ok: false, error: 'Нет доступа: откройте полку из бота.' }, 403);
  try {
    return json({ ok: true, results: await searchToAdd(env, env.DB, new URL(request.url).searchParams.get('q')) });
  } catch (err) {
    console.log(`search failed: ${err && err.stack || err}`);
    return json({ ok: false, error: 'Поиск не ответил, попробуйте ещё раз.' }, 502);
  }
}
