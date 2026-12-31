// Распознавание: что за фильм/книга/игра на скриншоте или в описании словами.
// Claude (если задан ANTHROPIC_API_KEY), запасной вариант для картинок — бесплатный Workers AI.
import Anthropic from '@anthropic-ai/sdk';
import { tgApiBase } from './telegram.js';

// Какая модель что делает. Каждую можно заменить переменной в настройках Cloudflare.
// Узнать фильм по кадру или смутному описанию — это знания, тут нужен самый сильный Opus.
// Веб-поиск запускается только кнопкой и идёт через более дешёвый Sonnet.
export function claudeModels(env) {
  return {
    vision: env.CLAUDE_MODEL_VISION || 'claude-opus-5-6',
    text: env.CLAUDE_MODEL_TEXT || 'claude-opus-5-6',
    search: env.CLAUDE_MODEL_SEARCH || 'claude-sonnet-5-6',
  };
}
const CLAUDE_MEDIA = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const TYPE_LIST = ['movie', 'series', 'anime', 'book', 'game', 'purchase', 'event', 'place', 'unknown'];
const TYPES = new Set(TYPE_LIST);

// Схема ответа Claude: список догадок, самая вероятная первой.
const SCHEMA = {
  type: 'object',
  properties: {
    candidates: {
      type: 'array',
      description: 'Most likely first, up to 5; for a list, every listed title in the order shown, up to 20',
      items: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: TYPE_LIST },
          title: { type: 'string' },
          original_title: { type: 'string', description: 'Original or English title, empty if the same' },
          year: { type: 'integer', description: 'Release year, 0 if unknown' },
          author: { type: 'string', description: 'Book author, empty if not a book' },
          price: { type: 'string', description: 'For a product: the price exactly as shown, with currency; else empty' },
          store: { type: 'string', description: 'For a product: shop domain if recognizable; Amazon is amazon.ie unless another Amazon domain is visible; else empty' },
        },
        required: ['type', 'title', 'original_title', 'year', 'author', 'price', 'store'],
        additionalProperties: false,
      },
    },
    confidence: { type: 'number', description: 'From 0 to 1, for the first candidate' },
    visible_text: { type: 'string' },
    is_list: { type: 'boolean', description: 'True if the image shows a list of several different titles (a top-10, a collection), places, events or products; then candidates are all of them' },
  },
  required: ['candidates', 'confidence', 'visible_text', 'is_list'],
  additionalProperties: false,
};

const GUESS_FORMAT = `Reply with ONLY a JSON object, no prose:
{"candidates":[{"type":"movie|series|anime|book|game|purchase|event|place|unknown","title":"exact title",
  "original_title":"original or English title, or empty","year":release year or 0,"author":"book author or empty",
  "price":"for a product, the price as shown with currency, or empty","store":"for a product, shop domain like amazon.ie (Amazon is amazon.ie unless another Amazon domain is visible), or empty"}],
 "confidence":number from 0 to 1 for the first candidate,
 "visible_text":"short summary of the text visible in the image, or empty",
 "is_list":false}
Put the most likely candidate first and add other plausible ones, up to 5 in total.
If the image or message is a list of several DIFFERENT titles (a top-10, a collection, several posters, restaurants, concerts or products), set "is_list" to true and put each listed title as its own candidate, in the order shown, up to 20.
If the user names a type ("сериал", "фильм", "книга", "аниме"), every candidate must be of that type.
Use type "event" for a live event (concert, theatre play, musical, stand-up, exhibition, festival): "title" is the performer or show name.
Use type "place" for a restaurant, cafe, bar or other place to eat or drink: "title" is its name.
Use type "purchase" for a product to buy (a shop page, a listing, a product photo): "title" is the product name with brand and model.
If nothing fits, return an empty list.`;

const IMAGE_INTRO = `You help two people keep a shared list of things to watch, read, play or buy.
Look at this screenshot (it may be a frame from a TikTok/Instagram reel, a poster, a book cover, a game, or a product photo) and identify the specific title it shows.
Use every clue: on-screen text, subtitles, captions, logos, watermarks, channel names, recognizable actors, characters or scenes.
Be precise about which entry of a franchise it is: tell sequels, prequels, remakes and reboots apart by the actors and their age, costumes, film grain and the era of the visual effects.`;

