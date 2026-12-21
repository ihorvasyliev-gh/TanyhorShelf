// Приложение в Telegram: добавление, билеты, тип, удаление с возвратом и календарь. И экраны бота.
import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestPost as editApi } from '../functions/api/edit.js';
import { onRequestGet as searchApi } from '../functions/api/search.js';
import { onRequestGet as icsApi } from '../functions/api/ics.js';
import { handleUpdate } from '../src/lib/bot.js';
import { insertItem, getItem, updateItem, listItems, parseMeta, cardText, fitCardText } from '../src/lib/items.js';
import { signInitData } from '../src/lib/webapp.js';
import { splitType } from '../src/lib/intent.js';
import { today } from '../public/lib/catalog.js';
import { HELP, HELP_TOPICS } from '../src/lib/help.js';
import { createTestDb, withMockFetch, jsonResponse } from './helpers.js';

const TOKEN = 'test-token';
const IGOR = { id: 101, name: 'Игорь' };
const SITE = 'https://shelf.pages.dev';
const DUNE = { id: 438631, media_type: 'movie', title: 'Дюна', original_title: 'Dune', release_date: '2021-09-15', popularity: 90, poster_path: '/a.jpg' };

/** Среда с моками: calls — вызовы Telegram; api — запрос к /api/edit от имени from. */
async function app(fn, { from = 101 } = {}) {
  const db = createTestDb();
  const env = { DB: db, TELEGRAM_BOT_TOKEN: TOKEN, ALLOWED_USERS: '101:Игорь, 202:Таня', TMDB_TOKEN: 'x' };
  const init = await signInitData({ user: JSON.stringify({ id: from }), auth_date: String(Math.floor(Date.now() / 1000)) }, TOKEN);
  const calls = [];
  const post = async (body) => {
    const later = [];
    const res = await editApi({
      env,
      request: new Request(`${SITE}/api/edit`, { method: 'POST', headers: { 'X-Telegram-Init-Data': init }, body: JSON.stringify(body) }),
      waitUntil: (p) => later.push(p),
    });
    await Promise.all(later);
    return { status: res.status, ...(await res.json()) };
  };
  const search = async (q, headers = { 'X-Telegram-Init-Data': init }) => {
    const res = await searchApi({ env, request: new Request(`${SITE}/api/search?q=${encodeURIComponent(q)}`, { headers }) });
    return { status: res.status, ...(await res.json()) };
  };
  const bot = (update) => handleUpdate(update, env, SITE);
  try {
    await withMockFetch(async (url, req) => {
      if (url.startsWith('https://api.telegram.org/')) {
        calls.push({ method: url.split('/').pop(), body: JSON.parse(req.body || '{}') });
        return jsonResponse({ ok: true, result: { message_id: calls.length } });
      }
      if (url.includes('/movie/438631')) return jsonResponse({ ...DUNE, runtime: 155, genres: [{ name: 'фантастика' }] });
      if (url.includes('themoviedb.org') && url.includes('/search/')) return jsonResponse({ results: [DUNE] });
      if (url.includes('wikipedia.org')) return jsonResponse({ query: { pages: {} } });
      return jsonResponse({ items: [], results: [] });
    }, () => fn({ db, env, calls, post, search, bot }));
  } finally {
    db.close();
  }
}

const msg = (text, chat = { id: 101, type: 'private' }) => ({ message: { message_id: 1, chat, from: { id: 101 }, text } });
const cb = (data) => ({ callback_query: { id: 'q', from: { id: 101 }, data, message: { message_id: 1, chat: { id: 101 } } } });
const keys = (call) => call.body.reply_markup.inline_keyboard.flat();

