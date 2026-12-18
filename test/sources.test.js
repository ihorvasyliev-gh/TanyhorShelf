import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseYouTubeUrl, parseIsoDuration, youtubeDetails, itemFromLink,
  canonicalLinkUrl, isBlockedPage, titleFromUrlSlug, tiktokOembed,
} from '../src/lib/sources.js';
import { withMockFetch, jsonResponse, htmlResponse, imageResponse } from './helpers.js';

test('parseYouTubeUrl handles all standard YouTube URL formats', () => {
  assert.deepEqual(parseYouTubeUrl('https://youtu.be/hvuYbXEa_K4'), {
    id: 'hvuYbXEa_K4',
    isShort: false,
    url: 'https://youtu.be/hvuYbXEa_K4',
    watchUrl: 'https://www.youtube.com/watch?v=hvuYbXEa_K4',
  });

  assert.deepEqual(parseYouTubeUrl('https://youtu.be/hvuYbXEa_K4?si=abc123&t=95'), {
    id: 'hvuYbXEa_K4',
    isShort: false,
    url: 'https://youtu.be/hvuYbXEa_K4?t=95',
    watchUrl: 'https://www.youtube.com/watch?v=hvuYbXEa_K4',
  });

  assert.deepEqual(parseYouTubeUrl('https://www.youtube.com/watch?v=hvuYbXEa_K4&t=0s'), {
    id: 'hvuYbXEa_K4',
    isShort: false,
    url: 'https://youtu.be/hvuYbXEa_K4',
    watchUrl: 'https://www.youtube.com/watch?v=hvuYbXEa_K4',
  });

  const short = parseYouTubeUrl('https://youtube.com/shorts/hvuYbXEa_K4?feature=share');
  assert.equal(short.id, 'hvuYbXEa_K4');
  assert.equal(short.isShort, true);
  assert.equal(short.url, 'https://www.youtube.com/shorts/hvuYbXEa_K4');

  assert.equal(parseYouTubeUrl('https://m.youtube.com/live/hvuYbXEa_K4')?.id, 'hvuYbXEa_K4');
  assert.equal(parseYouTubeUrl('https://music.youtube.com/watch?v=hvuYbXEa_K4')?.id, 'hvuYbXEa_K4');
  assert.equal(parseYouTubeUrl('https://www.youtube.com/embed/hvuYbXEa_K4')?.id, 'hvuYbXEa_K4');
  assert.equal(parseYouTubeUrl('https://www.youtube.com/@fibe'), null);
  assert.equal(parseYouTubeUrl('https://example.com/watch?v=hvuYbXEa_K4'), null);
});

test('parseIsoDuration converts YouTube ISO durations to minutes', () => {
  assert.equal(parseIsoDuration('PT1H23M45S'), 84);
  assert.equal(parseIsoDuration('PT42M10S'), 42);
  assert.equal(parseIsoDuration('PT45S'), 1);
  assert.equal(parseIsoDuration('PT15S'), null);
  assert.equal(parseIsoDuration('bad'), null);
});

test('youtubeDetails uses free oEmbed + HD thumbnail without API key', async () => {
  await withMockFetch(async (url, init) => {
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
    const item = await youtubeDetails({}, 'https://youtu.be/hvuYbXEa_K4');
    assert.equal(item.type, 'video');
    assert.equal(item.title, 'Stop Hating Our Youth | FIBE');
    assert.equal(item.meta.author, 'ФАЙБ');
    assert.equal(item.meta.site, 'YouTube');
    assert.equal(item.meta.youtube_id, 'hvuYbXEa_K4');
    assert.equal(item.meta.poster_kind, 'wide');
    assert.equal(item.poster_url, 'https://i.ytimg.com/vi/hvuYbXEa_K4/maxresdefault.jpg');
    assert.equal(item.source, 'youtube:hvuYbXEa_K4');
    assert.equal(item.blocked, undefined);
  });
});