const PROMPT = `${IMAGE_INTRO}
${GUESS_FORMAT}`;

const TEXT_PROMPT = `You help two people keep a shared list of things to watch, read, play or buy.
The user wrote a message (often in Russian) describing something, maybe vaguely: a plot, a scene, an actor, a quote, or a half-remembered or translated title.
Identify the specific movies, series, anime, books or games they may mean. Think of local titles too: Russian, Ukrainian, Korean, Turkish and other non-English shows.
${GUESS_FORMAT}`;

const DEFAULT_MODELS = [
  '@cf/meta/llama-4-scout-17b-16e-instruct',
  '@cf/mistralai/mistral-small-3.1-24b-instruct',
];

// Формат для бесплатной модели Workers AI (она хуже держит сложную схему).
const WORKERS_PROMPT = `${IMAGE_INTRO}
Reply with ONLY a JSON object, no prose:
{"type":"movie|series|anime|book|game|purchase|event|place|unknown",
 "title":"most likely exact title (original or English)",
 "alt_titles":["other likely titles or translations, up to 3"],
 "year":null or number,
 "author":null or "book author",
 "confidence":number from 0 to 1,
 "visible_text":"short summary of the text visible in the image"}
If you can't identify a specific title, use type "unknown" and put your best guess (or "") in title.`;

function toBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function parseVisionJson(raw) {
  if (raw && typeof raw === 'object') return raw;
  const text = String(raw || '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** Amazon по умолчанию ирландский: другой домен оставляем, только если он виден на скрине. */
function amazonDefault(store, visible) {
  if (!/^(www\.)?amazon\./.test(store || '')) return store;
  const domain = store.replace(/^www\./, '');
  return String(visible || '').toLowerCase().includes(domain) ? domain : 'amazon.ie';
}

function normalize(result) {
  if (!result) return null;
  const clean = (v) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, 150);
  const toYear = (v) => {
    const y = Number(v);
    return Number.isFinite(y) && y > 1800 && y < 2100 ? y : null;
  };
  let candidates;
  if (Array.isArray(result.candidates)) {
    candidates = result.candidates.map((c) => ({
      type: TYPES.has(c?.type) ? c.type : 'unknown',
      title: clean(c?.title),
      original_title: clean(c?.original_title) || null,
      year: toYear(c?.year),
      author: clean(c?.author) || null,
      price: clean(c?.price).slice(0, 40) || null,
      store: amazonDefault(clean(c?.store).toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').slice(0, 60), result?.visible_text) || null,
    }));
  } else {
    // Старый формат (Workers AI): одно название и альтернативы того же типа.
    const type = TYPES.has(result.type) ? result.type : 'unknown';
    const alt = Array.isArray(result.alt_titles) ? result.alt_titles : [];
    candidates = [
      { type, title: clean(result.title), original_title: null, year: toYear(result.year), author: clean(result.author) || null },
      ...alt.map((t) => ({ type, title: clean(t), original_title: null, year: null, author: null })),
    ];
  }
  const seen = new Set();
  candidates = candidates.filter((c) => {
    const key = `${c.type}:${c.title.toLowerCase()}`;
    if (!c.title || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, result.is_list ? 20 : 5);
  const top = candidates[0] || { type: 'unknown', title: '', year: null, author: null };
  return {
    price: top.price || null,
    store: top.store || null,
    type: top.type,
    title: top.title,
    alt_titles: candidates.slice(1).map((c) => c.title),
    year: top.year,
    author: top.author,
    candidates,
    confidence: Math.max(0, Math.min(1, Number(result.confidence) || 0)),
    visible_text: clean(result.visible_text),
    is_list: Boolean(result.is_list) && candidates.length > 1,
  };
}

function claudeClient(env, timeout = 60_000) {
  return new Anthropic({
    apiKey: env.ANTHROPIC_API_KEY,
    baseURL: env.ANTHROPIC_API || undefined,
    maxRetries: 1,
    timeout,
  });
}

// Кэш промптов: одинаковое начало запроса Claude читает из кэша в 20 раз дешевле обычного ввода (Opus 5.6 и Sonnet 5.6).
// Запись в кэш стоит на 25% дороже, живёт 5 минут и продлевается каждым попаданием,
// поэтому выгода — когда запросы идут подряд: несколько скриншотов, поиск с несколькими заходами.
const CACHE = { type: 'ephemeral' };

/** Неизменные инструкции — в system с отметкой кэша: следующий такой же запрос прочитает их из кэша. */
function cachedSystem(text) {
  return [{ type: 'text', text, cache_control: CACHE }];
}

/** Строка в лог: сколько токенов ушло и сколько из них взято из кэша (видно в логах Cloudflare). */
function logUsage(label, msg) {
  const u = msg?.usage;
  if (!u) return;
  const searches = u.server_tool_use?.web_search_requests;
  console.log(`claude ${label} ${msg.model || ''}: in=${u.input_tokens || 0} cache_read=${u.cache_read_input_tokens || 0} `
    + `cache_write=${u.cache_creation_input_tokens || 0} out=${u.output_tokens || 0}${searches ? ` searches=${searches}` : ''}`);
}

function claudeParams(env, model, content, extra) {
  const params = {
    model,
    max_tokens: 8000,
    messages: [{ role: 'user', content }],
    ...extra,
  };
  params.output_config = { effort: env.CLAUDE_EFFORT || 'medium', ...(extra.output_config || {}) };
  // Если основная модель откажется отвечать, API сам повторит запрос на запасной.
  // У Haiku такой возможности нет.
  if (!/haiku/i.test(model)) {
    params.betas = ['server-side-fallback-2026-07-01'];
    params.fallbacks = 'default';
  }
  return params;
}

/**
 * Запрос с ответом по схеме. Модели 5.6 могут остановиться, так и не попав в схему (schema_enforcement_failed):
 * такой ответ бывает пустым или оборванным, его нельзя разбирать. Повторяем один раз, потом сдаёмся.
 * Отказ (refusal) тоже возвращает null.
 */
async function askWithSchema(env, params, label) {
  const client = claudeClient(env);
  for (let i = 0; i < 2; i++) {
    const msg = await client.beta.messages.create(params);
    logUsage(label, msg);
    if (msg.stop_reason === 'refusal') {
      console.log(`claude ${label} ${params.model}: refusal ${msg.stop_details?.category || ''}`);
      return null;
    }
    if (msg.stop_reason !== 'schema_enforcement_failed') return msg;
    console.log(`claude ${label} ${params.model}: schema_enforcement_failed`);
  }
  return null;
}

function claudeText(msg) {
  return msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
}

/**
 * Одна догадка Claude без веб-поиска, ответ строго по схеме.
 * system — неизменные инструкции (кэшируются), parts — картинка (или ничего), text — то, что меняется от раза к разу.
 */
async function guessWithClaude(env, { label, system, parts = [], text, model, effort }) {
  const output = { format: { type: 'json_schema', schema: SCHEMA } };
  if (effort) output.effort = effort;
  const msg = await askWithSchema(
    env, claudeParams(env, model, [...parts, { type: 'text', text }], { system: cachedSystem(system), output_config: output }), label,
  );
  if (!msg) return null;
  const result = normalize(parseVisionJson(claudeText(msg)));
  if (!result) console.log(`guess ${model}: unparsable response ${claudeText(msg).slice(0, 300)}`);
  return result ? { ...result, model: msg.model || model } : null;
}

/**
 * Запрос с веб-поиском. Поиск идёт на стороне API; если он не уложился в один ответ (pause_turn), продолжаем.
 * Внутри одного запроса Claude ищет несколько раз и каждый раз перечитывает всё найденное раньше.
 * С включённым кэшем API сам ставит отметку после каждого результата поиска, и перечитывание идёт по цене кэша.
 */
async function runWithWebSearch(env, client, model, content, maxUses = 3, label = 'web') {
  const messages = [{ role: 'user', content }];
  let container;
  let msg;
  for (let i = 0; i < 3; i++) {
    const params = claudeParams(env, model, [], {
      tools: [{ type: 'web_search_20260318', name: 'web_search', max_uses: maxUses }],
    });
    params.messages = messages;
    params.cache_control = CACHE;
    if (container) params.container = container;
    msg = await client.beta.messages.create(params);
    logUsage(label, msg);
    if (msg.container?.id) container = msg.container.id;
    if (msg.stop_reason !== 'pause_turn') break;
    messages.push({ role: 'assistant', content: msg.content });
  }
  if (msg.stop_reason === 'refusal' || msg.stop_reason === 'pause_turn') return null;
  return msg;
}

/**
 * Поиск в интернете по кнопке «Поискать в интернете»: text — описание или подпись,
 * image — та же картинка ({ bytes, mime }), firstGuess — что предлагалось без поиска.
 */
export async function guessWithWebSearch(env, { text = '', image = null, firstGuess = [] } = {}) {
  if (!env.ANTHROPIC_API_KEY) return { error: 'no-ai' };
  const model = claudeModels(env).search;
  const parts = [];
  if (image && CLAUDE_MEDIA.has(image.mime)) {
    parts.push({ type: 'image', source: { type: 'base64', media_type: image.mime, data: toBase64(image.bytes) } });
  }
  const intro = parts.length ? IMAGE_INTRO : TEXT_PROMPT.split('\n').slice(0, 3).join('\n');
  const prompt = `${intro}
${text ? `The user's message or caption:\n"${String(text).slice(0, 1000)}"\n` : ''}${firstGuess.length ? `Guesses without search, which the user rejected: ${firstGuess.slice(0, 5).join('; ')}.\n` : ''}
Use web search to find what they mean: search for key plot details, quotes, visible text, actor or character names, in Russian and in English.
${GUESS_FORMAT}`;
  try {
    const msg = await runWithWebSearch(env, claudeClient(env, 120_000), model, [...parts, { type: 'text', text: prompt }], 3, 'web-guess');
    if (!msg) return { error: 'failed' };
    const result = normalize(parseVisionJson(claudeText(msg)));
    if (!result) {
      console.log(`web guess: unparsable response ${claudeText(msg).slice(0, 300)}`);
      return { error: 'failed' };
    }
    return { ...result, model: `${msg.model || model}+web` };
  } catch (err) {
    console.log(`web guess failed: ${err && err.status || ''} ${err && err.message || err}`);
    return { error: 'failed' };
  }
}

const EVENT_KINDS = new Set(['concert', 'theatre', 'comedy', 'exhibition', 'festival', 'sport', 'other']);

/** Ссылка на картинку из ответа модели: только https, без пробелов. Что это правда картинка, проверяем при скачивании. */
function imageUrl(v) {
  const url = String(v || '').trim();
  return /^https:\/\/[^\s"'<>]+$/i.test(url) && url.length <= 800 ? url : null;
}

function imagePrompt({ type, title, year, details }) {
  const what = {
    event: 'the official poster or a press photo of this show / performer',
    place: 'a photo of this restaurant or cafe (its food or interior), from its website, Instagram or a review',
    purchase: 'the main product photo of this exact product (e.g. from amazon.ie or the brand shop)',
    game: 'the cover art of this video game', book: 'the cover of this book',
  }[type] || 'a representative picture of it (poster, cover or photo)';
  return `Two friends keep a shared list with pictures. Find a picture for this entry:
type: ${type}; title: "${title}"${year ? `; year: ${year}` : ''}${details ? `; details: ${details}` : ''}
Use web search to find ${what}.
Reply with ONLY a JSON object, no prose:
{"images":["direct image URL (.jpg/.png/.webp), best first"]}
Give at most 3 URLs that you actually saw on the pages. If nothing found, return an empty list.`;
}

/** Найти картинку для записи через веб-поиск Claude. Возвращает { urls } или { error }. */
export async function findImageWithClaude(env, entry) {
  const res = await searchLive(env, imagePrompt(entry), 'image');
  if (res.error) return res;
  const urls = (Array.isArray(res.raw?.images) ? res.raw.images : []).map(imageUrl).filter(Boolean).slice(0, 3);
  return { urls };
}

function eventsPrompt(query, today) {
  return `Today is ${today}. Two friends keep a shared list of things to do. One of them wrote (often in Russian):
"${query}"
They want to go to a live event: a concert, theatre play, musical, stand-up, exhibition, festival or similar.
Use web search to find the specific upcoming events that match (official venue or ticket pages are best). Only future dates, at most 6, soonest first.
If the city is not given, list the nearest upcoming dates anywhere. If nothing upcoming is found, return an empty list.
Reply with ONLY a JSON object, no prose:
{"events":[{"title":"performer or show name","kind":"concert|theatre|comedy|exhibition|festival|sport|other",
 "date":"YYYY-MM-DD","end_date":"YYYY-MM-DD or empty","time":"HH:MM or empty","venue":"venue name","city":"city",
 "url":"official ticket or event page URL","price":"price range as written, or empty",
 "image":"direct URL of an official image (poster, photo) as .jpg/.png/.webp seen on the pages, or empty",
 "description":"one or two sentences in Russian about the event"}]}`;
}

function normalizeEvents(raw) {
  const list = Array.isArray(raw?.events) ? raw.events : [];
  const clean = (v, n = 150) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, n);
  const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d);
  return list.map((e) => {
    const url = clean(e.url, 500);
    return {
      title: clean(e.title),
      kind: EVENT_KINDS.has(e.kind) ? e.kind : 'other',
      date: isDate(clean(e.date)) ? clean(e.date) : null,
      end_date: isDate(clean(e.end_date)) ? clean(e.end_date) : null,
      time: /^\d{1,2}:\d{2}$/.test(clean(e.time)) ? clean(e.time) : null,
      venue: clean(e.venue) || null,
      city: clean(e.city, 80) || null,
      url: /^https?:\/\//i.test(url) ? url : null,
      price: clean(e.price, 60) || null,
      description: clean(e.description, 600) || null,
      image: imageUrl(e.image),
    };
  }).filter((e) => e.title).slice(0, 6);
}

const PLACE_KINDS = new Set(['restaurant', 'cafe', 'bar', 'bakery', 'other']);

function placesPrompt(query) {
  return `Two friends keep a shared list of places they want to visit. One of them wrote (often in Russian):
"${query}"
They are looking for a place to eat or drink: a restaurant, cafe, bar, bakery or similar.
If a specific place is named, find it. If it is a request like "good ramen in Dublin", find the best matching well-reviewed places, at most 5.
Use web search. Reply with ONLY a JSON object, no prose:
{"places":[{"name":"place name","kind":"restaurant|cafe|bar|bakery|other","cuisine":"cuisine or speciality, in Russian",
 "address":"street address","city":"city","price":"price level like €€ or empty","rating":"rating as written, like 4.6 Google, or empty",
 "website":"official website URL or empty","description":"one or two sentences in Russian about why it is good",
 "image":"direct URL of an official image (poster, photo) as .jpg/.png/.webp seen on the pages, or empty"}]}`;
}

function normalizePlaces(raw) {
  const list = Array.isArray(raw?.places) ? raw.places : [];
  const clean = (v, n = 150) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, n);
  return list.map((p) => {
    const website = clean(p.website, 500);
    const name = clean(p.name);
    const address = clean(p.address, 200) || null;
    const city = clean(p.city, 80) || null;
    const where = [name, address, city].filter(Boolean).join(', ');
    return {
      title: name,
      kind: PLACE_KINDS.has(p.kind) ? p.kind : 'other',
      cuisine: clean(p.cuisine, 80) || null,
      address,
      city,
      price: clean(p.price, 20) || null,
      rating: clean(p.rating, 40) || null,
      url: /^https?:\/\//i.test(website) ? website : null,
      maps_url: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(where)}`,
      description: clean(p.description, 600) || null,
      image: imageUrl(p.image),
    };
  }).filter((p) => p.title).slice(0, 5);
}

async function searchLive(env, prompt, label) {
  if (!env.ANTHROPIC_API_KEY) return { error: 'no-ai' };
  const model = claudeModels(env).search;
  try {
    const msg = await runWithWebSearch(env, claudeClient(env, 120_000), model, [{ type: 'text', text: prompt }], 5, label);
    if (!msg) return { error: 'failed' };
    const raw = parseVisionJson(claudeText(msg));
    if (!raw) {
      console.log(`${label}: unparsable response ${claudeText(msg).slice(0, 300)}`);
      return { error: 'failed' };
    }
    return { raw };
  } catch (err) {
    console.log(`${label} search failed: ${err && err.status || ''} ${err && err.message || err}`);
    return { error: 'failed' };
  }
}

function productsPrompt(query) {
  return `Two friends keep a shared wishlist. They want to buy this product:
"${query}"
Use web search to find pages where this exact product can be bought, in Ireland: amazon.ie first, then the brand's own shop and big Irish or EU retailers that deliver to Ireland.
Reply with ONLY a JSON object, no prose:
{"products":[{"title":"product name as on the page","store":"shop name","url":"direct product page URL","price":"price with currency as on the page, or empty",
  "image":"direct URL of the main product photo as .jpg/.png/.webp seen on the page, or empty"}]}
At most 5, best match first. Only real product pages, no search result pages.`;
}

function normalizeProducts(raw) {
  const list = Array.isArray(raw?.products) ? raw.products : [];
  const clean = (v, n = 150) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, n);
  return list.map((p) => {
    const url = clean(p.url, 500);
    return {
      title: clean(p.title), store: clean(p.store, 60) || null, url: /^https?:\/\//i.test(url) ? url : null,
      price: clean(p.price, 40) || null, image: imageUrl(p.image),
    };
  }).filter((p) => p.title && p.url).slice(0, 5);
}

