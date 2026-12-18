// Откуда полка берёт информацию: TMDB (фильмы, сериалы, аниме), Google Books (книги)
// и метатеги страницы (ссылки на покупки и всё остальное).

const TMDB_IMG = 'https://image.tmdb.org/t/p/w500';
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

/** Поиск фильмов и сериалов. media: 'movie' | 'tv' | null (оба). */
export async function searchTmdb(env, query, media = null, limit = 5, year = null) {
  const path = media ? `/search/${media}` : '/search/multi';
  const params = { query, language: 'ru-RU', include_adult: 'false' };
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
      const type = r.media_type === 'movie' ? 'movie' : (isAnime(r) ? 'anime' : 'series');
      return { kind: 'tmdb', media: r.media_type, id: r.id, type, title, year };
    });
}

/** Полная карточка фильма или сериала из TMDB. */
export async function tmdbDetails(env, media, id) {
  const d = await tmdb(env, `/${media}/${id}`, { language: 'ru-RU' });
  if (!d) return null;
  let overview = d.overview;
  if (!overview) {
    const en = await tmdb(env, `/${media}/${id}`, { language: 'en-US' });
    overview = en?.overview || null;
  }
  const genres = (d.genres || []).map((g) => g.name).filter(Boolean);
  const meta = { genres };
  if (d.vote_average) meta.tmdb_rating = Math.round(d.vote_average * 10) / 10;

  if (media === 'movie') {
    if (d.runtime) meta.runtime = d.runtime;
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
  url.searchParams.set('maxResults', String(limit));
  url.searchParams.set('printType', 'books');
  if (env.GOOGLE_BOOKS_KEY) url.searchParams.set('key', env.GOOGLE_BOOKS_KEY);
  const res = await fetch(url).catch(() => null);
  if (!res || !res.ok) return [];
  const data = await res.json();
  return (data.items || []).slice(0, limit).map((v) => ({
    kind: 'book',
    id: v.id,
    type: 'book',
    title: v.volumeInfo?.title || 'Без названия',
    year: yearOf(v.volumeInfo?.publishedDate),
    author: (v.volumeInfo?.authors || []).join(', ') || null,
  }));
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
    kind: 'steam', id: i.id, type: 'game', title: i.name, year: null,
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
  return res && res.ok && /^image\//.test(res.headers.get('content-type') || '') ? tall : (header || null);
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
  const meta = { site: 'Steam', steam_id: Number(id) };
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
    poster_url: await steamCover(id, d.header_image),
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

export async function fetchPage(url) {
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 TanyhorShelf/1.0',
        'Accept': 'text/html,application/xhtml+xml',
        'Accept-Language': 'ru,uk;q=0.9,en;q=0.8',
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

/** Ссылка → готовая запись (или null, если совсем ничего не вышло). */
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

  const page = await fetchPage(url);
  const host = hostOf(url);
  return {
    type: page?.isProduct ? 'purchase' : 'other',
    title: page?.title || host || url,
    original_title: null,
    year: null,
    description: page?.description || null,
    poster_url: page?.image || null,
    url,
    price: page?.price || null,
    meta: page?.siteName ? { site: page.siteName } : { site: host },
    source: `link:${url.slice(0, 500)}`,
  };
}
