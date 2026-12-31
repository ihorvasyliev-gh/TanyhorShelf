// Скриншот с подборкой: полнометражные аниме, запасные варианты и дозаполнение пустых карточек.
import test from 'node:test';
import assert from 'node:assert/strict';
import { handleUpdate } from '../src/lib/bot.js';
import { bestMatch, findCandidates } from '../src/lib/add.js';
import { insertItem, getItem, parseMeta } from '../src/lib/items.js';
import { fillBare } from '../src/lib/cron.js';
import { createTestDb, withMockFetch, jsonResponse, imageResponse } from './helpers.js';

const ENV = {
  TELEGRAM_BOT_TOKEN: 'test-token', ALLOWED_USERS: '101:Игорь, 202:Таня', TMDB_TOKEN: 'tmdb-test', ANTHROPIC_API_KEY: 'key',
};
const TANYA = { id: 202, name: 'Таня' };

// Как в TMDB: у всех шести media = movie, названия зависят от языка запроса.
const FILMS = [
  { id: 38142, en: '5 Centimeters per Second', ru: '5 сантиметров в секунду', ja: '秒速5センチメートル', date: '2007-03-03' },
  { id: 198375, en: 'The Garden of Words', ru: 'Сад изящных слов', ja: '言の葉の庭', date: '2013-05-31' },
  { id: 372058, en: 'Your Name.', ru: 'Твоё имя', ja: '君の名は。', date: '2016-08-26' },
  { id: 568160, en: 'Weathering with You', ru: 'Дитя погоды', ja: '天気の子', date: '2019-07-19' },
  { id: 916224, en: 'Suzume', ru: 'Судзумэ, закрывающая двери', ja: 'すずめの戸締まり', date: '2022-11-11' },
  // Свежий анонс: ни жанра, ни даты, ни перевода ещё нет.
  { id: 1559487, en: 'Window Between Us', ru: 'Window Between Us', ja: '窓', date: '', genres: [] },
];
// Мешают: игровой фильм с тем же названием и чужой сериал.
const LIVE = { id: 9001, en: '5 Centimeters per Second', ru: '5 сантиметров в секунду', ja: '秒速5センチメートル', date: '2025-10-10', genres: [18] };
const SHOW = { id: 77, en: 'Suzume Diaries', ru: 'Дневники Судзумэ', ja: 'スズメ', date: '2010-01-01', tv: true };

const norm = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function tmdb(url, catalog) {
  const u = new URL(url);
  const lang = u.searchParams.get('language') === 'en-US' ? 'en' : 'ru';
  const full = (f, media) => ({
    id: f.id, media_type: media, popularity: 20, original_language: 'ja', genre_ids: f.genres || [16],
    ...(f.tv
      ? { name: f[lang], original_name: f.ja, first_air_date: f.date }
      : { title: f[lang], original_title: f.ja, release_date: f.date }),
    poster_path: `/${f.id}.jpg`,
  });
  const search = u.pathname.match(/^\/3\/search\/(multi|movie|tv)$/);
  if (search) {
    const q = norm(u.searchParams.get('query'));
    const year = u.searchParams.get('year') || u.searchParams.get('first_air_date_year');
    const results = catalog
      .filter((f) => search[1] === 'multi' || (search[1] === 'tv') === Boolean(f.tv))
      .filter((f) => [f.en, f.ru, f.ja].some((t) => norm(t).includes(q)))
      .filter((f) => !year || f.date.startsWith(year))
      .map((f) => full(f, f.tv ? 'tv' : 'movie'));
    return { results };
  }
  const details = u.pathname.match(/^\/3\/(movie|tv)\/(\d+)$/);
  const f = details && catalog.find((x) => x.id === Number(details[2]));
  return f && { ...full(f, details[1]), genres: (f.genres || [16]).map((id) => ({ id, name: 'мультфильм' })), overview: `О чём: ${f.ru}` };
}

const seenOnShot = (candidates) => ({ candidates, confidence: 0.95, visible_text: '', is_list: true });
const guess = (f, extra = {}) => ({
  type: 'anime', title: f.en, original_title: '', year: Number(f.date.slice(0, 4)) || 0, author: '', price: '', store: '', ...extra,
});

