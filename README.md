# Полка

Общая полка для двоих: фильмы, сериалы, книги, игры и покупки. Сайт открыт для просмотра,
а добавление, правки и удаление идут через Telegram-бота (появится на следующем шаге).

Работает на Cloudflare Pages (статический сайт + Pages Functions) и базе Cloudflare D1. Всё в рамках бесплатного тарифа.

## Структура

| Путь | Что там |
|---|---|
| `public/` | сайт: `index.html`, `style.css`, `app.js` |
| `functions/api/items.js` | `GET /api/items`, отдаёт всю полку из D1 |
| `migrations/0001_init.sql` | схема базы (таблица `items`) |
| `seed/sample.sql` | тестовые записи для проверки, в боевую базу не нужны |

## Первый запуск в Cloudflare (всё через панель, без командной строки)

1. **База.** Панель Cloudflare → *Storage & Databases* → *D1* → *Create database*, имя `shelf`.
   Откройте базу → вкладка *Console*, вставьте содержимое `migrations/0001_init.sql` и нажмите *Execute*.
2. **Сайт.** *Workers & Pages* → *Create application* → *Pages* (если по умолчанию открылись Workers, внизу есть ссылка на Pages) → *Connect to Git* → репозиторий `TanyhorShelf`.
   Production branch: `main`. Framework preset: *None*. Build command: пусто. Build output directory: `public`.
3. **Привязка базы.** В проекте Pages → *Settings* → *Bindings* → *Add* → *D1 database*.
   Variable name: `DB`, база: `shelf`. Сохраните и сделайте *Retry deployment* последнего деплоя.

После этого сайт откроется по адресу вида `https://<имя-проекта>.pages.dev`. Пока полка пустая,
можно для проверки выполнить в консоли D1 содержимое `seed/sample.sql`, а потом удалить записи:
`DELETE FROM items;`

## Локальная разработка

```bash
npm install
npm run dev
```
