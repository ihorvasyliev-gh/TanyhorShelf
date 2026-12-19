// GET /telegram/setup — регистрирует вебхук бота на этот сайт, команды и кнопку меню.
// Повторный вызов безопасен. Обычно открывать не нужно: бот перенастраивается сам после деплоя.
import { runSetup, isMainHost, SETUP_VERSION } from '../../src/lib/setup.js';
import { kvSet } from '../../src/lib/kv.js';

export async function onRequestGet({ request, env }) {
  const json = (body, status = 200) => new Response(JSON.stringify(body, null, 2), {
    status, headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });

  if (!env.TELEGRAM_BOT_TOKEN) {
    return json({ ok: false, error: 'Нет секрета TELEGRAM_BOT_TOKEN в настройках Pages.' }, 500);
  }

  const origin = new URL(request.url).origin;
  if (!isMainHost(env, origin)) {
    return json({ ok: false, error: 'Вебхук настраивается только с основного адреса сайта.' }, 400);
  }

  const res = await runSetup(env, origin, { dropPending: true });
  if (res.ok && env.DB) await kvSet(env.DB, 'setup_version', SETUP_VERSION).catch(() => null);
  return json(res, res.ok ? 200 : 400);
}
