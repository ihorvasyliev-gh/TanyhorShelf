import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TYPES, statusLabel, insertItem, cardText, cardKeyboard,
  searchItems, wantTypeCounts, pickRandomWant,
} from '../src/lib/items.js';
import { createTestDb } from './helpers.js';

test('video type labels, cardText deep links, and cardKeyboard actions work properly', () => {
  assert.equal(TYPES.video.one, 'Видео');
  assert.equal(statusLabel('video', 'want'), 'Хочу');
  assert.equal(statusLabel('video', 'in_progress'), 'Смотрим');
  assert.equal(statusLabel('video', 'done'), 'Посмотрено');

  const item = {
    id: 42,
    type: 'video',
    title: 'Stop Hating Our Youth | FIBE',
    status: 'want',
    rating: 9,
    url: 'https://youtu.be/hvuYbXEa_K4',
    poster_url: 'https://i.ytimg.com/vi/hvuYbXEa_K4/maxresdefault.jpg',
    meta: JSON.stringify({ author: 'ФАЙБ', site: 'YouTube', youtube_id: 'hvuYbXEa_K4', runtime: 47 }),
    source: 'youtube:hvuYbXEa_K4',
    added_by: 'Игорь',
  };

  const text = cardText(item);
  assert.match(text, /Stop Hating Our Youth \| FIBE/);
  assert.match(text, /ФАЙБ/);
  assert.match(text, /47\sмин/);
  assert.match(text, /⭐ 9\/10/);
  assert.match(text, /href="https:\/\/youtu\.be\/hvuYbXEa_K4">YouTube<\/a>/);

  const siteUrl = 'https://shelf.pages.dev/';
  const kb = cardKeyboard(item, 'main', { randomType: 'video', siteUrl });
  const callbacks = kb.inline_keyboard.flat().map((b) => b.callback_data);
  const open = (keyboard) => keyboard.inline_keyboard.flat().find((b) => /Открыть/.test(b.text));
  assert.equal(open(kb).web_app.url, 'https://shelf.pages.dev/?item=42', 'в личке полка открывается внутри Telegram');
  assert.equal(open(cardKeyboard(item, 'main', { siteUrl, isPrivate: false })).url, 'https://shelf.pages.dev/#item=42', 'в группе — ссылкой');
  assert.ok(callbacks.includes('mr:42'));
  assert.ok(cardKeyboard(item, 'more').inline_keyboard.flat().some((b) => b.callback_data === 'rf:42'));
  assert.ok(callbacks.includes('rv:42'));
  assert.ok(callbacks.includes('rd:video:42'));
  assert.ok(!callbacks.includes('pi:42'));
});

test('searchItems performs Cyrillic case-insensitive and ё/е-normalized search across fields', async () => {
  const db = createTestDb();
  try {
    const user = { id: 1, name: 'Игорь' };
    await insertItem(db, {
      type: 'movie',
      title: 'Ёжик в тумане',
      note: 'посмотреть под пледом',
      meta: { genres: ['мультфильм'] },
    }, user);
    await insertItem(db, {
      type: 'video',
      title: 'Stop Hating Our Youth | FIBE',
      meta: { author: 'ФАЙБ', site: 'YouTube' },
      source: 'youtube:hvuYbXEa_K4',
    }, user);

    const byYo = await searchItems(db, 'ежик');
    assert.equal(byYo.length, 1);
    assert.equal(byYo[0].title, 'Ёжик в тумане');

    const byNote = await searchItems(db, 'ПЛЕДОМ');
    assert.equal(byNote.length, 1);
    assert.equal(byNote[0].title, 'Ёжик в тумане');

    const byChannel = await searchItems(db, 'файб youth');
    assert.equal(byChannel.length, 1);
    assert.equal(byChannel[0].type, 'video');
  } finally {
    db.close();
  }
});

test('wantTypeCounts and pickRandomWant filter by status=want and avoid repeating excludeId', async () => {
  const db = createTestDb();
  try {
    const user = { id: 1, name: 'Игорь' };
    const { item: a } = await insertItem(db, { type: 'movie', title: 'Дюна', status: 'want' }, user);
    const { item: b } = await insertItem(db, { type: 'movie', title: 'Интерстеллар', status: 'want' }, user);
    await insertItem(db, { type: 'movie', title: 'Уже видели', status: 'done' }, user);
    await insertItem(db, { type: 'video', title: 'Ролик', status: 'want' }, user);

    const counts = await wantTypeCounts(db);
    assert.deepEqual(counts, { movie: 2, video: 1 });

    const first = await pickRandomWant(db, { type: 'movie', excludeId: a.id });
    assert.equal(first.total, 2);
    assert.equal(first.item.id, b.id);
  } finally {
    db.close();
  }
});
