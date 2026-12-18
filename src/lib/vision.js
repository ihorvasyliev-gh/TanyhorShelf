// Распознавание картинок бесплатной моделью Cloudflare Workers AI.
import { tgApiBase } from './telegram.js';

const DEFAULT_MODELS = [
  '@cf/meta/llama-4-scout-17b-16e-instruct',
  '@cf/mistralai/mistral-small-3.1-24b-instruct',
];

const TYPES = new Set(['movie', 'series', 'anime', 'book', 'game', 'purchase', 'unknown']);

const PROMPT = `You help two people keep a shared list of things to watch, read, play or buy.
Look at this screenshot (it may be a frame from a TikTok/Instagram reel, a poster, a book cover, a game, or a product photo) and identify the specific title it shows.
Use every clue: on-screen text, subtitles, captions, logos, watermarks, channel names, recognizable actors, characters or scenes.
Reply with ONLY a JSON object, no prose:
{"type":"movie|series|anime|book|game|purchase|unknown",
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

/** Картинка (байты) → что на ней. hint — подпись или текст страницы, если есть. */
export async function recognizeImage(env, bytes, mime = 'image/jpeg', hint = '') {
  if (!env.AI) return { error: 'no-ai' };
  const dataUrl = `data:${mime};base64,${toBase64(bytes)}`;
  const prompt = hint ? `${PROMPT}\n\nExtra context from the user or the page: ${hint.slice(0, 500)}` : PROMPT;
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
