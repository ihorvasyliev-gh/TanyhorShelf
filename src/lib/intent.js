// Что человек хочет сказать сообщением: добавить новое, отметить уже лежащее, спросить про полку и т.п.
// Только правила, без Claude: это бесплатно и мгновенно.

const DONE_VERBS = String.raw`посмотрел[аи]?|посмотрели|досмотрел[аи]?|глянули|прочитал[аи]?|прочла|прочёл|прочел|дочитал[аи]?|прошл[аи]|прошёл|прошел|купил[аи]?|сходил[аи]?|побывал[аи]?|были в|был в|была в|сходили на|сходили в`;
const PROGRESS_VERBS = String.raw`начали|начал[аи]?|начинаем|смотрим|смотрю|читаю|читаем|играю|играем|взялись за|взял[аи]? читать`;
const DELETE_VERBS = String.raw`удали|удалить|убери|убрать|сотри`;
const RATE_VERBS = String.raw`оцени|оценка|оценить|ставлю`;

const ACTION_RE = new RegExp(String.raw`^(${DONE_VERBS}|${PROGRESS_VERBS}|${DELETE_VERBS}|${RATE_VERBS})\s+(.+)$`, 'iu');
// Оценка в конце: «Дюну, 8», «Дюну — 9/10», «Дюну на 7». Просто «Дюну 2» — это название («Дюна 2»).
const RATING_TAIL_RE = /(?:\s*[,—:–-]\s*(?:на\s+)?|\s+на\s+)(10|[1-9])(?:\s*(?:\/\s*10|из\s*10|балл\p{L}*))?\s*[!.]*$|\s+(10|[1-9])\s*(?:\/\s*10|из\s*10|балл\p{L}*)\s*[!.]*$/iu;
const PLAIN_RATING_TAIL_RE = /\s+(10|[1-9])\s*[!.]*$/u;

/**
 * «Посмотрели Дюну, 8» → { action: 'done', title: 'Дюну', rating: 8 }.
 * «Начали Тьму» → in_progress, «удали Барби» → delete, «оцени Дюну 9» → rate.
 */
const NUMBER_WORDS = { один: 1, одна: 1, два: 2, две: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10 };