/** Найти, где купить товар: ссылки на страницы магазинов. Нужен ANTHROPIC_API_KEY. */
export async function searchProducts(env, query) {
  const res = await searchLive(env, productsPrompt(String(query).slice(0, 500)), 'products');
  return res.error ? res : { results: normalizeProducts(res.raw) };
}

const URL_LOOKUP_TYPES = new Set(['movie', 'series', 'anime', 'book', 'game', 'video', 'purchase', 'event', 'place', 'other']);

function urlLookupPrompt(url, hint) {
  return `Two friends save links to a shared shelf (movies, series, books, games, videos, products to buy, events, places, other).
A website blocked direct HTML fetching for this URL:
URL: ${url}${hint ? `\nHint from URL or user: "${hint}"` : ''}
Use web search to identify what exact page, product, video, game, book or article this URL points to.
Reply with ONLY a JSON object, no prose:
{"type":"movie|series|anime|book|game|video|purchase|event|place|other",
 "title":"clean exact title without shop suffix like Amazon.ie",
 "price":"for a product, price with currency if found, or empty",
 "store":"site or shop name (e.g. amazon.ie, YouTube), or empty",
 "description":"one or two concise sentences in Russian describing it, or empty",
 "image":"direct image URL (.jpg/.png/.webp) seen on the page, or empty"}
If you cannot identify what the URL is at all, return {"title":""}.`;
}