test('app: search needs Telegram, finds catalogue options and offers to add the text as is', () => app(async ({ search, post, db, calls }) => {
  assert.equal((await search('дюна', {})).status, 403);
  const { results } = await search('фильм дюна');
  assert.deepEqual(results.map((r) => [r.kind, r.title, r.on_shelf ?? null]), [['tmdb', 'Дюна', null], ['raw', 'дюна', null]]);
  assert.equal(results[1].type, 'movie', 'слово «фильм» становится типом');

  const added = await post({ action: 'add', value: results[0].pick });
  assert.equal(added.status, 200);
  assert.equal(added.item.meta.runtime, 155);
  assert.equal(added.item.added_by, 'Игорь');
  assert.deepEqual(calls.filter((c) => /^send/.test(c.method)).map((c) => c.body.chat_id), [202], 'узнаёт только второй');

  assert.equal((await post({ action: 'add', value: results[0].pick })).duplicate, true);
  assert.equal((await search('дюна')).results[0].on_shelf, added.item.id);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM items').first()).n, 1);
  assert.equal((await post({ action: 'add', value: { kind: 'tmdb', media: '../x', id: 1 } })).status, 422);
}));

test('app: ticket, type, delete and restore', () => app(async ({ post, db, env }) => {
  const { item } = await insertItem(db, { type: 'movie', title: 'Дюна; часть 3', year: 2026 }, IGOR);
  const id = item.id;
  assert.equal((await post({ id, action: 'ticket', value: { date: '2026-13-40' } })).status, 400);
  let res = await post({ id, action: 'ticket', value: { date: '2026-12-24', time: '19:30', venue: 'Omniplex' } });
  assert.deepEqual([res.item.meta.ticket_date, res.item.meta.ticket_time, res.item.meta.venue], ['2026-12-24', '19:30', 'Omniplex']);
  assert.equal(res.item.status, 'want', 'у фильма билет не меняет статус');

  const ics = await icsApi({ env, request: new Request(`${SITE}/api/ics?item=${id}`) });
  assert.match(ics.headers.get('Content-Type'), /text\/calendar/);
  const text = await ics.text();
  assert.match(text, /DTSTART;TZID=Europe\/Dublin:20261224T193000/);
  assert.match(text, /SUMMARY:Кино: Дюна\\; часть 3/);

  res = await post({ id, action: 'ticket', value: null });
  assert.equal(res.item.meta.ticket_date, undefined);
  assert.equal((await icsApi({ env, request: new Request(`${SITE}/api/ics?item=${id}`) })).status, 404);

  assert.equal((await post({ id, action: 'type', value: 'anime' })).item.type, 'anime');
  assert.equal((await post({ id, action: 'type', value: 'nope' })).status, 400);

  const gone = await post({ id, action: 'delete' });
  assert.equal(await getItem(db, id), null);
  assert.equal((await post({ action: 'restore', value: gone.undo })).item.id, id);
  assert.equal((await post({ action: 'restore', value: gone.undo })).status, 410);
}));

test('events: having a ticket is the «Есть билеты» status', () => app(async ({ post, db }) => {
  const { item } = await insertItem(db, { type: 'event', title: 'Hozier', meta: { venue: '3Arena' } }, IGOR);
  let res = await post({ id: item.id, action: 'ticket', value: { date: '2027-07-25', venue: '3Arena' } });
  assert.equal(res.item.status, 'in_progress');
  res = await post({ id: item.id, action: 'ticket', value: null });
  assert.equal(res.item.status, 'want');
}));

