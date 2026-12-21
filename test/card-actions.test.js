import test from 'node:test';
import assert from 'node:assert/strict';
import { handleUpdate } from '../src/lib/bot.js';
import { insertItem, getItem, removeItem, cleanImages, cardKeyboard, parseMeta } from '../src/lib/items.js';
import { createTestDb, withMockFetch, jsonResponse } from './helpers.js';

const ENV = { TELEGRAM_BOT_TOKEN: 't', ALLOWED_USERS: '101:Игорь, 202:Таня' };
const user = { id: 101, name: 'Игорь' };

function cb(data, message = { message_id: 50, chat: { id: 101 } }) {
  return { callback_query: { id: 'cq', from: { id: 101 }, data, message } };
}
function msg(text, extra = {}) {
  return { message: { message_id: 10, chat: { id: 101 }, from: { id: 101 }, text, ...extra } };
}

async function run(db, updates) {
  const calls = [];
  await withMockFetch(async (url, init) => {
    if (url.startsWith('https://api.telegram.org/')) {
      calls.push({ method: url.split('/').pop(), body: JSON.parse(init.body || '{}') });
      return jsonResponse({ ok: true, result: { message_id: 200 + calls.length } });
    }
    throw new Error(`unexpected fetch: ${url}`);
  }, async () => {
    for (const u of updates) await handleUpdate(u, { ...ENV, DB: db }, 'https://shelf.example');
  });
  return calls;
}

test('delete confirmation sits exactly where the delete button was', () => {
  const item = { id: 7, type: 'video', title: 'X', status: 'want', url: 'https://youtu.be/x', source: 'youtube:abcdefghijk' };
  const main = cardKeyboard(item, 'main', { siteUrl: 'https://shelf.example' }).inline_keyboard;
  const confirm = cardKeyboard(item, 'confirm-delete', { siteUrl: 'https://shelf.example' }).inline_keyboard;
  assert.equal(main.length, confirm.length, 'same number of rows');
  assert.deepEqual(confirm.slice(0, -1), main.slice(0, -1), 'other rows unchanged');
  assert.equal(main.at(-1).at(-1).callback_data, 'dl:7');
  assert.equal(confirm.at(-1).at(-1).callback_data, 'dy:7', '«Да, удалить» on the right, where «Удалить» was');
  assert.equal(confirm.at(-1)[0].callback_data, 'v:7');
});

test('delete confirmation keeps the layout of old cards and extra rows, and cancel brings the tools back', async () => {
  const db = createTestDb();
  const { item } = await insertItem(db, { type: 'movie', title: 'Дюна' }, user);
  // Карточка, отправленная до обновления: «Удалить» во втором ряду, снизу ряды сценария.
  const old = [
    [{ text: '● Хочу', callback_data: `st:${item.id}:want` }],
    [{ text: '🏷 Тип', callback_data: `tm:${item.id}` }, { text: '🗑 Удалить', callback_data: `dl:${item.id}` }],
    [{ text: '📺 Где смотреть', callback_data: `wl:${item.id}` }],
    [{ text: '🎲 Другой вариант', callback_data: `rd:movie:${item.id}` }],
  ];
  const message = { message_id: 50, chat: { id: 101 }, reply_markup: { inline_keyboard: old } };
  let [, edit] = await run(db, [cb(`dl:${item.id}`, message)]);
  let rows = edit.body.reply_markup.inline_keyboard;
  assert.equal(rows.length, old.length);
  assert.equal(rows[1].at(-1).callback_data, `dy:${item.id}`);
  assert.deepEqual([rows[0], rows[2], rows[3]], [old[0], old[2], old[3]]);

  [, edit] = await run(db, [cb(`v:${item.id}`, { ...message, reply_markup: { inline_keyboard: rows } })]);
  rows = edit.body.reply_markup.inline_keyboard;
  assert.equal(rows[1].at(-1).callback_data, `dl:${item.id}`);
  assert.deepEqual(rows[3], old[3]);
});

test('a deleted item can be put back with everything it had', async () => {
  const db = createTestDb();
  const { item } = await insertItem(db, { type: 'movie', title: 'Дюна', note: 'в IMAX', source: 'tmdb:movie:1', meta: { ratings: { Таня: 9 } } }, user);
  const calls = await run(db, [cb(`dy:${item.id}`)]);
  assert.equal(await getItem(db, item.id), null);
  const undo = calls.at(-1).body.reply_markup.inline_keyboard[0][0].callback_data;
  assert.match(undo, /^un:\d+$/);
  const back = await run(db, [cb(undo)]);
  assert.deepEqual(await getItem(db, item.id), item);
  assert.match(back.at(-1).body.text, /<b>Дюна<\/b>/);
  assert.match((await run(db, [cb(undo)]))[0].body.text, /не получится/, 'второй раз возвращать нечего');
});

