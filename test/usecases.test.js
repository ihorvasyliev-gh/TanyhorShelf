// Сообщения и нажатия, на которых бот раньше ошибался. Каждый случай сначала воспроизвели, потом исправили.
import test from 'node:test';
import assert from 'node:assert/strict';
import { handleUpdate } from '../src/lib/bot.js';
import { insertItem, getItem, parseMeta, allItems, updateItem, changeItem, ratingFields } from '../src/lib/items.js';
import { parseList, stripRequest, parseCardReply, parseRating, smallTalk } from '../src/lib/intent.js';
import { parseTicketDate } from '../src/lib/dates.js';
import { placeFromMapsUrl, isMapsUrl } from '../src/lib/sources.js';
import { trimTo } from '../src/lib/telegram.js';
import { searchList } from '../public/lib/search.js';
import { isLastEpisode } from '../public/lib/catalog.js';
import { onRequestPost as editApi } from '../functions/api/edit.js';
import { signInitData } from '../src/lib/webapp.js';
import { createTestDb, withMockFetch, jsonResponse } from './helpers.js';

const ENV = { TELEGRAM_BOT_TOKEN: 'test-token', ALLOWED_USERS: '101:Игорь, 202:Таня', TMDB_TOKEN: 'tmdb-test' };
const IGOR = { id: 101, name: 'Игорь' };
const TANYA = { id: 202, name: 'Таня' };

const CATALOG = [
  { id: 1, media_type: 'movie', title: 'Дюна', original_title: 'Dune', release_date: '2021-09-15', popularity: 90 },
  { id: 2, media_type: 'movie', title: 'Барби', original_title: 'Barbie', release_date: '2023-07-19', popularity: 80 },
  { id: 3, media_type: 'tv', name: 'Игра престолов', original_name: 'Game of Thrones', first_air_date: '2011-04-17', popularity: 200 },
  { id: 4, media_type: 'movie', title: 'Карты, деньги, два ствола', original_title: 'Lock, Stock and Two Smoking Barrels', release_date: '1998-08-28', popularity: 60 },
  { id: 5, media_type: 'movie', title: 'Список Шиндлера', original_title: "Schindler's List", release_date: '1993-12-15', popularity: 100 },
  { id: 6, media_type: 'movie', title: 'Завтрак у Тиффани', original_title: "Breakfast at Tiffany's", release_date: '1961-10-06', popularity: 40 },
  { id: 7, media_type: 'movie', title: 'Убрать перископ', original_title: 'Down Periscope', release_date: '1996-03-01', popularity: 20 },
];
const low = (s) => String(s || '').toLowerCase();

/** Бот с настоящей базой: чат помнит кнопки под сообщениями, Telegram и TMDB подменены. */
function world({ db = createTestDb(), env = {} } = {}) {
  const calls = [];
  const sent = new Map();
  let nextId = 900;
  const fetchMock = async (url, init) => {
    if (url.startsWith('https://api.telegram.org/')) {
      const method = url.split('/').pop();
      const body = JSON.parse(init.body || '{}');
      calls.push({ method, body });
      if (method === 'getChatMember') return jsonResponse({ ok: true, result: { status: 'left' } });
      const id = body.message_id || ++nextId;
      if (method === 'deleteMessage') sent.delete(id);
      else if (/^(send(Message|Photo)|editMessage)/.test(method)) {
        sent.set(id, { ...sent.get(id), message_id: id, chat: { id: body.chat_id }, text: body.text ?? body.caption ?? sent.get(id)?.text, reply_markup: body.reply_markup });
      }
      return jsonResponse({ ok: true, result: { message_id: id } });
    }
    const u = new URL(url);
    if (u.hostname === 'api.themoviedb.org') {
      const details = u.pathname.match(/^\/3\/(movie|tv)\/(\d+)$/);
      if (details) return jsonResponse({ ...CATALOG.find((c) => c.id === Number(details[2])), genres: [] });
      const q = low(u.searchParams.get('query'));
      const media = u.pathname.split('/').pop();
      const results = CATALOG.filter((c) => q && (media === 'multi' || c.media_type === media)
        && [c.title, c.name, c.original_title, c.original_name].some((t) => low(t).includes(q)));
      return jsonResponse({ results });
    }
    if (u.hostname === 'www.googleapis.com' || u.hostname === 'store.steampowered.com') return jsonResponse({ items: [] });
    if (u.hostname.endsWith('wikipedia.org')) return jsonResponse({ query: { pages: {} } });
    throw new Error(`unexpected fetch: ${url}`);
  };
  const update = (...list) => withMockFetch(fetchMock, () => Promise.all(list.map((u) => handleUpdate(u, { ...ENV, ...env, DB: db }, 'https://shelf.pages.dev'))));
  const w = {
    db, calls, update,
    say: (text, extra = {}) => update({ message: { message_id: 10, chat: { id: 101, type: 'private' }, from: { id: 101 }, text, ...extra } }),
    tap: (message, ...data) => update(...data.map((d) => ({ callback_query: { id: 'cq', from: { id: 101 }, data: d, message } }))),
    last: () => [...sent.values()].filter((m) => m.chat.id === 101).pop(),
    button: (m, re) => m.reply_markup.inline_keyboard.flat().find((b) => re.test(b.text))?.callback_data,
    labels: (m) => m.reply_markup.inline_keyboard.flat().map((b) => b.text),
    shelf: async () => (await allItems(db)).map((i) => i.title).sort(),
    notified: () => calls.filter((c) => c.body.chat_id === 202 && /^send(Message|Photo)$/.test(c.method)).length,
  };
  return w;
}
const DUNE = { type: 'movie', title: 'Дюна', year: 2021, source: 'tmdb:movie:1' };
const BARBIE = { type: 'movie', title: 'Барби', year: 2023, source: 'tmdb:movie:2' };
const card = (id) => ({ reply_to_message: { message_id: 5, reply_markup: { inline_keyboard: [[{ text: '⋯ Ещё', callback_data: `mr:${id}` }]] } } });

