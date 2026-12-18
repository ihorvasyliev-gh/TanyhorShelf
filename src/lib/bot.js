// Логика бота: сообщения и нажатия кнопок.
import { tg, allowedUsers, esc, button, trimTo } from './telegram.js';
import {
  searchTmdb, tmdbDetails, searchBooks, bookDetails, itemFromLink, fetchPage, searchSteam, steamDetails, epicSearchUrl,
} from './sources.js';
import {
  recognizeImage, recognizeText, guessWithWebSearch, searchEvents, searchPlaces, searchProducts,
  downloadTelegramFile, downloadImage,
} from './vision.js';
import {
  TYPES, STATUSES, statusLabel, insertItem, getItem, updateItem, deleteItem, listItems,
  savePending, loadPending, cardText, cardKeyboard, shortLine, formatDate, eventLine,
  parseMeta, ticketLine, updatePending, deletePending, findTicketQuestion, upcomingTickets,
} from './items.js';
import { parseTicketDate, looksLikeDate } from './dates.js';
import { ensurePicture, findPictureOnline, pictureFromPhoto, deleteImages } from './pictures.js';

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

// «фильм, в котором подменили маму» — это описание, а не название.
const DESCRIPTION_RE = /(^|[\s,])(где|когда|в котором|в которой|в которых|про то|о том|который|которая|которое|которые|where|about a)(?=[\s,]|$)/i;
const looksLikeDescription = (text) => DESCRIPTION_RE.test(text) || text.split(/\s+/).filter(Boolean).length >= 7;

// Концерты, театр и т.п. и места поесть ищутся в интернете (даты, адреса), а не в TMDB.
const LEAD = String.raw`^(?:(?:хочу|хотим|сходить|сходим|пойти|пойдём|пойдем|где|куда)\s+(?:бы\s+)?(?:(?:на|в|во)\s+)?)?`;
const END = String.raw`(?=[\s:,.!?—-]|$)`; // \b не работает с кириллицей
const EVENT_RE = new RegExp(`${LEAD}(концерт|театр|спектакл|мюзикл|стендап|stand-?up|выставк|фестивал|опер[аеуы]${END}|балет|событи|ивент|concert|gig${END})`, 'i');
const PLACE_RE = new RegExp(`${LEAD}(ресторан|кафе${END}|бар(?:ы|е)?${END}|паб${END}|кофейн|пекарн|поесть|покушать|пожрать|пообедать|поужинать|позавтракать|бранч|restaurant|cafe${END})`, 'i');

// «мстители доктор дум в арк синема», «сходим в кино на Дюну»: это поход в кино, а не часть названия.
const CINEMA_WORDS = String.raw`(?:синем[аеуы]|cinema|кинотеатр\p{L}*|кино|imax|аймакс\p{L}*|omniplex|омниплекс\p{L}*|odeon|одеон\p{L}*|vue|cineworld|синеворлд\p{L}*|lighthouse|лайтхаус\p{L}*|gate|гейт\p{L}*)`;
const CINEMA_TAIL_RE = new RegExp(String.raw`\s+(?:в|во|at|in)\s+((?:[\p{L}\d'’&.-]+\s+){0,3}?${CINEMA_WORDS}(?:\s+[\p{L}\d'’&.-]+){0,3})\s*$`, 'iu');
const CINEMA_HEAD_RE = /^(?:(?:хочу|хотим|сходить|сходим|пойти|пойдём|пойдем|идём|идем|билеты|купили|взяли)\s+)*(?:в|во)\s+(?:кино|кинотеатр)\s+(?:на\s+)?/iu;
const VENUES = [
  [/^(арк|arc)/i, 'Arc Cinema'], [/^(омниплекс|omniplex)/i, 'Omniplex'], [/^(одеон|odeon)/i, 'ODEON'],
  [/^(аймакс|imax)/i, 'IMAX'], [/^(синеворлд|cineworld)/i, 'Cineworld'], [/^(лайтхаус|lighthouse)/i, 'Lighthouse Cinema'],
  [/^(гейт|gate)/i, 'The Gate Cinema'], [/^vue/i, 'Vue'],
];

/** «арк синема в корке» → «Arc Cinema, корке» не нужно: берём известное название или текст как есть. */
function venueName(text) {
  const t = String(text || '').trim();
  if (!t || /^(кино|кинотеатр\p{L}*|cinema)$/iu.test(t)) return '';
  const title = (v) => v.replace(/(^|\s)\p{Ll}/gu, (c) => c.toUpperCase());
  for (const [re, name] of VENUES) {
    if (!re.test(t)) continue;
    // «omniplex mahon point» → «Omniplex Mahon Point»; слова вроде «синема» уже в названии.
    const rest = t.split(/\s+/).slice(1).filter((w) => !new RegExp(`^${CINEMA_WORDS}$`, 'iu').test(w)).join(' ');
    return trimTo(rest ? `${name} ${title(rest)}` : name, 60);
  }
  return trimTo(title(t), 60);
}

/** Текст → { query, venue } если это поход в кино, иначе null. */
function cinemaIntent(text) {
  if (CINEMA_HEAD_RE.test(text)) return { query: text.replace(CINEMA_HEAD_RE, '').trim(), venue: '' };
  const tail = text.match(CINEMA_TAIL_RE);
  if (tail && tail.index > 0) return { query: text.slice(0, tail.index).trim(), venue: venueName(tail[1]) };
  return null;
}

const LIST_TYPES = {
  фильмы: 'movie', фильм: 'movie', сериалы: 'series', сериал: 'series', аниме: 'anime',
  книги: 'book', книга: 'book', игры: 'game', игра: 'game', покупки: 'purchase', покупка: 'purchase',
  события: 'event', событие: 'event', концерты: 'event', места: 'place', рестораны: 'place',
  другое: 'other',
};

