// Добавление на полку: поиск вариантов в каталогах и подробности выбранного. Общее для бота и приложения.
import {
  searchTmdb, tmdbDetails, searchBooks, bookDetails, searchSteam, steamDetails, itemFromLink,
} from './sources.js';
import { TYPES, insertItem, canWatch, parseMeta, updateItem } from './items.js';
import { splitType, splitYear, splitTailType, nominative } from './intent.js';
import { trimTo } from './telegram.js';

export const normTitle = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// Сколько лет между вариантом и тем, что ищем. null — год неизвестен.
const yearGap = (c, year) => (year && c.year ? Math.abs(c.year - year) : null);
const hasTitle = (c, titles) => [c.title, c.original_title].some((t) => t && titles.includes(normTitle(t)));

/** Насколько вариант похож на искомое. Год важнее названия: в каталоге оно часто на другом языке. */
function matchScore(c, { titles, year, type }) {
  const gap = yearGap(c, year);
  let score = 0;
  // У книг в каталоге год издания, а не написания, поэтому там он почти ничего не значит.
  if (c.kind !== 'tmdb') score += gap !== null && gap <= 1 ? 1 : 0;
  else if (gap !== null) score += gap <= 1 ? 5 - gap : -3;
  if (hasTitle(c, titles) && (type || c.kind === 'tmdb')) score += 3; // без типа фильмы и сериалы впереди книг и игр
  if (type === 'anime' && c.type === 'anime') score += 4;
  return score;
}

/** Название другое, и год (или то, что это аниме) не сходится: без проверки такому варианту верить нельзя. */
function doubtful(c, { titles, year, type }) {
  if (c.kind !== 'tmdb' || hasTitle(c, titles)) return false;
  const gap = yearGap(c, year);
  return gap === null ? type === 'anime' && c.type !== 'anime' : gap > 1;
}

const byScore = (list, want) => list
  .map((c, i) => ({ c, i, s: matchScore(c, want) }))
  .sort((a, b) => b.s - a.s || a.i - b.i)
  .map(({ c }) => c);

function collector() {
  const list = [];
  const add = (items) => {
    for (const c of items) if (!list.some((x) => x.kind === c.kind && x.media === c.media && x.id === c.id)) list.push(c);
  };
  return { list, add };
}

/** Аниме бывает и сериалом, и полнометражным фильмом: ищем среди тех и других, японская анимация сверху. */
async function searchAnime(env, query, limit, year = null) {
  const { list, add } = collector();
  add(await searchTmdb(env, query, null, 20));
  if (!list.some((c) => c.type === 'anime' && (!year || yearGap(c, year) <= 1))) {
    const both = await Promise.all(['movie', 'tv'].map((media) => searchTmdb(env, query, media, 5, year)));
    both.forEach(add);
  }
  return byScore(list, { titles: [normTitle(query)], year, type: 'anime' }).slice(0, limit);
}

/**
 * Весь текст — уже название из каталога: «Игра престолов» (а не игра «престолов»), «Карты, деньги, два ствола»
 * (а не список из трёх), «Там, где живут чудовища» (а не описание). Начало названия тоже годится.
 */
export async function isKnownTitle(env, text) {
  const want = normTitle(text);
  if (want.length < 3) return false;
  const found = await searchTmdb(env, trimTo(text, 200), null, 10);
  return found.some((c) => [c.title, c.original_title].some((t) => t && `${normTitle(t)} `.startsWith(`${want} `)));
}

/** Тип в начале или конце запроса. «Игра престолов» и «Книга джунглей» — названия целиком, а не подсказка типа. */
export async function readType(env, text) {
  const hit = splitType(text);
  if (!hit.forced || !hit.query) return hit;
  const plain = /^\p{L}+\s+[^\s:—-]/u.test(text); // «игра: Портал» — точно подсказка
  if (plain && NAME_TYPES.has(hit.forced) && await isKnownTitle(env, text)) return { forced: null, query: text };
  return hit;
}
const NAME_TYPES = new Set(['movie', 'series', 'anime', 'book', 'game']);