/** Моки Telegram, Claude и TMDB вокруг fn; возвращает вызовы Telegram. */
async function world({ claude = null, catalog = [LIVE, SHOW, ...FILMS] }, fn) {
  const calls = [];
  await withMockFetch(async (url, init) => {
    if (url.startsWith('https://api.telegram.org/file/')) return imageResponse();
    if (url.startsWith('https://api.telegram.org/')) {
      const method = url.split('/').pop();
      calls.push({ method, body: JSON.parse(init.body || '{}') });
      if (method === 'getFile') return jsonResponse({ ok: true, result: { file_path: 'photos/1.jpg' } });
      return jsonResponse({ ok: true, result: { message_id: 900 + calls.length } });
    }
    if (url.startsWith('https://api.anthropic.com/')) {
      return jsonResponse({
        id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-6', stop_reason: 'end_turn', stop_details: null,
        content: [{ type: 'text', text: JSON.stringify(claude) }], usage: { input_tokens: 1, output_tokens: 1 },
      });
    }
    if (url.startsWith('https://api.themoviedb.org/')) return jsonResponse(tmdb(url, catalog) || { results: [] });
    if (url.includes('wikipedia.org')) return jsonResponse({ query: { pages: {} } });
    throw new Error(`unexpected fetch: ${url}`);
  }, fn);
  return calls;
}

const buttons = (calls) => calls.flatMap((c) => c.body.reply_markup?.inline_keyboard?.flat() || []);
const shot = { message: { message_id: 10, chat: { id: 202, type: 'private' }, from: { id: 202 }, photo: [{ file_id: 'f1' }] } };
const tap = (data) => ({ callback_query: { id: 'cq', from: { id: 202 }, data, message: { message_id: 50, chat: { id: 202 } } } });
const send = (db, update) => handleUpdate(update, { ...ENV, DB: db }, 'https://shelf.pages.dev');

/** Прислать скриншот и нажать «Добавить выбранное». */
async function addShot(db, claude, catalog) {
  const offered = await world({ claude, catalog }, () => send(db, shot));
  const go = buttons(offered).map((b) => b.callback_data).find((d) => /^ls:\d+:go$/.test(d || ''));
  assert.ok(go, 'бот показал список с галочками');
  const done = await world({ catalog }, () => send(db, tap(go)));
  return { offered, done, items: (await db.prepare('SELECT * FROM items ORDER BY id').all()).results };
}

