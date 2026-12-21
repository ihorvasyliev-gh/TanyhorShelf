import test from 'node:test';
import assert from 'node:assert/strict';
import { handleUpdate } from '../src/lib/bot.js';
import { insertItem, getItem } from '../src/lib/items.js';
import { createTestDb, withMockFetch, jsonResponse, imageResponse } from './helpers.js';

const BASE_ENV = {
  TELEGRAM_BOT_TOKEN: 'test-token',
  ALLOWED_USERS: '101:Игорь, 202:Таня',
  TMDB_TOKEN: 'tmdb-test',
};

function makeMsg(text, id = 10) {
  return {
    message: {
      message_id: id,
      chat: { id: 101 },
      from: { id: 101 },
      text,
    },
  };
}

function makeCallback(data, message = { message_id: 50, chat: { id: 101 } }) {
  return {
    callback_query: {
      id: 'cq-1',
      from: { id: 101 },
      data,
      message,
    },
  };
}

test('sending a YouTube video saves it directly as video with oEmbed metadata and HD thumbnail', async () => {
  const db = createTestDb();
  const tgCalls = [];

  try {
    await withMockFetch(async (url, init) => {
      if (url.startsWith('https://api.telegram.org/')) {
        const method = url.split('/').pop();
        const body = JSON.parse(init.body || '{}');
        tgCalls.push({ method, body });
        return jsonResponse({ ok: true, result: { message_id: 100 + tgCalls.length } });
      }
      if (url.startsWith('https://www.youtube.com/oembed')) {
        return jsonResponse({
          title: 'Stop Hating Our Youth | FIBE',
          author_name: 'ФАЙБ',
          thumbnail_url: 'https://i.ytimg.com/vi/hvuYbXEa_K4/hqdefault.jpg',
        });
      }
      if (url === 'https://i.ytimg.com/vi/hvuYbXEa_K4/maxresdefault.jpg' && init.method === 'HEAD') {
        return imageResponse(new Uint8Array(0));
      }
      throw new Error(`unexpected fetch: ${url}`);
    }, async () => {
      await handleUpdate(
        makeMsg('https://youtu.be/hvuYbXEa_K4 глянуть вечером'),
        { ...BASE_ENV, DB: db },
        'https://shelf.pages.dev',
      );
    });

    const saved = await getItem(db, 1);
    assert.equal(saved.type, 'video');
    assert.equal(saved.title, 'Stop Hating Our Youth | FIBE');
    assert.equal(saved.note, 'глянуть вечером');
    assert.equal(saved.poster_url, 'https://i.ytimg.com/vi/hvuYbXEa_K4/maxresdefault.jpg');
    assert.equal(saved.source, 'youtube:hvuYbXEa_K4');

    const card = tgCalls.find((c) => c.method === 'sendPhoto');
    assert.ok(card, 'should send photo card with YouTube thumbnail');
    assert.match(card.body.caption, /Stop Hating Our Youth \| FIBE/);
    assert.match(card.body.caption, /ФАЙБ/);
    const keys = card.body.reply_markup.inline_keyboard.flat();
    assert.ok(keys.some((b) => b.web_app?.url === 'https://shelf.pages.dev/?item=1'), 'opens this item in the app');
    const cbs = keys.map((b) => b.callback_data);
    assert.ok(cbs.includes('rv:1'), 'video card should include recognize button');
    assert.ok(cbs.includes('mr:1'), 'refresh, type and others are under «Ещё»');
  } finally {
    db.close();
  }
});

test('refresh button (rf:) fixes an old broken youtu.be card in place and preserves user note & status', async () => {
  const db = createTestDb();
  const tgCalls = [];

  try {
    const { item } = await insertItem(db, {
      type: 'other',
      title: 'youtu.be',
      status: 'in_progress',
      note: 'моя заметка',
      url: 'https://youtu.be/hvuYbXEa_K4',
      meta: { site: 'youtu.be' },
      source: 'link:https://youtu.be/hvuYbXEa_K4',
    }, { id: 101, name: 'Игорь' });

    await withMockFetch(async (url, init) => {
      if (url.startsWith('https://api.telegram.org/')) {
        const method = url.split('/').pop();
        const body = JSON.parse(init.body || '{}');
        tgCalls.push({ method, body });
        return jsonResponse({ ok: true, result: { message_id: 200 } });
      }
      if (url.startsWith('https://www.youtube.com/oembed')) {
        return jsonResponse({ title: 'Stop Hating Our Youth | FIBE', author_name: 'ФАЙБ' });
      }
      if (url === 'https://i.ytimg.com/vi/hvuYbXEa_K4/maxresdefault.jpg' && init.method === 'HEAD') {
        return imageResponse(new Uint8Array(0));
      }
      throw new Error(`unexpected fetch: ${url}`);
    }, async () => {
      await handleUpdate(
        makeCallback(`rf:${item.id}`, { message_id: 77, chat: { id: 101 } }),
        { ...BASE_ENV, DB: db },
        'https://shelf.pages.dev',
      );
    });

    const fixed = await getItem(db, item.id);
    assert.equal(fixed.type, 'video');
    assert.equal(fixed.title, 'Stop Hating Our Youth | FIBE');
    assert.equal(fixed.status, 'in_progress');
    assert.equal(fixed.note, 'моя заметка');
    assert.equal(fixed.poster_url, 'https://i.ytimg.com/vi/hvuYbXEa_K4/maxresdefault.jpg');
    assert.equal(fixed.source, 'youtube:hvuYbXEa_K4');

    assert.ok(tgCalls.some((c) => c.method === 'deleteMessage' && c.body.message_id === 77));
    const card = tgCalls.find((c) => c.method === 'sendPhoto');
    assert.ok(card);
    assert.match(card.body.caption, /🔄 Обновлено/);
  } finally {
    db.close();
  }
});