const HELP = [
  '<b>Полка</b> — общий список того, что хочется посмотреть, почитать или купить.',
  '',
  '<b>Как добавить</b>',
  '• Напишите название: <i>Северные воды</i>. Я найду варианты, выберите нужный.',
  '• Можно подсказать тип: <i>книга Мастер и Маргарита</i>, <i>сериал Тьма</i>, <i>игра Hades 2</i>, <i>купить кофемолку</i>.',
  '• Можно описать словами: <i>фильм, в котором подменили маму</i>.',
  '• Концерты, театр, выставки: <i>концерт Hozier в Дублине</i>. Найду ближайшие даты и площадку.',
  '• Куда поесть: <i>рамен в Дублине</i> или <i>ресторан Chapter One</i>. Найду адрес и ссылку на карту.',
  '• Пришлите скриншот (кадр из рилса, постер, обложку, товар): я попробую узнать, что на нём.',
  '• Пришлите ссылку: на товар, рилс, IMDb, TMDB или что угодно.',
  '',
  '<b>Управление</b>',
  '• Под каждой карточкой кнопки: статус, тип, удаление.',
  '• Ответьте на карточку текстом, и это станет заметкой. Ответ числом от 1 до 10 ставит оценку, «-» стирает заметку.',
  '• Нажали «Есть билеты» у события? Я спрошу дату и время, а на сайте появится кнопка «В календарь».',
  '• Идёте в кино: <i>Мстители: Доктор Дум в Arc Cinema</i> или <i>в кино на Дюну</i>. Найду фильм и спрошу сеанс.',
  '',
  '• Картинки бот ищет сам (скрин, страница, Википедия). Если не нашёл: кнопка «🖼 Найти картинку» (поиск в интернете, пара центов) или ответьте на карточку своей фотографией. /pictures — поискать для всех без картинки.',
  '',
  '<b>Меню</b>',
  '• /menu — полка по категориям, кнопками.',
  '• /tickets — наши билеты, ближайшие сверху.',
  '• /list — последние записи, /list книги — только книги.',
].join('\n');

const MENU_TYPES = ['movie', 'series', 'book', 'game', 'purchase', 'event', 'place', 'anime', 'other'];
const PAGE = 8;

/** Точка входа для одного апдейта Telegram. */
export async function handleUpdate(update, env, siteUrl) {
  const ctx = { env, db: env.DB, siteUrl, users: allowedUsers(env), later: [] };
  try {
    if (update.callback_query) return await onCallback(update.callback_query, ctx);
    const msg = update.message;
    if (msg) return await onMessage(msg, ctx);
  } catch (err) {
    console.log(`update failed: ${err && err.stack || err}`);
    const chatId = update.message?.chat?.id || update.callback_query?.message?.chat?.id;
    if (chatId) await say(ctx, chatId, 'Что-то пошло не так, попробуйте ещё раз.');
  } finally {
    await Promise.allSettled(ctx.later);
  }
}

