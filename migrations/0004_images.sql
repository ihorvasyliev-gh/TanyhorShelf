-- Картинки, которые бот сохранил сам: скриншоты товаров и копии найденных в интернете.
-- Отдаются сайтом по адресу /img/<id>, поэтому не ломаются, если исходный сайт их уберёт.
CREATE TABLE IF NOT EXISTS images (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id    INTEGER,
  mime       TEXT    NOT NULL,
  data       BLOB    NOT NULL,
  source     TEXT,
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS images_item ON images(item_id);
