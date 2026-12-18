import test from 'node:test';
import assert from 'node:assert/strict';
import { handleUpdate } from '../src/lib/bot.js';
import { insertItem, getItem, cardKeyboard, cardText, parseMeta } from '../src/lib/items.js';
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
  const main = cardKeyboard(item).inline_keyboard;
  const confirm = cardKeyboard(item, 'confirm-delete').inline_keyboard;
  assert.equal(main.length, confirm.length, 'same number of rows');
  assert.deepEqual(confirm[0], main[0], 'status row unchanged');
  assert.equal(main[1].at(-1).callback_data, 'dl:7');
  assert.equal(confirm[1].at(-1).callback_data, 'dy:7', '«Да, удалить» on the right, where «Удалить» was');
  assert.equal(confirm[1][0].callback_data, 'v:7');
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

test('movies get a «Где смотреть» button; own link via button or reply wins', async () => {
  const db = createTestDb();
  const { item } = await insertItem(db, { type: 'series', title: 'Северные воды', original_title: 'The North Water' }, user);
  const cbs = cardKeyboard(item).inline_keyboard.flat().map((b) => b.callback_data);
  assert.ok(cbs.includes(`wl:${item.id}`));
  assert.ok(!cardKeyboard({ ...item, type: 'book' }).inline_keyboard.flat().some((b) => b.callback_data.startsWith('wl:')));

  // Кнопка → вопрос → ссылка следующим сообщением.
  let calls = await run(db, [cb(`wl:${item.id}`), msg('https://example.com/watch/north-water')]);
  let saved = await getItem(db, item.id);
  assert.equal(parseMeta(saved.meta).watch_url, 'https://example.com/watch/north-water');
  assert.match(cardText(saved, 'https://shelf.example'), /<a href="https:\/\/example\.com\/watch\/north-water">где смотреть<\/a>/);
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
