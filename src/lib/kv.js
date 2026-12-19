// Маленькое хранилище «ключ → значение» в D1: когда был последний запуск по расписанию,
// какая версия настроек бота уже применена и т.п. Таблица создаётся сама при первом обращении,
// так что отдельную миграцию в консоли D1 выполнять не нужно.

const ready = new WeakMap();

async function ensure(db) {
  if (ready.get(db)) return;
  await db.prepare('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT, updated_at TEXT)').run();
  ready.set(db, true);
}

export async function kvGet(db, key) {
  await ensure(db);
  const row = await db.prepare('SELECT v FROM kv WHERE k = ?').bind(key).first();
  return row ? row.v : null;
}

export async function kvSet(db, key, value) {
  await ensure(db);
  await db
    .prepare("INSERT INTO kv (k, v, updated_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%SZ','now')) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at")
    .bind(key, value == null ? null : String(value))
    .run();
}