/** Разобрать заблокированную антиботом ссылку через веб-поиск Claude (по кнопке). */
export async function lookupUrlWithClaude(env, { url, hint = '' }) {
  const res = await searchLive(env, urlLookupPrompt(String(url).slice(0, 600), String(hint).slice(0, 300)), 'url-lookup');
  if (res.error) return res;
  const r = res.raw || {};
  const clean = (v, n = 150) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, n);
  const title = clean(r.title);
  if (!title) return { error: 'not-found' };
  return {
    result: {
      type: URL_LOOKUP_TYPES.has(r.type) ? r.type : 'other',
      title,
      price: clean(r.price, 40) || null,
      store: clean(r.store, 60) || null,
      description: clean(r.description, 600) || null,
      image: imageUrl(r.image),
    },
  };
}

/** «концерт Hozier в Дублине» → ближайшие события с датами. Нужен ANTHROPIC_API_KEY. */
export async function searchEvents(env, query, today = new Date().toISOString().slice(0, 10)) {
  const res = await searchLive(env, eventsPrompt(String(query).slice(0, 500), today), 'events');
  return res.error ? res : { results: normalizeEvents(res.raw) };
}

/** «рамен в Дублине» или название ресторана → места с адресом. Нужен ANTHROPIC_API_KEY. */
export async function searchPlaces(env, query) {
  const res = await searchLive(env, placesPrompt(String(query).slice(0, 500)), 'places');
  return res.error ? res : { results: normalizePlaces(res.raw) };
}

