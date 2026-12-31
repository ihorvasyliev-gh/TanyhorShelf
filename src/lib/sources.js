// Откуда полка берёт информацию: TMDB (фильмы, сериалы, аниме), Google Books (книги)
// и метатеги страницы (ссылки на покупки и всё остальное).

const TMDB_IMG = 'https://image.tmdb.org/t/p/w500';
const TMDB_THUMB = 'https://image.tmdb.org/t/p/w154'; // маленький постер для списка вариантов в приложении
const ANIMATION_GENRE = 16;

// ---------- TMDB ----------

function tmdbBase(env) {
  return (env.TMDB_API || 'https://api.themoviedb.org').replace(/\/$/, '');
}

async function tmdb(env, path, params = {}) {
  if (!env.TMDB_TOKEN) return null;
  const url = new URL(`${tmdbBase(env)}/3${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${env.TMDB_TOKEN}`, Accept: 'application/json' },
  });
  if (!res.ok) {
    console.log(`tmdb ${path} -> ${res.status}`);
    return null;
  }
  return res.json();
}

function yearOf(date) {
  const y = parseInt(String(date || '').slice(0, 4), 10);
  return Number.isFinite(y) && y > 1000 ? y : null;
}

function isAnime(details) {
  const genres = (details.genres || []).map((g) => g.id);
  const genreIds = details.genre_ids || [];
  const animated = genres.includes(ANIMATION_GENRE) || genreIds.includes(ANIMATION_GENRE);
  const japanese = details.original_language === 'ja' || (details.origin_country || []).includes('JP');
  return animated && japanese;
}

/** Поиск фильмов и сериалов. media: 'movie' | 'tv' | null (оба). language — на каком языке вернуть названия. */
export async function searchTmdb(env, query, media = null, limit = 5, year = null, language = 'ru-RU') {
  const path = media ? `/search/${media}` : '/search/multi';
  const params = { query, language, include_adult: 'false' };
  if (year && media === 'movie') params.year = year;
  if (year && media === 'tv') params.first_air_date_year = year;
  const data = await tmdb(env, path, params);
  if (!data) return [];
  return (data.results || [])
    .map((r) => ({ ...r, media_type: r.media_type || media }))
    .filter((r) => r.media_type === 'movie' || r.media_type === 'tv')
    .slice(0, limit)
    .map((r) => {
      const title = r.title || r.name;
      const year = yearOf(r.release_date || r.first_air_date);
      const type = isAnime(r) ? 'anime' : r.media_type === 'movie' ? 'movie' : 'series';
      const original = r.original_title || r.original_name || null;
      return {
        kind: 'tmdb', media: r.media_type, id: r.id, type, title, year,
        original_title: original && original !== title ? original : null,
        ...(r.poster_path ? { thumb: TMDB_THUMB + r.poster_path } : {}),
        popularity: Math.round((Number(r.popularity) || 0) * 10) / 10,
      };
    });
}

/** Похожее на фильм или сериал (рекомендации TMDB), в том же виде, что и поиск. */
export async function tmdbRecommendations(env, media, id, limit = 8) {
  const data = await tmdb(env, `/${media}/${id}/recommendations`, { language: 'ru-RU' });
  if (!data) return [];
  return (data.results || [])
    .filter((r) => r && (r.title || r.name))
    .slice(0, limit)
    .map((r) => {
      const title = r.title || r.name;
      return {
        kind: 'tmdb', media, id: r.id, type: isAnime(r) ? 'anime' : media === 'movie' ? 'movie' : 'series',
        title, year: yearOf(r.release_date || r.first_air_date),
        popularity: Math.round((Number(r.popularity) || 0) * 10) / 10,
      };
    });
}

/** Режиссёр, главные актёры, страны, язык и ключевые слова: по ним потом ищется полка. */
function peopleMeta(d, media) {
  const meta = {};
  const cast = (d.credits?.cast || []).slice(0, 5).map((c) => c.name).filter(Boolean);
  if (cast.length) meta.cast = cast;
  const director = media === 'movie'
    ? (d.credits?.crew || []).filter((c) => c.job === 'Director').map((c) => c.name).slice(0, 2).join(', ')
    : (d.created_by || []).map((c) => c.name).slice(0, 2).join(', ');
  if (director) meta.director = director;
  const countries = [...new Set([...(d.origin_country || []), ...(d.production_countries || []).map((c) => c.iso_3166_1)])]
    .filter(Boolean).slice(0, 4);
  if (countries.length) meta.countries = countries;
  if (d.original_language) meta.lang = d.original_language;
  const kw = (d.keywords?.keywords || d.keywords?.results || []).map((k) => k.name).filter(Boolean).slice(0, 10);
  if (kw.length) meta.keywords = kw;
  return meta;
}