/** Мгновенный знак «увидел»: реакция 👀 на сообщение, пока бот думает. */
function ack(ctx, msg) {
  ctx.later.push(tg(ctx.env, 'setMessageReaction', {
    chat_id: msg.chat.id, message_id: msg.message_id, reaction: [{ type: 'emoji', emoji: '👀' }],
  }).catch(() => null));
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

  if (/^\/(start|menu)\b/i.test(text) || /^(меню|menu)$/i.test(text)) return sendMenu(ctx, chatId);
  if (/^\/help\b/i.test(text) || /^(помощь|help)$/i.test(text)) return say(ctx, chatId, HELP, { reply_markup: { inline_keyboard: [[button('📋 Меню', 'mn:home')]] } });
  if (/^\/tickets\b/i.test(text) || /^билеты$/i.test(text)) return sendTickets(ctx, chatId);
  if (/^\/pictures\b/i.test(text) || /^картинки$/i.test(text)) return backfillPictures(ctx, chatId);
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
  if (repliedId && msg.photo?.length) return onPhotoForCard(ctx, chatId, repliedId, msg.photo[msg.photo.length - 1].file_id);
  if (repliedId && text) return onReplyToCard(ctx, chatId, repliedId, text);

  // Ответ на вопрос «на какую дату билеты?».
  if (text && !text.startsWith('/')) {
    const q = await findTicketQuestion(ctx.db, chatId);
    if (q) {
      const item = await getItem(ctx.db, q.ticket);
      const when = item && parseTicketDate(text, parseMeta(item.meta));
      if (when) {
        await deletePending(ctx.db, q.id);
        if (q.msgId) await tg(ctx.env, 'deleteMessage', { chat_id: chatId, message_id: q.msgId });
        return saveTicket(ctx, chatId, item, when);
      }
      if (item && looksLikeDate(text)) {
        return say(ctx, chatId, 'Не понял дату 🤔 Напишите, например: <i>25.07 19:30</i> или <i>25 июля в 19:00</i>.');
      }
    }
  }

  if (text && !text.startsWith('/') || msg.photo || msg.document) ack(ctx, msg);

  const image = msg.photo?.length
    ? msg.photo[msg.photo.length - 1].file_id
    : (msg.document && /^image\//.test(msg.document.mime_type || '') ? msg.document.file_id : null);
  if (image) return onImage(ctx, chatId, user, image, text);

  if (!text) return say(ctx, chatId, 'Пришлите название или ссылку. /help — подсказка.');
  if (text.startsWith('/')) return say(ctx, chatId, 'Не знаю такой команды. /help — подсказка.');

  const link = text.match(URL_RE);
  if (link) {
    const rest = text.replace(link[0], '').trim();
    if (CLIP_HOSTS.test(link[0])) return onClipLink(ctx, chatId, user, link[0], rest);
    return addFromLink(ctx, chatId, user, link[0], rest);
  }

  return searchAndOffer(ctx, chatId, user, text);
}

async function addFromLink(ctx, chatId, user, url, note) {
  await tg(ctx.env, 'sendChatAction', { chat_id: chatId, action: 'typing' });
  const data = await itemFromLink(ctx.env, url);
  if (note) data.note = trimTo(note, 500);
  let { item, duplicate } = await insertItem(ctx.db, data, user);
  if (!duplicate && !item.poster_url) item = await ensurePicture(ctx, item);
  return sendCard(ctx, chatId, item, { header: duplicate ? 'Это уже есть на полке:' : '✅ Добавлено' });
}

async function searchAndOffer(ctx, chatId, user, rawText) {
  const live = EVENT_RE.test(rawText) ? 'event' : PLACE_RE.test(rawText) ? 'place' : null;
  if (live) return liveSearchAndOffer(ctx, chatId, live, trimTo(rawText, 300));

  let query = rawText;
  let forced = null;
  const cinema = cinemaIntent(rawText);
  if (cinema?.query) {
    query = cinema.query;
    forced = 'movie';
    ctx.cinema = { venue: cinema.venue };
  }
  for (const [re, type] of PREFIXES) {
    if (cinema) break;
    if (re.test(query)) {
      forced = type;
      query = query.replace(re, '').trim();
      break;
    }
  }
  if (!query) return say(ctx, chatId, 'А название?');
  query = trimTo(query, 200);
  // Для угадывания и веб-поиска кинотеатр в тексте только мешает.
  if (cinema) rawText = `фильм ${query}`;

  // Описание словами: просим Claude понять, о чём речь (если он подключён).
  const canGuess = ctx.env.ANTHROPIC_API_KEY && !['game', 'purchase', 'other'].includes(forced);
  if (canGuess && looksLikeDescription(query)) {
    const done = await guessFromText(ctx, chatId, rawText, forced);
    if (done) return done;
  }

  await tg(ctx.env, 'sendChatAction', { chat_id: chatId, action: 'typing' });
  const candidates = await findCandidates(ctx, query, forced);
  if (!candidates.length && canGuess && !looksLikeDescription(query)) {
    const done = await guessFromText(ctx, chatId, rawText, forced);
    if (done) return done;
  }
  const web = canGuess ? { text: rawText } : null;

  // Игры, покупки и «другое» без поиска добавляем сразу как есть.
  if (forced && !candidates.length && ['game', 'purchase', 'other'].includes(forced)) {
    const pid = await savePending(ctx.db, chatId, { query, forced, candidates: [] });
    return pick(ctx, { chatId, pid, choice: 'raw', user });
  }

  const intro = candidates.length
    ? `Что из этого «${esc(query)}»?`
    : `Ничего не нашёл по «${esc(query)}». Добавить как есть?`;
  return offerCandidates(ctx, chatId, { query, forced, candidates, intro, web });
}

/** Угадать название по описанию. Возвращает null, если не вышло (тогда ищем как обычно). */
async function guessFromText(ctx, chatId, rawText, forced) {
  const status = await say(ctx, chatId, '🤔 Вспоминаю, что это может быть…');
  const statusId = status?.result?.message_id || null;
  const seen = await recognizeText(ctx.env, rawText);
  if (seen.error || !seen.title) {
    if (statusId) await tg(ctx.env, 'deleteMessage', { chat_id: chatId, message_id: statusId });
    return null;
  }
  if (seen.type === 'unknown' && forced) seen.type = forced;
  if (seen.type === 'event' || seen.type === 'place') {
    return liveSearchAndOffer(ctx, chatId, seen.type, rawText, { statusId });
  }
  return offerGuess(ctx, chatId, seen, { statusId, web: { text: rawText } });
}

/** События и места: ищем в интернете через Claude и предлагаем варианты. */
async function liveSearchAndOffer(ctx, chatId, kind, query, { statusId = null, url = null } = {}) {
  const short = esc(trimTo(query, 80));
  if (!ctx.env.ANTHROPIC_API_KEY) {
    if (statusId) await tg(ctx.env, 'deleteMessage', { chat_id: chatId, message_id: statusId });
    return offerCandidates(ctx, chatId, {
      query: trimTo(query, 200), forced: kind, candidates: [], url,
      intro: 'Искать даты и места я умею только через Claude, а он не подключён. Добавить как есть?',
    });
  }
  const wait = kind === 'event' ? '🔎 Ищу ближайшие даты…' : '🔎 Ищу место…';
  if (statusId) {
    await tg(ctx.env, 'editMessageText', { chat_id: chatId, message_id: statusId, text: wait });
  } else {
    const status = await say(ctx, chatId, wait);
    statusId = status?.result?.message_id || null;
  }
  const res = kind === 'event' ? await searchEvents(ctx.env, query) : await searchPlaces(ctx.env, query);
  const found = res.results || [];
  const candidates = found.map((r) => ({ kind: 'live', type: kind, title: r.title, label: liveLabel(kind, r), data: r }));

  let intro;
  if (res.error) intro = `Не получилось поискать, попробуйте ещё раз. Добавить «${short}» как есть?`;
  else if (!candidates.length) intro = `Ничего не нашёл по «${short}». Добавить как есть?`;
  else {
    const lines = found.map((r, i) => `${i + 1}. ${liveDetails(kind, r)}`);
    intro = `${kind === 'event' ? 'Нашёл такие даты' : 'Нашёл такие места'}:\n\n${lines.join('\n')}\n\nЧто добавить?`;
  }
  return offerCandidates(ctx, chatId, {
    query: trimTo(query, 200), forced: kind, candidates, intro, url, editMessageId: statusId,
  });
}

function liveLabel(kind, r) {
  if (kind === 'event') {
    const when = [r.date ? formatDate(r.date, false) : '', r.city].filter(Boolean).join(', ');
    return `🎟️ ${r.title}${when ? ` · ${when}` : ''}`;
  }
  return `🍽️ ${r.title}${r.city ? `, ${r.city}` : ''}`;
}

function liveDetails(kind, r) {
  if (kind === 'event') {
    const parts = [eventLine(r), r.price].filter(Boolean).map(esc).join(' · ');
    return `<b>${esc(r.title)}</b>${parts ? ` — ${parts}` : ''}`;
  }
  const parts = [r.cuisine, [r.address, r.city].filter(Boolean).join(', '), r.price, r.rating && `★ ${r.rating}`]
    .filter(Boolean).map(esc).join(' · ');
  return `<b>${esc(r.title)}</b>${parts ? ` — ${parts}` : ''}`;
}

/** Выбранное событие или место → запись для полки. Картинку берём со страницы события или сайта места. */
async function liveItem(c) {
  const r = c.data || {};
  const page = r.url ? await fetchPage(r.url) : null;
  const compact = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== ''));
  if (c.type === 'event') {
    return {
      type: 'event',
      title: r.title,
      year: r.date ? Number(r.date.slice(0, 4)) : null,
      description: r.description || page?.description || null,
      poster_url: page?.image || null,
      url: r.url || null,
      price: r.price || null,
      meta: compact({ kind: r.kind, date: r.date, end_date: r.end_date, time: r.time, venue: r.venue, city: r.city }),
      source: `event:${[r.title, r.date, r.venue].filter(Boolean).join('|').toLowerCase()}`,
    };
  }
  return {
    type: 'place',
    title: r.title,
    description: r.description || page?.description || null,
    poster_url: page?.image || null,
    url: r.url || null,
    price: r.price || null,
    meta: compact({
      kind: r.kind, cuisine: r.cuisine, address: r.address, city: r.city, place_rating: r.rating, maps_url: r.maps_url,
    }),
    source: `place:${[r.title, r.city].filter(Boolean).join('|').toLowerCase()}`,
  };
}