// ---------- названия, похожие на команды ----------

test('titles that start with a type word, contain commas or look like a command are found whole', async () => {
  for (const title of ['Игра престолов', 'Карты, деньги, два ствола', 'Список Шиндлера']) {
    const w = world();
    await w.say(title);
    assert.deepEqual(await w.shelf(), [title]);
  }
  const w = world();
  await w.say('Убрать перископ');
  await w.tap(w.last(), w.button(w.last(), /Это название/));
  assert.deepEqual(await w.shelf(), ['Убрать перископ']);
});

test('requests, small talk and lists with a header are understood', () => {
  assert.deepEqual(stripRequest('хочу посмотреть Дюну'), { text: 'Дюну', type: null });
  assert.equal(smallTalk('спасибо!'), 'thanks');
  assert.equal(smallTalk('Привет'), 'hello');
  assert.equal(smallTalk('Спасибо, что живой'), null);
  assert.deepEqual(parseList('фильмы: Дюна, Барби, Начало').titles, ['Дюна', 'Барби', 'Начало']);
  assert.equal(parseList('фильмы: Дюна, Барби, Начало').type, 'movie');
  assert.deepEqual(parseList('Что посмотреть вечером:\nДюна\nБарби').titles, ['Дюна', 'Барби']);
  assert.equal(parseList('Любовь, смерть и роботы'), null);
});

test('«спасибо» and emoji never search or add anything', async () => {
  const w = world();
  await w.say('спасибо');
  await w.say('👍');
  assert.deepEqual(await w.shelf(), []);
  assert.ok(!w.calls.some((c) => (c.body.text || '').includes('Ничего не нашёл')));
});

// ---------- действия словами ----------

test('actions find the shelf item in every common wording', async () => {
  for (const text of ['посмотрели фильм Дюна', 'посмотрели Дюну вчера', 'мы посмотрели Дюну', 'сходили в кино на Дюну', 'Дюну посмотрели']) {
    const w = world();
    await insertItem(w.db, DUNE, TANYA);
    await w.say(text);
    assert.equal((await getItem(w.db, 1)).status, 'done', text);
  }
});

test('one message marks two titles, and «Дюна 9/10» only rates', async () => {
  const w = world();
  await insertItem(w.db, DUNE, TANYA);
  await insertItem(w.db, BARBIE, TANYA);
  await w.say('посмотрели Дюну и Барби');
  assert.deepEqual((await allItems(w.db)).map((i) => i.status), ['done', 'done']);
  const w2 = world();
  await insertItem(w2.db, DUNE, TANYA);
  await w2.say('Дюна 9/10');
  const item = await getItem(w2.db, 1);
  assert.equal(item.status, 'want');
  assert.deepEqual(parseMeta(item.meta).ratings, { Игорь: 9 });
});

test('a number typed after «Ваша оценка от 1 до 10» is the rating', async () => {
  const w = world();
  await insertItem(w.db, DUNE, IGOR);
  await w.tap({ message_id: 5, chat: { id: 101 } }, 'st:1:done');
  await w.say('8');
  assert.deepEqual(parseMeta((await getItem(w.db, 1)).meta).ratings, { Игорь: 8 });
});

