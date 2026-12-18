// Распознавание картинок: Claude (если задан ANTHROPIC_API_KEY),
// а запасной вариант — бесплатная модель Cloudflare Workers AI.
import Anthropic from '@anthropic-ai/sdk';
import { tgApiBase } from './telegram.js';

// Какая модель что делает: сложное (узнать кадр) — Opus, поиск в интернете — Sonnet,
// быстрые догадки по тексту — Haiku. Каждую можно заменить переменной в настройках Cloudflare.
export function claudeModels(env) {
  return {
    vision: env.CLAUDE_MODEL_VISION || 'claude-opus-5-5',
    search: env.CLAUDE_MODEL_SEARCH || 'claude-sonnet-5-5',
    fast: env.CLAUDE_MODEL_FAST || 'claude-haiku-5-5',
  };
}
const CLAUDE_MEDIA = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
// Схема ответа: модель обязана вернуть ровно такой JSON.
const SCHEMA = {
  type: 'object',
  properties: {
    type: { type: 'string', enum: ['movie', 'series', 'anime', 'book', 'game', 'purchase', 'event', 'place', 'unknown'] },
    title: { type: 'string' },
    alt_titles: { type: 'array', items: { type: 'string' } },
    year: { type: 'integer', description: 'Release year, 0 if unknown' },
    author: { type: 'string', description: 'Book author, empty if not a book' },
    confidence: { type: 'number', description: 'From 0 to 1' },
    visible_text: { type: 'string' },
  },
  required: ['type', 'title', 'alt_titles', 'year', 'author', 'confidence', 'visible_text'],
  additionalProperties: false,
};

const DEFAULT_MODELS = [
  '@cf/meta/llama-4-scout-17b-16e-instruct',
  '@cf/mistralai/mistral-small-3.1-24b-instruct',
];

const TYPES = new Set(['movie', 'series', 'anime', 'book', 'game', 'purchase', 'event', 'place', 'unknown']);

const FORMAT = `Reply with ONLY a JSON object, no prose:
{"type":"movie|series|anime|book|game|purchase|event|place|unknown",
 "title":"most likely exact title (original or English)",
 "alt_titles":["other likely titles or translations, up to 3"],
 "year":null or number,
 "author":null or "book author",
 "confidence":number from 0 to 1,
 "visible_text":"short summary of the text visible in the image"}
Use type "event" for a live event: a concert, gig, theatre play, musical, stand-up, exhibition or festival; then "title" is the performer or show name and "visible_text" keeps any city, venue or dates.
Use type "place" for a restaurant, cafe, bar, bakery or other place to eat or drink; then "title" is its name and "visible_text" keeps any city or address.
If you can't identify a specific title, use type "unknown" and put your best guess (or "") in title.`;

const PROMPT = `You help two people keep a shared list of things to watch, read, play or buy.
Look at this screenshot (it may be a frame from a TikTok/Instagram reel, a poster, a book cover, a game, or a product photo) and identify the specific title it shows.
Use every clue: on-screen text, subtitles, captions, logos, watermarks, channel names, recognizable actors, characters or scenes.
Be precise about which entry of a franchise it is: tell sequels, prequels, remakes and reboots apart by the actors and their age, costumes, film grain and the era of the visual effects.
${FORMAT}`;

const TEXT_PROMPT = `You help two people keep a shared list of things to watch, read, play or buy.
The user wrote a message (often in Russian) describing something, maybe vaguely: a plot, a scene, an actor, a quote, or a half-remembered title.
Identify the specific movie, series, anime, book, game or product they mean.
Put the best match in "title" and other titles that also fit the description in "alt_titles". Leave "visible_text" empty.
${FORMAT}`;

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

function normalize(result) {
  if (!result) return null;
  const type = TYPES.has(result.type) ? result.type : 'unknown';
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 150);
  const title = clean(result.title);
  const alt = (Array.isArray(result.alt_titles) ? result.alt_titles : [])
    .map(clean).filter((t) => t && t.toLowerCase() !== title.toLowerCase()).slice(0, 3);
  const year = Number(result.year);
  return {
    type,
    title,
    alt_titles: alt,
    year: Number.isFinite(year) && year > 1800 && year < 2100 ? year : null,
    author: clean(result.author) || null,
    confidence: Math.max(0, Math.min(1, Number(result.confidence) || 0)),
    visible_text: clean(result.visible_text),
  };
}

const WEB_SEARCH_BELOW = 0.75; // ниже этой уверенности Claude перепроверяет ответ в интернете