test('pictures of deleted items stay while they can be put back', async () => {
  const db = createTestDb();
  const { item } = await insertItem(db, { type: 'movie', title: 'Дюна' }, user);
  const left = () => db.sqlite.prepare('SELECT COUNT(*) AS n FROM images').get().n;
  db.sqlite.prepare("INSERT INTO images (item_id, mime, data) VALUES (?, 'image/png', x'00')").run(item.id);
  await cleanImages(db);
  assert.equal(left(), 1, 'запись на полке');
  await removeItem(db, item);
  await cleanImages(db);
  assert.equal(left(), 1, 'ещё можно вернуть');
  db.sqlite.exec("UPDATE pending SET created_at = '2020-01-01T00:00:00Z'");
  await cleanImages(db);
  assert.equal(left(), 0);
});

test('if Telegram rejects a link button, the card still arrives without links', async () => {
  const db = createTestDb();
  const { item } = await insertItem(db, { type: 'movie', title: 'Дюна' }, user);
  const sent = [];
  await withMockFetch(async (url, init) => {
    const body = JSON.parse(init.body || '{}');
    const keys = body.reply_markup?.inline_keyboard?.flat() || [];
    if (url.endsWith('/sendMessage')) sent.push(keys);
    return keys.some((b) => b.url || b.web_app)
      ? jsonResponse({ ok: false, description: 'Bad Request: BUTTON_URL_INVALID' }, 400)
      : jsonResponse({ ok: true, result: { message_id: 1 } });
  }, () => handleUpdate(cb(`op:${item.id}`), { ...ENV, DB: db }, 'https://shelf.example'));
  assert.equal(sent.length, 2);
  assert.ok(sent[1].every((b) => b.callback_data) && sent[1].some((b) => b.callback_data === `dl:${item.id}`));
});

test('tapping the already-selected status still answers', async () => {
  const db = createTestDb();
  const { item } = await insertItem(db, { type: 'movie', title: 'Дюна' }, user);
  const calls = await run(db, [cb(`st:${item.id}:want`)]);
  const ans = calls.find((c) => c.method === 'answerCallbackQuery');
  assert.match(ans.body.text, /Уже/);
});

test('delete → confirm removes the item', async () => {
  const db = createTestDb();
  const { item } = await insertItem(db, { type: 'movie', title: 'Дюна' }, user);
  await run(db, [cb(`dl:${item.id}`), cb(`dy:${item.id}`)]);
  assert.equal(await getItem(db, item.id), null);
});

test('movies get «Своя ссылка» under «Ещё»; own link via button or reply wins', async () => {
  const db = createTestDb();
  const { item } = await insertItem(db, { type: 'series', title: 'Северные воды', original_title: 'The North Water' }, user);
  const more = (it) => cardKeyboard(it, 'more').inline_keyboard.flat().map((b) => b.callback_data);
  const watch = (it) => cardKeyboard(it).inline_keyboard.flat().find((b) => b.text === '📺 Где смотреть')?.url;
  assert.ok(more(item).includes(`wl:${item.id}`));
  assert.ok(!more({ ...item, type: 'book' }).includes(`wl:${item.id}`));
  assert.match(watch(item), /justwatch\.com/);

  // Кнопка → вопрос → ссылка следующим сообщением.
  let calls = await run(db, [cb(`wl:${item.id}`), msg('https://example.com/watch/north-water')]);
  let saved = await getItem(db, item.id);
  assert.equal(parseMeta(saved.meta).watch_url, 'https://example.com/watch/north-water');
  assert.equal(watch(saved), 'https://example.com/watch/north-water');
  assert.ok(calls.some((c) => c.method === 'deleteMessage'), 'question message is removed');
  assert.ok(calls.some((c) => c.method === 'sendMessage' && /сохранена/.test(c.body.text)));
  assert.equal(await getItem(db, 2), null, 'link was not added as a new item');

  // Ответом на карточку.
  const card = { message_id: 60, chat: { id: 101 }, reply_markup: cardKeyboard(saved) };
  await run(db, [msg('https://example.org/other', { reply_to_message: card })]);
  saved = await getItem(db, item.id);
  assert.equal(parseMeta(saved.meta).watch_url, 'https://example.org/other');
  assert.equal(saved.note, null, 'link reply is not stored as a note');
});

test('a link hidden under text (text_link) is accepted as «где смотреть»', async () => {
  const db = createTestDb();
  const { item } = await insertItem(db, { type: 'movie', title: 'Ведьмин лес' }, user);
  const label = 'Смотреть мультфильм Ведьмин лес онлайн';
  const entities = [{ type: 'text_link', offset: 0, length: label.length, url: 'https://example.net/films/123-wild-wood.html' }];

  await run(db, [cb(`wl:${item.id}`), msg(label, { entities })]);
  let saved = await getItem(db, item.id);
  assert.equal(parseMeta(saved.meta).watch_url, 'https://example.net/films/123-wild-wood.html');
  assert.equal(await getItem(db, 2), null, 'nothing new was added');

  const card = { message_id: 61, chat: { id: 101 }, reply_markup: cardKeyboard(saved) };
  const other = [{ ...entities[0], url: 'https://example.net/films/other.html' }];
  await run(db, [msg(label, { entities: other, reply_to_message: card })]);
  saved = await getItem(db, item.id);
  assert.equal(parseMeta(saved.meta).watch_url, 'https://example.net/films/other.html');
  assert.equal(saved.note, null);
});
