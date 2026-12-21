// Недельная сводка: разделы, ссылки на карточки, расписание и команда /digest.
import test from 'node:test';
import assert from 'node:assert/strict';
import { handleUpdate } from '../src/lib/bot.js';
import { insertItem, updateItem } from '../src/lib/items.js';
import { buildDigest, weeklyDigest, weekRange, ticketWhen, waitingFor, joinWords } from '../src/lib/digest.js';
import { kvGet, kvSet } from '../src/lib/kv.js';
import { createTestDb, withMockFetch, jsonResponse } from './helpers.js';

const ENV = { TELEGRAM_BOT_TOKEN: 'test-token', ALLOWED_USERS: '101:Игорь, 202:Таня' };
const SITE = 'https://shelf.pages.dev';
const IGOR = { id: 101, name: 'Игорь' };
const TANYA = { id: 202, name: 'Таня' };
// Воскресенье, 20 декабря 2026, 19:58 по Дублину (зимой Дублин = UTC).
const NOW = new Date('2026-12-20T19:58:00Z');
const ago = (days) => new Date(NOW - days * 86400_000).toISOString();

async function add(db, data, user, { created, done, ratings } = {}) {
  const { item } = await insertItem(db, { meta: {}, ...data }, user);
  const fields = { created_at: created ?? ago(1) };
  if (done !== undefined) {
    fields.status = 'done';
    fields.meta = JSON.stringify({ ...(data.meta || {}), done_at: ago(done), ...(ratings ? { ratings } : {}) });
  }
  return updateItem(db, item.id, fields);
}

/** Мок Telegram: getMe отдаёт имя бота (или ошибку), остальные вызовы записываются. */
async function withTelegram(fn, { username = 'shelf_bot' } = {}) {
  const calls = [];
  await withMockFetch(async (url, init) => {
    if (!url.startsWith('https://api.telegram.org/')) throw new Error(`unexpected fetch: ${url}`);
    const method = url.split('/').pop();
    calls.push({ method, body: JSON.parse(init.body || '{}') });
    if (method === 'getMe') return jsonResponse(username ? { ok: true, result: { username } } : { ok: false, description: 'nope' });
    if (method === 'getChatMember') return jsonResponse({ ok: true, result: { status: 'left' } });
    return jsonResponse({ ok: true, result: { message_id: 900 + calls.length } });
  }, fn);
  return calls;
}

test('digest helpers: week range, ticket day, waiting time, verbs', () => {
  assert.equal(weekRange('2026-12-14', '2026-12-20'), '14–20 декабря');
  assert.equal(weekRange('2026-12-28', '2027-01-03'), '28 декабря – 3 января');
  assert.equal(ticketWhen({ ticket_date: '2026-12-20', ticket_time: '21:00' }, '2026-12-20'), 'Сегодня, 21:00');
  assert.equal(ticketWhen({ ticket_date: '2026-12-21' }, '2026-12-20'), 'Завтра');
  assert.equal(ticketWhen({ ticket_date: '2026-12-23', ticket_time: '19:30' }, '2026-12-20'), 'Ср, 23 декабря, 19:30');
  assert.equal(waitingFor('2026-09-12T10:00:00Z', NOW), '3\u00a0месяца');
  assert.equal(waitingFor('2025-10-01T10:00:00Z', NOW), 'больше года');
  assert.equal(joinWords(['посмотрели']), 'посмотрели');
  assert.equal(joinWords(['посмотрели', 'прочитали', 'купили']), 'посмотрели, прочитали и купили');
});