/** Кнопка «поискать в интернете»: Claude ищет по описанию (и картинке, если была). */
async function webSearchFromPending(ctx, chatId, pending, message) {
  const web = pending.web;
  if (pending.extra?.cinema) ctx.cinema = pending.extra.cinema;
  if (pending.extra?.fileId) ctx.photoFileId = pending.extra.fileId;
  const msgId = message?.message_id || null;
  if (!web) return null;
  if (msgId) {
    await tg(ctx.env, 'editMessageText', {
      chat_id: chatId, message_id: msgId, text: '🔎 Ищу в интернете, это может занять до минуты…',
    });
  }
  if (web.mode === 'products') return productSearchFromPending(ctx, chatId, pending, msgId);
  let image = null;
  if (web.fileId) image = await downloadTelegramFile(ctx.env, web.fileId);
  else if (web.imageUrl) image = await downloadImage(web.imageUrl);
  const seen = await guessWithWebSearch(ctx.env, { text: web.text, image, firstGuess: web.tried || [] });
  if (seen.error || !seen.title) {
    return finishStatus(ctx, chatId, msgId, 'В интернете тоже не нашёл. Попробуйте описать по-другому или напишите название.');
  }
  return offerGuess(ctx, chatId, seen, { statusId: msgId, url: pending.url, fromWeb: true });
}

/** Ссылка на поиск в магазине, если модель узнала магазин (пока только Amazon). */
function storeSearchUrl(store, title) {
  if (!store || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(store) || !/(^|\.)amazon\./.test(store)) return null;
  return `https://www.${store.replace(/^www\./, '')}/s?k=${encodeURIComponent(title)}`;
}

/** Товар со скриншота: цена со скрина, ссылку можно поискать кнопкой. */
function offerPurchase(ctx, chatId, seen, { statusId = null, url = null } = {}) {
  const extra = { price: seen.price || null, store: seen.store || null };
  const details = [seen.price, seen.store].filter(Boolean).map(esc).join(' · ');
  const intro = `Похоже, это <b>${esc(seen.title)}</b>${details ? ` (${details})` : ''}. Добавить на полку?`;
  return offerCandidates(ctx, chatId, {
    query: seen.title, forced: 'purchase', candidates: [], intro, editMessageId: statusId, extra,
    url: url || storeSearchUrl(seen.store, seen.title),
    web: url ? null : { mode: 'products', text: [seen.title, seen.store].filter(Boolean).join(' ') },
  });
}

/** Похожи ли названия: есть общее слово от 4 букв. */
function sameProduct(a, b) {
  const words = (s) => new Set(String(s || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4));
  const wb = words(b);
  return [...words(a)].some((w) => wb.has(w));
}

/** Кнопка «найти ссылку на товар»: Claude ищет страницы магазинов. */
async function productSearchFromPending(ctx, chatId, pending, msgId) {
  const res = await searchProducts(ctx.env, pending.web.text);
  const found = res.results || [];
  const candidates = found.map((r) => ({
    kind: 'product', type: 'purchase', title: r.title, data: r,
    label: `🛍️ ${[r.store, r.price].filter(Boolean).join(' · ') || trimTo(r.title, 40)}`,
  }));
  const intro = candidates.length
    ? `Нашёл, где купить:\n\n${found.map((r, i) => `${i + 1}. <b>${esc(trimTo(r.title, 90))}</b>${[r.store, r.price].filter(Boolean).length ? ` — ${esc([r.store, r.price].filter(Boolean).join(' · '))}` : ''}`).join('\n')}\n\nКакую ссылку прикрепить?`
    : `Не нашёл ссылок на «${esc(trimTo(pending.query, 80))}». Добавить без ссылки?`;
  return offerCandidates(ctx, chatId, {
    query: pending.query, forced: 'purchase', candidates, intro, url: pending.url, extra: pending.extra, editMessageId: msgId,
  });
}

/** Одна догадка модели → совпадения в базах; ближайшие по году сверху. */
async function findForGuess(ctx, g) {
  const type = g.type === 'unknown' ? null : g.type;
  const media = type === 'movie' ? 'movie' : ['series', 'anime'].includes(type) ? 'tv' : null;
  const closeness = (c) => (!g.year || !c.year ? 2 : Math.min(Math.abs(c.year - g.year), 2));
  const titles = [g.title, g.original_title].filter(Boolean);

  let list = [];
  const add = (items) => {
    for (const c of items) if (!list.some((x) => x.kind === c.kind && x.media === c.media && x.id === c.id)) list.push(c);
  };
  for (const q of titles) {
    if (media) add(await searchTmdb(ctx.env, q, media, 20));
    else add(await findCandidates(ctx, type === 'book' && g.author ? `${q} ${g.author}` : q, type));
    if (list.some((c) => closeness(c) <= 1)) break;
  }
  // Год не совпал ни с чем: в TMDB бывает много одноимённых, ищем прицельно по году.
  if (media && g.year && !list.some((c) => closeness(c) <= 1)) {
    for (const q of titles) add(await searchTmdb(ctx.env, q, media, 5, g.year));
  }
  if (type === 'anime') list = list.map((c) => ({ ...c, type: 'anime' }));
  return list
    .map((c, i) => ({ c, i }))
    .sort((a, b) => closeness(a.c) - closeness(b.c) || a.i - b.i)
    .map(({ c }) => c);
}

const normTitle = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