/** Полная карточка фильма или сериала из TMDB. */
const WATCH_REGION = 'IE';

/**
 * Где посмотреть легально в Ирландии (данные JustWatch через TMDB):
 * подписка, бесплатно и с рекламой; если нигде нет — где взять в аренду или купить.
 */
export function watchProviders(data, region = WATCH_REGION) {
  const r = data?.results?.[region];
  if (!r) return null;
  const names = (list) => (Array.isArray(list) ? list : [])
    .slice()
    .sort((a, b) => (a.display_priority ?? 99) - (b.display_priority ?? 99))
    .map((p) => p.provider_name)
    .filter(Boolean);
  const uniq = (arr) => [...new Set(arr)];
  const stream = uniq([...names(r.flatrate), ...names(r.free), ...names(r.ads)]).slice(0, 5);
  const rent = stream.length ? [] : uniq([...names(r.rent), ...names(r.buy)]).slice(0, 3);
  if (!stream.length && !rent.length) return null;
  const out = { region };
  if (stream.length) out.stream = stream;
  if (rent.length) out.rent = rent;
  if (r.link) out.link = r.link;
  return out;
}

export async function tmdbDetails(env, media, id) {
  const d = await tmdb(env, `/${media}/${id}`, { language: 'ru-RU', append_to_response: 'watch/providers,credits,keywords' });
  if (!d) return null;
  let overview = d.overview;
  if (!overview) {
    const en = await tmdb(env, `/${media}/${id}`, { language: 'en-US' });
    overview = en?.overview || null;
  }
  const genres = (d.genres || []).map((g) => g.name).filter(Boolean);
  const meta = { genres, ...peopleMeta(d, media) };
  if (d.vote_average) meta.tmdb_rating = Math.round(d.vote_average * 10) / 10;
  const watch = watchProviders(d['watch/providers']);
  if (watch) meta.watch = watch;

  if (media === 'movie') {
    if (d.runtime) meta.runtime = d.runtime;
    if (d.release_date) meta.release_date = d.release_date;
    return {
      type: isAnime(d) ? 'anime' : 'movie',
      title: d.title,
      original_title: d.original_title !== d.title ? d.original_title : null,
      year: yearOf(d.release_date),
      description: overview || null,
      poster_url: d.poster_path ? TMDB_IMG + d.poster_path : null,
      url: `https://www.themoviedb.org/movie/${d.id}`,
      meta,
      source: `tmdb:movie:${d.id}`,
    };
  }

  if (d.number_of_seasons) meta.seasons = d.number_of_seasons;
  if (d.number_of_episodes) meta.episodes = d.number_of_episodes;
  if (d.status) meta.tv_status = d.status;
  if (d.last_episode_to_air?.season_number) meta.last_season = d.last_episode_to_air.season_number;
  if (d.next_episode_to_air?.air_date) meta.next_air = d.next_episode_to_air.air_date;
  return {
    type: isAnime(d) ? 'anime' : 'series',
    title: d.name,
    original_title: d.original_name !== d.name ? d.original_name : null,
    year: yearOf(d.first_air_date),
    description: overview || null,
    poster_url: d.poster_path ? TMDB_IMG + d.poster_path : null,
    url: `https://www.themoviedb.org/tv/${d.id}`,
    meta,
    source: `tmdb:tv:${d.id}`,
  };
}

/** Найти фильм или сериал по ссылке на IMDb (tt1234567). */
export async function tmdbFindImdb(env, imdbId) {
  const data = await tmdb(env, `/find/${imdbId}`, { external_source: 'imdb_id', language: 'ru-RU' });
  if (!data) return null;
  const movie = data.movie_results?.[0];
  if (movie) return tmdbDetails(env, 'movie', movie.id);
  const tv = data.tv_results?.[0];
  if (tv) return tmdbDetails(env, 'tv', tv.id);
  return null;
}

// ---------- Google Books ----------

function booksBase(env) {
  return (env.BOOKS_API || 'https://www.googleapis.com').replace(/\/$/, '');
}

function httpsImage(url) {
  return url ? url.replace(/^http:/, 'https:').replace('&edge=curl', '') : null;
}

