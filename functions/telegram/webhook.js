// POST /telegram/webhook — сюда Telegram присылает сообщения боту.
import { webhookSecret } from '../../src/lib/telegram.js';
import { handleUpdate } from '../../src/lib/bot.js';

export async function onRequestPost({ request, env }) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.DB) return new Response('not configured', { status: 503 });

  const expected = await webhookSecret(env);
  if (request.headers.get('X-Telegram-Bot-Api-Secret-Token') !== expected) {
    return new Response('forbidden', { status: 403 });
  }

  const update = await request.json().catch(() => null);
  if (!update) return new Response('bad request', { status: 400 });

  const siteUrl = env.SITE_URL || new URL(request.url).origin;
  // Отвечаем Telegram, когда всё сделано. В фоне (waitUntil) работа обрывается через 30 секунд,
  // а распознавание с веб-поиском может идти дольше; пока запрос открыт, лимита по времени нет.
  await handleUpdate(update, env, siteUrl);
  return new Response('ok');
}