// ---------- ответ на карточку ----------

test('a reply to a card acts on it instead of overwriting the note', async () => {
  assert.equal(parseCardReply('удали').action, 'delete');
  assert.equal(parseCardReply('тоже хочу').action, 'want');
  assert.equal(parseCardReply('Советовал Дима'), null);
  assert.equal(parseRating('8,5'), 9);
  assert.equal(parseRating('11'), null);

  const w = world();
  await insertItem(w.db, { ...DUNE, note: 'Советовал Дима' }, TANYA);
  for (const text of ['спасибо', '👍', 'удали', '11', 'тоже хочу', '8 из 10', '20.12 19:30']) await w.say(text, card(1));
  const item = await getItem(w.db, 1);
  const meta = parseMeta(item.meta);
  assert.equal(item.note, 'Советовал Дима');
  assert.deepEqual(meta.ratings, { Игорь: 8 });
  assert.deepEqual(meta.wants, ['Игорь']);
  assert.equal(meta.ticket_time, '19:30');
});

test('a new note over an old one can be undone or kept together', async () => {
  const w = world();
  await insertItem(w.db, { ...DUNE, note: 'Советовал Дима' }, TANYA);
  await w.say('взять попкорн', card(1));
  assert.equal((await getItem(w.db, 1)).note, 'взять попкорн');
  await w.tap(w.last(), w.button(w.last(), /обе/));
  assert.equal((await getItem(w.db, 1)).note, 'Советовал Дима\nвзять попкорн');
  await w.say('другое', card(1));
  await w.tap(w.last(), w.button(w.last(), /прежнюю/));
  assert.equal((await getItem(w.db, 1)).note, 'Советовал Дима\nвзять попкорн');
});

// ---------- вопрос про сеанс ----------

test('titles that resemble dates are not taken as a showtime', async () => {
  const today = '2026-12-31';
  for (const text of ['Завтрак у Тиффани', 'Friends', 'Пятница 13', '12 маршалов', 'Мартовские коты']) assert.equal(parseTicketDate(text, {}, today), null, text);
  assert.equal(parseTicketDate('в пятницу 19', {}, today).time, '19:00');
  assert.equal(parseTicketDate('завтра в 20:00', {}, today).date, '2027-01-01');

  const w = world();
  await insertItem(w.db, DUNE, IGOR);
  await w.tap({ message_id: 5, chat: { id: 101 } }, 'tk:1');
  await w.say('Завтрак у Тиффани');
  assert.deepEqual(await w.shelf(), ['Дюна', 'Завтрак у Тиффани']);
  assert.equal(parseMeta((await getItem(w.db, 1)).meta).ticket_date, undefined);
});

// ---------- двойные и одновременные нажатия ----------

test('a double tap on «Добавить как есть» adds one item and notifies once', async () => {
  const w = world();
  await w.say('книга Абвгд');
  const m = w.last();
  const raw = w.button(m, /как есть/);
  await w.tap(m, raw, raw);
  assert.deepEqual(await w.shelf(), ['Абвгд']);
  assert.equal(w.notified(), 1);
});

test('list checkboxes tapped together both change, and «Добавить» twice works once', async () => {
  const w = world();
  await w.say('Дюна\nБарби\nИгра престолов');
  const m = w.last();
  const rows = m.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
  await w.tap(m, rows[0], rows[1]);
  await w.tap(w.last(), rows[0]);
  const go = w.button(w.last(), /Добавить выбранное/);
  assert.match(w.labels(w.last()).join(), /\(2\)/);
  await w.tap(w.last(), go, go);
  assert.deepEqual(await w.shelf(), ['Дюна', 'Игра престолов']);
  assert.match(w.last().text, /новых записей: 2/);
  assert.equal(w.notified(), 1);
});

test('two people rating at once and fast «➕ Серия» taps are all kept', async () => {
  const w = world();
  const { item } = await insertItem(w.db, { type: 'series', title: 'Тьма', status: 'in_progress', source: 'tmdb:tv:9' }, IGOR);
  await Promise.all([IGOR, TANYA].map((u, i) => changeItem(w.db, item, (x) => ratingFields(x, u.name, 6 + i))));
  await w.tap({ message_id: 5, chat: { id: 101 } }, 'pg:1', 'pg:1', 'pg:1');
  const meta = parseMeta((await getItem(w.db, 1)).meta);
  assert.deepEqual(meta.ratings, { Игорь: 6, Таня: 7 });
  assert.equal(meta.progress.episode, 3);
  assert.ok(isLastEpisode({ seasons: 1, episodes: 8, progress: { episode: 8 } }));
  assert.ok(!isLastEpisode({ seasons: 2, episodes: 8, progress: { episode: 8 } }));
});

