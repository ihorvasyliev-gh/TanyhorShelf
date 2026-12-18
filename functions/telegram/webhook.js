// POST /telegram/webhook — сюда Telegram присылает сообщения боту.
import { webhookSecret } from '../../src/lib/telegram.js';
import { handleUpdate } from '../../src/lib/bot.js';

export async function onRequestPost({ request, env, waitUntil }) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.DB) return new Response('not configured', { status: 503 });

  const expected = await webhookSecret(env);
  if (request.headers.get('X-Telegram-Bot-Api-Secret-Token') !== expected) {
    return new Response('forbidden', { status: 403 });
  }

  const update = await request.json().catch(() => null);
  if (!update) return new Response('bad request', { status: 400 });

  const siteUrl = env.SITE_URL || new URL(request.url).origin;
  // Отвечаем Telegram сразу, а работу доделываем в фоне.
  waitUntil(handleUpdate(update, env, siteUrl));
  return new Response('ok');
}
