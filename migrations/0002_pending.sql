-- Временные варианты выбора для кнопок бота (callback_data ограничен 64 байтами).
CREATE TABLE IF NOT EXISTS pending (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id    INTEGER NOT NULL,
  payload    TEXT    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