async function findCandidates(ctx, query, forced) {
  let candidates = [];
  if (forced === 'movie') candidates = await searchTmdb(ctx.env, query, 'movie', 6);
  else if (forced === 'series' || forced === 'anime') candidates = await searchTmdb(ctx.env, query, 'tv', 6);
  else if (forced === 'book') candidates = await searchBooks(ctx.env, query, 6);
  else if (forced === 'game') candidates = await searchSteam(ctx.env, query, 6);
  else if (!forced) {
    const [media, books, games] = await Promise.all([
      searchTmdb(ctx.env, query, null, 5),
      searchBooks(ctx.env, query, 3),
      searchSteam(ctx.env, query, 3),
    ]);
    // Игру без подсказки «игра» показываем, только если название совпало точно.
    const same = (t) => normTitle(t) === normTitle(query);
    candidates = [...media.slice(0, 5), ...games.filter((g) => same(g.title)).slice(0, 1), ...books.slice(0, 2)];
  }
  if (forced === 'anime') candidates = candidates.map((c) => ({ ...c, type: 'anime' }));
  return candidates;
}

/** Показать варианты кнопками (или обновить сообщение editMessageId). */
async function offerCandidates(ctx, chatId, {
  query, forced, candidates, intro, url = null, editMessageId = null, web = null, noRaw = false, extra = null,
}) {
  if (web && !ctx.env.ANTHROPIC_API_KEY) web = null;
  if (ctx.cinema) extra = { ...(extra || {}), cinema: ctx.cinema };
  if (ctx.photoFileId) extra = { ...(extra || {}), fileId: ctx.photoFileId };
  const pid = await savePending(ctx.db, chatId, { query, forced, candidates, url, web, extra });
  const rows = candidates.map((c, i) => {
    const icon = (TYPES[c.type] || TYPES.other).icon;
    const extra = [c.year, c.author].filter(Boolean).join(', ');
    const text = c.label || `${icon} ${c.title}${extra ? ` (${extra})` : ''}`;
    return [button(trimTo(text, 60), `pk:${pid}:${i}`)];
  });
  // Поиск в интернете дороже (несколько центов), поэтому только по кнопке.
  if (web) {
    const label = web.mode === 'products' ? '🔎 Найти ссылку на товар' : '🔎 Нет нужного — поискать в интернете';
    rows.push([button(label, `pk:${pid}:web`)]);
  }
  const rawType = TYPES[forced] || TYPES.other;
  if (!noRaw) rows.push([button(`✍️ Добавить как есть (${rawType.one.toLowerCase()})`, `pk:${pid}:raw`)]);
  rows.push([button('Отмена', `pk:${pid}:x`)]);

  const markup = { inline_keyboard: rows };
  if (editMessageId) {
    const res = await tg(ctx.env, 'editMessageText', {
      chat_id: chatId, message_id: editMessageId, text: intro, parse_mode: 'HTML',
      link_preview_options: { is_disabled: true }, reply_markup: markup,
    });
    if (res.ok) return res;
  }
  return say(ctx, chatId, intro, { reply_markup: markup });
}

// ---------- картинки и рилсы ----------

const CLIP_HOSTS = /^https?:\/\/(?:[\w-]+\.)*(?:instagram\.com|tiktok\.com|youtube\.com|youtu\.be|vk\.com|vkvideo\.ru|x\.com|twitter\.com|threads\.net|facebook\.com|fb\.watch|pinterest\.[a-z.]+|pin\.it)\//i;

const VISION_TYPE_LABEL = {
  movie: 'фильм', series: 'сериал', anime: 'аниме', book: 'книга', game: 'игра', purchase: 'покупка',
};

async function onImage(ctx, chatId, user, fileId, caption) {
  const status = await say(ctx, chatId, '🔎 Смотрю, что на картинке…');
  const statusId = status?.result?.message_id || null;
  const file = await downloadTelegramFile(ctx.env, fileId);
  if (!file) return finishStatus(ctx, chatId, statusId, 'Не получилось скачать картинку, попробуйте ещё раз.');
  return recognizeAndOffer(ctx, chatId, user, { file, hint: caption, statusId, fileId });
}

async function onClipLink(ctx, chatId, user, url, note) {
  const status = await say(ctx, chatId, '🔎 Смотрю, что в этом видео…');
  const statusId = status?.result?.message_id || null;
  const page = await fetchPage(url);
  const hint = [page?.title, page?.description, note].filter(Boolean).join(' — ');
  const file = page?.image ? await downloadImage(page.image) : null;

  if (!file) {
    // Превью не досталось: попробуем хотя бы по тексту страницы, иначе сохраним ссылку как есть.
    if (statusId) await tg(ctx.env, 'deleteMessage', { chat_id: chatId, message_id: statusId });
    return addFromLink(ctx, chatId, user, url, note);
  }
  return recognizeAndOffer(ctx, chatId, user, { file, hint, statusId, url, imageUrl: page.image });
}

async function recognizeAndOffer(ctx, chatId, user, { file, hint, statusId, url = null, fileId = null, imageUrl = null }) {
  const seen = await recognizeImage(ctx.env, file.bytes, file.mime, hint || '');
  const web = { text: hint || '', fileId, imageUrl };
  if (fileId) ctx.photoFileId = fileId; // скрин пригодится как картинка, если в базах её нет
  if (seen.error === 'no-ai') {
    return finishStatus(ctx, chatId, statusId, 'Распознавание картинок ещё не подключено. Напишите название текстом.');
  }
  if (seen.error || !seen.title) {
    const fallback = hint ? ` Попробую по подписи: «${esc(trimTo(hint, 80))}».` : '';
    if (hint && !url) {
      await finishStatus(ctx, chatId, statusId, `Не узнал, что на картинке.${fallback}`);
      return searchAndOffer(ctx, chatId, user, hint);
    }
    if (url) {
      if (statusId) await tg(ctx.env, 'deleteMessage', { chat_id: chatId, message_id: statusId });
      return addFromLink(ctx, chatId, user, url, '');
    }
    if (!ctx.env.ANTHROPIC_API_KEY) {
      return finishStatus(ctx, chatId, statusId, 'Не узнал, что на картинке. Напишите название текстом, и я найду.');
    }
    return offerCandidates(ctx, chatId, {
      query: '', forced: 'other', candidates: [], web, noRaw: true, editMessageId: statusId,
      intro: 'Не узнал, что на картинке. Можно поискать в интернете или написать название текстом.',
    });
  }
  return offerGuess(ctx, chatId, seen, { statusId, url, web });
}