test('digest: sections, links to cards, no duplicates between done and new', async () => {
  const db = createTestDb();
  try {
    const swap = await add(db, { type: 'series', title: 'Подмена', year: 2026 }, TANYA, { done: 1, ratings: { Таня: 8, Игорь: 7 } });
    const book = await add(db, { type: 'book', title: 'Проект <Аве Мария>', year: 2021 }, TANYA, { done: 2 });
    const doom = await add(db, {
      type: 'movie', title: 'Мстители: Доктор Дум', year: 2026,
      meta: { ticket_date: '2026-12-20', ticket_time: '21:00', venue: 'Arc Cinema' },
    }, IGOR);
    await add(db, { type: 'event', title: 'Shrek The Musical', meta: { date: '2027-07-22' } }, IGOR);
    await add(db, { type: 'movie', title: 'Утренний сеанс', year: 2026, meta: { ticket_date: '2026-12-20', ticket_time: '11:00' } }, IGOR, { created: ago(10) });
    const old = await add(db, { type: 'book', title: 'Мастер и Маргарита', year: 1967 }, TANYA, { created: '2026-09-12T10:00:00Z' });

    let digest;
    const calls = await withTelegram(async () => {
      digest = await buildDigest({ env: ENV, db, siteUrl: SITE }, NOW);
    });
    const { text, keyboard } = digest;

    assert.match(text, /^📚 <b>Неделя на полке<\/b>\n<i>14–20 декабря<\/i>/);
    assert.match(text, /✅ <b>Посмотрели и прочитали<\/b> · 2/);
    assert.match(text, new RegExp(`📺 <a href="https://t\\.me/shelf_bot\\?start=i_${swap.id}">Подмена</a> · 2026 · ⭐ Таня 8, Игорь 7`));
    assert.match(text, /Проект &lt;Аве Мария&gt;/, 'названия экранируются');
    assert.match(text, /🆕 <b>Новое на полке<\/b> · 2\n<blockquote>/);
    assert.match(text, /Shrek The Musical<\/a> · 22 июля 2027/);
    assert.equal(text.split(`start=i_${swap.id}"`).length - 1, 1, 'закрытое за неделю не повторяется в «Новом»');
    assert.match(text, /<i>Добавили за неделю: Игорь 2, Таня 2<\/i>/);
    assert.match(text, new RegExp(`🍿 <b>Сегодня, 21:00</b> — <a href="https://t\\.me/shelf_bot\\?start=i_${doom.id}">Мстители: Доктор Дум</a> · Arc\u00a0Cinema`));
    assert.doesNotMatch(text, /Утренний сеанс/, 'сегодняшний сеанс, который уже прошёл, не показываем');
    assert.match(text, new RegExp(`🕰️ <b>Давно ждёт</b>\n📚 <a href="https://t\\.me/shelf_bot\\?start=i_${old.id}">Мастер и Маргарита</a> · 1967 · ждёт 3\u00a0месяца`));
    assert.doesNotMatch(text, /\/i_\d/, 'команды /i_N больше не нужны: названия — ссылки');
    assert.ok(book);
    assert.deepEqual(keyboard, { inline_keyboard: [[{ text: '📚 Открыть полку', web_app: { url: SITE } }]] });

    // Имя бота запоминается: второй раз getMe не нужен.
    assert.equal(calls.filter((c) => c.method === 'getMe').length, 1);
    assert.equal(await kvGet(db, 'bot_username'), 'shelf_bot');
    const again = await withTelegram(() => buildDigest({ env: ENV, db, siteUrl: SITE }, NOW));
    assert.equal(again.filter((c) => c.method === 'getMe').length, 0);
  } finally {
    db.close();
  }
});