function claudeClient(env) {
  return new Anthropic({
    apiKey: env.ANTHROPIC_API_KEY,
    baseURL: env.ANTHROPIC_API || undefined,
    maxRetries: 1,
    timeout: 50_000,
  });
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

function claudeText(msg) {
  return msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
}

/** parts — картинка (или ничего) перед текстом задания. */
async function recognizeWithClaude(env, parts, prompt, model) {
  const client = claudeClient(env);

  // 1) Обычный ответ строго по схеме.
  const msg = await client.beta.messages.create(claudeParams(env, model, [...parts, { type: 'text', text: prompt }], {
    output_config: { format: { type: 'json_schema', schema: SCHEMA } },
  }));
  if (msg.stop_reason === 'refusal') {
    console.log(`vision ${model}: refusal ${msg.stop_details?.category || ''}`);
    return null;
  }
  const first = normalize(parseVisionJson(claudeText(msg)));
  if (!first) {
    console.log(`vision ${model}: unparsable response ${claudeText(msg).slice(0, 300)}`);
    return null;
  }
  const result = { ...first, model: msg.model || model };
  if (env.CLAUDE_WEB_SEARCH === '0' || first.confidence >= WEB_SEARCH_BELOW) return result;

  // 2) Не уверен — перепроверяем с веб-поиском. Ошибка здесь не страшна: остаётся ответ из шага 1.
  try {
    const searchModel = claudeModels(env).search;
    const checked = await verifyWithWebSearch(env, client, searchModel, parts, prompt, first);
    if (checked) return { ...checked, model: `${msg.model || model}+${searchModel}+web` };
  } catch (err) {
    console.log(`vision web search failed: ${err && err.status || ''} ${err && err.message || err}`);
  }
  return result;
}

/** Запрос с веб-поиском. Поиск идёт на стороне API; если он не уложился в один ответ (pause_turn), продолжаем. */
async function runWithWebSearch(env, client, model, content, maxUses = 3) {
  const messages = [{ role: 'user', content }];
  let container;
  let msg;
  for (let i = 0; i < 3; i++) {
    const params = claudeParams(env, model, [], {
      tools: [{ type: 'web_search_20260318', name: 'web_search', max_uses: maxUses }],
    });
    params.messages = messages;
    if (container) params.container = container;
    msg = await client.beta.messages.create(params);
    if (msg.container?.id) container = msg.container.id;
    if (msg.stop_reason !== 'pause_turn') break;
    messages.push({ role: 'assistant', content: msg.content });
  }
  if (msg.stop_reason === 'refusal' || msg.stop_reason === 'pause_turn') return null;
  return msg;
}

async function verifyWithWebSearch(env, client, model, parts, prompt, first) {
  const text = `${prompt}

A first guess was: ${JSON.stringify(first)}
You are not sure yet. Use web search to verify or correct it: search for the visible text, quotes, subtitles, actor or character names, or a short description of the plot or scene.
After searching, reply with ONLY the JSON object in the format above, nothing else.`;
  const msg = await runWithWebSearch(env, client, model, [...parts, { type: 'text', text }]);
  return msg ? normalize(parseVisionJson(claudeText(msg))) : null;
}

const EVENT_KINDS = new Set(['concert', 'theatre', 'comedy', 'exhibition', 'festival', 'sport', 'other']);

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
 "website":"official website URL or empty","description":"one or two sentences in Russian about why it is good"}]}`;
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
    };
  }).filter((p) => p.title).slice(0, 5);
}

async function searchLive(env, prompt, label) {
  if (!env.ANTHROPIC_API_KEY) return { error: 'no-ai' };
  const model = claudeModels(env).search;
  try {
    const msg = await runWithWebSearch(env, claudeClient(env), model, [{ type: 'text', text: prompt }], 5);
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
  const prompt = hint ? `${PROMPT}\n\nExtra context from the user or the page: ${hint.slice(0, 500)}` : PROMPT;

  if (env.ANTHROPIC_API_KEY && CLAUDE_MEDIA.has(mime) && base64.length < 5_000_000) {
    try {
      const image = { type: 'image', source: { type: 'base64', media_type: mime, data: base64 } };
      const result = await recognizeWithClaude(env, [image], prompt, claudeModels(env).vision);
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
            { type: 'text', text: prompt },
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
  const prompt = `${TEXT_PROMPT}\n\nThe user's message:\n${String(text).slice(0, 1000)}`;
  try {
    return (await recognizeWithClaude(env, [], prompt, claudeModels(env).fast)) || { error: 'failed' };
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
