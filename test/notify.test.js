import test from 'node:test';
import assert from 'node:assert/strict';
import { handleUpdate } from '../src/lib/bot.js';
import { createTestDb, withMockFetch, jsonResponse, imageResponse } from './helpers.js';

const ENV = {
  TELEGRAM_BOT_TOKEN: 'test-token',
  ALLOWED_USERS: '101:Игорь, 202:Таня',
  TMDB_TOKEN: 'tmdb-test',
};

function fromTanya(text, chat = { id: 202, type: 'private' }) {
  return { message: { message_id: 10, chat, from: { id: 202 }, text } };
}

async function run(db, update, env = {}, { member = false } = {}) {
  const calls = [];
  await withMockFetch(async (url, init) => {
    if (url.startsWith('https://api.telegram.org/')) {
      const method = url.split('/').pop();
      calls.push({ method, body: JSON.parse(init.body || '{}') });
      if (method === 'getChatMember') return jsonResponse({ ok: true, result: { status: member ? 'member' : 'left' } });
      return jsonResponse({ ok: true, result: { message_id: 100 + calls.length } });
    }
    if (url.startsWith('https://www.youtube.com/oembed')) {
      return jsonResponse({ title: 'Ролик', author_name: 'Канал', thumbnail_url: 'https://i.ytimg.com/vi/hvuYbXEa_K4/hqdefault.jpg' });
    }
    if (url.includes('i.ytimg.com')) return imageResponse(new Uint8Array(0));
    throw new Error(`unexpected fetch: ${url}`);
  }, () => handleUpdate(update, { ...ENV, ...env, DB: db }, 'https://shelf.pages.dev'));
  return calls;
}

const cardsTo = (calls, id) => calls.filter((c) => ['sendPhoto', 'sendMessage'].includes(c.method) && c.body.chat_id === id);

test('when Таня adds something, Игорь gets the card with her name', async () => {
  const db = createTestDb();
  try {
    const calls = await run(db, fromTanya('https://youtu.be/hvuYbXEa_K4'));
    assert.equal(cardsTo(calls, 202).length, 1, 'Таня sees her own card once');
    const [note] = cardsTo(calls, 101);
    assert.ok(note, 'Игорь should be notified');
    assert.match(note.body.caption || note.body.text, /Таня<\/b> — новое на полке/);
    assert.match(note.body.caption || note.body.text, /Ролик/);

    // Повтор той же ссылки — дубликат, второй раз не уведомляем.
    const again = await run(db, fromTanya('https://youtu.be/hvuYbXEa_K4'));
    assert.equal(cardsTo(again, 101).length, 0);
  } finally {
    db.close();
  }
});

test('no notification when it is switched off or the other person is in the same group', async () => {
  let db = createTestDb();
  try {
    const off = await run(db, fromTanya('https://youtu.be/hvuYbXEa_K4'), { NOTIFY_NEW_ITEMS: 'off' });
    assert.equal(cardsTo(off, 101).length, 0);
  } finally {
    db.close();
  }
  db = createTestDb();
  try {
    const group = await run(db, fromTanya('https://youtu.be/hvuYbXEa_K4', { id: -500, type: 'group' }), {}, { member: true });
    assert.equal(cardsTo(group, -500).length, 1);
    assert.equal(cardsTo(group, 101).length, 0, 'Игорь is in the group, no DM');
  } finally {
    db.close();
  }
});