test('youtubeDetails enriches duration, year, and description with optional YOUTUBE_API_KEY', async () => {
  await withMockFetch(async (url) => {
    if (url.startsWith('https://www.youtube.com/oembed')) {
      return jsonResponse({ title: 'Stop Hating Our Youth | FIBE', author_name: 'ФАЙБ' });
    }
    if (url.startsWith('https://www.googleapis.com/youtube/v3/videos')) {
      return jsonResponse({
        items: [{
          snippet: {
            title: 'Stop Hating Our Youth | FIBE',
            channelTitle: 'ФАЙБ',
            description: 'Документальное видео о молодёжных субкультурах.',
            publishedAt: '2026-12-18T10:00:00Z',
            thumbnails: { maxres: { url: 'https://i.ytimg.com/vi/hvuYbXEa_K4/maxresdefault.jpg' } },
          },
          contentDetails: { duration: 'PT47M20S' },
        }],
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  }, async () => {
    const item = await youtubeDetails({ YOUTUBE_API_KEY: 'test-key' }, 'https://youtu.be/hvuYbXEa_K4');
    assert.equal(item.year, 2026);
    assert.equal(item.meta.runtime, 47);
    assert.equal(item.description, 'Документальное видео о молодёжных субкультурах.');
  });
});

test('youtubeDetails flags blocked when oEmbed and HTML both fail (consent wall)', async () => {
  await withMockFetch(async (url, init) => {
    if (url.startsWith('https://www.youtube.com/oembed')) return new Response('', { status: 401 });
    if (url.startsWith('https://www.youtube.com/watch')) {
      return htmlResponse('<html><head><title>Before you continue to YouTube</title></head></html>');
    }
    if (url.includes('maxresdefault.jpg') && init.method === 'HEAD') return new Response('', { status: 404 });
    if (url.includes('sddefault.jpg') && init.method === 'HEAD') return new Response('', { status: 404 });
    if (url.includes('hqdefault.jpg') && init.method === 'HEAD') return imageResponse(new Uint8Array(0));
    throw new Error(`unexpected fetch: ${url}`);
  }, async () => {
    const item = await youtubeDetails({}, 'https://youtu.be/hvuYbXEa_K4');
    assert.equal(item.blocked, true);
    assert.equal(item.poster_url, 'https://i.ytimg.com/vi/hvuYbXEa_K4/hqdefault.jpg');
  });
});

test('itemFromLink resolves Steam store URLs via Steam API', async () => {
  await withMockFetch(async (url, init) => {
    if (url.includes('/api/appdetails')) {
      return jsonResponse({
        1145360: {
          success: true,
          data: {
            name: 'Hades',
            short_description: 'Бросьте вызов богу мёртвых.',
            header_image: 'https://cdn.example/header.jpg',
            developers: ['Supergiant Games'],
            genres: [{ description: 'Экшен' }, { description: 'Ролевые игры' }],
            release_date: { date: '17 Sep, 2020', coming_soon: false },
            is_free: false,
            price_overview: { final_formatted: '24,50€' },
          },
        },
      });
    }
    if (url.includes('library_600x900.jpg') && init.method === 'HEAD') {
      return imageResponse(new Uint8Array(0));
    }
    throw new Error(`unexpected fetch: ${url}`);
  }, async () => {
    const item = await itemFromLink({}, 'https://store.steampowered.com/app/1145360/Hades/?utm_source=tg');
    assert.equal(item.type, 'game');
    assert.equal(item.title, 'Hades');
    assert.equal(item.price, '24,50€');
    assert.equal(item.year, 2020);
    assert.equal(item.source, 'steam:1145360');
    assert.equal(item.meta.site, 'Steam');
  });
});

test('tiktokOembed resolves short TikTok links and returns metadata', async () => {
  await withMockFetch(async (url) => {
    if (url === 'https://vm.tiktok.com/ZM12345/') {
      return htmlResponse('', 200, 'https://www.tiktok.com/@cinema/video/7400000000000000001');
    }
    if (url.startsWith('https://www.tiktok.com/oembed')) {
      return jsonResponse({
        title: 'Сцена из фильма Интерстеллар',
        author_name: 'cinema',
        thumbnail_url: 'https://p16.tiktokcdn.example/thumb.jpg',
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  }, async () => {
    const tt = await tiktokOembed({}, 'https://vm.tiktok.com/ZM12345/');
    assert.equal(tt.title, 'Сцена из фильма Интерстеллар');
    assert.equal(tt.author, 'cinema');
    assert.equal(tt.image, 'https://p16.tiktokcdn.example/thumb.jpg');
  });
});

test('canonicalLinkUrl strips tracking params and normalizes Amazon ASINs', () => {
  assert.equal(
    canonicalLinkUrl('https://www.amazon.ie/Sony-WH-1000XM5-Headphones/dp/B09XS7JWHH/ref=sr_1_1?qid=123&utm_source=share'),
    'https://www.amazon.ie/dp/B09XS7JWHH',
  );
  assert.equal(
    canonicalLinkUrl('https://example.com/article?id=42&utm_medium=social&si=xyz'),
    'https://example.com/article?id=42',
  );
});

test('titleFromUrlSlug and isBlockedPage protect against Amazon/captcha stubs', async () => {
  assert.equal(
    titleFromUrlSlug('https://www.amazon.ie/Sony-WH-1000XM5-Wireless-Headphones/dp/B09XS7JWHH/ref=sr_1_1'),
    'Sony WH 1000XM5 Wireless Headphones',
  );
  assert.equal(titleFromUrlSlug('https://www.amazon.ie/dp/B09XS7JWHH'), null);
  assert.equal(
    titleFromUrlSlug('https://www.ikea.com/ie/en/p/malm-chest-of-6-drawers-white-60403584/'),
    'Malm chest of 6 drawers white',
  );

  assert.equal(isBlockedPage({ title: 'Robot Check' }, 'https://www.amazon.ie/dp/B09XS7JWHH'), true);
  assert.equal(isBlockedPage({ title: 'Amazon.ie' }, 'https://www.amazon.ie/dp/B09XS7JWHH'), true);
  assert.equal(isBlockedPage({ title: 'Just a moment...' }, 'https://shop.example/item'), true);
  assert.equal(isBlockedPage({ title: 'Sony WH-1000XM5 : Amazon.ie: Electronics', price: '299 €' }, 'https://www.amazon.ie/dp/B09XS7JWHH'), false);

  await withMockFetch(async () => new Response('Service Unavailable', { status: 503 }), async () => {
    const item = await itemFromLink({}, 'https://www.amazon.ie/Sony-WH-1000XM5-Wireless-Headphones/dp/B09XS7JWHH');
    assert.equal(item.blocked, true);
    assert.equal(item.type, 'purchase');
    assert.equal(item.title, 'Sony WH 1000XM5 Wireless Headphones');
    assert.equal(item.slug, 'Sony WH 1000XM5 Wireless Headphones');
    assert.equal(item.source, 'link:https://www.amazon.ie/dp/B09XS7JWHH');
  });
});
