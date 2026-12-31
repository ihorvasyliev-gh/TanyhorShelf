// Поиск, понимание сообщений, оценки, правка с сайта и работа по расписанию.
import test from 'node:test';
import assert from 'node:assert/strict';
import { handleUpdate } from '../src/lib/bot.js';
import { insertItem, getItem, parseMeta, updateItem } from '../src/lib/items.js';
import { searchList, parseQuery } from '../public/lib/search.js';
import { parseAction, splitList, parseProgress, splitYear, isShelfQuestion } from '../src/lib/intent.js';
import { signInitData, validateInitData } from '../src/lib/webapp.js';
import { ticketReminders, tmdbChecks, runCron, dublinToUtc } from '../src/lib/cron.js';
import { onRequestPost as editApi } from '../functions/api/edit.js';
import { createTestDb, withMockFetch, jsonResponse } from './helpers.js';

const ENV = { TELEGRAM_BOT_TOKEN: 'test-token', ALLOWED_USERS: '101:Игорь, 202:Таня', TMDB_TOKEN: 'tmdb-test' };
const IGOR = { id: 101, name: 'Игорь' };
const TANYA = { id: 202, name: 'Таня' };

const msg = (text, from = 101) => ({ message: { message_id: 10, chat: { id: from, type: 'private' }, from: { id: from }, text } });
const reply = (text, replyMarkup, from = 101) => ({
  message: { message_id: 11, chat: { id: from }, from: { id: from }, text, reply_to_message: { message_id: 5, reply_markup: replyMarkup } },
});
const cb = (data, from = 101, message = { message_id: 50, chat: { id: from } }) => ({
  callback_query: { id: 'cq', from: { id: from }, data, message },
});

/** Запускает апдейты с моками Telegram и TMDB; возвращает вызовы Telegram и запрошенные адреса. */
async function run(db, updates, { tmdb = () => null, env = {} } = {}) {
  const calls = [];
  const urls = [];
  await withMockFetch(async (url, init) => {
    urls.push(url);
    if (url.startsWith('https://api.telegram.org/')) {
      const method = url.split('/').pop();
      calls.push({ method, body: JSON.parse(init.body || '{}') });
      if (method === 'getChatMember') return jsonResponse({ ok: true, result: { status: 'left' } });
      return jsonResponse({ ok: true, result: { message_id: 900 + calls.length } });
    }
    if (url.startsWith('https://api.themoviedb.org/')) {
      const body = tmdb(new URL(url));
      return body ? jsonResponse(body) : jsonResponse({ results: [] });
    }
    if (url.startsWith('https://www.googleapis.com/books')) return jsonResponse({ items: [] });
    if (url.includes('steampowered.com')) return jsonResponse({ items: [] });
    if (url.includes('wikipedia.org')) return jsonResponse({ query: { pages: {} } });
    throw new Error(`unexpected fetch: ${url}`);
  }, async () => {
    for (const u of updates) await handleUpdate(u, { ...ENV, ...env, DB: db }, 'https://shelf.pages.dev');
  });
  return { calls, urls };
}

const texts = (calls) => calls.filter((c) => ['sendMessage', 'sendPhoto', 'editMessageText'].includes(c.method))
  .map((c) => c.body.text || c.body.caption || '');
const buttons = (calls) => calls.flatMap((c) => c.body.reply_markup?.inline_keyboard?.flat() || []).map((b) => b.callback_data).filter(Boolean);

// ---------- поиск ----------

const SHELF = [
  { id: 1, type: 'movie', title: 'Дюна', original_title: 'Dune', year: 2021, status: 'want', added_by: 'Игорь', meta: { genres: ['фантастика'], cast: ['Timothée Chalamet'], runtime: 155 } },
  { id: 2, type: 'movie', title: 'Интерстеллар', original_title: 'Interstellar', year: 2014, status: 'done', added_by: 'Таня', meta: { runtime: 169 } },
  { id: 3, type: 'series', title: 'Игра престолов', year: 2011, status: 'want', added_by: 'Таня', meta: {} },
  { id: 4, type: 'series', title: 'Королева слёз', year: 2024, status: 'want', added_by: 'Таня', meta: { countries: ['KR'], genres: ['комедия'] } },
  { id: 5, type: 'movie', title: 'Барби', original_title: 'Barbie', year: 2023, status: 'want', added_by: 'Игорь', meta: { genres: ['комедия'], cast: ['Ryan Gosling'], runtime: 114, wants: ['Таня'] } },
  { id: 6, type: 'book', title: 'Мастер и Маргарита', year: 1967, status: 'want', added_by: 'Таня', meta: { author: 'Михаил Булгаков' } },
];
const find = (q) => searchList(SHELF, q, { names: ['Игорь', 'Таня'] }).map((i) => i.id);