export async function searchBooks(env, query, limit = 5) {
  const url = new URL(`${booksBase(env)}/books/v1/volumes`);
  url.searchParams.set('q', query);
  // Берём с запасом: Google Books часто отдаёт несколько изданий одной книги, их склеиваем.
  url.searchParams.set('maxResults', String(Math.min(40, Math.max(limit * 3, 10))));
  url.searchParams.set('printType', 'books');
  if (env.GOOGLE_BOOKS_KEY) url.searchParams.set('key', env.GOOGLE_BOOKS_KEY);
  const res = await fetch(url).catch(() => null);
  if (!res || !res.ok) return [];
  const data = await res.json();
  const groups = new Map();
  for (const v of data.items || []) {
    const info = v.volumeInfo || {};
    const title = info.title || 'Без названия';
    const author = (info.authors || []).join(', ') || null;
    const key = `${title.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()}|${(info.authors || [''])[0].toLowerCase()}`;
    // Лучшее издание: с обложкой и описанием, на русском — плюс.
    const score = (info.imageLinks ? 2 : 0) + (info.description ? 1 : 0) + (info.language === 'ru' ? 1 : 0);
    const entry = { kind: 'book', id: v.id, type: 'book', title, year: yearOf(info.publishedDate), author, score };
    const thumb = httpsImage(info.imageLinks?.smallThumbnail || info.imageLinks?.thumbnail);
    if (thumb) entry.thumb = thumb;
    const prev = groups.get(key);
    if (!prev) groups.set(key, entry);
    else if (score > prev.score) groups.set(key, { ...entry, year: prev.year && entry.year ? Math.min(prev.year, entry.year) : entry.year || prev.year });
  }
  return [...groups.values()].slice(0, limit).map(({ score, ...c }) => c);
}

export async function bookDetails(env, id) {
  const url = new URL(`${booksBase(env)}/books/v1/volumes/${encodeURIComponent(id)}`);
  if (env.GOOGLE_BOOKS_KEY) url.searchParams.set('key', env.GOOGLE_BOOKS_KEY);
  const res = await fetch(url).catch(() => null);
  if (!res || !res.ok) return null;
  const v = (await res.json()).volumeInfo || {};
  const meta = {};
  if (v.authors?.length) meta.author = v.authors.join(', ');
  if (v.pageCount) meta.pages = v.pageCount;
  if (v.categories?.length) meta.genres = v.categories.slice(0, 3);
  const img = v.imageLinks || {};
  return {
    type: 'book',
    title: v.subtitle ? `${v.title}. ${v.subtitle}` : v.title,
    original_title: null,
    year: yearOf(v.publishedDate),
    description: stripHtml(v.description) || null,
    poster_url: httpsImage(img.thumbnail || img.smallThumbnail),
    url: v.infoLink || `https://books.google.com/books?id=${id}`,
    meta,
    source: `gbooks:${id}`,
  };
}

// ---------- игры: Steam (бесплатно, без ключа) ----------

function steamBase(env) {
  return (env.STEAM_API || 'https://store.steampowered.com').replace(/\/$/, '');
}

const STEAM_CDN = 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps';

export async function searchSteam(env, query, limit = 5) {
  // Русские названия Steam ищет только с языком russian.
  const items = await steamSearch(env, query, 'english');
  const list = items.length || !/[а-яё]/i.test(query) ? items : await steamSearch(env, query, 'russian');
  // Саундтреки, артбуки и DLC Steam тоже отдаёт как app.
  const extra = /\b(soundtrack|ost|artbook|art book|dlc|season pass|expansion pack)\b/i;
  return list.filter((i) => i.type === 'app' && i.id && !extra.test(i.name)).slice(0, limit).map((i) => ({
    kind: 'steam', id: i.id, type: 'game', title: i.name, year: null, ...(i.tiny_image ? { thumb: i.tiny_image } : {}),
  }));
}

async function steamSearch(env, query, lang) {
  const url = new URL(`${steamBase(env)}/api/storesearch/`);
  url.searchParams.set('term', query);
  url.searchParams.set('l', lang);
  url.searchParams.set('cc', 'IE');
  const res = await fetch(url).catch(() => null);
  if (!res || !res.ok) return [];
  const data = await res.json().catch(() => null);
  return data?.items || [];
}

/** Вертикальная обложка из библиотеки Steam (2:3, как постеры), если она есть; иначе обычная шапка. */
async function steamCover(id, header) {
  const tall = `${STEAM_CDN}/${id}/library_600x900.jpg`;
  const res = await fetch(tall, { method: 'HEAD' }).catch(() => null);
  if (res && res.ok && /^image\//.test(res.headers.get('content-type') || '')) {
    return { url: tall, wide: false };
  }
  return { url: header || null, wide: Boolean(header) };
}