test('digest: long list folds into an expandable quote; without bot name links go to the site', async () => {
  const db = createTestDb();
  try {
    for (let i = 1; i <= 18; i++) await add(db, { type: 'movie', title: `Фильм ${i}`, year: 2000 + i }, IGOR);
    let digest;
    await withTelegram(async () => {
      digest = await buildDigest({ env: ENV, db, siteUrl: SITE }, NOW);
    }, { username: null });
    assert.match(digest.text, /🆕 <b>Новое на полке<\/b> · 18\n<blockquote expandable>/);
    assert.match(digest.text, /<a href="https:\/\/shelf\.pages\.dev\/#item=\d+">Фильм 18<\/a>/);
    assert.match(digest.text, /<a href="https:\/\/shelf\.pages\.dev">и ещё 3 на сайте<\/a><\/blockquote>/);
    assert.equal((digest.text.match(/🎬/g) || []).length, 15);

    // Ни имени бота, ни сайта: остаётся команда /i_N в конце строки.
    const bare = createTestDb();
    try {
      const it = await add(bare, { type: 'movie', title: 'Дюна', year: 2021 }, IGOR);
      let plain;
      await withTelegram(async () => {
        plain = await buildDigest({ env: ENV, db: bare, siteUrl: '' }, NOW);
      }, { username: null });
      assert.match(plain.text, new RegExp(`🎬 Дюна · 2021  /i_${it.id}`));
      assert.equal(plain.keyboard, undefined);
    } finally {
      bare.close();
    }
  } finally {
    db.close();
  }
});

test('weeklyDigest: Sunday evening, once a week, nothing on an empty week', async () => {
  const db = createTestDb();
  try {
    const ctx = { env: ENV, db, siteUrl: SITE, users: new Map([[101, 'Игорь'], [202, 'Таня']]) };
    const calls = await withTelegram(async () => {
      assert.equal(await weeklyDigest(ctx, new Date('2026-12-19T19:00:00Z')), false, 'суббота');
      assert.equal(await weeklyDigest(ctx, new Date('2026-12-20T17:30:00Z')), false, 'воскресенье до 18:00');
      assert.equal(await weeklyDigest(ctx, NOW), false, 'пустая неделя');
    });
    assert.equal(calls.length, 0);

    await kvSet(db, 'digest_week', null); // пустая неделя тоже засчитывается: сбрасываем для проверки
    await add(db, { type: 'movie', title: 'Дюна', year: 2021 }, IGOR);
    const sent = await withTelegram(async () => {
      assert.equal(await weeklyDigest(ctx, NOW), true);
      assert.equal(await weeklyDigest(ctx, new Date('2026-12-20T21:07:00Z')), false, 'второй раз за неделю не шлём');
    });
    const messages = sent.filter((c) => c.method === 'sendMessage');
    assert.deepEqual(messages.map((c) => c.body.chat_id), [101, 202]);
    assert.equal(messages[0].body.parse_mode, 'HTML');
    assert.ok(messages[0].body.reply_markup.inline_keyboard[0][0].web_app);
  } finally {
    db.close();
  }
});

test('bot: /digest sends the digest now, t.me/<bot>?start=i_N opens the card', async () => {
  const db = createTestDb();
  try {
    const dune = await add(db, { type: 'movie', title: 'Дюна', year: 2021 }, IGOR, { created: new Date(Date.now() - 86400_000).toISOString() });
    const msg = (text) => ({ message: { message_id: 10, chat: { id: 101, type: 'private' }, from: { id: 101 }, text } });
    const calls = await withTelegram(async () => {
      await handleUpdate(msg('/digest'), { ...ENV, DB: db }, SITE);
      await handleUpdate(msg(`/start i_${dune.id}`), { ...ENV, DB: db }, SITE);
      await handleUpdate(msg('/start i_99999'), { ...ENV, DB: db }, SITE);
    });
    const texts = calls.filter((c) => c.method === 'sendMessage').map((c) => c.body.text);
    assert.match(texts[0], /Неделя на полке[\s\S]*Дюна/);
    assert.match(texts[1], /<b>Дюна<\/b>\n🎬 Фильм · 2021/, 'карточка записи');
    assert.equal(texts[2], 'Такой записи уже нет.');
    assert.ok(!texts.some((t) => /Кнопка «📋 Меню»/.test(t)), 'ссылка на запись не показывает меню');
  } finally {
    db.close();
  }
});
