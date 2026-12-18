# Полка

Общая полка для двоих: фильмы, сериалы, книги, игры и покупки. Сайт открыт для просмотра,
а добавление, правки и удаление идут через Telegram-бота.

Работает на Cloudflare Pages (статический сайт + Pages Functions) и базе Cloudflare D1. Всё в рамках бесплатного тарифа.

## Структура

| Путь | Что там |
|---|---|
| `public/` | сайт: `index.html`, `style.css`, `app.js` |
| `functions/api/items.js` | `GET /api/items`, отдаёт всю полку из D1 |
| `functions/telegram/webhook.js` | вебхук бота |
| `functions/telegram/setup.js` | `GET /telegram/setup`, подключает вебхук к боту |
| `src/lib/` | логика бота, поиск в TMDB и Google Books, разбор ссылок |
| `migrations/` | схема базы, выполнять по порядку |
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

## Бот

### Настройка

1. Создайте бота у [@BotFather](https://t.me/BotFather) командой `/newbot`, сохраните токен.
2. Получите бесплатный ключ TMDB: themoviedb.org → Settings → API → **API Read Access Token**.
3. В проекте Pages → *Settings* → *Variables and secrets* добавьте:

   | Имя | Тип | Значение |
   |---|---|---|
   | `TELEGRAM_BOT_TOKEN` | Secret | токен от BotFather |
   | `TMDB_TOKEN` | Secret | API Read Access Token из TMDB |
   | `ALLOWED_USERS` | Text | кто может пользоваться ботом: `123456:Игорь, 789012:Таня` |
   | `GOOGLE_BOOKS_KEY` | Secret | необязательно, если упрётесь в лимит Google Books |

   И в *Settings* → *Bindings* добавьте **Workers AI** с именем `AI`: через него бот распознаёт скриншоты
   (бесплатно до 10 000 «нейронов» в день, это сотни картинок). Модель можно сменить переменной `VISION_MODEL`.

   Свой Telegram ID можно узнать, написав боту что угодно: незнакомым он отвечает их ID.
4. В консоли D1 выполните `migrations/0002_pending.sql`.
5. Сделайте новый деплой (*Deployments* → *Retry deployment*) и один раз откройте
   `https://<ваш-сайт>/telegram/setup`. Там должно быть `"ok": true`.

### Как пользоваться

* Название текстом: бот найдёт варианты в TMDB и Google Books и предложит выбрать.
* Подсказка типа в начале: `книга …`, `фильм …`, `сериал …`, `аниме …`, `игра …`, `купить …`.
* Скриншот: кадр из рилса, постер, обложка, товар. Модель Workers AI угадывает название, а бот ищет его
  в TMDB и Google Books и предлагает варианты. Подпись к картинке служит подсказкой.
* Ссылка на рилс (Instagram, TikTok, YouTube и т.п.): бот берёт превью видео и распознаёт его так же.
* Ссылка: на товар (берутся название, картинка и цена), на IMDb или TMDB, или на что угодно.
  Текст рядом со ссылкой станет заметкой.
* Под карточкой кнопки: статус, тип, удаление. Ответ на карточку текстом сохраняет заметку,
  числом от 1 до 10 ставит оценку.
* `/list`, `/list книги` — последние записи.

## Локальная разработка

```bash
npm install
npm run dev
```
