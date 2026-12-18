// GET /telegram/setup — регистрирует вебхук бота на этот сайт и список команд.
// Повторный вызов безопасен: вебхук просто снова указывает сюда же.
import { tg, webhookSecret } from '../../src/lib/telegram.js';

export async function onRequestGet({ request, env }) {
  const json = (body, status = 200) => new Response(JSON.stringify(body, null, 2), {
    status, headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });

  if (!env.TELEGRAM_BOT_TOKEN) {
    return json({ ok: false, error: 'Нет секрета TELEGRAM_BOT_TOKEN в настройках Pages.' }, 500);
  }

  const origin = new URL(request.url).origin;
  const host = new URL(origin).hostname;
  const allowedHost = env.SITE_URL
    ? new URL(env.SITE_URL).hostname === host
    : !(host.endsWith('.pages.dev') && host.split('.').length > 3); // не превью-деплой
  if (!allowedHost) {
    return json({ ok: false, error: 'Вебхук настраивается только с основного адреса сайта.' }, 400);
  }

  const me = await tg(env, 'getMe', {});
  if (!me.ok) return json({ ok: false, error: 'Telegram не принял токен бота.', details: me.description }, 400);

  const hook = await tg(env, 'setWebhook', {
    url: `${origin}/telegram/webhook`,
    secret_token: await webhookSecret(env),
    allowed_updates: ['message', 'callback_query'],
    drop_pending_updates: true,
  });
  // Описание бота со ссылкой на сайт: короткое видно в профиле, длинное — в пустом чате до /start.
  const site = env.SITE_URL || origin;
  await tg(env, 'setMyShortDescription', {
    short_description: `Полка: что посмотреть, почитать и купить. Сайт: ${site}`.slice(0, 120),
  });
  await tg(env, 'setMyDescription', {
    description: [
      'Общая полка того, что хочется посмотреть, почитать, поиграть или купить.',
      'Присылайте название, описание словами, скриншот или ссылку, и бот добавит это на полку.',
      `Вся полка на сайте: ${site}`,
    ].join('\n\n'),
  });
  await tg(env, 'setChatMenuButton', { menu_button: { type: 'commands' } });
  await tg(env, 'setMyCommands', {
    commands: [
      { command: 'menu', description: '📋 Полка по категориям' },
      { command: 'random', description: '🎲 Что выбрать из «Хочу»' },
      { command: 'find', description: '🔎 Поиск по полке (/find дюна)' },
      { command: 'tickets', description: '🎫 Наши билеты' },
      { command: 'list', description: 'Последние записи (можно: /list видео)' },
      { command: 'pictures', description: '🖼 Найти картинки, где их нет' },
      { command: 'help', description: 'Как пользоваться' },
      { command: 'id', description: 'Мой Telegram ID' },
    ],
  });

  return json({
    ok: hook.ok,
    bot: `@${me.result.username}`,
    webhook: `${origin}/telegram/webhook`,
    telegram: hook.description,
    allowed_users_configured: Boolean(env.ALLOWED_USERS),
  });
}
