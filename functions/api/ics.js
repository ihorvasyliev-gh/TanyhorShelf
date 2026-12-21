// GET /api/ics?item=12 — билет файлом .ics для Apple Календаря, Outlook и других.
// Отдельный адрес, а не файл из браузера: внутри Telegram скачать файл со страницы нельзя, а ссылка открывается.
import { getItem, parseMeta } from '../../src/lib/items.js';
import { icsFile } from '../../public/lib/calendar.js';

export async function onRequestGet({ request, env }) {
  const id = Number(new URL(request.url).searchParams.get('item'));
  const item = env.DB && Number.isInteger(id) && id > 0 ? await getItem(env.DB, id) : null;
  const meta = parseMeta(item?.meta);
  if (!meta.ticket_date) return new Response('Нет билета с датой', { status: 404 });
  return new Response(icsFile(item, meta), {
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `attachment; filename="shelf-${id}-${meta.ticket_date}.ics"`,
      'Cache-Control': 'no-store',
    },
  });
}