// ---------- списки ----------

test('a long list continues by button, and what is on the shelf is not added twice', async () => {
  const w = world();
  await insertItem(w.db, DUNE, TANYA);
  await w.say(['Дюна', ...Array.from({ length: 9 }, (_, i) => `Неизвестное ${i + 1}`)].join('\n'));
  assert.match(w.labels(w.last())[0], /уже есть.*Дюна/);
  await w.tap(w.last(), w.button(w.last(), /Добавить выбранное \(7\)/));
  await w.tap(w.last(), w.button(w.last(), /Дальше по списку: ещё 2/));
  await w.tap(w.last(), w.button(w.last(), /Добавить выбранное \(2\)/));
  assert.equal((await w.shelf()).length, 10);
  // Тот же список второй раз: всё уже на полке.
  await w.say('Неизвестное 1\nНеизвестное 2');
  assert.ok(w.button(w.last(), /Добавить выбранное \(0\)/));
});

// ---------- места, эмодзи, служебные сообщения ----------

test('Google Maps links and shared venues become places', async () => {
  assert.deepEqual(placeFromMapsUrl('https://www.google.com/maps/place/Chapter+One/@53.35,-6.26,17z/data=!3m1'), { title: 'Chapter One', address: null });
  assert.deepEqual(placeFromMapsUrl('https://maps.google.com/?q=Chapter+One,+18+Parnell+Sq,+Dublin'), { title: 'Chapter One', address: '18 Parnell Sq, Dublin' });
  assert.equal(placeFromMapsUrl('https://www.google.com/maps?q=53.35,-6.26'), null);
  assert.ok(!isMapsUrl('https://www.google.com/search?q=dune'));

  const w = world();
  await w.say('https://www.google.com/maps/place/Chapter+One/@53.35,-6.26,17z обязательно устрицы');
  await w.say(undefined, { venue: { title: 'Miyazaki', address: '1A Evergreen St, Cork', location: { latitude: 51.9, longitude: -8.4 } } });
  const [a, b] = [await getItem(w.db, 1), await getItem(w.db, 2)];
  assert.deepEqual([a.type, a.title, a.note], ['place', 'Chapter One', 'обязательно устрицы']);
  assert.deepEqual([b.type, b.title, parseMeta(b.meta).address], ['place', 'Miyazaki', '1A Evergreen St, Cork']);
});

test('trimming never cuts an emoji in half, and symbols alone find nothing', () => {
  for (let n = 2; n < 8; n++) assert.ok(trimTo('ab🔥🔥🔥🔥', n).isWellFormed(), String(n));
  assert.deepEqual(searchList([{ id: 1, type: 'movie', title: 'Дюна', meta: {} }], '???'), []);
  assert.equal(searchList([{ id: 1, type: 'movie', title: 'Дюна', meta: {} }], '').length, 1);
});

test('pinning a message or joining a chat gets no answer', async () => {
  const w = world();
  await w.say(undefined, { pinned_message: { message_id: 3 } });
  assert.ok(!w.calls.some((c) => c.method === 'sendMessage'));
});

// ---------- сайт ----------

test('site edits merge with a rating saved in between and say when the item is gone', async () => {
  const db = createTestDb();
  await insertItem(db, DUNE, IGOR);
  const initData = await signInitData({ user: JSON.stringify({ id: 101 }), auth_date: String(Math.floor(Date.now() / 1000)) }, ENV.TELEGRAM_BOT_TOKEN);
  const post = (body) => editApi({
    request: new Request('https://shelf.pages.dev/api/edit', { method: 'POST', headers: { 'X-Telegram-Init-Data': initData }, body: JSON.stringify(body) }),
    env: { ...ENV, DB: db }, waitUntil: () => {},
  });
  const first = await getItem(db, 1);
  await updateItem(db, 1, ratingFields(first, 'Таня', 6));
  assert.deepEqual(parseMeta((await changeItem(db, first, (x) => ratingFields(x, 'Игорь', 8))).meta).ratings, { Таня: 6, Игорь: 8 });
  assert.equal((await post({ id: 1, action: 'rate', value: 9 })).status, 200);
  await db.prepare('DELETE FROM items').run();
  assert.equal((await post({ id: 1, action: 'rate', value: 9 })).status, 404);
});
