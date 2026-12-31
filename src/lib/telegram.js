// Тонкая обёртка над Telegram Bot API.

export function tgApiBase(env) {
  return (env.TELEGRAM_API || 'https://api.telegram.org').replace(/\/$/, '');
}

const LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

export async function tg(env, method, body) {
  const res = await fetch(`${tgApiBase(env)}/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // Половинка эмодзи на месте обрезки — и Telegram отклонит всё сообщение, поэтому такие убираем.
    body: JSON.stringify(body, (k, v) => (typeof v === 'string' ? v.replace(LONE_SURROGATE_RE, '') : v)),
  });
  const data = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
  if (!data.ok) console.log(`telegram ${method} failed: ${data.description}`);
  return data;
}

// Секрет вебхука выводим из токена бота, чтобы не заводить ещё один секрет.
export async function webhookSecret(env) {
  const bytes = new TextEncoder().encode(`shelf-webhook:${env.TELEGRAM_BOT_TOKEN}`);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 48);
}

// ALLOWED_USERS = "123456:Игорь, 789012:Таня"
export function allowedUsers(env) {
  const map = new Map();
  for (const part of String(env.ALLOWED_USERS || '').split(/[,;\n]/)) {
    const [id, ...rest] = part.trim().split(':');
    if (/^\d+$/.test(id || '')) map.set(Number(id), rest.join(':').trim() || `id${id}`);
  }
  return map;
}

export function esc(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function trimTo(text, max) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  // Эмодзи занимает два символа: половинку Telegram не принимает.
  return `${s.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…`;
}

export function button(text, data) {
  return { text, callback_data: data };
}