/** Догадки модели → поиск каждой в TMDB/Google Books → кнопки с вариантами. */
async function offerGuess(ctx, chatId, seen, { statusId = null, url = null, web = null, fromWeb = false } = {}) {
  const top = seen.type === 'unknown' ? null : seen.type;
  if (top === 'event' || top === 'place') {
    return liveSearchAndOffer(ctx, chatId, top, [seen.title, seen.visible_text].filter(Boolean).join('. '), { statusId, url });
  }
  if (top === 'purchase') return offerPurchase(ctx, chatId, seen, { statusId, url });
  const guesses = (seen.candidates?.length ? seen.candidates : [{ type: seen.type, title: seen.title, year: seen.year, author: seen.author }])
    .filter((g) => g.title && g.type !== 'event' && g.type !== 'place');

  // Каждую догадку ищем отдельно и берём лучшие совпадения, чтобы в кнопках были разные варианты.
  const found = await Promise.all(guesses.map((g) => findForGuess(ctx, g)));
  const candidates = [];
  const keys = new Set();
  found.forEach((list, i) => {
    let taken = 0;
    for (const c of list) {
      if (taken >= (i === 0 ? 3 : 1) || candidates.length >= 6) break;
      const key = `${c.kind}:${c.media || ''}:${c.id}`;
      if (keys.has(key)) continue;
      keys.add(key);
      candidates.push(c);
      taken++;
    }
  });

  const forced = top || 'other';
  const label = top ? VISION_TYPE_LABEL[top] : null;
  const guess = `<b>${esc(seen.title)}</b>${seen.year ? ` (${seen.year})` : ''}${label ? `, ${label}` : ''}`;
  const unsure = seen.confidence < 0.5 ? ' Не уверен, проверьте.' : '';
  const lead = fromWeb ? '🔎 По поиску в интернете похоже' : 'Похоже';
  const intro = candidates.length
    ? `${lead}, это ${guess}.${unsure} Выберите вариант:`
    : ['game', 'purchase'].includes(top)
      ? `${lead}, это ${guess}.${unsure} Добавить?`
      : `${lead}, это ${guess}.${unsure} В базах не нашёл, добавить как есть?`;
  return offerCandidates(ctx, chatId, {
    query: seen.title, forced, candidates, intro, url, editMessageId: statusId,
    web: web ? { ...web, tried: guesses.map((g) => g.title) } : null,
  });
}

function finishStatus(ctx, chatId, statusId, html) {
  if (statusId) {
    return tg(ctx.env, 'editMessageText', { chat_id: chatId, message_id: statusId, text: html, parse_mode: 'HTML' });
  }
  return say(ctx, chatId, html);
}

async function sendList(ctx, chatId, arg) {
  const type = LIST_TYPES[arg] || (TYPES[arg] ? arg : null);
  const items = await listItems(ctx.db, { type, limit: 20 });
  if (!items.length) return say(ctx, chatId, type ? 'В этой категории пока пусто.' : 'Полка пока пустая.');
  const lines = items.map((it) => `${esc(shortLine(it))} — ${statusLabel(it.type, it.status).toLowerCase()}  /i_${it.id}`);
  const footer = ctx.siteUrl ? `\n\n<a href="${esc(ctx.siteUrl)}">Вся полка на сайте</a>` : '';
  return say(ctx, chatId, lines.join('\n') + footer);
}

// ---------- меню ----------

function menuKeyboard(ctx) {
  const rows = [];
  for (let i = 0; i < MENU_TYPES.length; i += 3) {
    rows.push(MENU_TYPES.slice(i, i + 3).map((t) => button(`${TYPES[t].icon} ${MENU_LABELS[t]}`, `mn:l:${t}:0`)));
  }
  rows.push([button('📋 Всё подряд', 'mn:l:all:0'), button('🎫 Наши билеты', 'mn:t')]);
  const last = [button('❓ Как пользоваться', 'mn:h')];
  if (ctx.siteUrl) last.unshift({ text: '🌐 Открыть сайт', url: ctx.siteUrl });
  rows.push(last);
  return { inline_keyboard: rows };
}

const MENU_LABELS = {
  movie: 'Фильмы', series: 'Сериалы', anime: 'Аниме', book: 'Книги', game: 'Игры',
  purchase: 'Покупки', event: 'События', place: 'Места', other: 'Другое',
};

const MENU_TEXT = '<b>📚 Полка</b>\n\nЧтобы добавить, просто пришлите название, описание, скриншот или ссылку.\nА здесь можно посмотреть, что уже лежит на полке:';

function sendMenu(ctx, chatId) {
  return say(ctx, chatId, MENU_TEXT, { reply_markup: menuKeyboard(ctx) });
}

/** Показать экран меню: новым сообщением или вместо старого. */
function showScreen(ctx, message, html, keyboard) {
  if (message && !message.photo) {
    return tg(ctx.env, 'editMessageText', {
      chat_id: message.chat.id, message_id: message.message_id, text: html, parse_mode: 'HTML',
      link_preview_options: { is_disabled: true }, reply_markup: keyboard,
    });
  }
  return say(ctx, message.chat.id, html, { reply_markup: keyboard });
}

/** Список одной категории кнопками, по PAGE штук. */
async function listScreen(ctx, type, page) {
  const items = await listItems(ctx.db, { type: type === 'all' ? null : type, limit: PAGE + 1, offset: page * PAGE });
  const more = items.length > PAGE;
  const shown = items.slice(0, PAGE);
  const title = type === 'all' ? '📋 Всё подряд' : `${TYPES[type].icon} ${MENU_LABELS[type]}`;
  const rows = shown.map((it) => {
    const mark = it.status === 'done' ? '✅' : it.status === 'in_progress' ? '▶️' : '•';
    return [button(trimTo(`${mark} ${shortLine(it)}`, 60), `op:${it.id}`)];
  });
  const nav = [];
  if (page > 0) nav.push(button('‹ Назад', `mn:l:${type}:${page - 1}`));
  if (more) nav.push(button('Дальше ›', `mn:l:${type}:${page + 1}`));
  if (nav.length) rows.push(nav);
  rows.push([button('← Меню', 'mn:home')]);
  const text = shown.length
    ? `<b>${title}</b>${page ? ` · стр. ${page + 1}` : ''}\n\n• хочу   ▶️ в процессе   ✅ готово\nНажмите, чтобы открыть карточку.`
    : `<b>${title}</b>\n\nПока пусто. Пришлите название, и я добавлю.`;
  return { text, keyboard: { inline_keyboard: rows } };
}