/** Название → варианты из TMDB, Google Books и Steam. forced — тип, если он известен. */
export async function findCandidates(env, query, forced, year = null) {
  let candidates = [];
  if (forced === 'movie') candidates = await searchTmdb(env, query, 'movie', 6, year);
  else if (forced === 'series') candidates = await searchTmdb(env, query, 'tv', 6, year);
  else if (forced === 'anime') candidates = await searchAnime(env, query, 6, year);
  else if (forced === 'book') candidates = await searchBooks(env, query, 6);
  else if (forced === 'game') candidates = await searchSteam(env, query, 6);
  else if (!forced) {
    const [media, books, games] = await Promise.all([
      searchTmdb(env, query, null, year ? 10 : 5),
      searchBooks(env, query, 3),
      searchSteam(env, query, 3),
    ]);
    // Игру без подсказки «игра» показываем, только если название совпало точно.
    const same = (t) => normTitle(t) === normTitle(query);
    candidates = [...media.slice(0, year ? 10 : 5), ...games.filter((g) => same(g.title)).slice(0, 1), ...books.slice(0, 2)];
  }
  if (year && forced !== 'anime') {
    // С годом: сначала совпавшие по году (±1), остальные после.
    const near = (c) => (c.year && Math.abs(c.year - year) <= 1 ? 0 : 1);
    candidates = candidates.map((c, i) => ({ c, i })).sort((a, b) => near(a.c) - near(b.c) || a.i - b.i).map(({ c }) => c);
    if (!forced) candidates = candidates.slice(0, 7);
  }
  if (forced === 'anime') candidates = candidates.map((c) => ({ ...c, type: 'anime' }));
  return candidates;
}

/** Вариант из каталога → данные для записи. null, если каталог не ответил или вариант не из каталога. */
export async function catalogDetails(env, c) {
  if (c?.kind === 'tmdb') return tmdbDetails(env, c.media, c.id);
  if (c?.kind === 'book') return bookDetails(env, c.id);
  if (c?.kind === 'steam') return steamDetails(env, c.id);
  return null;
}

export const sourceOf = (c) => ({ tmdb: `tmdb:${c.media}:${c.id}`, book: `gbooks:${c.id}`, steam: `steam:${c.id}` })[c.kind];

/** Каталог нашёл вариант, а подробности не отдал: берём что есть. Источник сохраняем, чтобы «Обновить» дозаполнило. */
export function candidateData(c) {
  return {
    type: c.type, title: c.title, original_title: c.original_title || null, year: c.year,
    poster_url: c.kind === 'tmdb' && c.thumb ? c.thumb.replace('/w154/', '/w500/') : null,
    source: sourceOf(c) || null,
    meta: c.author ? { author: c.author } : {},
  };
}

// ---------- догадка модели → запись каталога ----------

const wanted = (g) => {
  const names = [...new Set([g.title, g.original_title].filter(Boolean))];
  return { names, titles: names.map(normTitle), year: g.year || null, type: !g.type || g.type === 'unknown' ? null : g.type };
};

async function rankedMatches(env, g, want) {
  const { names, year, type } = want;
  const media = { movie: 'movie', series: 'tv' }[type] || null;
  const { list, add } = collector();
  const near = (c) => yearGap(c, year) !== null && yearGap(c, year) <= 1;

  for (const q of names) {
    if (media) add(await searchTmdb(env, q, media, 20));
    else if (type === 'anime') add(await searchAnime(env, q, 20, year));
    else add(await findCandidates(env, type === 'book' && g.author ? `${q} ${g.author}` : q, type, year));
    if (list.some(near)) break;
  }
  // Год не совпал ни с чем: в TMDB бывает много одноимённых, ищем прицельно по году.
  if (media && year && !list.some(near)) {
    for (const q of names) add(await searchTmdb(env, q, media, 5, year));
  }
  // Ничего похожего: возможно, фильм назвали сериалом или наоборот.
  if (media && list.every((c) => doubtful(c, want))) {
    add(await searchTmdb(env, names[0], media === 'movie' ? 'tv' : 'movie', 5, year));
  }
  return byScore(list, want);
}