export async function steamDetails(env, id) {
  const url = new URL(`${steamBase(env)}/api/appdetails`);
  url.searchParams.set('appids', String(id));
  url.searchParams.set('cc', 'ie');
  url.searchParams.set('l', 'russian');
  const res = await fetch(url).catch(() => null);
  if (!res || !res.ok) return null;
  const d = (await res.json().catch(() => null))?.[id]?.data;
  if (!d) return null;
  const cover = await steamCover(id, d.header_image);
  const meta = { site: 'Steam', steam_id: Number(id) };
  if (cover.wide) meta.poster_kind = 'wide';
  if (d.developers?.length) meta.author = d.developers.slice(0, 2).join(', ');
  if (d.genres?.length) meta.genres = d.genres.slice(0, 3).map((g) => g.description);
  const year = Number((String(d.release_date?.date || '').match(/\b(19|20)\d{2}\b/) || [])[0]) || null;
  if (d.release_date?.coming_soon) meta.coming_soon = true;
  return {
    type: 'game',
    title: d.name,
    original_title: null,
    year,
    description: stripHtml(d.short_description) || null,
    poster_url: cover.url,
    url: `https://store.steampowered.com/app/${id}/`,
    price: d.is_free ? 'Бесплатно' : d.price_overview?.final_formatted || null,
    meta,
    source: `steam:${id}`,
  };
}

/** Игры нет в Steam: ссылка на поиск в Epic Games Store. */
export function epicSearchUrl(title) {
  return `https://store.epicgames.com/en-US/browse?q=${encodeURIComponent(title)}&sortBy=relevancy&sortDir=DESC`;
}

// ---------- ссылки ----------

const CURRENCY = { UAH: '₴', USD: '$', EUR: '€', RUB: '₽', PLN: 'zł', GBP: '£', KZT: '₸' };

export function formatPrice(amount, currency) {
  const n = Number(String(amount).replace(/\s/g, '').replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0) return null;
  const num = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(n);
  const cur = String(currency || '').toUpperCase();
  return `${num} ${CURRENCY[cur] || cur}`.trim();
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function stripHtml(s) {
  return decodeEntities(String(s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).trim();
}

function parseAttrs(tag) {
  const attrs = {};
  for (const m of tag.matchAll(/([a-zA-Z_:.-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    attrs[m[1].toLowerCase()] = decodeEntities(m[3] ?? m[4] ?? m[5] ?? '');
  }
  return attrs;
}

function findProduct(node) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const n of node) {
      const p = findProduct(n);
      if (p) return p;
    }
    return null;
  }
  const t = node['@type'];
  if (t === 'Product' || (Array.isArray(t) && t.includes('Product'))) return node;
  if (node['@graph']) return findProduct(node['@graph']);
  return null;
}

/** Достаёт из HTML название, картинку, описание и цену. */
export function parsePage(html, pageUrl) {
  const meta = {};
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const a = parseAttrs(m[0]);
    const key = (a.property || a.name || a.itemprop || '').toLowerCase();
    if (key && a.content && !(key in meta)) meta[key] = a.content.trim();
  }
  const titleTag = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);

  let product = null;
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      product = findProduct(JSON.parse(m[1].trim()));
      if (product) break;
    } catch { /* битый JSON-LD встречается часто */ }
  }

  const offer = product ? [].concat(product.offers || [])[0] : null;
  const amount = meta['product:price:amount'] || meta['og:price:amount'] || meta.price
    || offer?.price || offer?.lowPrice || offer?.priceSpecification?.price;
  const currency = meta['product:price:currency'] || meta['og:price:currency'] || meta.pricecurrency
    || offer?.priceCurrency || offer?.priceSpecification?.priceCurrency;

  let image = meta['og:image'] || meta['og:image:url'] || meta['twitter:image']
    || [].concat(product?.image || [])[0];
  if (image && typeof image === 'object') image = image.url;
  if (image) {
    try { image = new URL(image, pageUrl).href; } catch { image = null; }
  }

  const title = product?.name || meta['og:title'] || meta['twitter:title']
    || (titleTag ? decodeEntities(titleTag[1]).trim() : '');

  return {
    title: title || null,
    description: meta['og:description'] || meta.description || (product?.description ? stripHtml(product.description) : null),
    image: image || null,
    price: amount ? formatPrice(amount, currency) : null,
    siteName: meta['og:site_name'] || null,
    isProduct: Boolean(product || amount || /product/i.test(meta['og:type'] || '')),
  };
}

const PAGE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 TanyhorShelf/1.0';

export async function fetchPage(url, extraHeaders = {}) {
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      headers: {
        'User-Agent': PAGE_UA,
        'Accept': 'text/html,application/xhtml+xml',
        'Accept-Language': 'ru,uk;q=0.9,en;q=0.8',
        ...extraHeaders,
      },
      cf: { cacheTtl: 300 },
    });
    if (!res.ok || !/html/i.test(res.headers.get('content-type') || '')) return null;
    const html = (await res.text()).slice(0, 600_000);
    return parsePage(html, res.url || url);
  } catch (err) {
    console.log(`fetchPage failed: ${err}`);
    return null;
  }
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

const compact = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== ''));

// ---------- YouTube (oEmbed + i.ytimg.com + опциональный YouTube Data API v3) ----------