test('bot menu shows what is on now, the nearest ticket and only filled categories', () => app(async ({ db, bot, calls }) => {
  const dark = (await insertItem(db, { type: 'series', title: 'Тьма', status: 'in_progress', meta: { progress: { season: 2, episode: 5 } } }, IGOR)).item;
  await insertItem(db, { type: 'movie', title: 'Дюна', meta: { ticket_date: today(), ticket_time: '23:59' } }, IGOR);
  await insertItem(db, { type: 'book', title: 'Голем', status: 'done' }, IGOR);
  await bot(msg('/menu'));
  const menu = calls.at(-1);
  assert.match(menu.body.text, /Сейчас: Тьма \(2 сезон, 5 серия\)/);
  assert.match(menu.body.text, /Скоро: Дюна, сегодня/);
  const labels = keys(menu).map((b) => b.text);
  assert.ok(labels.includes('📺 Сериалы · 1') && labels.includes('📚 Книги'), labels.join());
  assert.ok(!labels.some((l) => /Игры/.test(l)), 'пустых категорий нет');
  assert.equal(keys(menu)[0].web_app.url, SITE);

  // В группе web_app-кнопки запрещены: там обычная ссылка.
  await bot(msg('/menu', { id: -5, type: 'group' }));
  assert.equal(keys(calls.at(-1))[0].web_app, undefined);
  assert.equal(new URL(keys(calls.at(-1))[0].url).origin, SITE);
  await bot(cb(`op:${dark.id}`));
  assert.ok(keys(calls.at(-1)).some((b) => b.callback_data === `pg:${dark.id}`), '«➕ Серия» на карточке');
}));

test('bot help: a short screen with topics', () => app(async ({ bot, calls }) => {
  await bot(msg('/help'));
  assert.equal(calls.at(-1).body.text, HELP);
  assert.ok(HELP.length < 700);
  const topics = keys(calls.at(-1)).map((b) => b.callback_data).filter((d) => /^mn:h:/.test(d));
  assert.equal(topics.length, Object.keys(HELP_TOPICS).length);
  for (const t of topics) {
    await bot(cb(t));
    assert.equal(calls.at(-1).body.text, HELP_TOPICS[t.split(':')[2]].text);
  }
}));

test('lists put finished things last', () => app(async ({ db }) => {
  for (const [title, status] of [['Старое', 'want'], ['Новое', 'want'], ['Готовое', 'done']]) await insertItem(db, { type: 'movie', title, status }, IGOR);
  assert.deepEqual((await listItems(db)).map((i) => i.title), ['Новое', 'Старое', 'Готовое']);
}));

test('card text is short and always fits a photo caption', async () => {
  const db = createTestDb();
  const { item } = await insertItem(db, {
    type: 'movie', title: 'Дюна & Ко', original_title: 'Dune', year: 2021, note: 'н'.repeat(500), description: 'о'.repeat(1900), url: 'https://www.themoviedb.org/movie/1',
    meta: { runtime: 155, genres: ['фантастика'], tmdb_rating: 7.8, ratings: { Игорь: 8 }, wants: ['Таня'] },
  }, IGOR);
  const text = cardText({ ...item, note: null });
  assert.match(text, /^<b>Дюна &amp; Ко<\/b>\n<i>Dune<\/i>\n🎬 Фильм · 2021 · 2\sч 35\sмин\nфантастика · TMDB 7.8\n/);
  assert.match(text, /👍 Хотят: Игорь, Таня · ⭐ Игорь 8/);
  assert.match(text, /<blockquote expandable>/);
  assert.doesNotMatch(text, /\(а\)/, 'без «добавил(а)»');
  const plain = (s) => s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&');
  assert.ok(plain(fitCardText(item, { header: '✅ Добавлено' })).length <= 1024);
  assert.match(fitCardText(item), /н{500}/, 'сначала сокращается описание, а не заметка');
  const done = await updateItem(db, item.id, { status: 'done', type: 'video', description: 'Смотри: https://x.y/z\nПро дюны', meta: JSON.stringify({ ...parseMeta(item.meta) }) });
  assert.match(cardText(done), /✅ Посмотрено · ⭐ Игорь 8/);
  assert.doesNotMatch(cardText(done), /x\.y/, 'ссылки из описаний роликов не показываем');
  db.close();
});

test('type words at the start of a query', () => {
  assert.deepEqual(splitType('книга Мастер и Маргарита'), { forced: 'book', query: 'Мастер и Маргарита' });
  assert.deepEqual(splitType('Дюна'), { forced: null, query: 'Дюна' });
});