test('shelf search understands endings, typos, keyboard layout, translit and people', () => {
  assert.deepEqual(find('дюну'), [1]);
  assert.deepEqual(find('интерстелар'), [2]);
  assert.deepEqual(find('l.yf'), [1], 'набрано в английской раскладке');
  assert.deepEqual(find('dyuna'), [1]);
  assert.deepEqual(find('Гослинг'), [5]);
  assert.deepEqual(find('булгаков'), [6]);
});

test('shelf search understands filters in words', () => {
  assert.deepEqual(find('комедии'), [4, 5]);
  assert.deepEqual(find('корейские сериалы'), [4]);
  assert.deepEqual(find('что Таня хотела почитать'), [6]);
  assert.deepEqual(find('фильмы до 2 часов'), [5]);
  assert.deepEqual(find('оба хотим'), [5]);
  assert.deepEqual(find('игра престолов'), [3], 'слово «игра» в названии не превращается в фильтр');
  assert.equal(parseQuery('90-е').yearMin, 1990);
});

test('intent parsing: actions, lists, progress, year', () => {
  assert.deepEqual(parseAction('посмотрели Дюну, 8'), { action: 'done', title: 'Дюну', rating: 8, verb: 'посмотрели' });
  assert.deepEqual(parseAction('Посмотрели Дюну 2'), { action: 'done', title: 'Дюну 2', rating: null, verb: 'посмотрели' });
  assert.equal(parseAction('купить кофемолку'), null);
  assert.equal(parseAction('Начало'), null);
  assert.deepEqual(splitList('Дюна, Интерстеллар, Начало'), ['Дюна', 'Интерстеллар', 'Начало']);
  assert.equal(splitList('Любовь, смерть и роботы'), null);
  assert.deepEqual(parseProgress('2 сезон 5 серия'), { season: 2, episode: 5 });
  assert.deepEqual(splitYear('Дюна 1984'), { title: 'Дюна', year: 1984 });
  assert.equal(splitYear('Бегущий по лезвию 2049').year, null);
  assert.ok(isShelfQuestion('что у нас из комедий?', ['Игорь', 'Таня']));
  assert.ok(!isShelfQuestion('что за фильм, где подменили маму?', ['Игорь', 'Таня']));
});

// ---------- бот ----------

test('«посмотрели Дюну, 8» marks the shelf item done with Игорь\'s rating, without searching TMDB', async () => {
  const db = createTestDb();
  try {
    await insertItem(db, { type: 'movie', title: 'Дюна', year: 2021, source: 'tmdb:movie:438631' }, TANYA);
    const { calls, urls } = await run(db, [msg('посмотрели Дюну, 8')]);
    const item = await getItem(db, 1);
    assert.equal(item.status, 'done');
    assert.equal(item.rating, 8);
    assert.deepEqual(parseMeta(item.meta).ratings, { Игорь: 8 });
    assert.ok(parseMeta(item.meta).done_at);
    assert.ok(!urls.some((u) => u.includes('themoviedb')), 'TMDB не нужен');
    assert.ok(texts(calls).some((t) => /Отметил: посмотрено/.test(t)));
  } finally {
    db.close();
  }
});