const asType = (c, type) => (c && type === 'anime' ? { ...c, type } : c);

/** Одна догадка { type, title, original_title, year, author } → совпадения в каталогах, самые похожие сверху. */
export async function findForGuess(env, g) {
  const want = wanted(g);
  return (await rankedMatches(env, g, want)).map((c) => asType(c, want.type));
}

/**
 * Точное совпадение по названию в TMDB, без права на ошибку: вариант возьмут, не спрашивая.
 * Название сверяем на том языке, на котором оно записано («Your Name.» по-русски — «Твоё имя»).
 */
async function exactMatch(env, g) {
  const { names, titles, year, type } = wanted(g);
  const media = { movie: 'movie', series: 'tv' }[type] || null;
  const language = /[а-яё]/i.test(names[0] || '') ? 'ru-RU' : 'en-US';
  const search = async (kind) => (await searchTmdb(env, names[0], kind, 20, null, language))
    .filter((c) => hasTitle(c, titles) && !(yearGap(c, year) > 1));
  let same = await search(media);
  if (!same.length && type === 'anime') same = (await Promise.all([search('movie'), search('tv')])).flat();
  if (type === 'anime' && same.some((c) => c.type === 'anime')) same = same.filter((c) => c.type === 'anime');
  same.sort((a, b) => (yearGap(a, year) ?? 2) - (yearGap(b, year) ?? 2) || b.popularity - a.popularity);
  const [first, second] = same;
  if (!first) return null;
  // Одноимённых несколько: берём, только если год точнее или один намного известнее.
  const clear = !second || (yearGap(first, year) ?? 2) < (yearGap(second, year) ?? 2) || first.popularity > second.popularity * 3;
  return clear ? first : null;
}

/** Лучший вариант для строки в списке. null — в каталогах нет ничего, чему можно верить. */
export async function bestMatch(env, g) {
  const want = wanted(g);
  const list = await rankedMatches(env, g, want);
  if (!list.length) return null;
  if (!doubtful(list[0], want)) return asType(list[0], want.type);
  // Год модель могла и перепутать: верим, если само название совпало точно.
  const exact = await exactMatch(env, { ...g, year: null });
  return exact && asType(list.find((c) => c.media === exact.media && c.id === exact.id) || exact, want.type);
}

// ---------- дозаполнение записей, добавленных «как есть» ----------

/** Запись без источника, которую можно поискать в TMDB: фильм, сериал или аниме. */
export const isBare = (item) => canWatch(item) && !item.source && !item.url;

/** Пустая запись → её карточка из TMDB. null, если уверенного совпадения нет. */
export async function detailsForBare(env, item) {
  if (!isBare(item)) return null;
  const c = await exactMatch(env, item);
  const data = c && await tmdbDetails(env, c.media, c.id);
  if (!data) return null;
  // Одноимённый фильм с актёрами вместо аниме не берём.
  if (item.type === 'anime' && data.type !== 'anime' && data.meta?.lang !== 'ja') return null;
  return data;
}

/** Свежие данные поверх записи: статус, оценка, заметка, билеты и своя картинка остаются. null — такая запись уже есть на полке. */
export async function applyFresh(db, item, fresh, { skipClash = false } = {}) {
  const oldMeta = parseMeta(item.meta);
  const meta = { ...oldMeta, ...(fresh.meta || {}) };
  for (const key of ['ticket_date', 'ticket_time', 'venue']) if (oldMeta[key]) meta[key] = oldMeta[key];
  delete meta.unmatched;
  delete meta.looked_at;

  const fields = {
    title: trimTo(fresh.title || item.title, 300),
    original_title: fresh.original_title ?? item.original_title,
    year: fresh.year ?? item.year,
    description: fresh.description ? trimTo(fresh.description, 2000) : item.description,
    price: fresh.price ?? item.price,
    url: fresh.url || item.url,
  };
  if (item.type === 'other' && fresh.type && fresh.type !== 'other') fields.type = fresh.type;
  if (fresh.poster_url && oldMeta.poster_kind !== 'photo') {
    fields.poster_url = fresh.poster_url;
    // Была картинка из интернета или скриншот, теперь обычный постер.
    if (/^tmdb:/.test(fresh.source || '')) delete meta.poster_kind;
  }
  if (fresh.source && fresh.source !== item.source) {
    const clash = await db.prepare('SELECT id FROM items WHERE source = ? AND id <> ?').bind(fresh.source, item.id).first().catch(() => null);
    if (clash && skipClash) return null;
    if (!clash) fields.source = fresh.source;
  }
  return updateItem(db, item.id, { ...fields, meta: JSON.stringify(meta) });
}

