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
   | `ANTHROPIC_API_KEY` | Secret | ключ Claude из [Anthropic Console](https://console.anthropic.com/settings/keys): точное распознавание скриншотов и описаний (платно, около 1–2 центов за скрин) |

   И в *Settings* → *Bindings* добавьте **Workers AI** с именем `AI`: бесплатное, но слабое распознавание
   скриншотов. Если задан `ANTHROPIC_API_KEY`, Workers AI работает только как запасной вариант.

   Модели Claude разделены по задачам, чтобы было дешевле:

   | Задача | Модель по умолчанию | Переменная |
   |---|---|---|
   | Узнать, что на скриншоте | `claude-opus-5-5` | `CLAUDE_MODEL_VISION` |
   | Веб-поиск: перепроверка, события, места | `claude-sonnet-5-5` | `CLAUDE_MODEL_SEARCH` |
   | Угадать название по описанию словами | `claude-haiku-5-5` | `CLAUDE_MODEL_FAST` |

   Ещё (тип Text): `CLAUDE_EFFORT` (`low`/`medium`/`high`, по умолчанию `medium`), `CLAUDE_WEB_SEARCH=0`
   выключает перепроверку через веб-поиск. Модель Workers AI меняется переменной `VISION_MODEL`.

   Свой Telegram ID можно узнать, написав боту что угодно: незнакомым он отвечает их ID.
4. В консоли D1 выполните `migrations/0002_pending.sql`, затем `migrations/0003_events.sql`
   (добавляет типы «Событие» и «Место», записи сохраняются).
5. Сделайте новый деплой (*Deployments* → *Retry deployment*) и один раз откройте
   `https://<ваш-сайт>/telegram/setup`. Там должно быть `"ok": true`.

### Как пользоваться

* Название текстом: бот найдёт варианты в TMDB и Google Books и предложит выбрать.
* Описание словами: `фильм, в котором подменили маму`. Claude вспоминает, что это, и бот ищет найденное
  название. Так же бот поступает, когда по тексту ничего не нашлось.
* Подсказка типа в начале: `книга …`, `фильм …`, `сериал …`, `аниме …`, `игра …`, `купить …`.
* События: `концерт Hozier в Дублине`, `театр в Корке`, `выставка …`. Claude ищет в интернете ближайшие даты,
  площадку, цену и ссылку на билеты. На сайте события отсортированы по дате, прошедшие приглушены.
* Места: `рамен в Дублине`, `куда покушать в Корке`, `ресторан Chapter One`. Claude находит адрес, кухню
  и рейтинг, бот добавляет ссылку на Google Maps.
* Скриншот: кадр из рилса, постер, обложка, товар. Claude (или Workers AI без ключа) угадывает название,
  а бот ищет его в TMDB и Google Books и предлагает варианты. Подпись к картинке служит подсказкой.
  Если Claude не уверен, он перепроверяет догадку веб-поиском (это дороже, до 5–10 центов).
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