const YT_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const YT_HOST_RE = /^(?:(?:www|m|music)\.)?(?:youtube\.com|youtube-nocookie\.com)$|^youtu\.be$/i;
const YT_TIME_RE = /^(?:\d+h)?(?:\d+m)?(?:\d+s?)?$/i;

/** Разбирает любую ссылку на ролик YouTube → { id, isShort, url, watchUrl } или null. */
export function parseYouTubeUrl(rawUrl) {
  let u;
  try { u = new URL(rawUrl); } catch { return null; }
  const host = u.hostname.toLowerCase();
  if (!YT_HOST_RE.test(host)) return null;

  const parts = u.pathname.split('/').filter(Boolean);
  let id = null;
  let isShort = false;

  if (host === 'youtu.be') {
    id = parts[0] || null;
  } else if (parts[0] === 'watch') {
    id = u.searchParams.get('v');
  } else if (parts[0] === 'shorts' && parts[1]) {
    id = parts[1];
    isShort = true;
  } else if (['live', 'embed', 'v'].includes(parts[0]) && parts[1]) {
    id = parts[1];
  }

  if (!id || !YT_ID_RE.test(id)) return null;

  const rawT = (u.searchParams.get('t') || u.searchParams.get('start') || '').trim();
  const ts = rawT && YT_TIME_RE.test(rawT) && !/^0+s?$/i.test(rawT) ? rawT : '';
  const url = isShort
    ? `https://www.youtube.com/shorts/${id}`
    : `https://youtu.be/${id}${ts ? `?t=${encodeURIComponent(ts)}` : ''}`;

  return { id, isShort, url, watchUrl: `https://www.youtube.com/watch?v=${id}` };
}

/** ISO 8601 длительность из YouTube Data API ('PT1H23M45S') → минуты (или null, если короче минуты). */
export function parseIsoDuration(iso) {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(String(iso || ''));
  if (!m) return null;
  const totalSec = Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
  return totalSec >= 30 ? Math.max(1, Math.round(totalSec / 60)) : null;
}