export function parseAction(text) {
  // Из голосового оценка приходит словом: «посмотрели Дюну, восемь».
  const t = String(text || '').trim().replace(/([\s,—:–-]|^)(один|одна|два|две|три|четыре|пять|шесть|семь|восемь|девять|десять)(\s+из\s+десяти)?[.!]*$/iu,
    (m, sep, w) => `${sep}${NUMBER_WORDS[w.toLowerCase()]}/10`);
  if (t.length > 120 || /https?:\/\//i.test(t)) return null;
  const m = t.match(ACTION_RE);
  if (!m) return null;
  const verb = m[1].toLowerCase();
  let title = m[2].trim();
  let rating = null;
  const isRate = new RegExp(`^(?:${RATE_VERBS})$`, 'iu').test(verb);
  const r = title.match(RATING_TAIL_RE) || (isRate ? title.match(PLAIN_RATING_TAIL_RE) : null);
  if (r && r.index > 0) {
    rating = Number(r[1] || r[2]);
    title = title.slice(0, r.index).trim();
  }
  title = title.replace(/^(на|в|во)\s+/i, '').replace(/[.!?]+$/, '').replace(/^[«"]|[»"]$/g, '').trim();
  if (!title || title.split(/\s+/).length > 8) return null;
  let action;
  if (new RegExp(`^(?:${DONE_VERBS})$`, 'iu').test(verb)) action = 'done';
  else if (new RegExp(`^(?:${PROGRESS_VERBS})$`, 'iu').test(verb)) action = 'in_progress';
  else if (new RegExp(`^(?:${DELETE_VERBS})$`, 'iu').test(verb)) action = 'delete';
  else action = rating ? 'rate' : null;
  if (!action) return null;
  return { action, title, rating };
}

// «что у нас из комедий?», «что Таня хотела почитать», «есть ли у нас Дюна»
const QUESTION_HEAD = /^(что\s+у\s+нас|что\s+есть|что\s+мы|что\s+лежит|есть\s+ли|есть\s+у\s+нас|у\s+нас\s+есть|покажи|показать|какие\s+у\s+нас|какие\s+есть|сколько\s+у\s+нас|что\s+(?:из|по)\s+)/iu;
// «что за фильм, где…», «как называется…» — это просьба узнать, а не вопрос про полку.
const IDENTIFY_HEAD = /^(что\s+за|как\s+называ|какой\s+(?:фильм|сериал|мульт)|какая\s+(?:книга|игра)|напомни\s+название)/iu;

export function isShelfQuestion(text, names = []) {
  const t = String(text || '').trim();
  if (!t || IDENTIFY_HEAD.test(t)) return false;
  if (QUESTION_HEAD.test(t)) return true;
  // «что Таня хотела…», «что Игорь добавил…»
  const who = names.map((n) => n.toLowerCase().slice(0, 3)).filter(Boolean);
  const m = t.toLowerCase().match(/^что\s+(\p{L}+)/u);
  return Boolean(m && who.some((w) => m[1].startsWith(w)));
}

/** Вопрос со знаком вопроса в конце: сначала проверим полку, потом ищем как обычно. */
export function endsWithQuestion(text) {
  return /\?\s*$/.test(String(text || '')) && !IDENTIFY_HEAD.test(String(text || '').trim());
}

/**
 * Несколько названий одним сообщением: по строкам или через запятую (от трёх штук).
 * «Дюна, Интерстеллар, Начало» → ['Дюна', 'Интерстеллар', 'Начало'].
 */
export function splitList(text) {
  const t = String(text || '').trim();
  if (!t || /https?:\/\//i.test(t)) return null;
  const clean = (s) => s.replace(/^\s*(?:\d{1,2}[.)]\s*|[-–—•*·]\s*)/, '').replace(/[.;]+$/, '').trim();
  let parts = t.split(/\n+/).map(clean).filter(Boolean);
  if (parts.length < 2) {
    parts = t.split(/\s*[,;]\s*/).map(clean).filter(Boolean);
    if (parts.length < 3) return null;
    if (parts.some((p) => p.split(/\s+/).length > 5)) return null;
  }
  if (parts.length > 15 || parts.some((p) => p.length > 80)) return null;
  // Описание словами из нескольких строк — не список.
  if (parts.some((p) => /(^|\s)(где|который|которая|которые|в котором|про то)(\s|$)/iu.test(p))) return null;
  return parts;
}

/** «s2e5», «2x05», «2 сезон 5 серия», «сезон 2 серия 5» → { season, episode }; «стр 120», «45%» → { page } / { percent }. */
export function parseProgress(text) {
  const t = String(text || '').trim().toLowerCase();
  let m = t.match(/^s\s?(\d{1,2})\s?e\s?(\d{1,3})$/) || t.match(/^(\d{1,2})\s*[x×х]\s*(\d{1,3})$/u);
  if (m) return { season: Number(m[1]), episode: Number(m[2]) };
  m = t.match(/^(\d{1,2})\s*(?:-?й\s*)?сезон\p{L}*[\s,]+(\d{1,3})\s*(?:-?я\s*)?сери\p{L}*$/u);
  if (m) return { season: Number(m[1]), episode: Number(m[2]) };
  m = t.match(/^сезон\s*(\d{1,2})[\s,]+сери\p{L}*\s*(\d{1,3})$/u);
  if (m) return { season: Number(m[1]), episode: Number(m[2]) };
  m = t.match(/^(\d{1,3})\s*(?:-?я\s*)?сери\p{L}*$/u) || t.match(/^сери\p{L}*\s*(\d{1,3})$/u);
  if (m) return { episode: Number(m[1]) };
  m = t.match(/^(?:стр\.?|страниц\p{L}*)\s*(\d{1,4})$/u) || t.match(/^(\d{1,4})\s*(?:стр\.?|страниц\p{L}*)$/u);
  if (m) return { page: Number(m[1]) };
  m = t.match(/^(\d{1,3})\s*%$/);
  if (m && Number(m[1]) <= 100) return { percent: Number(m[1]) };
  return null;
}

/** «= Новое название», «название: …», «год 2019» → поля для правки записи. */
export function parseEdit(text) {
  const t = String(text || '').trim();
  let m = t.match(/^(?:=|название\s*[:=—-]?)\s*(.{1,300})$/iu);
  if (m && m[1].trim()) return { title: m[1].trim() };
  m = t.match(/^год\s*[:=—-]?\s*((?:18|19|20)\d{2})$/iu);
  if (m) return { year: Number(m[1]) };
  m = t.match(/^(?:оригинал|original)\s*[:=—-]\s*(.{1,300})$/iu);
  if (m) return { original_title: m[1].trim() };
  return null;
}

/**
 * Год в конце запроса: «Дюна 1984», «Король Лев (2019)» → { title, year }.
 * Название из одних цифр («1917») годом не считаем.
 */
export function splitYear(query, now = new Date()) {
  const m = String(query || '').trim().match(/^(.*\S)\s*[([]?((?:19|20)\d{2})[)\]]?$/u);
  if (!m) return { title: query, year: null };
  const year = Number(m[2]);
  const title = m[1].replace(/[\s,(—-]+$/, '').trim();
  if (!title || /^\d+$/.test(title) || year < 1900 || year > now.getUTCFullYear() + 5) return { title: query, year: null };
  return { title, year };
}

// «что посмотреть …», «что почитать», «посоветуй …», «/random …»
const PICK_RE = /^(?:\/random(?:@\w+)?|рандом|что\s+выбрать|что\s+(?:бы\s+)?(посмотреть|глянуть|почитать|поиграть)|посоветуй|подбери|предложи)(?=\s|$|[,.!?])[\s,]*(.*)$/iu;

/** Команда «что выбрать»: { kind: 'watch' | 'read' | 'play' | null, rest }. */
export function parsePickCommand(text) {
  const m = String(text || '').trim().match(PICK_RE);
  if (!m) return null;
  const verb = (m[1] || '').toLowerCase();
  const kind = /посмотреть|глянуть/.test(verb) ? 'watch' : verb === 'почитать' ? 'read' : verb === 'поиграть' ? 'play' : null;
  return { kind, rest: (m[2] || '').replace(/[?!.]+$/, '').trim() };
}

// ---------- тип в начале запроса ----------

// Слово в начале сообщения подсказывает тип: «книга Мастер и Маргарита».
const PREFIXES = [
  [/^(фильм|кино|movie)(?=[\s:—-]|$)[\s:—-]*/i, 'movie'],
  [/^(сериал|series|show)(?=[\s:—-]|$)[\s:—-]*/i, 'series'],
  [/^(аниме|anime)(?=[\s:—-]|$)[\s:—-]*/i, 'anime'],
  [/^(книга|книгу|book)(?=[\s:—-]|$)[\s:—-]*/i, 'book'],
  [/^(игра|игру|game)(?=[\s:—-]|$)[\s:—-]*/i, 'game'],
  [/^(видео|ютуб|youtube|video)(?=[\s:—-]|$)[\s:—-]*/i, 'video'],
  [/^(купить|покупка|хочу купить|buy)(?=[\s:—-]|$)[\s:—-]*/i, 'purchase'],
  [/^(другое|other)(?=[\s:—-]|$)[\s:—-]*/i, 'other'],
];

/** «книга Мастер и Маргарита» → { forced: 'book', query: 'Мастер и Маргарита' }. */
export function splitType(text) {
  const hit = PREFIXES.find(([re]) => re.test(text));
  return hit ? { forced: hit[1], query: text.replace(hit[0], '').trim() } : { forced: null, query: text };
}