test('blocked amazon.ie link offers Claude lookup button + slug title instead of saving raw host', async () => {
  const db = createTestDb();
  const tgCalls = [];

  try {
    await withMockFetch(async (url, init) => {
      if (url.startsWith('https://api.telegram.org/')) {
        const method = url.split('/').pop();
        const body = JSON.parse(init.body || '{}');
        tgCalls.push({ method, body });
        return jsonResponse({ ok: true, result: { message_id: 300 } });
      }
      if (url.includes('amazon.ie')) return new Response('Robot Check', { status: 503 });
      throw new Error(`unexpected fetch: ${url}`);
    }, async () => {
      await handleUpdate(
        makeMsg('https://www.amazon.ie/Sony-WH-1000XM5-Headphones/dp/B09XS7JWHH в подарок'),
        { ...BASE_ENV, ANTHROPIC_API_KEY: 'sk-test', DB: db },
        'https://shelf.pages.dev',
      );
    });

    // Не сохранил молча домен в базу, а показал выбор.
    assert.equal(await getItem(db, 1), null);
    const offer = tgCalls.find((c) => c.method === 'sendMessage' && c.body.reply_markup);
    assert.ok(offer);
    assert.match(offer.body.text, /Sony WH 1000XM5 Headphones/);
    const labels = offer.body.reply_markup.inline_keyboard.flat().map((b) => b.text);
    assert.ok(labels.includes('🔎 Найти данные через Claude'));
    assert.ok(labels.some((l) => l.includes('Добавить как есть')));
  } finally {
    db.close();
  }
});