/** Лучшее доступное превью ролика с i.ytimg.com (не зависит от EU consent и HTML). */
export async function youtubeBestThumb(id, fallback = null) {
  for (const name of ['maxresdefault.jpg', 'sddefault.jpg', 'hqdefault.jpg']) {
    const thumb = `https://i.ytimg.com/vi/${id}/${name}`;
    const res = await fetch(thumb, { method: 'HEAD' }).catch(() => null);
    if (res && res.ok && /^image\//.test(res.headers.get('content-type') || '')) return thumb;
  }
  return fallback || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
}

async function youtubeOembed(env, watchUrl) {
  const base = (env?.YOUTUBE_OEMBED_API || 'https://www.youtube.com/oembed').replace(/\/$/, '');
  const url = `${base}?url=${encodeURIComponent(watchUrl)}&format=json`;
  const res = await fetch(url, { headers: { Accept: 'application/json' } }).catch(() => null);
  if (!res || !res.ok) return null;
  const d = await res.json().catch(() => null);
  if (!d?.title) return null;
  return {
    title: String(d.title).trim(),
    channel: d.author_name ? String(d.author_name).trim() : null,
    thumbnail: d.thumbnail_url || null,
  };
}

async function youtubeApiDetails(env, id) {
  if (!env?.YOUTUBE_API_KEY) return null;
  const base = (env.YOUTUBE_DATA_API || 'https://www.googleapis.com/youtube/v3').replace(/\/$/, '');
  const url = new URL(`${base}/videos`);
  url.searchParams.set('part', 'snippet,contentDetails');
  url.searchParams.set('id', id);
  url.searchParams.set('key', env.YOUTUBE_API_KEY);
  const res = await fetch(url, { headers: { Accept: 'application/json' } }).catch(() => null);
  if (!res || !res.ok) return null;
  const item = (await res.json().catch(() => null))?.items?.[0];
  if (!item?.snippet?.title) return null;
  const s = item.snippet;
  const t = s.thumbnails || {};
  return {
    title: String(s.title).trim(),
    channel: s.channelTitle ? String(s.channelTitle).trim() : null,
    description: s.description ? String(s.description).trim() : null,
    year: yearOf(s.publishedAt),
    runtime: parseIsoDuration(item.contentDetails?.duration),
    thumbnail: t.maxres?.url || t.standard?.url || t.high?.url || t.medium?.url || null,
  };
}

function cleanYoutubeTitle(title) {
  const cleaned = String(title || '').replace(/\s*-\s*YouTube\s*$/i, '').trim();
  if (!cleaned || /^(youtube|before you continue.*|consent)$/i.test(cleaned)) return null;
  return cleaned;
}

/** Карточка ролика YouTube: бесплатный oEmbed + HD-превью; с YOUTUBE_API_KEY ещё длительность, год и описание. */
export async function youtubeDetails(env, input) {
  const yt = typeof input === 'string' ? parseYouTubeUrl(input) : input;
  if (!yt) return null;

  const [oembed, api] = await Promise.all([
    youtubeOembed(env, yt.watchUrl),
    youtubeApiDetails(env, yt.id),
  ]);

  // Если владелец канала запретил встраивание (oEmbed вернул 401), а ключа API нет — пробуем HTML как запасной.
  let page = null;
  if (!api?.title && !oembed?.title) {
    page = await fetchPage(yt.watchUrl, { Cookie: 'CONSENT=PENDING+999' });
  }

  const title = api?.title || oembed?.title || cleanYoutubeTitle(page?.title);
  const channel = api?.channel || oembed?.channel || null;
  const poster = api?.thumbnail || await youtubeBestThumb(yt.id, oembed?.thumbnail || page?.image || null);
  const meta = compact({
    author: channel,
    site: 'YouTube',
    youtube_id: yt.id,
    runtime: api?.runtime || null,
    poster_kind: yt.isShort ? null : 'wide',
    ...(yt.isShort ? { is_short: true } : {}),
  });

  if (!title) {
    return {
      type: 'video',
      title: 'YouTube',
      original_title: null,
      year: null,
      description: null,
      poster_url: poster,
      url: yt.url,
      meta,
      source: `youtube:${yt.id}`,
      blocked: true,
      slug: null,
    };
  }

  return {
    type: 'video',
    title,
    original_title: null,
    year: api?.year || null,
    description: api?.description || (!isBlockedPage(page, yt.watchUrl) ? page?.description : null) || null,
    poster_url: poster,
    url: yt.url,
    meta,
    source: `youtube:${yt.id}`,
  };
}

// ---------- TikTok (официальный oEmbed) ----------

export function isTikTokUrl(url) {
  return /^https?:\/\/(?:[\w-]+\.)*tiktok\.com\//i.test(String(url || ''));
}

export async function tiktokOembed(env, url) {
  if (!isTikTokUrl(url)) return null;
  let target = url;
  if (/^https?:\/\/(?:vm|vt)\.tiktok\.com\/|tiktok\.com\/t\//i.test(url)) {
    const hop = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': PAGE_UA } }).catch(() => null);
    if (hop?.url) target = hop.url;
  }
  const base = (env?.TIKTOK_OEMBED_API || 'https://www.tiktok.com/oembed').replace(/\/$/, '');
  const res = await fetch(`${base}?url=${encodeURIComponent(target)}`, { headers: { Accept: 'application/json' } }).catch(() => null);
  if (!res || !res.ok) return null;
  const d = await res.json().catch(() => null);
  if (!d?.title && !d?.thumbnail_url) return null;
  return {
    title: d.title ? String(d.title).trim() : null,
    author: d.author_name ? String(d.author_name).trim() : null,
    image: d.thumbnail_url || null,
    siteName: 'TikTok',
    url: target,
  };
}

// ---------- нормализация ссылок и защита от капчи/заглушек ----------

const TRACKING_PARAMS = new Set([
  'si', 'igsh', 'igshid', 'fbclid', 'gclid', 'yclid', 'mc_cid', 'mc_eid',
  'ref', 'ref_', 'sr', 'qid', 'dib', 'dib_tag', 'sprefix', 'crid', 'keywords',
  'linkcode', 'tag', 'psc', 'feature', 'pp', 's', 't_id',
]);

/** Чистит трекинговые параметры ссылки для надёжной проверки дублей. */
export function canonicalLinkUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    for (const key of [...u.searchParams.keys()]) {
      const low = key.toLowerCase();
      if (low.startsWith('utm_') || TRACKING_PARAMS.has(low)) u.searchParams.delete(key);
    }
    // Amazon: /Product-Name/dp/B09.../ref=sr_1_1 → /dp/B09...
    const amazonAsin = /(^|\.)amazon\./i.test(u.hostname) && u.pathname.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i);
    if (amazonAsin) {
      u.pathname = `/dp/${amazonAsin[1].toUpperCase()}`;
      u.search = '';
    } else {
      u.pathname = u.pathname.replace(/\/ref=[^/]*\/?$/i, '');
    }
    u.hash = '';
    return u.href;
  } catch {
    return String(rawUrl || '');
  }
}

const BLOCKED_TITLE_RE = /^(?:just a moment|attention required|access denied|403\b|404\b|503\b|robot check|sorry!?\s*something went wrong|before you continue|verify you are human|are you a robot|security check|pardon our interruption|one moment,?\s*please|service unavailable|temporarily unavailable|sign in|log in|page not found|cloudflare|ddos-guard|captcha|blocked|error|youtube|tiktok|instagram|twitter|x|facebook)(?:[\s.!…|:-]*(?:cloudflare|amazon\.[a-z.]+|youtube|instagram|tiktok))?$/i;
const AMAZON_STUB_RE = /^amazon\.[a-z.]+(?:\s*[:—-]\s*(?:spend less\.?\s*smile more\.?|online shopping.*|sign[- ]?in))?$/i;

