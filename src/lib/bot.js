// Логика бота: сообщения и нажатия кнопок.
import { tg, allowedUsers, esc, button, trimTo } from './telegram.js';
import { searchTmdb, tmdbDetails, searchBooks, bookDetails, itemFromLink } from './sources.js';
import {
  TYPES, STATUSES, statusLabel, insertItem, getItem, updateItem, deleteItem, listItems,
  savePending, loadPending, cardText, cardKeyboard, shortLine,
} from './items.js';

const URL_RE = /https?:\/\/[^\s<>"]+/i;

// Слово в начале сообщения подсказывает тип: «книга Мастер и Маргарита».
const PREFIXES = [
  [/^(фильм|кино|movie)(?=[\s:—-]|$)[\s:—-]*/i, 'movie'],
  [/^(сериал|series|show)(?=[\s:—-]|$)[\s:—-]*/i, 'series'],
  [/^(аниме|anime)(?=[\s:—-]|$)[\s:—-]*/i, 'anime'],
  [/^(книга|книгу|book)(?=[\s:—-]|$)[\s:—-]*/i, 'book'],
  [/^(игра|игру|game)(?=[\s:—-]|$)[\s:—-]*/i, 'game'],
  [/^(купить|покупка|хочу купить|buy)(?=[\s:—-]|$)[\s:—-]*/i, 'purchase'],
  [/^(другое|other)(?=[\s:—-]|$)[\s:—-]*/i, 'other'],
];

const LIST_TYPES = {
  фильмы: 'movie', фильм: 'movie', сериалы: 'series', сериал: 'series', аниме: 'anime',
  книги: 'book', книга: 'book', игры: 'game', игра: 'game', покупки: 'purchase', покупка: 'purchase',
  другое: 'other',
};

const HELP = [
  '<b>Полка</b> — общий список того, что хочется посмотреть, почитать или купить.',
  '',
  '<b>Как добавить</b>',
  '• Напишите название: <i>Северные воды</i>. Я найду варианты, выберите нужный.',
  '• Можно подсказать тип: <i>книга Мастер и Маргарита</i>, <i>сериал Тьма</i>, <i>игра Hades 2</i>, <i>купить кофемолку</i>.',
  '• Пришлите ссылку: на товар, IMDb, TMDB или что угодно.',
  '',
  '<b>Управление</b>',
  '• Под каждой карточкой кнопки: статус, тип, удаление.',
  '• Ответьте на карточку текстом, и это станет заметкой. Ответ числом от 1 до 10 ставит оценку, «-» стирает заметку.',
  '• /list — последние записи, /list книги — только книги.',
].join('\n');

/** Точка входа для одного апдейта Telegram. */
export async function handleUpdate(update, env, siteUrl) {
  const ctx = { env, db: env.DB, siteUrl, users: allowedUsers(env) };
  try {
    if (update.callback_query) return await onCallback(update.callback_query, ctx);
    const msg = update.message;
    if (msg) return await onMessage(msg, ctx);
  } catch (err) {
    console.log(`update failed: ${err && err.stack || err}`);
    const chatId = update.message?.chat?.id || update.callback_query?.message?.chat?.id;
    if (chatId) await say(ctx, chatId, 'Что-то пошло не так, попробуйте ещё раз.');
  }
}

function userOf(from, ctx) {
  const name = ctx.users.get(from?.id);
  return name ? { id: from.id, name } : null;
}

function say(ctx, chatId, html, extra = {}) {
  return tg(ctx.env, 'sendMessage', {
    chat_id: chatId,
    text: html,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    ...extra,
  });
}

// ---------- сообщения ----------

async function onMessage(msg, ctx) {
  const chatId = msg.chat.id;
  const user = userOf(msg.from, ctx);
  const text = (msg.text || msg.caption || '').trim();

  if (!user) {
    return say(ctx, chatId,
      `Это закрытая полка.\nВаш Telegram ID: <code>${msg.from?.id}</code>\nПопросите владельца добавить его в список.`);
  }

  if (/^\/(start|help)\b/i.test(text) || /^(помощь|help)$/i.test(text)) return say(ctx, chatId, HELP);
  if (/^\/id\b/i.test(text)) return say(ctx, chatId, `Ваш Telegram ID: <code>${user.id}</code>`);

  const listCmd = text.match(/^(?:\/list(?:@\w+)?|список)\s*(.*)$/i);
  if (listCmd) return sendList(ctx, chatId, listCmd[1].trim().toLowerCase());

  const openCmd = text.match(/^\/i_?(\d+)(?:@\w+)?$/i);
  if (openCmd) {
    const item = await getItem(ctx.db, Number(openCmd[1]));
    return item ? sendCard(ctx, chatId, item) : say(ctx, chatId, 'Такой записи уже нет.');
  }

  // Ответ на карточку: заметка или оценка.
  const repliedId = itemIdFromMarkup(msg.reply_to_message?.reply_markup);
  if (repliedId && text) return onReplyToCard(ctx, chatId, repliedId, text);

  if (msg.photo?.length && !text) {
    return say(ctx, chatId,
      'Распознавание скриншотов скоро появится. Пока напишите название или добавьте его подписью к картинке.');
  }

  if (!text) return say(ctx, chatId, 'Пришлите название или ссылку. /help — подсказка.');
  if (text.startsWith('/')) return say(ctx, chatId, 'Не знаю такой команды. /help — подсказка.');

  const link = text.match(URL_RE);
  if (link) return addFromLink(ctx, chatId, user, link[0], text.replace(link[0], '').trim());

  return searchAndOffer(ctx, chatId, user, text);
}

async function addFromLink(ctx, chatId, user, url, note) {
  await tg(ctx.env, 'sendChatAction', { chat_id: chatId, action: 'typing' });
  const data = await itemFromLink(ctx.env, url);
  if (note) data.note = trimTo(note, 500);
  const { item, duplicate } = await insertItem(ctx.db, data, user);
  return sendCard(ctx, chatId, item, { header: duplicate ? 'Это уже есть на полке:' : '✅ Добавлено' });
}

async function searchAndOffer(ctx, chatId, user, rawText) {
  let query = rawText;
  let forced = null;
  for (const [re, type] of PREFIXES) {
    if (re.test(query)) {
      forced = type;
      query = query.replace(re, '').trim();
      break;
    }
  }
  if (!query) return say(ctx, chatId, 'А название?');
  query = trimTo(query, 200);

  await tg(ctx.env, 'sendChatAction', { chat_id: chatId, action: 'typing' });

  let candidates = [];
  if (forced === 'movie') candidates = await searchTmdb(ctx.env, query, 'movie', 6);
  else if (forced === 'series' || forced === 'anime') candidates = await searchTmdb(ctx.env, query, 'tv', 6);
  else if (forced === 'book') candidates = await searchBooks(ctx.env, query, 6);
  else if (!forced) {
    const [media, books] = await Promise.all([
      searchTmdb(ctx.env, query, null, 5),
      searchBooks(ctx.env, query, 3),
    ]);
    candidates = [...media.slice(0, 5), ...books.slice(0, 2)];
  }
  if (forced === 'anime') candidates = candidates.map((c) => ({ ...c, type: 'anime' }));

  // Игры, покупки и «другое» без поиска добавляем сразу как есть.
  if (forced && !candidates.length && ['game', 'purchase', 'other'].includes(forced)) {
    const pid = await savePending(ctx.db, chatId, { query, forced, candidates: [] });
    return pick(ctx, { chatId, pid, choice: 'raw', user });
  }

  const pid = await savePending(ctx.db, chatId, { query, forced, candidates });
  const rows = candidates.map((c, i) => {
    const icon = (TYPES[c.type] || TYPES.other).icon;
    const extra = [c.year, c.author].filter(Boolean).join(', ');
    return [button(trimTo(`${icon} ${c.title}${extra ? ` (${extra})` : ''}`, 60), `pk:${pid}:${i}`)];
  });
  const rawType = TYPES[forced] || TYPES.other;
  rows.push([button(`✍️ Добавить как есть (${rawType.one.toLowerCase()})`, `pk:${pid}:raw`)]);
  rows.push([button('Отмена', `pk:${pid}:x`)]);

  const intro = candidates.length
    ? `Что из этого «${esc(query)}»?`
    : `Ничего не нашёл по «${esc(query)}». Добавить как есть?`;
  return say(ctx, chatId, intro, { reply_markup: { inline_keyboard: rows } });
}

async function sendList(ctx, chatId, arg) {
  const type = LIST_TYPES[arg] || (TYPES[arg] ? arg : null);
  const items = await listItems(ctx.db, { type, limit: 20 });
  if (!items.length) return say(ctx, chatId, type ? 'В этой категории пока пусто.' : 'Полка пока пустая.');
  const lines = items.map((it) => `${esc(shortLine(it))} — ${statusLabel(it.type, it.status).toLowerCase()}  /i_${it.id}`);
  const footer = ctx.siteUrl ? `\n\n<a href="${esc(ctx.siteUrl)}">Вся полка на сайте</a>` : '';
  return say(ctx, chatId, lines.join('\n') + footer);
}

async function onReplyToCard(ctx, chatId, itemId, text) {
  const item = await getItem(ctx.db, itemId);
  if (!item) return say(ctx, chatId, 'Эта запись уже удалена.');
  const rating = text.match(/^(\d{1,2})(?:\s*\/\s*10)?$/);
  if (rating && Number(rating[1]) >= 1 && Number(rating[1]) <= 10) {
    const updated = await updateItem(ctx.db, itemId, { rating: Number(rating[1]) });
    return say(ctx, chatId, `⭐ Оценка ${updated.rating}/10 для «${esc(updated.title)}»`);
  }
  if (text === '-' || text === '—') {
    await updateItem(ctx.db, itemId, { note: null });
    return say(ctx, chatId, `Заметка для «${esc(item.title)}» удалена.`);
  }
  const updated = await updateItem(ctx.db, itemId, { note: trimTo(text, 500) });
  return say(ctx, chatId, `📝 Заметка сохранена для «${esc(updated.title)}»`);
}

// ---------- карточка ----------

export async function sendCard(ctx, chatId, item, { header } = {}) {
  const keyboard = cardKeyboard(item);
  if (item.poster_url) {
    let caption = cardText(item, ctx.siteUrl, { header });
    if (caption.length > 1024) caption = cardText({ ...item, description: trimTo(item.description, 120) }, ctx.siteUrl, { header });
    if (caption.length > 1024) caption = cardText({ ...item, description: null, note: null }, ctx.siteUrl, { header });
    const res = await tg(ctx.env, 'sendPhoto', {
      chat_id: chatId, photo: item.poster_url, caption, parse_mode: 'HTML', reply_markup: keyboard,
    });
    if (res.ok) return res;
    // Telegram не смог скачать картинку — отправим без неё.
  }
  return say(ctx, chatId, cardText(item, ctx.siteUrl, { header }), {
    reply_markup: keyboard,
    link_preview_options: { is_disabled: true },
  });
}

async function editCard(ctx, message, item, mode = 'main', header) {
  const keyboard = cardKeyboard(item, mode);
  const base = { chat_id: message.chat.id, message_id: message.message_id, parse_mode: 'HTML', reply_markup: keyboard };
  if (message.photo) {
    let caption = cardText(item, ctx.siteUrl, { header });
    if (caption.length > 1024) caption = cardText({ ...item, description: trimTo(item.description, 120) }, ctx.siteUrl, { header });
    if (caption.length > 1024) caption = cardText({ ...item, description: null, note: null }, ctx.siteUrl, { header });
    return tg(ctx.env, 'editMessageCaption', { ...base, caption });
  }
  return tg(ctx.env, 'editMessageText', {
    ...base, text: cardText(item, ctx.siteUrl, { header }), link_preview_options: { is_disabled: true },
  });
}

function itemIdFromMarkup(markup) {
  for (const row of markup?.inline_keyboard || []) {
    for (const b of row) {
      const m = String(b.callback_data || '').match(/^(?:st|tm|dl|ty|v|dy):(\d+)/);
      if (m) return Number(m[1]);
    }
  }
  return null;
}

// ---------- кнопки ----------

async function onCallback(cq, ctx) {
  const answer = (text) => tg(ctx.env, 'answerCallbackQuery', { callback_query_id: cq.id, ...(text ? { text } : {}) });
  const user = userOf(cq.from, ctx);
  if (!user) return answer('Нет доступа');

  const message = cq.message;
  const [action, a, b] = String(cq.data || '').split(':');

  if (action === 'pk') {
    await answer();
    return pick(ctx, { chatId: message.chat.id, pid: Number(a), choice: b, message, user });
  }

  const id = Number(a);
  const item = await getItem(ctx.db, id);
  if (!item) {
    await answer('Запись уже удалена');
    return tg(ctx.env, 'editMessageReplyMarkup', { chat_id: message.chat.id, message_id: message.message_id, reply_markup: { inline_keyboard: [] } });
  }

  switch (action) {
    case 'st': {
      if (!STATUSES.includes(b) || item.status === b) return answer();
      const updated = await updateItem(ctx.db, id, { status: b });
      await answer(statusLabel(updated.type, b));
      return editCard(ctx, message, updated);
    }
    case 'tm':
      await answer();
      return tg(ctx.env, 'editMessageReplyMarkup', { chat_id: message.chat.id, message_id: message.message_id, reply_markup: cardKeyboard(item, 'type') });
    case 'ty': {
      if (!TYPES[b]) return answer();
      const updated = item.type === b ? item : await updateItem(ctx.db, id, { type: b });
      await answer(TYPES[b].one);
      return editCard(ctx, message, updated);
    }
    case 'v':
      await answer();
      return tg(ctx.env, 'editMessageReplyMarkup', { chat_id: message.chat.id, message_id: message.message_id, reply_markup: cardKeyboard(item) });
    case 'dl':
      await answer('Точно удалить?');
      return tg(ctx.env, 'editMessageReplyMarkup', { chat_id: message.chat.id, message_id: message.message_id, reply_markup: cardKeyboard(item, 'confirm-delete') });
    case 'dy': {
      await deleteItem(ctx.db, id);
      await answer('Удалено');
      const gone = `🗑 Удалено: <s>${esc(item.title)}</s> (удалил(а) ${esc(user.name)})`;
      const base = { chat_id: message.chat.id, message_id: message.message_id, parse_mode: 'HTML', reply_markup: { inline_keyboard: [] } };
      return message.photo
        ? tg(ctx.env, 'editMessageCaption', { ...base, caption: gone })
        : tg(ctx.env, 'editMessageText', { ...base, text: gone });
    }
    default:
      return answer();
  }
}

async function pick(ctx, { chatId, pid, choice, message, user }) {
  const removeChoices = () => message && tg(ctx.env, 'deleteMessage', { chat_id: chatId, message_id: message.message_id });

  if (choice === 'x') return removeChoices();

  const pending = await loadPending(ctx.db, pid);
  if (!pending) {
    await removeChoices();
    return say(ctx, chatId, 'Этот выбор устарел, напишите название ещё раз.');
  }

  let data = null;
  if (choice === 'raw') {
    data = { type: pending.forced || 'other', title: pending.query };
  } else {
    const c = pending.candidates[Number(choice)];
    if (!c) return null;
    await tg(ctx.env, 'sendChatAction', { chat_id: chatId, action: 'typing' });
    if (c.kind === 'tmdb') data = await tmdbDetails(ctx.env, c.media, c.id);
    else if (c.kind === 'book') data = await bookDetails(ctx.env, c.id);
    if (data && pending.forced === 'anime') data.type = 'anime';
    if (!data) data = { type: c.type, title: c.title, year: c.year, meta: c.author ? { author: c.author } : {} };
  }

  const who = user || { id: null, name: null };
  const { item, duplicate } = await insertItem(ctx.db, data, who);
  await removeChoices();
  return sendCard(ctx, chatId, item, { header: duplicate ? 'Это уже есть на полке:' : '✅ Добавлено' });
}