/** Картинка (байты) → что на ней. hint — подпись или текст страницы, если есть. */
export async function recognizeImage(env, bytes, mime = 'image/jpeg', hint = '') {
  if (!env.ANTHROPIC_API_KEY && !env.AI) return { error: 'no-ai' };
  const base64 = toBase64(bytes);
  const extra = hint ? `\n\nExtra context from the user or the page: ${hint.slice(0, 500)}` : '';

  if (env.ANTHROPIC_API_KEY && CLAUDE_MEDIA.has(mime) && base64.length < 5_000_000) {
    try {
      const image = { type: 'image', source: { type: 'base64', media_type: mime, data: base64 } };
      // Инструкции одинаковые для всех скриншотов и уходят в кэш; меняются только картинка и подпись.
      const result = await guessWithClaude(env, {
        label: 'vision', system: PROMPT, parts: [image], model: claudeModels(env).vision,
        text: hint ? `Extra context from the user or the page: ${hint.slice(0, 500)}` : 'Identify the title shown in this screenshot.',
      });
      if (result) return result;
    } catch (err) {
      console.log(`vision claude failed: ${err && err.status || ''} ${err && err.message || err}`);
    }
  }
  if (!env.AI) return { error: 'failed' };

  const dataUrl = `data:${mime};base64,${base64}`;
  const models = env.VISION_MODEL ? [env.VISION_MODEL] : DEFAULT_MODELS;

  for (const model of models) {
    try {
      const out = await env.AI.run(model, {
        messages: [{
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: dataUrl } },
            { type: 'text', text: WORKERS_PROMPT + extra },
          ],
        }],
        max_tokens: 400,
        temperature: 0.2,
      });
      const parsed = normalize(parseVisionJson(out?.response ?? out?.choices?.[0]?.message?.content ?? out));
      if (parsed) return { ...parsed, model };
      console.log(`vision ${model}: unparsable response ${JSON.stringify(out).slice(0, 300)}`);
    } catch (err) {
      console.log(`vision ${model} failed: ${err && err.message || err}`);
    }
  }
  return { error: 'failed' };
}