test('status «done» asks for a rating with buttons; each person has their own rating', async () => {
  const db = createTestDb();
  try {
    await insertItem(db, { type: 'movie', title: 'Барби', year: 2023 }, IGOR);
    const first = await run(db, [cb('st:1:done')]);
    assert.ok(texts(first.calls).some((t) => /Ваша оценка от 1 до 10/.test(t)));
    assert.ok(buttons(first.calls).includes('rt:1:8:c'));
    assert.ok(!first.calls.some((c) => c.method === 'sendMessage'), 'оценка в той же карточке, без нового сообщения');

    // Второй — кнопкой из старого отдельного вопроса: она тоже должна работать.
    const rated = await run(db, [cb('rt:1:8:c', 101), cb('rt:1:6', 202)]);
    assert.ok(buttons(rated.calls.filter((c) => c.method === 'editMessageText').slice(0, 1)).includes('st:1:done'), 'кнопки карточки вернулись');
    let item = await getItem(db, 1);
    assert.deepEqual(parseMeta(item.meta).ratings, { Игорь: 8, Таня: 6 });
    assert.equal(item.rating, 7, 'общая оценка — среднее');

    const again = await run(db, [cb('ra:1'), cb('rt:1:0:c'), cb('rt:1:x:c')]);
    assert.ok(again.calls[1].body.reply_markup.inline_keyboard.flat().some((b) => b.text === '● 8'), 'видно свою прошлую оценку');
    item = await getItem(db, 1);
    assert.deepEqual(parseMeta(item.meta).ratings, { Таня: 6 }, 'свою оценку можно убрать, чужая остаётся');
  } finally {
    db.close();
  }
});

test('a title already on the shelf is shown from the shelf, without asking TMDB', async () => {
  const db = createTestDb();
  try {
    await insertItem(db, { type: 'movie', title: 'Дюна', year: 2021, source: 'tmdb:movie:438631' }, TANYA);
    const { calls, urls } = await run(db, [msg('дюна')]);
    assert.ok(texts(calls).some((t) => /уже есть на полке/.test(t)));
    assert.ok(buttons(calls).some((b) => b === 'op:1'));
    assert.ok(buttons(calls).some((b) => /^ns:/.test(b)), 'кнопка «Это другое — искать новое»');
    assert.ok(!urls.some((u) => u.includes('themoviedb')));
  } finally {
    db.close();
  }
});

test('an exact, clearly most popular match is added right away with a «Не то» button', async () => {
  const db = createTestDb();
  try {
    const tmdb = (u) => {
      if (u.pathname === '/3/search/multi') {
        return {
          results: [
            { media_type: 'movie', id: 157336, title: 'Интерстеллар', original_title: 'Interstellar', release_date: '2014-11-05', popularity: 120 },
            { media_type: 'movie', id: 999, title: 'Интерстеллар: наука', release_date: '2015-01-01', popularity: 2 },
          ],
        };
      }
      if (u.pathname === '/3/movie/157336') {
        return { id: 157336, title: 'Интерстеллар', original_title: 'Interstellar', release_date: '2014-11-05', poster_path: '/p.jpg', genres: [{ name: 'фантастика' }], credits: { cast: [{ name: 'Matthew McConaughey' }], crew: [{ job: 'Director', name: 'Christopher Nolan' }] }, production_countries: [{ iso_3166_1: 'US' }] };
      }
      return null;
    };
    const { calls } = await run(db, [msg('Интерстеллар')], { tmdb });
    const item = await getItem(db, 1);
    assert.equal(item.title, 'Интерстеллар');
    assert.equal(parseMeta(item.meta).director, 'Christopher Nolan');
    assert.deepEqual(parseMeta(item.meta).cast, ['Matthew McConaughey']);
    assert.ok(buttons(calls).some((b) => /^nt:\d+:1$/.test(b)), 'кнопка «Не то»');
  } finally {
    db.close();
  }
});

test('the year in a query is searched separately', async () => {
  const db = createTestDb();
  try {
    const seen = [];
    await run(db, [msg('Дюна 1984')], { tmdb: (u) => { seen.push(u.searchParams.get('query')); return null; } });
    assert.equal(seen[0], 'Дюна');
  } finally {
    db.close();
  }
});

test('several titles at once become a list with checkboxes, and «go» adds the selected ones', async () => {
  const db = createTestDb();
  try {
    const { calls } = await run(db, [msg('Альфа, Бета, Гамма')]);
    const btns = buttons(calls);
    assert.ok(btns.some((b) => /^ls:\d+:go$/.test(b)));
    const pid = btns.find((b) => /^ls:\d+:go$/.test(b)).split(':')[1];
    await run(db, [cb(`ls:${pid}:1`), cb(`ls:${pid}:go`)]);
    const { results } = await db.prepare('SELECT title FROM items ORDER BY id').all();
    assert.deepEqual(results.map((r) => r.title), ['Альфа', 'Гамма']);
  } finally {
    db.close();
  }
});

