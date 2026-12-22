// Модели Claude: какие вызываем по умолчанию и что делаем, если ответ не попал в схему.
import test from 'node:test';
import assert from 'node:assert/strict';
import { withMockFetch } from './helpers.js';
import { recognizeText, searchEvents, pickFromShelf } from '../src/lib/vision.js';

const ENV = { ANTHROPIC_API_KEY: 'sk-test' };
const GUESS = JSON.stringify({
  candidates: [{ type: 'movie', title: 'Дюна', original_title: 'Dune', year: 2021, author: '', price: '', store: '' }],
  confidence: 0.9, visible_text: '', is_list: false,
});
// Оборванный ответ, который без проверки stop_reason выглядел бы как настоящий.
const BROKEN = JSON.stringify({ candidates: [{ type: 'movie', title: 'Не то' }] });

/** Отвечает по очереди: replies — список [текст, stop_reason]. */
function apiMock(...replies) {
  const calls = [];
  const handler = async (url, init) => {
    assert.ok(url.includes('/v1/messages'), url);
    const body = JSON.parse(init.body);
    const [text, stop] = replies[Math.min(calls.length, replies.length - 1)];
    calls.push(body);
    return new Response(JSON.stringify({
      id: 'msg_1', type: 'message', role: 'assistant', model: body.model,
      content: [{ type: 'text', text }], stop_reason: stop, stop_details: null,
      usage: { input_tokens: 10, output_tokens: 5 },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { calls, handler };
}

function quietly(fn) {
  const orig = console.log;
  console.log = () => {};
  return fn().finally(() => { console.log = orig; });
}

test('по умолчанию: описания — Opus 5.6, веб-поиск и подбор — Sonnet 5.6', async () => {
  const text = apiMock([GUESS, 'end_turn']);
  await quietly(() => withMockFetch(text.handler, () => recognizeText(ENV, 'фильм про пустыню')));
  assert.equal(text.calls[0].model, 'claude-opus-5-6');
  assert.equal(text.calls[0].output_config.effort, 'low');

  const web = apiMock([JSON.stringify({ events: [] }), 'end_turn']);
  await quietly(() => withMockFetch(web.handler, () => searchEvents(ENV, 'концерт', '2026-12-22')));
  assert.equal(web.calls[0].model, 'claude-sonnet-5-6');
  assert.equal(web.calls[0].output_config.effort, 'medium');
});

test('ответ не попал в схему: выбрасываем его и спрашиваем ещё раз', async () => {
  const { calls, handler } = apiMock([BROKEN, 'schema_enforcement_failed'], [GUESS, 'end_turn']);
  const res = await quietly(() => withMockFetch(handler, () => recognizeText(ENV, 'фильм про пустыню')));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(res.title, 'Дюна');
});

test('дважды не попал в схему: ошибка, а не обрывок ответа', async () => {
  const guess = apiMock([BROKEN, 'schema_enforcement_failed']);
  const res = await quietly(() => withMockFetch(guess.handler, () => recognizeText(ENV, 'фильм про пустыню')));
  assert.equal(guess.calls.length, 2);
  assert.deepEqual(res, { error: 'failed' });

  const items = [{ id: 1, title: 'Дюна', type: 'movie', year: 2021, meta: '{}' }];
  const pick = apiMock([JSON.stringify({ picks: [{ id: 1, why: 'обрыв' }] }), 'schema_enforcement_failed']);
  const picked = await quietly(() => withMockFetch(pick.handler, () => pickFromShelf(ENV, 'что-то лёгкое', items)));
  assert.equal(pick.calls.length, 2);
  assert.deepEqual(picked, { error: 'failed' });
});
