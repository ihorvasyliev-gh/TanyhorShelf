// Кэш промптов Claude: проверяем, что в запросах к API стоят отметки кэша там, где нужно.
import test from 'node:test';
import assert from 'node:assert/strict';
import { withMockFetch } from './helpers.js';
import { recognizeText, recognizeImage, searchEvents, pickFromShelf } from '../src/lib/vision.js';

const ENV = { ANTHROPIC_API_KEY: 'sk-test' };

function apiMock(replyText, usage = {}) {
  const calls = [];
  const handler = async (url, init) => {
    assert.ok(url.includes('/v1/messages'), url);
    calls.push(JSON.parse(init.body));
    return new Response(JSON.stringify({
      id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5',
      content: [{ type: 'text', text: replyText }], stop_reason: 'end_turn', stop_details: null,
      usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 600, cache_creation_input_tokens: 0, ...usage },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { calls, handler };
}

const GUESS = JSON.stringify({
  candidates: [{ type: 'movie', title: 'Дюна', original_title: 'Dune', year: 2021, author: '', price: '', store: '' }],
  confidence: 0.9, visible_text: '', is_list: false,
});

function quietly(fn) {
  const orig = console.log;
  const lines = [];
  console.log = (...a) => lines.push(a.join(' '));
  return fn().finally(() => { console.log = orig; }).then((r) => ({ r, lines }));
}

test('описание словами: инструкции в кэшируемом system, в сообщении только текст пользователя', async () => {
  const { calls, handler } = apiMock(GUESS);
  const { r, lines } = await quietly(() => withMockFetch(handler, () => recognizeText(ENV, 'фильм про пустыню и червей')));
  assert.equal(r.title, 'Дюна');
  const body = calls[0];
  assert.equal(body.system.length, 1);
  assert.deepEqual(body.system[0].cache_control, { type: 'ephemeral' });
  assert.match(body.system[0].text, /Identify the specific movies/);
  const userText = body.messages[0].content.map((b) => b.text).join('');
  assert.match(userText, /фильм про пустыню и червей/);
  assert.doesNotMatch(userText, /Identify the specific movies/);
  assert.equal(body.cache_control, undefined, 'без автокэша: хвост запроса уникальный');
  assert.ok(lines.some((l) => /claude text .*cache_read=600/.test(l)), lines.join('\n'));
});

test('скриншот: system одинаковый для любых картинок и подписей', async () => {
  const { calls, handler } = apiMock(GUESS);
  const bytes = new Uint8Array([1, 2, 3]);
  await quietly(() => withMockFetch(handler, async () => {
    await recognizeImage(ENV, bytes, 'image/png', 'подпись из рилса');
    await recognizeImage(ENV, new Uint8Array([4, 5, 6]), 'image/jpeg');
  }));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].system, calls[1].system);
  assert.deepEqual(calls[0].system[0].cache_control, { type: 'ephemeral' });
  assert.equal(calls[0].messages[0].content[0].type, 'image');
  assert.match(calls[0].messages[0].content[1].text, /подпись из рилса/);
});

test('веб-поиск: включён кэш, чтобы повторные заходы поиска читали найденное из кэша', async () => {
  const { calls, handler } = apiMock(JSON.stringify({ events: [] }), { server_tool_use: { web_search_requests: 2 } });
  const { lines } = await quietly(() => withMockFetch(handler, () => searchEvents(ENV, 'концерт Hozier в Дублине', '2026-12-19')));
  assert.deepEqual(calls[0].cache_control, { type: 'ephemeral' });
  assert.equal(calls[0].tools[0].type, 'web_search_20260318');
  assert.ok(lines.some((l) => /claude events .*searches=2/.test(l)), lines.join('\n'));
});

test('подбор по настроению: список полки идёт первым и кэшируется, пожелание — после отметки', async () => {
  const items = [
    { id: 1, title: 'Дюна', type: 'movie', year: 2021, meta: '{}' },
    { id: 2, title: 'Тьма', type: 'series', year: 2017, meta: '{}' },
  ];
  const { calls, handler } = apiMock(JSON.stringify({ picks: [{ id: 2, why: 'мрачно' }] }));
  const res = await quietly(() => withMockFetch(handler, async () => {
    const a = await pickFromShelf(ENV, 'что-то мрачное', items);
    await pickFromShelf(ENV, 'что-то лёгкое', items);
    return a;
  }));
  assert.deepEqual(res.r.picks, [{ id: 2, why: 'мрачно' }]);
  const [first, second] = calls.map((b) => b.messages[0].content);
  assert.deepEqual(first[0].cache_control, { type: 'ephemeral' });
  assert.match(first[0].text, /#1 Дюна/);
  assert.match(first[1].text, /что-то мрачное/);
  assert.equal(first[1].cache_control, undefined);
  // Разные пожелания, но кэшируемое начало запроса одинаковое.
  assert.equal(first[0].text, second[0].text);
  assert.deepEqual(calls[0].system, calls[1].system);
});