async function ticketsScreen(ctx) {
  const items = await upcomingTickets(ctx.db);
  const rows = items.map((it) => {
    const m = parseMeta(it.meta);
    const icon = it.type === 'event' ? '🎫' : '🍿';
    return [button(trimTo(`${icon} ${formatDate(m.ticket_date, false)}${m.ticket_time ? ` ${m.ticket_time}` : ''} · ${it.title}`, 60), `op:${it.id}`)];
  });
  rows.push([button('← Меню', 'mn:home')]);
  const text = items.length
    ? '<b>🎫 Наши билеты</b>\n\nБлижайшие сверху. Нажмите, чтобы открыть карточку и добавить в календарь.'
    : '<b>🎫 Наши билеты</b>\n\nПока нет билетов с датой. Нажмите «Есть билеты» у события или «🎫 Билеты в кино» у фильма, и я спрошу дату.';
  return { text, keyboard: { inline_keyboard: rows } };
}

async function sendTickets(ctx, chatId) {
  const { text, keyboard } = await ticketsScreen(ctx);
  return say(ctx, chatId, text, { reply_markup: keyboard });
}

async function onMenu(ctx, message, a, b, c) {
  if (a === 'home') return showScreen(ctx, message, MENU_TEXT, menuKeyboard(ctx));
  if (a === 'h') return showScreen(ctx, message, HELP, { inline_keyboard: [[button('← Меню', 'mn:home')]] });
  if (a === 't') {
    const { text, keyboard } = await ticketsScreen(ctx);
    return showScreen(ctx, message, text, keyboard);
  }
  if (a === 'l' && (b === 'all' || TYPES[b])) {
    const { text, keyboard } = await listScreen(ctx, b, Math.max(0, Number(c) || 0));
    return showScreen(ctx, message, text, keyboard);
  }
  return null;
}

// ---------- картинки ----------

async function onPhotoForCard(ctx, chatId, itemId, fileId) {
  const item = await getItem(ctx.db, itemId);
  if (!item) return say(ctx, chatId, 'Эта запись уже удалена.');
  const updated = await pictureFromPhoto(ctx, item, fileId);
  if (!updated) return say(ctx, chatId, 'Не получилось сохранить эту картинку, попробуйте другую.');
  return sendCard(ctx, chatId, updated, { header: '🖼 Поставил вашу картинку' });
}

/** /pictures: бесплатно поискать картинки для записей без них. */
async function backfillPictures(ctx, chatId) {
  const { results } = await ctx.db
    .prepare("SELECT * FROM items WHERE poster_url IS NULL OR poster_url = '' ORDER BY created_at DESC LIMIT 12")
    .all();
  if (!results.length) return say(ctx, chatId, '🖼 У всех записей уже есть картинки.');
  await say(ctx, chatId, `🖼 Ищу картинки для ${results.length} ${results.length === 1 ? 'записи' : 'записей'}…`);
  const left = [];
  let found = 0;
  for (const it of results) {
    const updated = await ensurePicture(ctx, it);
    if (updated?.poster_url) found += 1;
    else left.push(it);
  }
  const lines = [`🖼 Нашёл картинки: ${found} из ${results.length}.`];
  if (left.length) {
    lines.push('', 'Без картинки остались (откройте и нажмите «🖼 Найти картинку» или ответьте на карточку фото):');
    for (const it of left) lines.push(`${esc(shortLine(it))}  /i_${it.id}`);
  }
  return say(ctx, chatId, lines.join('\n'));
}

// ---------- билеты ----------

/** Спросить дату и время билетов; ответ ловится следующим сообщением в чате. */
async function askTicketDate(ctx, chatId, item) {
  const m = parseMeta(item.meta);
  const pid = await savePending(ctx.db, chatId, { ticket: item.id });
  const rows = [];
  const oneDay = m.date && (!m.end_date || m.end_date === m.date);
  if (oneDay) rows.push([button(`📅 ${formatDate(m.date)}${m.time ? `, ${m.time}` : ''}`, `tq:${pid}:d`)]);
  rows.push([button('Пропустить', `tq:${pid}:x`)]);
  const range = eventLine(m);
  const isEvent = item.type === 'event';
  const text = (isEvent ? [
    `🎟 На какую дату и время билеты на <b>${esc(item.title)}</b>?`,
    range ? `<i>${esc(range)}</i>` : '',
    '',
    oneDay ? 'Нажмите на дату ниже или напишите время, например <i>19:30</i>.' : 'Напишите, например: <i>25.07 19:30</i> или <i>25 июля в 19:00</i>.',
  ] : [
    `🍿 На какой сеанс билеты на <b>${esc(item.title)}</b>${m.venue ? ` в ${esc(m.venue)}` : ''}?`,
    '',
    `Напишите дату и время, например <i>20.12 19:30</i> или <i>в субботу в 20:00</i>.${m.venue ? '' : ' Можно сразу с кинотеатром: <i>20.12 19:30 Arc Cinema</i>.'}`,
  ]).filter((l, i) => l || i === 2 || (!isEvent && i === 1)).join('\n');
  const res = await say(ctx, chatId, text, { reply_markup: { inline_keyboard: rows } });
  if (res?.result?.message_id) await updatePending(ctx.db, pid, { ticket: item.id, msgId: res.result.message_id });
  return res;
}