test('recognize video button (rv:) replaces original video item when user picks TMDB candidate', async () => {
  const db = createTestDb();
  const tgCalls = [];

  try {
    const { item: vid } = await insertItem(db, {
      type: 'video',
      title: 'Dune Part Two Official Trailer',
      note: 'смотреть в IMAX',
      poster_url: 'https://i.ytimg.com/vi/Way9Dexny3w/maxresdefault.jpg',
      url: 'https://youtu.be/Way9Dexny3w',
      meta: { author: 'Warner Bros.', site: 'YouTube', youtube_id: 'Way9Dexny3w' },
      source: 'youtube:Way9Dexny3w',
    }, { id: 101, name: 'Игорь' });

    const env = {
      ...BASE_ENV,
      DB: db,
      AI: {
        async run() {
          return {
            response: JSON.stringify({
              type: 'movie',
              title: 'Dune: Part Two',
              year: 2024,
              confidence: 0.95,
              visible_text: 'DUNE PART TWO',
            }),
          };
        },
      },
    };

    let pickCallback = null;
    await withMockFetch(async (url, init) => {
      if (url.startsWith('https://api.telegram.org/')) {
        const method = url.split('/').pop();
        const body = JSON.parse(init.body || '{}');
        tgCalls.push({ method, body });
        if (method === 'editMessageText' && body.reply_markup) {
          const btn = body.reply_markup.inline_keyboard.flat().find((b) => /:0$/.test(b.callback_data || ''));
          if (btn) pickCallback = btn.callback_data;
        }
        return jsonResponse({ ok: true, result: { message_id: 400 + tgCalls.length } });
      }
      if (url === 'https://i.ytimg.com/vi/Way9Dexny3w/maxresdefault.jpg') {
        return imageResponse();
      }
      if (url.includes('/3/search/movie')) {
        return jsonResponse({ results: [{ id: 693134, title: 'Дюна: Часть вторая', release_date: '2024-02-27' }] });
      }
      if (url.includes('/3/movie/693134')) {
        return jsonResponse({
          id: 693134,
          title: 'Дюна: Часть вторая',
          original_title: 'Dune: Part Two',
          release_date: '2024-02-27',
          overview: 'Пол Атрейдес объединяется с фрименами.',
          poster_path: '/dune2.jpg',
          runtime: 166,
          vote_average: 8.2,
          genres: [{ id: 878, name: 'Фантастика' }],
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    }, async () => {
      await handleUpdate(makeCallback(`rv:${vid.id}`, { message_id: 88, chat: { id: 101 }, photo: [{}] }), env, 'https://shelf.pages.dev');
      assert.ok(pickCallback, 'should offer TMDB candidate button');
      await handleUpdate(makeCallback(pickCallback, { message_id: 402, chat: { id: 101 } }), env, 'https://shelf.pages.dev');
    });

    assert.equal(await getItem(db, vid.id), null, 'original video should be replaced/deleted');
    const movie = await getItem(db, 2);
    assert.equal(movie.type, 'movie');
    assert.equal(movie.title, 'Дюна: Часть вторая');
    assert.equal(movie.note, 'смотреть в IMAX', 'original note should carry over');
    assert.ok(tgCalls.some((c) => c.method === 'deleteMessage' && c.body.message_id === 88));
  } finally {
    db.close();
  }
});

test('/find and /random work end-to-end through handleUpdate', async () => {
  const db = createTestDb();
  const tgCalls = [];

  try {
    const user = { id: 101, name: 'Игорь' };
    await insertItem(db, { type: 'movie', title: 'Северные воды', status: 'want', note: 'холодный сериал' }, user);
    await insertItem(db, { type: 'video', title: 'Stop Hating Our Youth | FIBE', status: 'want', meta: { author: 'ФАЙБ' } }, user);

    await withMockFetch(async (url, init) => {
      if (url.startsWith('https://api.telegram.org/')) {
        const method = url.split('/').pop();
        const body = JSON.parse(init.body || '{}');
        tgCalls.push({ method, body });
        return jsonResponse({ ok: true, result: { message_id: 500 + tgCalls.length } });
      }
      throw new Error(`unexpected fetch: ${url}`);
    }, async () => {
      await handleUpdate(makeMsg('/find файб'), { ...BASE_ENV, DB: db }, 'https://shelf.pages.dev');
      await handleUpdate(makeMsg('/random видео'), { ...BASE_ENV, DB: db }, 'https://shelf.pages.dev');
    });

    const findMsg = tgCalls.find((c) => c.method === 'sendMessage' && /На полке \(1\)/.test(c.body.text));
    assert.ok(findMsg);
    assert.equal(findMsg.body.reply_markup.inline_keyboard[0][0].callback_data, 'op:2');

    const randMsg = tgCalls.find((c) => c.method === 'sendMessage' && /🎲 Выбор/.test(c.body.text));
    assert.ok(randMsg);
    assert.match(randMsg.body.text, /Stop Hating Our Youth \| FIBE/);
  } finally {
    db.close();
  }
});

test('YouTube Shorts runs Vision and falls back to saving real video metadata with note', async () => {
  const db = createTestDb();
  const tgCalls = [];

  try {
    const env = {
      ...BASE_ENV,
      DB: db,
      AI: {
        async run() {
          // Не узнал фильм — должен аккуратно сохранить сам Shorts как Видео с настоящим названием и заметкой.
          return { response: JSON.stringify({ type: 'unknown', title: '', confidence: 0, visible_text: '' }) };
        },
      },
    };

    await withMockFetch(async (url, init) => {
      if (url.startsWith('https://api.telegram.org/')) {
        const method = url.split('/').pop();
        const body = JSON.parse(init.body || '{}');
        tgCalls.push({ method, body });
        return jsonResponse({ ok: true, result: { message_id: 600 + tgCalls.length } });
      }
      if (url.startsWith('https://www.youtube.com/oembed')) {
        return jsonResponse({ title: 'Рецепт идеального рамена за 60 секунд', author_name: 'ChefTest' });
      }
      if (url === 'https://i.ytimg.com/vi/abc12345678/maxresdefault.jpg') {
        return imageResponse();
      }
      throw new Error(`unexpected fetch: ${url}`);
    }, async () => {
      await handleUpdate(
        makeMsg('https://youtube.com/shorts/abc12345678 попробовать на выходных'),
        env,
        'https://shelf.pages.dev',
      );
    });

    const saved = await getItem(db, 1);
    assert.equal(saved.type, 'video');
    assert.equal(saved.title, 'Рецепт идеального рамена за 60 секунд');
    assert.equal(saved.note, 'попробовать на выходных');
    assert.equal(saved.source, 'youtube:abc12345678');
    assert.equal(JSON.parse(saved.meta).is_short, true);
  } finally {
    db.close();
  }
});

