-- Полка: одна таблица для всего (фильмы, сериалы, книги, игры, покупки).
CREATE TABLE IF NOT EXISTS items (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  type           TEXT    NOT NULL DEFAULT 'other'
                 CHECK (type IN ('movie','series','anime','book','game','purchase','other')),
  title          TEXT    NOT NULL,
  original_title TEXT,
  year           INTEGER,
  description    TEXT,
  poster_url     TEXT,
  url            TEXT,             -- ссылка на источник или магазин
  price          TEXT,             -- для покупок, строкой: "2 499 ₴"
  status         TEXT    NOT NULL DEFAULT 'want'
                 CHECK (status IN ('want','in_progress','done')),
  rating         INTEGER CHECK (rating BETWEEN 1 AND 10),
  note           TEXT,
  meta           TEXT,             -- JSON: сезоны, серии, автор, жанры и т.д.
  source         TEXT,             -- откуда инфа: 'tmdb:tv:1396', 'openlibrary:OL123W', 'link'
  added_by       TEXT,             -- имя того, кто добавил
  added_by_tg    INTEGER,          -- Telegram ID того, кто добавил
  created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_items_created ON items (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_items_type_status ON items (type, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_items_source ON items (source) WHERE source IS NOT NULL AND source <> 'link';