const LINK_RE = /^https?:\/\/\S+$/i;

/**
 * Поиск из приложения: варианты и последней строкой «добавить как есть».
 * pick — то, что приложение пришлёт обратно в addPicked.
 */
export async function searchToAdd(env, db, text) {
  const q = trimTo(String(text || '').trim(), 200);
  if (q.length < 2) return [];
  if (LINK_RE.test(q)) {
    const host = new URL(q).hostname.replace(/^www\./, '');
    return [{ kind: 'link', type: 'other', title: `Добавить по ссылке с ${host}`, pick: { kind: 'link', url: q } }];
  }
  let { forced, query } = await readType(env, q);
  if (!query) [forced, query] = [null, q]; // «Игра» может быть и названием
  const { title, year } = splitYear(query);
  let found = year ? await findCandidates(env, title, forced, year) : [];
  if (!found.length) found = await findCandidates(env, query, forced);
  // «Дюну», «Тьма сериал»: пробуем именительный падеж и тип в конце.
  if (!found.length && nominative(query)) found = await findCandidates(env, nominative(query), forced);
  const tail = !found.length && !forced && splitTailType(query);
  if (tail) {
    found = await findCandidates(env, tail.query, tail.forced);
    if (found.length) ({ forced, query } = tail);
  }

  const sources = found.map(sourceOf).filter(Boolean);
  const { results } = sources.length
    ? await db.prepare(`SELECT id, source FROM items WHERE source IN (${sources.map(() => '?').join(', ')})`).bind(...sources).all()
    : { results: [] };
  const onShelf = new Map(results.map((r) => [r.source, r.id]));

  return [
    ...found.map((c) => ({
      kind: c.kind, type: c.type, title: c.title, year: c.year || null, author: c.author || null,
      original_title: c.original_title || null, thumb: c.thumb || null, on_shelf: onShelf.get(sourceOf(c)) || null,
      pick: { kind: c.kind, media: c.media, id: c.id, type: c.type },
    })),
    { kind: 'raw', type: forced || 'other', title: query, pick: { kind: 'raw', title: query, type: forced || 'other' } },
  ];
}

/** Выбор из приложения → запись на полке. Возвращает { item, duplicate } или { error }. */
export async function addPicked(env, db, pick, user) {
  const p = pick && typeof pick === 'object' ? pick : {};
  let data = null;
  if (p.kind === 'raw' && String(p.title || '').trim()) {
    data = { type: TYPES[p.type] ? p.type : 'other', title: String(p.title).trim(), meta: {} };
  } else if (p.kind === 'link' && LINK_RE.test(p.url || '')) {
    data = await itemFromLink(env, p.url);
    if (data?.blocked) return { error: 'Этот сайт не пускает к себе. Отправьте ссылку боту, он поищет данные сам.' };
  } else if ((p.kind === 'tmdb' && /^(movie|tv)$/.test(p.media) && Number.isInteger(p.id))
    || (p.kind === 'steam' && Number.isInteger(p.id)) || (p.kind === 'book' && /^[\w-]{4,40}$/.test(p.id))) {
    data = await catalogDetails(env, p);
    if (data && p.type === 'anime') data.type = 'anime';
    if (!data) return { error: 'Каталог не ответил, попробуйте ещё раз.' };
  }
  if (!data) return { error: 'Непонятно, что добавить.' };
  return insertItem(db, data, user);
}
