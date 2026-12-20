// Настройка бота: вебхук, описание, команды и кнопка меню (сайт внутри Telegram).
// Запускается при открытии /telegram/setup и сама после нового деплоя (см. cron.js),
// поэтому после обновления кода ничего открывать вручную не нужно.
import { tg, webhookSecret, allowedUsers } from './telegram.js';
import { kvGet, kvSet } from './kv.js';

// Меняйте, когда добавляете команды или новые типы апдейтов: бот перенастроится сам.
export const SETUP_VERSION = '2026-12-20.1';

// Постоянная кнопка «📋 Меню» под полем ввода (в личке с ботом). Меняйте версию, чтобы разослать заново.
export const MENU_KB_VERSION = '1';
export const MENU_BUTTON_TEXT = '📋 Меню';
export const MENU_REPLY_KEYBOARD = {
  keyboard: [[{ text: MENU_BUTTON_TEXT }]],
  resize_keyboard: true,
  is_persistent: true,
  input_field_placeholder: 'Название, ссылка, скрин или голосовое',
};

/** Один раз присылает каждому из ALLOWED_USERS кнопку «📋 Меню» под полем ввода. */
export async function sendMenuKeyboards(env) {
  if (await kvGet(env.DB, 'menu_kb') === MENU_KB_VERSION) return null;
  const sent = [];
  for (const id of allowedUsers(env).keys()) {
    const res = await tg(env, 'sendMessage', {
      chat_id: id,
      text: 'Кнопка «📋 Меню» теперь всегда под полем ввода.',
      reply_markup: MENU_REPLY_KEYBOARD,
    }).catch(() => null);
    if (res?.ok) sent.push(id);
  }
  // Кто ещё не писал боту, получит кнопку на /start.
  await kvSet(env.DB, 'menu_kb', MENU_KB_VERSION);
  return sent.length;
}

export const COMMANDS = [
  { command: 'menu', description: '📋 Полка по категориям' },
  { command: 'random', description: '🎲 Что выбрать (можно: /random комедия до 2 часов)' },
  { command: 'find', description: '🔎 Поиск по полке (/find дюна, /find Таня книги)' },
  { command: 'suggest', description: '🎯 Что нам может понравиться' },
  { command: 'tickets', description: '🎫 Наши билеты' },
  { command: 'digest', description: '📚 Сводка за неделю' },
  { command: 'list', description: 'Последние записи (можно: /list видео)' },
  { command: 'pictures', description: '🖼 Найти картинки, где их нет' },
  { command: 'help', description: 'Как пользоваться' },
  { command: 'id', description: 'Мой Telegram ID' },
];

/** Основной адрес, а не превью-деплой вроде abc123.tanyhorshelf.pages.dev. */
export function isMainHost(env, origin) {
  const host = new URL(origin).hostname;
  if (env.SITE_URL) return new URL(env.SITE_URL).hostname === host;
  return !(host.endsWith('.pages.dev') && host.split('.').length > 3) && host !== 'localhost' && host !== '127.0.0.1';
}

export async function runSetup(env, origin, { dropPending = false } = {}) {
  const me = await tg(env, 'getMe', {});
  if (!me.ok) return { ok: false, error: 'Telegram не принял токен бота.', details: me.description };
  // Имя бота нужно для ссылок t.me/<бот>?start=i_12 в недельной сводке.
  if (env.DB && me.result?.username) await kvSet(env.DB, 'bot_username', me.result.username).catch(() => {});

  const site = (env.SITE_URL || origin).replace(/\/$/, '');
  const hook = await tg(env, 'setWebhook', {
    url: `${origin}/telegram/webhook`,
    secret_token: await webhookSecret(env),
    allowed_updates: ['message', 'callback_query', 'inline_query'],
    drop_pending_updates: dropPending,
  });
  // Описание бота со ссылкой на сайт: короткое видно в профиле, длинное — в пустом чате до /start.
  await tg(env, 'setMyShortDescription', {
    short_description: `Полка: что посмотреть, почитать и купить. Сайт: ${site}`.slice(0, 120),
  });
  await tg(env, 'setMyDescription', {
    description: [
      'Общая полка того, что хочется посмотреть, почитать, поиграть или купить.',
      'Присылайте название, описание словами, голосовое, скриншот или ссылку, и бот добавит это на полку.',
      `Вся полка на сайте: ${site}`,
    ].join('\n\n'),
  });
  // Кнопка слева от поля ввода открывает сайт прямо в Telegram, и там можно менять статус, оценку и заметки.
  const menu = await tg(env, 'setChatMenuButton', {
    menu_button: { type: 'web_app', text: 'Полка', web_app: { url: site } },
  });
  if (!menu.ok) await tg(env, 'setChatMenuButton', { menu_button: { type: 'commands' } });
  await tg(env, 'setMyCommands', { commands: COMMANDS });

  return {
    ok: hook.ok,
    bot: `@${me.result.username}`,
    inline_mode: Boolean(me.result.supports_inline_queries),
    webhook: `${origin}/telegram/webhook`,
    telegram: hook.description,
    menu_button: menu.ok ? 'web_app' : 'commands',
    allowed_users_configured: Boolean(env.ALLOWED_USERS),
    version: SETUP_VERSION,
  };
}

/** Перенастроить бота, если код новее последней настройки. Возвращает результат или null. */
export async function autoSetup(env, origin) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.DB || !isMainHost(env, origin)) return null;
  if (await kvGet(env.DB, 'setup_version') === SETUP_VERSION) return null;
  const res = await runSetup(env, origin, { dropPending: false });
  if (res.ok) {
    await kvSet(env.DB, 'setup_version', SETUP_VERSION);
    res.menu_keyboards = await sendMenuKeyboards(env);
  }
  return res;
}