async function saveTicket(ctx, chatId, item, { date, time, rest = '' }) {
  const meta = { ...parseMeta(item.meta), ticket_date: date, ticket_time: time || null };
  const isEvent = item.type === 'event';
  if (!isEvent && venueName(rest)) meta.venue = venueName(rest);
  const fields = { meta: JSON.stringify(meta) };
  if (isEvent && item.status === 'want') fields.status = 'in_progress';
  const updated = await updateItem(ctx.db, item.id, fields);
  const what = [ticketLine(meta), !isEvent && meta.venue].filter(Boolean).join(', ');
  return sendCard(ctx, chatId, updated, { header: `🎫 Записал: ${isEvent ? 'билеты' : 'сеанс'} на ${esc(what)}. Кнопка «в календарь» в карточке и на сайте.` });
}

async function onTicketChoice(ctx, message, pid, choice) {
  const chatId = message.chat.id;
  const pending = await loadPending(ctx.db, pid);
  await tg(ctx.env, 'deleteMessage', { chat_id: chatId, message_id: message.message_id });
  if (!pending?.ticket) return null;
  await deletePending(ctx.db, pid);
  if (choice !== 'd') return null;
  const item = await getItem(ctx.db, pending.ticket);
  if (!item) return say(ctx, chatId, 'Эта запись уже удалена.');
  const m = parseMeta(item.meta);
  return saveTicket(ctx, chatId, item, { date: m.date, time: /^\d{1,2}:\d{2}$/.test(m.time || '') ? m.time.padStart(5, '0') : null });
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
      const m = String(b.callback_data || '').match(/^(?:st|tm|dl|ty|v|dy|tk|pi):(\d+)/);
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
  const [action, a, b, c] = String(cq.data || '').split(':');

  if (action === 'pk') {
    await answer();
    return pick(ctx, { chatId: message.chat.id, pid: Number(a), choice: b, message, user });
  }
  if (action === 'mn') {
    await answer();
    return onMenu(ctx, message, a, b, c);
  }
  if (action === 'tq') {
    await answer(b === 'd' ? 'Записываю' : undefined);
    return onTicketChoice(ctx, message, Number(a), b);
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
      await answer(statusLabel(item.type, b));
      const updated = await updateItem(ctx.db, id, { status: b });
      await editCard(ctx, message, updated);
      if (b === 'in_progress' && updated.type === 'event') return askTicketDate(ctx, message.chat.id, updated);
      return null;
    }
    case 'tk':
      await answer();
      return askTicketDate(ctx, message.chat.id, item);
    case 'op':
      await answer();
      return sendCard(ctx, message.chat.id, item);
    case 'pi': {
      if (item.poster_url) return answer('Картинка уже есть');
      await answer('Ищу картинку в интернете…');
      await tg(ctx.env, 'sendChatAction', { chat_id: message.chat.id, action: 'upload_photo' });
      const res = await findPictureOnline(ctx, item);
      if (!res.item.poster_url) {
        const why = res.error === 'no-ai' ? 'Поиск в интернете не подключён.' : 'Не нашёл подходящую картинку.';
        return say(ctx, message.chat.id, `${why} Можно ответить на карточку своей фотографией, и я поставлю её.`);
      }
      await tg(ctx.env, 'deleteMessage', { chat_id: message.chat.id, message_id: message.message_id });
      return sendCard(ctx, message.chat.id, res.item, { header: '🖼 Нашёл картинку' });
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
      await deleteImages(ctx.db, id).catch(() => null);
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

  if (choice === 'web') return webSearchFromPending(ctx, chatId, pending, message);

  let data = null;
  let imageUrls = [];
  if (choice === 'raw') {
    const extra = pending.extra || {};
    data = {
      type: pending.forced || 'other', title: pending.query, url: pending.url || null,
      price: extra.price || null, meta: extra.store ? { site: extra.store } : {},
    };
    // Игры нет в Steam: оставим ссылку на поиск в Epic Games Store.
    if (data.type === 'game' && !data.url) {
      data.url = epicSearchUrl(data.title);
      data.meta = { ...data.meta, site: 'Epic Games Store' };
    }
  } else {
    const c = pending.candidates[Number(choice)];
    if (!c) return null;
    imageUrls = [c.data?.image].filter(Boolean);
    await tg(ctx.env, 'sendChatAction', { chat_id: chatId, action: 'typing' });
    if (c.kind === 'tmdb') data = await tmdbDetails(ctx.env, c.media, c.id);
    else if (c.kind === 'book') data = await bookDetails(ctx.env, c.id);
    else if (c.kind === 'steam') data = await steamDetails(ctx.env, c.id);
    else if (c.kind === 'live') data = await liveItem(c);
    else if (c.kind === 'product') {
      // Страница магазина даёт картинку; название и цену берём из поиска (магазины часто прячут их от ботов).
      let page = await itemFromLink(ctx.env, c.data.url);
      // Если магазин вместо товара отдал заглушку (капча), её описание и картинку не берём.
      if (!sameProduct(page.title, c.title)) page = { ...page, description: null, poster_url: null, price: null };
      data = {
        ...page, type: 'purchase', title: c.title,
        price: c.data.price || page.price || pending.extra?.price || null,
        meta: { site: c.data.store || page.meta?.site },
      };
    }
    if (data && pending.forced === 'anime') data.type = 'anime';
    if (!data) data = { type: c.type, title: c.title, year: c.year, meta: c.author ? { author: c.author } : {} };
  }

  const who = user || { id: null, name: null };
  const cinema = pending.extra?.cinema;
  if (cinema && cinema.venue) data.meta = { ...(data.meta || {}), venue: cinema.venue };
  let { item, duplicate } = await insertItem(ctx.db, data, who);
  if (cinema && duplicate && cinema.venue) {
    item = await updateItem(ctx.db, item.id, { meta: JSON.stringify({ ...parseMeta(item.meta), venue: cinema.venue }) });
  }
  if (!duplicate && !item.poster_url) {
    await tg(ctx.env, 'sendChatAction', { chat_id: chatId, action: 'upload_photo' });
    item = await ensurePicture(ctx, item, { fileId: pending.extra?.fileId, urls: imageUrls });
  }
  await removeChoices();
  await sendCard(ctx, chatId, item, { header: duplicate ? 'Это уже есть на полке:' : '✅ Добавлено' });
  // Идём в кино: сразу спросим сеанс.
  if (cinema) return askTicketDate(ctx, chatId, item);
  return null;
}
