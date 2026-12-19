// GET /cron — работа по расписанию: напоминания о билетах, новые сезоны, стриминг, сводка, автонастройка бота.
// Дёргается из GitHub Actions раз в час (.github/workflows/cron.yml). Пароль не нужен:
// чаще, чем раз в 20 минут, проход не запускается, и каждое напоминание уходит один раз.
import { runCron } from '../src/lib/cron.js';

async function handle({ request, env }) {
  const origin = env.SITE_URL || new URL(request.url).origin;
  const res = await runCron(env, origin, { minGapMin: 20 }).catch((err) => ({ ok: false, error: String(err && err.message || err) }));
  return new Response(JSON.stringify(res, null, 2), {
    status: res.ok ? 200 : 500,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export const onRequestGet = handle;
export const onRequestPost = handle;