/** Описание словами («фильм, где подменили маму») → название. Только через Claude. */
export async function recognizeText(env, text) {
  if (!env.ANTHROPIC_API_KEY) return { error: 'no-ai' };
  try {
    // Описание — задача на знания, долго думать не нужно: effort low делает ответ дешёвым.
    // Инструкции (TEXT_PROMPT) кэшируются, меняется только сообщение пользователя.
    const seen = await guessWithClaude(env, {
      label: 'text', system: TEXT_PROMPT, model: claudeModels(env).text, effort: 'low',
      text: `The user's message:\n${String(text).slice(0, 1000)}`,
    });
    return seen || { error: 'failed' };
  } catch (err) {
    console.log(`text recognition failed: ${err && err.status || ''} ${err && err.message || err}`);
    return { error: 'failed' };
  }
}

/** Скачать фото из Telegram по file_id. */
export async function downloadTelegramFile(env, fileId) {
  const meta = await fetch(`${tgApiBase(env)}/bot${env.TELEGRAM_BOT_TOKEN}/getFile`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ file_id: fileId }),
  }).then((r) => r.json()).catch(() => null);
  const path = meta?.result?.file_path;
  if (!path) return null;
  const res = await fetch(`${tgApiBase(env)}/file/bot${env.TELEGRAM_BOT_TOKEN}/${path}`);
  if (!res.ok) return null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  const ext = path.split('.').pop().toLowerCase();
  const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
  return { bytes, mime };
}

/** Скачать картинку по ссылке (превью рилса и т.п.). */
export async function downloadImage(url) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 TanyhorShelf/1.0' } });
    if (!res.ok) return null;
    const mime = (res.headers.get('content-type') || 'image/jpeg').split(';')[0];
    if (!mime.startsWith('image/')) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > 8_000_000) return null;
    return { bytes, mime };
  } catch {
    return null;
  }
}

// ---------- подбор с полки под настроение ----------