/** Похожа ли скачанная страница на капчу, антибот-заглушку или пустой ответ. */
export function isBlockedPage(page, url) {
  if (!page || !page.title) return true;
  const title = page.title.trim();
  if (!title) return true;
  const host = hostOf(url).toLowerCase();
  const low = title.toLowerCase().replace(/^www\./, '');
  if (low === host || low === host.replace(/\.[a-z.]+$/, '')) return true;
  const cleanTitle = title.replace(/[.!?…\s]+$/g, '');
  if (BLOCKED_TITLE_RE.test(cleanTitle)) return true;
  if (AMAZON_STUB_RE.test(title) && !page.price) return true;
  return false;
}

const GENERIC_SEGMENTS = new Set([
  'index', 'watch', 'product', 'products', 'item', 'items', 'p', 'dp', 'gp', 's',
  'shop', 'store', 'catalog', 'category', 'en', 'ru', 'uk', 'ie', 'us', 'de', 'fr',
  'video', 'videos', 'reel', 'reels', 'shorts', 'article', 'post', 'blog', 'page', 'buy', 'ref',
]);

/** Достаёт читаемое название из URL-слага, если сайт не отдал HTML (Amazon, IKEA и т.д.). */
export function titleFromUrlSlug(rawUrl) {
  let u;
  try { u = new URL(rawUrl); } catch { return null; }
  const segments = u.pathname.split('/').filter(Boolean).map((s) => {
    try { return decodeURIComponent(s); } catch { return s; }
  });

  // Amazon: /Product-Name/dp/B09XS7JWHH → берём сегмент прямо перед dp/gp.
  const dpIdx = segments.findIndex((s) => s.toLowerCase() === 'dp' || s.toLowerCase() === 'gp');
  let raw = dpIdx > 0 ? segments[dpIdx - 1] : null;

  if (!raw) {
    const candidates = segments
      .map((s) => s.replace(/\.(html?|php|aspx?)$/i, ''))
      .filter((s) => {
        const low = s.toLowerCase();
        if (!s || GENERIC_SEGMENTS.has(low) || /^ref=/i.test(s)) return false;
        // Отбрасываем чистые ID, ASIN и короткие коды (B09XS7JWHH, 123456, hvuYbXEa_K4).
        if (/^[A-Z0-9]{8,12}$/.test(s) || /^\d+$/.test(s)) return false;
        return /[-_+ ]/.test(s) || (s.length >= 6 && /\p{L}{4,}/u.test(s));
      });
    raw = candidates.sort((a, b) => b.length - a.length)[0] || null;
  }
  if (!raw) return null;

  let cleaned = raw
    .replace(/\.(html?|php|aspx?)$/i, '')
    .replace(/^\d+[-_]+/, '')
    .replace(/[-_]+(?:[a-z]?\d{5,}|[0-9a-f]{8,})$/i, '')
    .replace(/[-_+]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length < 3 || !/\p{L}{2,}/u.test(cleaned)) return null;
  if (cleaned === cleaned.toLowerCase()) {
    cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  }
  return cleaned.slice(0, 120);
}

const SHOP_HOST_RE = /(^|\.)(amazon\.|ikea\.|currys\.|harveynorman\.|argos\.|thomann\.|zara\.|hm\.|nike\.|adidas\.|etsy\.|ebay\.|rozetka\.|allegro\.|apple\.com|lego\.com|decathlon\.|jysk\.|did\.ie|powercity\.ie|brownthomas\.|arnotts\.|boots\.|sephora\.)/i;

function cleanShopTitle(title, host) {
  if (!title) return title;
  if (/(^|\.)amazon\./i.test(host)) {
    return title
      .replace(/^Amazon\.[a-z.]+\s*[:—-]\s*/i, '')
      .replace(/\s*[:—|-]\s*Amazon\.[a-z.]+.*$/i, '')
      .trim() || title;
  }
  return title;
}

// ---------- Google Maps ----------

const MAPS_RE = /^https?:\/\/(?:maps\.app\.goo\.gl\/|goo\.gl\/maps\/|maps\.google\.[a-z.]+\/|(?:www\.)?google\.[a-z.]+\/maps\b)/i;

export function isMapsUrl(url) {
  return MAPS_RE.test(String(url || ''));
}

