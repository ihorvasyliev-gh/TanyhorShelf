// GET /api/items — вся полка одним списком (данных немного, фильтрация на клиенте).
// Сайт только читает; добавление, правки и удаление пойдут через Telegram-бота.

const COLUMNS = [
  'id', 'type', 'title', 'original_title', 'year', 'description', 'poster_url',
  'url', 'price', 'status', 'rating', 'note', 'meta', 'added_by',
  'created_at', 'updated_at',
].join(', ');

export async function onRequestGet({ env }) {
  if (!env.DB) {
    return json({ error: 'База D1 не подключена: добавьте binding DB в настройках Pages.' }, 500);
  }

  try {
    const { results } = await env.DB
      .prepare(`SELECT ${COLUMNS} FROM items ORDER BY created_at DESC, id DESC LIMIT 5000`)
      .all();

    const items = results.map((row) => ({ ...row, meta: parseMeta(row.meta) }));
    return json({ items }, 200, { 'Cache-Control': 'public, max-age=15' });
  } catch (err) {
    const missingTable = /no such table/i.test(String(err && err.message));
    return json({
      error: missingTable
        ? 'В базе нет таблицы items: выполните migrations/0001_init.sql в консоли D1.'
        : 'Не удалось прочитать базу.',
    }, 500);
  }
}

function parseMeta(raw) {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });
}
