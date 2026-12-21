import test from 'node:test';
import assert from 'node:assert/strict';
import { watchProviders } from '../src/lib/sources.js';
import { cardText, cardKeyboard, watchText, watchUrl } from '../src/lib/items.js';

const sample = {
  results: {
    IE: {
      link: 'https://www.themoviedb.org/movie/280/watch?locale=IE',
      flatrate: [
        { provider_name: 'Prime Video', display_priority: 5 },
        { provider_name: 'Netflix', display_priority: 1 },
      ],
      rent: [{ provider_name: 'Apple TV', display_priority: 2 }],
    },
    US: { flatrate: [{ provider_name: 'Hulu', display_priority: 1 }] },
  },
};

test('watchProviders takes Irish streaming services in priority order', () => {
  assert.deepEqual(watchProviders(sample), {
    region: 'IE',
    stream: ['Netflix', 'Prime Video'],
    link: 'https://www.themoviedb.org/movie/280/watch?locale=IE',
  });
});

test('watchProviders falls back to rent/buy and to null', () => {
  const rentOnly = { results: { IE: { rent: [{ provider_name: 'Apple TV' }], buy: [{ provider_name: 'Apple TV' }] } } };
  assert.deepEqual(watchProviders(rentOnly), { region: 'IE', rent: ['Apple TV'] });
  assert.equal(watchProviders({ results: { US: sample.results.US } }), null);
  assert.equal(watchProviders(undefined), null);
});

const watchButton = (item) => cardKeyboard(item).inline_keyboard.flat().find((b) => /Где смотреть/.test(b.text));

test('movie card shows where to watch and a link', () => {
  const meta = { watch: watchProviders(sample) };
  const item = { id: 1, type: 'movie', title: 'Терминатор 2', status: 'want', meta: JSON.stringify(meta) };
  assert.match(cardText(item), /📺 Netflix, Prime Video/);
  assert.equal(watchButton(item).url, 'https://www.themoviedb.org/movie/280/watch?locale=IE');
  assert.equal(watchButton({ ...item, status: 'done' }), undefined, 'посмотренному не нужна');
});

test('without providers the link searches JustWatch; non-video types get none', () => {
  assert.equal(watchText({}), '');
  assert.equal(
    watchUrl({ title: 'Подмена', original_title: 'Changeling' }, {}),
    'https://www.justwatch.com/ie/search?q=Changeling',
  );
  assert.equal(watchButton({ id: 2, type: 'book', title: 'Дюна', status: 'want', meta: '{}' }), undefined);
  // Telegram не примет всю карточку из-за одного странного адреса, поэтому такой кнопки просто нет.
  const odd = { id: 3, type: 'movie', title: 'Дюна', status: 'want', meta: JSON.stringify({ watch_url: 'https://localhost/x' }) };
  assert.equal(watchButton(odd), undefined);
});