test('a question about the shelf answers from the shelf', async () => {
  const db = createTestDb();
  try {
    await insertItem(db, { type: 'series', title: 'Королева слёз', meta: { genres: ['комедия'] } }, TANYA);
    await insertItem(db, { type: 'movie', title: 'Тьма', meta: { genres: ['ужасы'] } }, TANYA);
    const { calls } = await run(db, [msg('что у нас из комедий?')]);
    assert.ok(texts(calls).some((t) => /На полке \(1\)/.test(t)));
    assert.ok(buttons(calls).includes('op:1'));
  } finally {
    db.close();
  }
});

test('replies to a card set progress and fix the title', async () => {
  const db = createTestDb();
  try {
    await insertItem(db, { type: 'series', title: 'Тма' }, IGOR);
    const markup = { inline_keyboard: [[{ text: 'Хочу', callback_data: 'st:1:want' }]] };
    await run(db, [reply('2 сезон 5 серия', markup), reply('= Тьма', markup)]);
    const item = await getItem(db, 1);
    assert.deepEqual(parseMeta(item.meta).progress, { season: 2, episode: 5 });
    assert.equal(item.status, 'in_progress');
    assert.equal(item.title, 'Тьма');
  } finally {
    db.close();
  }
});

test('«Тоже хочу» appears on the other person\'s card and is remembered', async () => {
  const db = createTestDb();
  try {
    await insertItem(db, { type: 'movie', title: 'Барби' }, IGOR);
    const { calls } = await run(db, [msg('/i_1', 202)]);
    assert.ok(buttons(calls).includes('tw:1'));
    await run(db, [cb('tw:1', 202, { message_id: 7, chat: { id: 202 } })]);
    assert.deepEqual(parseMeta((await getItem(db, 1)).meta).wants, ['Таня']);
    const own = await run(db, [msg('/i_1', 101)]);
    assert.ok(!buttons(own.calls).includes('tw:1'), 'у добавившего кнопки нет');
  } finally {
    db.close();
  }
});

// ---------- сайт в Telegram ----------

test('Mini App initData is checked against the bot token', async () => {
  const user = JSON.stringify({ id: 101, first_name: 'Igor' });
  const data = await signInitData({ auth_date: String(Math.floor(Date.now() / 1000)), user }, 'test-token');
  assert.equal((await validateInitData(data, 'test-token')).user.id, 101);
  assert.equal(await validateInitData(data, 'other-token'), null);
  assert.equal(await validateInitData(data.replace('Igor', 'Hack'), 'test-token'), null);
});

test('/api/edit lets an allowed user rate and change status from the site', async () => {
  const db = createTestDb();
  try {
    await insertItem(db, { type: 'movie', title: 'Дюна' }, IGOR);
    const initData = await signInitData({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 202 }) }, 'test-token');
    const call = (body, init = initData) => editApi({
      env: { ...ENV, DB: db },
      request: new Request('https://shelf.pages.dev/api/edit', {
        method: 'POST', headers: { 'X-Telegram-Init-Data': init }, body: JSON.stringify(body),
      }),
    });
    let res = await call({ id: 1, action: 'rate', value: 9 });
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).item.meta.ratings, { Таня: 9 });
    res = await call({ id: 1, action: 'status', value: 'done' });
    assert.equal((await res.json()).item.status, 'done');
    res = await call({ id: 1, action: 'rate', value: 9 }, 'hash=00');
    assert.equal(res.status, 403);
  } finally {
    db.close();
  }
});

// ---------- расписание ----------

test('ticket reminders go out the day before and about 3 hours before, once each', async () => {
  const db = createTestDb();
  try {
    await insertItem(db, { type: 'event', title: 'Hozier', meta: { ticket_date: '2026-12-21', ticket_time: '20:00' } }, IGOR);
    const ctx = { env: { ...ENV, DB: db }, db, siteUrl: 'https://shelf.pages.dev', users: new Map([[101, 'Игорь'], [202, 'Таня']]), later: [] };
    const sends = [];
    await withMockFetch(async (url, init) => {
      sends.push(JSON.parse(init.body || '{}'));
      return jsonResponse({ ok: true, result: { message_id: 1 } });
    }, async () => {
      assert.equal(await ticketReminders(ctx, new Date('2026-12-20T12:00:00Z')), 1);
      assert.equal(await ticketReminders(ctx, new Date('2026-12-20T13:00:00Z')), 0, 'второй раз не напоминает');
      assert.equal(await ticketReminders(ctx, new Date('2026-12-21T17:00:00Z')), 1);
    });
    const captions = sends.map((b) => b.text || b.caption || '');
    assert.ok(captions.some((t) => /Завтра билеты/.test(t)));
    assert.ok(captions.some((t) => /Через 3 часа/.test(t)));
    assert.equal(sends.filter((b) => b.chat_id === 202).length, 2, 'Таня получает оба напоминания');
  } finally {
    db.close();
  }
});