/** Название и адрес места из полного адреса Google Maps: /maps/place/<название>/ или ?q=<название, адрес>. */
export function placeFromMapsUrl(rawUrl) {
  let u;
  try { u = new URL(rawUrl); } catch { return null; }
  // Из Европы короткая ссылка сначала ведёт на страницу согласия, настоящий адрес лежит в continue.
  const next = /^consent\./i.test(u.hostname) && u.searchParams.get('continue');
  if (next) return placeFromMapsUrl(next);
  if (!isMapsUrl(u.href)) return null;
  const segment = u.pathname.match(/\/maps\/(?:place|search)\/([^/@]+)/i)?.[1];
  let text = u.searchParams.get('q') || u.searchParams.get('query') || '';
  if (segment) {
    try { text = decodeURIComponent(segment.replace(/\+/g, ' ')); } catch { text = ''; }
  }
  // Название от адреса отделяет первая запятая. Без букв это координаты («53.35,-6.26», «53°21'N»).
  const [name, ...rest] = text.replace(/\s+/g, ' ').trim().split(/,\s*/);
  if (!name || !/\p{L}{2,}/u.test(name)) return null;
  return { title: name.slice(0, 150), address: rest.join(', ').slice(0, 200) || null };
}

/** Место по ссылке из Google Maps. Название берём из адреса, иначе из первой строки текста рядом со ссылкой. */
export async function itemFromMaps(url, text = '') {
  let place = placeFromMapsUrl(url);
  if (!place) {
    const hop = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': PAGE_UA } }).catch(() => null);
    place = placeFromMapsUrl(hop?.url);
  }
  // «Поделиться» в приложении присылает название, адрес и ссылку отдельными строками.
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const shared = lines[0] && lines[0].length <= 100 ? lines : [];
  const title = place?.title || shared[0];
  if (!title) return null;
  const used = [title, place?.address].filter(Boolean).map((s) => s.toLowerCase());
  const address = place?.address || (place ? null : shared[1]) || null;
  const note = lines.filter((l) => l !== address && !used.includes(l.toLowerCase())).join('\n');
  return {
    type: 'place', title, meta: compact({ address, maps_url: url }), note: note || null,
    source: `link:${canonicalLinkUrl(url).slice(0, 500)}`,
  };
}

/** Ссылка → готовая запись (или объект с blocked: true, если сайт не отдал страницу). */
export async function itemFromLink(env, url) {
  const imdb = url.match(/imdb\.com\/(?:[a-z]{2}\/)?title\/(tt\d+)/i);
  if (imdb) {
    const found = await tmdbFindImdb(env, imdb[1]);
    if (found) return found;
  }
  const tmdbLink = url.match(/themoviedb\.org\/(movie|tv)\/(\d+)/i);
  if (tmdbLink) {
    const found = await tmdbDetails(env, tmdbLink[1].toLowerCase(), tmdbLink[2]);
    if (found) return found;
  }
  const gbook = url.match(/books\.google\.[a-z.]+\/books\?(?:.*&)?id=([\w-]+)/i);
  if (gbook) {
    const found = await bookDetails(env, gbook[1]);
    if (found) return found;
  }
  const steam = url.match(/store\.steampowered\.com\/app\/(\d+)/i);
  if (steam) {
    const found = await steamDetails(env, steam[1]);
    if (found) return found;
  }
  const yt = parseYouTubeUrl(url);
  if (yt) {
    const found = await youtubeDetails(env, yt);
    if (found) return found;
  }
  if (isTikTokUrl(url)) {
    const tt = await tiktokOembed(env, url);
    if (tt?.title) {
      return {
        type: 'video',
        title: tt.title,
        original_title: null,
        year: null,
        description: null,
        poster_url: tt.image || null,
        url: tt.url || url,
        price: null,
        meta: compact({ author: tt.author, site: 'TikTok' }),
        source: `link:${canonicalLinkUrl(tt.url || url).slice(0, 500)}`,
      };
    }
  }

  const page = await fetchPage(url);
  const host = hostOf(url);
  const source = `link:${canonicalLinkUrl(url).slice(0, 500)}`;

  if (isBlockedPage(page, url)) {
    const slug = titleFromUrlSlug(url);
    return {
      type: SHOP_HOST_RE.test(host) ? 'purchase' : 'other',
      title: slug || host || url,
      original_title: null,
      year: null,
      description: null,
      poster_url: null,
      url,
      price: null,
      meta: { site: host },
      source,
      blocked: true,
      slug,
    };
  }

  const title = cleanShopTitle(page.title, host);
  return {
    type: page.isProduct || SHOP_HOST_RE.test(host) ? 'purchase' : 'other',
    title: title || host || url,
    original_title: null,
    year: null,
    description: page.description || null,
    poster_url: page.image || null,
    url,
    price: page.price || null,
    meta: page.siteName ? { site: page.siteName } : { site: host },
    source,
  };
}
