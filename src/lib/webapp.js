// Проверка данных Telegram Mini App (initData): сайт, открытый из бота, может менять полку,
// потому что Telegram подписывает данные пользователя токеном бота.
// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app

import { allowedUsers } from './telegram.js';

const enc = new TextEncoder();

async function hmac(keyBytes, data) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}

const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

/**
 * initData → { user } если подпись верна и данные не старше maxAgeSec, иначе null.
 */
export async function validateInitData(initData, botToken, { maxAgeSec = 7 * 24 * 3600, now = Date.now() } = {}) {
  if (!initData || !botToken) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) return null;
  params.delete('hash');
  const check = [...params.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = await hmac(enc.encode('WebAppData'), botToken);
  const expected = hex(await hmac(secret, check));
  if (expected.length !== hash.length) return null;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ hash.toLowerCase().charCodeAt(i);
  if (diff) return null;
  const authDate = Number(params.get('auth_date'));
  if (!authDate || now / 1000 - authDate > maxAgeSec) return null;
  let user = null;
  try { user = JSON.parse(params.get('user') || 'null'); } catch { user = null; }
  if (!user?.id) return null;
  return { user, authDate };
}

/** Кто прислал запрос из приложения: { id, name } из ALLOWED_USERS или null. */
export async function authorize(request, env) {
  const auth = await validateInitData(request.headers.get('X-Telegram-Init-Data') || '', env.TELEGRAM_BOT_TOKEN);
  const id = auth ? Number(auth.user.id) : null;
  const name = id ? allowedUsers(env).get(id) : null;
  return name ? { id, name } : null;
}

export function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

/** Подписать initData (для тестов). */
export async function signInitData(fields, botToken) {
  const params = new URLSearchParams(fields);
  const check = [...params.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = await hmac(enc.encode('WebAppData'), botToken);
  params.set('hash', hex(await hmac(secret, check)));
  return params.toString();
}