test('Dublin local time is converted with summer time', () => {
  assert.equal(dublinToUtc('2026-07-10', '20:00').toISOString(), '2026-07-10T19:00:00.000Z');
  assert.equal(dublinToUtc('2026-12-10', '20:00').toISOString(), '2026-12-10T20:00:00.000Z');
});

test('a new season of a wanted series is announced on the second check', async () => {
  const db = createTestDb();
  try {
    await insertItem(db, { type: 'series', title: 'Тьма', source: 'tmdb:tv:70523' }, IGOR);
    const ctx = { env: { ...ENV, DB: db }, db, siteUrl: 'https://shelf.pages.dev', users: new Map([[101, 'Игорь']]), later: [] };
    let season = 2;
    const sent = [];
    await withMockFetch(async (url, init) => {
      if (url.startsWith('https://api.themoviedb.org/')) {
        return jsonResponse({ id: 70523, name: 'Тьма', number_of_seasons: season, last_episode_to_air: { season_number: season } });
      }
      sent.push(JSON.parse(init.body || '{}'));
      return jsonResponse({ ok: true, result: { message_id: 1 } });
    }, async () => {
      await tmdbChecks(ctx, new Date('2026-12-20T12:00:00Z'));
      assert.equal(sent.length, 0, 'первая проверка только запоминает');
      season = 3;
      await tmdbChecks(ctx, new Date('2026-12-21T12:00:00Z'));
    });
    assert.ok(sent.some((b) => /Вышел 3 сезон/.test(b.text || b.caption || '')));
    const item = await getItem(db, 1);
    assert.equal(parseMeta(item.meta).last_season, 3);
    await updateItem(db, 1, { status: 'done' });
  } finally {
    db.close();
  }
});

test('runCron sets the bot up once after a deploy and is throttled', async () => {
  const db = createTestDb();
  try {
    const methods = [];
    await withMockFetch(async (url) => {
      if (url.startsWith('https://api.telegram.org/')) {
        const method = url.split('/').pop();
        methods.push(method);
        if (method === 'getMe') return jsonResponse({ ok: true, result: { username: 'shelf_bot' } });
        return jsonResponse({ ok: true, result: true });
      }
      return jsonResponse({ results: [] });
    }, async () => {
      const env = { ...ENV, DB: db };
      const first = await runCron(env, 'https://shelf.pages.dev', { now: new Date('2026-12-19T12:00:00Z') });
      assert.equal(first.setup, true);
      const again = await runCron(env, 'https://shelf.pages.dev', { now: new Date('2026-12-19T12:05:00Z') });
      assert.equal(again.skipped, true);
      const later = await runCron(env, 'https://shelf.pages.dev', { now: new Date('2026-12-19T13:00:00Z') });
      assert.equal(later.setup, 'up to date');
    });
    assert.equal(methods.filter((m) => m === 'setWebhook').length, 1);
    assert.ok(methods.includes('setChatMenuButton'));
    // Кнопка «📋 Меню» под полем ввода и рассказ об обновлении приходят обоим один раз.
    assert.equal(methods.filter((m) => m === 'sendMessage').length, 4);
  } finally {
    db.close();
  }
});

test('the «📋 Меню» button under the input opens the menu; /start gives the button', async () => {
  const db = createTestDb();
  try {
    const { calls } = await run(db, [msg('📋 Меню'), msg('/start')]);
    const sent = calls.filter((c) => c.method === 'sendMessage');
    assert.ok(sent[0].body.reply_markup.inline_keyboard, 'menu with categories');
    const kb = sent.find((c) => c.body.reply_markup?.keyboard);
    assert.equal(kb.body.reply_markup.keyboard[0][0].text, '📋 Меню');
    assert.equal(kb.body.reply_markup.is_persistent, true);
    assert.equal(sent.length, 3);
  } finally {
    db.close();
  }
});
