// Общие хелперы для тестов: настоящая SQLite-база с миграциями D1 и мок fetch.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Создаёт in-memory D1-совместимую базу и накатывает все миграции из migrations/. */
export function createTestDb() {
  const sqlite = new DatabaseSync(':memory:');
  const dir = join(ROOT, 'migrations');
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    sqlite.exec(readFileSync(join(dir, file), 'utf8'));
  }

  return {
    sqlite,
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      let bound = [];
      const q = {
        bind(...args) {
          bound = args;
          return q;
        },
        async first() {
          const row = stmt.get(...bound);
          return row === undefined ? null : { ...row };
        },
        async all() {
          const results = stmt.all(...bound).map((r) => ({ ...r }));
          return { results };
        },
        async run() {
          const info = stmt.run(...bound);
          return { success: true, meta: { changes: info.changes } };
        },
      };
      return q;
    },
    close() {
      sqlite.close();
    },
  };
}

/** Подменяет globalThis.fetch на время callback и аккуратно возвращает обратно. */
export async function withMockFetch(handler, fn) {
  const orig = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    return handler(url, init);
  };
  try {
    return await fn();
  } finally {
    globalThis.fetch = orig;
  }
}

export function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

export function htmlResponse(html, status = 200, url = null) {
  const res = new Response(html, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
  if (url) Object.defineProperty(res, 'url', { value: url });
  return res;
}

export function imageResponse(bytes = new Uint8Array(4096).fill(1), mime = 'image/jpeg', status = 200) {
  return new Response(bytes, {
    status,
    headers: { 'Content-Type': mime },
  });
}