test('a screenshot with six anime films adds six full cards', async () => {
  const db = createTestDb();
  try {
    const { offered, items } = await addShot(db, seenOnShot(FILMS.map((f) => guess(f, f.date ? {} : { year: 2027 }))));
    assert.ok(buttons(offered).some((b) => b.text === '✅ 🌸 Твоё имя (2016)'));
    assert.deepEqual(items.map((i) => i.source), FILMS.map((f) => `tmdb:movie:${f.id}`));
    assert.deepEqual(items.map((i) => i.title), FILMS.map((f) => f.ru));
    for (const i of items) {
      assert.equal(i.type, 'anime');
      assert.match(i.poster_url, /^https:\/\/image\.tmdb\.org\/t\/p\/w500\//);
      assert.ok(i.description);
    }
    assert.deepEqual(items.map((i) => i.year), [2007, 2013, 2016, 2019, 2022, null]);
  } finally {
    db.close();
  }
});

test('anime search covers films and series, and «аниме» in text finds a film', async () => {
  await world({}, async () => {
    const film = await findCandidates(ENV, 'Your Name.', 'anime');
    assert.deepEqual([film[0].media, film[0].id, film[0].type], ['movie', 372058, 'anime']);
    const both = await findCandidates(ENV, 'Suzume', 'anime');
    assert.deepEqual(both.map((c) => c.media).sort(), ['movie', 'tv']);
    // Без года анимация важнее одноимённого игрового фильма.
    assert.equal((await bestMatch(ENV, { type: 'anime', title: '5 Centimeters per Second' })).id, 38142);
  });
});

test('a wrong year or type from the model still finds the title, an unrelated one is not taken', async () => {
  await world({}, async () => {
    assert.equal((await bestMatch(ENV, { type: 'anime', title: 'Weathering with You', year: 2015 })).id, 568160);
    assert.equal((await bestMatch(ENV, { type: 'series', title: 'The Garden of Words', year: 2013 })).id, 198375);
    assert.equal(await bestMatch(ENV, { type: 'anime', title: 'Diaries', year: 2024 }), null);
  });
});

test('titles missing from TMDB keep what the screenshot showed and are filled in later', async () => {
  const db = createTestDb();
  try {
    const later = { id: 5, en: 'Brand New Film', ru: 'Совсем новый фильм', ja: '新作', date: '2027-08-01' };
    const claude = seenOnShot([guess(FILMS[2]), guess(later, { original_title: '新作' })]);
    const { items } = await addShot(db, claude);
    assert.deepEqual([items[1].title, items[1].original_title, items[1].year, items[1].source], ['Brand New Film', '新作', 2027, null]);

    const ctx = { env: ENV, db };
    const day = (n) => new Date(Date.UTC(2027, 0, n));
    await world({}, async () => assert.equal(await fillBare(ctx, day(1)), 0));
    await world({ catalog: [later] }, async () => {
      assert.equal(await fillBare(ctx, new Date(+day(1) + 3600_000)), 0, 'не чаще раза в день');
      assert.equal(await fillBare(ctx, day(3)), 1);
    });
    const filled = await getItem(db, items[1].id);
    assert.deepEqual([filled.title, filled.source], ['Совсем новый фильм', 'tmdb:movie:5']);
    assert.equal(parseMeta(filled.meta).unmatched, undefined);
  } finally {
    db.close();
  }
});

test('cards added blank before the fix are filled by cron; status, rating and hand-made entries stay', async () => {
  const db = createTestDb();
  try {
    for (const f of FILMS) await insertItem(db, { type: 'anime', title: f.en }, TANYA);
    await db.prepare("UPDATE items SET status = 'done', note = 'смотрели вместе' WHERE id = 3").run();
    await insertItem(db, { type: 'movie', title: 'Suzume' }, TANYA); // фильм добавлен «как есть» нарочно
    await world({}, async () => assert.equal(await fillBare({ env: ENV, db }, new Date('2027-01-01T00:00:00Z')), 6));
    const { results } = await db.prepare('SELECT * FROM items ORDER BY id').all();
    assert.deepEqual(results.slice(0, 6).map((i) => i.source), FILMS.map((f) => `tmdb:movie:${f.id}`));
    assert.ok(results.slice(0, 6).every((i) => i.poster_url && i.added_by === 'Таня'));
    assert.deepEqual([results[2].status, results[2].note], ['done', 'смотрели вместе']);
    assert.equal(results[6].source, null);
  } finally {
    db.close();
  }
});

test('«Найти картинку» and «Обновить» fill a blank card from the catalogue', async () => {
  const db = createTestDb();
  try {
    await insertItem(db, { type: 'anime', title: 'Your Name.' }, TANYA);
    await insertItem(db, { type: 'anime', title: 'Suzume' }, TANYA);
    await world({}, async () => {
      await send(db, tap('pi:1'));
      await send(db, tap('rf:2'));
    });
    assert.equal((await getItem(db, 1)).title, 'Твоё имя');
    assert.equal((await getItem(db, 2)).source, 'tmdb:movie:916224');
  } finally {
    db.close();
  }
});

test('a collection longer than eight says what was left out', async () => {
  const db = createTestDb();
  try {
    const many = Array.from({ length: 10 }, (_, i) => guess({ en: `Title ${i + 1}`, date: '2020' }));
    const calls = await world({ claude: seenOnShot(many) }, () => send(db, shot));
    assert.ok(calls.some((c) => /остальные пришлите отдельно: Title 9, Title 10/.test(c.body.text || '')));
  } finally {
    db.close();
  }
});
