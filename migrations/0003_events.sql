-- Новые типы записей: «event» (концерты, театр, стендап, выставки) и «place» (рестораны, кафе, бары).
-- В SQLite нельзя изменить CHECK у колонки, поэтому таблица пересоздаётся с теми же данными.
CREATE TABLE items_new (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  type           TEXT    NOT NULL DEFAULT 'other'
                 CHECK (type IN ('movie','series','anime','book','game','purchase','event','place','other')),
  title          TEXT    NOT NULL,
  original_title TEXT,
  year           INTEGER,
  description    TEXT,
  poster_url     TEXT,
  url            TEXT,
  price          TEXT,
  status         TEXT    NOT NULL DEFAULT 'want'
                 CHECK (status IN ('want','in_progress','done')),
  rating         INTEGER CHECK (rating BETWEEN 1 AND 10),
  note           TEXT,
  meta           TEXT,             -- для событий: дата, время, площадка; для мест: адрес, кухня
  source         TEXT,
  added_by       TEXT,
  added_by_tg    INTEGER,
  created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

INSERT INTO items_new SELECT id, type, title, original_title, year, description, poster_url, url, price,
  status, rating, note, meta, source, added_by, added_by_tg, created_at, updated_at FROM items;

DROP TABLE items;
ALTER TABLE items_new RENAME TO items;

CREATE INDEX IF NOT EXISTS idx_items_created ON items (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_items_type_status ON items (type, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_items_source ON items (source) WHERE source IS NOT NULL AND source <> 'link';
