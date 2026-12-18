// Картинки для записей без постера. Сначала бесплатные источники:
// скриншот, который прислали боту, картинка со страницы (og:image), Википедия.
// Поиск через Claude стоит несколько центов, поэтому только по кнопке.
import { downloadTelegramFile, downloadImage, findImageWithClaude } from './vision.js';
import { fetchPage, parseYouTubeUrl, youtubeBestThumb } from './sources.js';
import { parseMeta, updateItem } from './items.js';

const MAX_BYTES = 1_500_000; // строка D1 до 2 МБ
const WIKI_TYPES = new Set(['event', 'game', 'other', 'book', 'movie', 'series', 'anime']);
const UA = 'TanyhorShelf/1.0 (shared shelf bot)';

function okImage(img) {
  return img && /^image\/(jpeg|png|webp|gif)$/.test(img.mime) && img.bytes.length > 3_000 && img.bytes.length <= MAX_BYTES;
}

async function saveImage(db, itemId, img, source) {
  const row = await db
    .prepare('INSERT INTO images (item_id, mime, data, source) VALUES (?, ?, ?, ?) RETURNING id')
    .bind(itemId, img.mime, img.bytes, source ? String(source).slice(0, 500) : null)
    .first();
  return row.id;
}

const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Статья Википедии с тем же названием → её главная картинка. */
async function wikiImage(title) {
  const want = norm(title);
  if (want.length < 3) return null;
  for (const lang of ['en', 'ru']) {
    const q = new URLSearchParams({
      action: 'query', format: 'json', generator: 'search', gsrsearch: title, gsrlimit: '3',
      prop: 'pageimages', piprop: 'thumbnail', pithumbsize: '800', pilicense: 'any', origin: '*',
    });
    try {
      const res = await fetch(`https://${lang}.wikipedia.org/w/api.php?${q}`, { headers: { 'User-Agent': UA } });
      if (!res.ok) continue;
      const pages = Object.values((await res.json())?.query?.pages || {}).sort((a, b) => a.index - b.index);
      // Только точное совпадение названия (без уточнения в скобках), иначе легко взять чужую картинку.
      const page = pages.find((p) => norm(String(p.title).replace(/\s*\(.*\)$/, '')) === want && p.thumbnail?.source);
      if (page) return page.thumbnail.source;
    } catch { /* сеть или формат — пробуем дальше */ }
  }
  return null;
}

/** Записать картинку записи; возвращает обновлённую запись. */
async function attach(ctx, item, img, { source, kind }) {
  const id = await saveImage(ctx.db, item.id, img, source);
  const base = (ctx.siteUrl || '').replace(/\/$/, '');
  const prev = parseMeta(item.meta);
  const meta = { ...prev, poster_kind: prev.poster_kind || kind };
  return updateItem(ctx.db, item.id, { poster_url: `${base}/img/${id}`, meta: JSON.stringify(meta) });
}

/** Бесплатно найти картинку для записи без постера. fileId — скриншот, который прислали боту. */
export async function ensurePicture(ctx, item, { fileId = null, urls = [] } = {}) {
  if (!item || item.poster_url) return item;
  try {
    if (fileId) {
      const shot = await downloadTelegramFile(ctx.env, fileId);
      if (okImage(shot)) return await attach(ctx, item, shot, { source: 'telegram', kind: 'screenshot' });
    }
    for (const url of urls) {
      const img = await downloadImage(url);
      if (okImage(img)) return await attach(ctx, item, img, { source: url, kind: 'web' });
    }
    const ytId = parseMeta(item.meta).youtube_id || (item.url ? parseYouTubeUrl(item.url)?.id : null);
    if (ytId) {
      const thumb = await youtubeBestThumb(ytId);
      const img = thumb ? await downloadImage(thumb) : null;
      if (okImage(img)) return await attach(ctx, item, img, { source: thumb, kind: 'wide' });
    }
    if (item.url) {
      const page = await fetchPage(item.url);
      const img = page?.image ? await downloadImage(page.image) : null;
      if (okImage(img)) return await attach(ctx, item, img, { source: page.image, kind: 'web' });
    }
    if (WIKI_TYPES.has(item.type)) {
      const url = await wikiImage(item.title);
      const img = url ? await downloadImage(url) : null;
      if (okImage(img)) return await attach(ctx, item, img, { source: url, kind: 'web' });
    }
  } catch (err) {
    console.log(`picture failed for ${item.id}: ${err && err.message || err}`);
  }
  return item;
}

/** Кнопка «🖼 Найти картинку»: поиск через Claude (несколько центов). Проверяем, что по ссылке правда картинка. */
export async function findPictureOnline(ctx, item) {
  const free = await ensurePicture(ctx, item);
  if (free?.poster_url) return { item: free };
  const m = parseMeta(item.meta);
  const found = await findImageWithClaude(ctx.env, {
    type: item.type, title: item.title, year: item.year,
    details: [m.venue, m.address, m.city, m.cuisine, m.site, item.price].filter(Boolean).join(', '),
  });
  if (found.error) return { item, error: found.error };
  for (const url of found.urls) {
    const img = await downloadImage(url);
    if (okImage(img)) return { item: await attach(ctx, item, img, { source: url, kind: 'web' }) };
  }
  return { item, error: 'not-found' };
}

/** Своя картинка: ответили на карточку фотографией. */
export async function pictureFromPhoto(ctx, item, fileId) {
  const shot = await downloadTelegramFile(ctx.env, fileId);
  if (!okImage(shot)) return null;
  return attach(ctx, item, shot, { source: 'telegram', kind: 'photo' });
}

export function deleteImages(db, itemId) {
  return db.prepare('DELETE FROM images WHERE item_id = ?').bind(itemId).run();
}
