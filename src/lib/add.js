// Добавление на полку: поиск вариантов в каталогах и подробности выбранного. Общее для бота и приложения.
import {
  searchTmdb, tmdbDetails, searchBooks, bookDetails, searchSteam, steamDetails, itemFromLink,
} from './sources.js';
import { TYPES, insertItem } from './items.js';
import { splitType, splitYear } from './intent.js';
import { trimTo } from './telegram.js';

export const normTitle = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Название → варианты из TMDB, Google Books и Steam. forced — тип, если он известен. */
export async function findCandidates(env, query, forced, year = null) {
  let candidates = [];
  if (forced === 'movie') candidates = await searchTmdb(env, query, 'movie', 6, year);
  else if (forced === 'series' || forced === 'anime') candidates = await searchTmdb(env, query, 'tv', 6, year);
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
  if (year) {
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

const sourceOf = (c) => ({ tmdb: `tmdb:${c.media}:${c.id}`, book: `gbooks:${c.id}`, steam: `steam:${c.id}` })[c.kind];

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
  let { forced, query } = splitType(q);
  if (!query) [forced, query] = [null, q]; // «Игра» может быть и названием
  const { title, year } = splitYear(query);
  let found = year ? await findCandidates(env, title, forced, year) : [];
  if (!found.length) found = await findCandidates(env, query, forced);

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