const PICK_SCHEMA = {
  type: 'object',
  properties: {
    picks: {
      type: 'array',
      description: 'Up to 3 best entries from the list, best first',
      items: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          why: { type: 'string', description: 'One short sentence in Russian: why it fits the request' },
        },
        required: ['id', 'why'],
        additionalProperties: false,
      },
    },
  },
  required: ['picks'],
  additionalProperties: false,
};

const PICK_SYSTEM = `Two people share a list of things they want to watch, read, play or do. One of them asks (in Russian) for something from it.
Pick up to 3 entries from their list that fit the request best. Use only ids from the list.`;

/**
 * «что-то лёгкое на вечер вдвоём»: Claude выбирает до трёх записей из списка «Хочу».
 * items — записи полки; отправляем только короткие строки (название, год, жанры, длительность, заметка).
 */
export async function pickFromShelf(env, request, items) {
  if (!env.ANTHROPIC_API_KEY) return { error: 'no-ai' };
  const lines = items.slice(0, 200).map((it) => {
    let m = {};
    try { m = typeof it.meta === 'string' ? JSON.parse(it.meta || '{}') : (it.meta || {}); } catch { m = {}; }
    const bits = [
      it.type, it.year, Array.isArray(m.genres) ? m.genres.slice(0, 3).join('/') : '',
      m.runtime ? `${m.runtime} min` : '', m.seasons ? `${m.seasons} seasons` : '',
      m.tmdb_rating ? `TMDB ${m.tmdb_rating}` : '', it.added_by ? `added by ${it.added_by}` : '',
      Array.isArray(m.wants) && m.wants.length ? `also wanted by ${m.wants.join(', ')}` : '',
      it.note ? `note: ${String(it.note).slice(0, 80)}` : '',
      it.description ? `about: ${String(it.description).slice(0, 120)}` : '',
    ].filter(Boolean).join('; ');
    return `#${it.id} ${it.title}${it.original_title ? ` (${it.original_title})` : ''} — ${bits}`;
  });
  // Сначала список (он не меняется между запросами подряд — кэшируем его), в конце — пожелание.
  // «Ещё варианты» и новое пожелание через пару минут читают список из кэша.
  const content = [
    { type: 'text', text: `Their list:\n${lines.join('\n')}`, cache_control: CACHE },
    { type: 'text', text: `The request:\n"${String(request).slice(0, 300)}"` },
  ];
  try {
    const msg = await askWithSchema(env, claudeParams(env, claudeModels(env).search, content, {
      system: PICK_SYSTEM,
      output_config: { format: { type: 'json_schema', schema: PICK_SCHEMA }, effort: 'low' },
    }), 'pick');
    if (!msg) return { error: 'failed' };
    const raw = parseVisionJson(claudeText(msg));
    const known = new Set(items.map((it) => Number(it.id)));
    const picks = (Array.isArray(raw?.picks) ? raw.picks : [])
      .map((p) => ({ id: Number(p.id), why: String(p.why || '').slice(0, 200) }))
      .filter((p) => known.has(p.id))
      .slice(0, 3);
    return { picks };
  } catch (err) {
    console.log(`shelf pick failed: ${err && err.status || ''} ${err && err.message || err}`);
    return { error: 'failed' };
  }
}

// ---------- голосовые ----------

/** Голосовое сообщение (OGG/Opus из Telegram) → текст через Whisper в Workers AI (бесплатный лимит). */
export async function transcribeVoice(env, bytes) {
  if (!env.AI) return { error: 'no-ai' };
  const models = env.WHISPER_MODEL ? [env.WHISPER_MODEL] : ['@cf/openai/whisper-large-v3-turbo', '@cf/openai/whisper'];
  for (const model of models) {
    try {
      const input = /large-v3-turbo/.test(model)
        ? { audio: toBase64(bytes), task: 'transcribe', vad_filter: true }
        : { audio: [...bytes] };
      const out = await env.AI.run(model, input);
      const text = String(out?.text || out?.transcription_info?.text || '').replace(/\s+/g, ' ').trim();
      if (text) return { text };
    } catch (err) {
      console.log(`whisper ${model} failed: ${err && err.message || err}`);
    }
  }
  return { error: 'failed' };
}
