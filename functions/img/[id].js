// GET /img/<id> — картинка, сохранённая ботом (скриншот или копия найденной в интернете).
export async function onRequestGet({ env, params }) {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0 || !env.DB) return new Response('Not found', { status: 404 });
  const row = await env.DB.prepare('SELECT mime, data FROM images WHERE id = ?').bind(id).first().catch(() => null);
  if (!row) return new Response('Not found', { status: 404 });
  const mime = /^image\/(jpeg|png|webp|gif)$/.test(row.mime) ? row.mime : 'application/octet-stream';
  const bytes = row.data instanceof ArrayBuffer ? row.data : new Uint8Array(row.data);
  return new Response(bytes, {
    headers: {
      'Content-Type': mime,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
