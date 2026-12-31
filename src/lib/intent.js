// Что человек хочет сказать сообщением: добавить новое, отметить уже лежащее, спросить про полку и т.п.
// Только правила, без Claude: это бесплатно и мгновенно.

const DONE_VERBS = String.raw`(?:по|про|до)смотрел[аи]?|(?:по|про|до)смотрели|глянул[аи]?|заценил[аи]?|прочитал[аи]?|прочла|прочли|прочёл|прочел|дочитал[аи]?|дослушал[аи]?|прошл[аи]|прошёл|прошел|доиграл[аи]?|закончил[аи]?|купил[аи]?|сходил[аи]?|побывал[аи]?|были в|был в|была в|сходили на|сходили в`;
const PROGRESS_VERBS = String.raw`начали|начал[аи]?|начинаем|смотрим|смотрю|читаю|читаем|играю|играем|взялись за|взял[аи]? читать`;
const DELETE_VERBS = String.raw`удали|удалить|убери|убрать|сотри`;
const RATE_VERBS = String.raw`оцени|оценка|оценить|ставлю`;
// «мы вчера посмотрели Дюну»: слова вокруг глагола, которые к названию не относятся.
const AROUND = String.raw`мы|я|уже|вчера|сегодня|вечером|наконец|наконец-то|вместе|вдво[её]м|только что|на выходных`;
const LEAD_RE = new RegExp(String.raw`^(?:(?:${AROUND})[\s,]+)+(?=(?:${DONE_VERBS}|${PROGRESS_VERBS})(?:\s|$))`, 'iu');
const LEAD_TITLE_RE = /^(?:(?:вчера|сегодня|наконец-то|наконец|вместе|уже)\s+)+(?=\S)/iu;
const TRAIL_RE = new RegExp(String.raw`(?:[\s,]+(?:${AROUND}))+$`, 'iu');

const NUM = String.raw`10|[1-9](?:[.,]\d)?`; // «8» и «8,5»
const OF_TEN = String.raw`\s*(?:\/\s*10|из\s*10|балл\p{L}*)`;
const ACTION_RE = new RegExp(String.raw`^(${DONE_VERBS}|${PROGRESS_VERBS}|${DELETE_VERBS}|${RATE_VERBS})\s+(.+)$`, 'iu');
// Оценка в конце: «Дюну, 8», «Дюну — 9/10», «Дюну на 7», «Дюну 8,5». Просто «Дюну 2» — это название («Дюна 2»).
const RATING_TAIL_RE = new RegExp(String.raw`(?:\s*[,—:–-]\s*(?:на\s+)?|\s+на\s+)(${NUM})(?:${OF_TEN})?\s*[!.]*$|\s+(${NUM})${OF_TEN}\s*[!.]*$|\s+([1-9][.,]\d)\s*[!.]*$`, 'iu');
const PLAIN_RATING_TAIL_RE = new RegExp(String.raw`\s+(${NUM})\s*[!.]*$`, 'u');

const NUMBER_WORDS = { один: 1, одна: 1, два: 2, две: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10 };
// Из голосового оценка приходит словом: «Дюну, восемь». Одно слово «Семь» — это название фильма.
const digits = (t) => t.replace(/([\s,—:–-])(один|одна|два|две|три|четыре|пять|шесть|семь|восемь|девять|десять)(\s+из\s+десяти)?[.!]*$/iu,
  (m, sep, w) => `${sep}${NUMBER_WORDS[w.toLowerCase()]}/10`);

const toRating = (v) => Math.max(1, Math.min(10, Math.round(Number(String(v).replace(',', '.')))));
const isVerb = (verbs, word) => new RegExp(`^(?:${verbs})$`, 'iu').test(word);
const actionOf = (verb) => (isVerb(DONE_VERBS, verb) ? 'done' : isVerb(PROGRESS_VERBS, verb) ? 'in_progress' : isVerb(DELETE_VERBS, verb) ? 'delete' : null);

/** «Дюну, 8» → { title: 'Дюну', rating: 8 }. */
function cutRating(text, plain = false) {
  const t = digits(text.replace(TRAIL_RE, ''));
  const r = t.match(RATING_TAIL_RE) || (plain ? t.match(PLAIN_RATING_TAIL_RE) : null);
  return r && r.index > 0 ? { title: t.slice(0, r.index).trim(), rating: toRating(r[1] || r[2] || r[3]) } : { title: text, rating: null };
}

const cleanTitle = (t) => t.replace(LEAD_TITLE_RE, '').replace(/^(на|в|во)\s+/i, '').replace(/[.!?]+$/, '').replace(TRAIL_RE, '').replace(/^[«"]|[»"]$/g, '').trim();

/**
 * «Посмотрели Дюну, 8» → { action: 'done', verb: 'посмотрели', title: 'Дюну', rating: 8 }.
 * «Начали Тьму» → in_progress, «удали Барби» → delete, «оцени Дюну 9» → rate.
 * soft — фраза только похожа на действие («Дюну посмотрели», «Дюна 9/10»): верим ей, если такое есть на полке.
 */
export function parseAction(text) {
  const t = String(text || '').trim().replace(LEAD_RE, '');
  if (t.length > 120 || /https?:\/\/|\n/i.test(t)) return null;
  const m = t.match(ACTION_RE);
  if (!m) return parseSoftAction(t);
  const verb = m[1].toLowerCase();
  const { title: raw, rating } = cutRating(m[2].trim(), isVerb(RATE_VERBS, verb));
  const title = cleanTitle(raw);
  if (!title || title.split(/\s+/).length > 8) return null;
  const action = actionOf(verb) || (rating ? 'rate' : null);
  return action ? { action, title, rating, verb } : null;
}

const SOFT_VERB_RE = new RegExp(String.raw`^(.+?)\s+(${DONE_VERBS}|${PROGRESS_VERBS})$`, 'iu');
const SOFT_RATE_RE = new RegExp(String.raw`^(.+?)[\s,—:–-]+(${NUM})\s*(?:\/|из)\s*10\s*[!.]*$`, 'iu');

function parseSoftAction(t) {
  if (/\?\s*$/.test(t)) return null;
  const rate = t.match(SOFT_RATE_RE);
  if (rate) return { action: 'rate', title: cleanTitle(rate[1]), rating: toRating(rate[2]), verb: '', soft: true };
  const { title, rating } = cutRating(t);
  const m = title.replace(TRAIL_RE, '').match(SOFT_VERB_RE);
  if (!m || m[1].split(/\s+/).length > 6) return null;
  const name = cleanTitle(m[1]);
  return name ? { action: actionOf(m[2]), title: name, rating, verb: m[2].toLowerCase(), soft: true } : null;
}

const RATING_ONLY_RE = new RegExp(String.raw`^[⭐★\s]*(${NUM})(?:${OF_TEN})?\s*[⭐★!.\s]*$`, 'iu');

/** Сообщение из одной оценки: «8», «8,5», «9/10!», «8 из 10», «восемь» → число от 1 до 10 или null. */
export function parseRating(text) {
  const t = String(text || '').trim();
  const word = NUMBER_WORDS[t.toLowerCase().replace(/[.!]+$/, '')];
  if (word) return word;
  const m = t.match(RATING_ONLY_RE);
  return m ? toRating(m[1]) : null;
}

/**
 * Ответ на карточку, который не заметка, а действие с ней: «посмотрели», «посмотрели, 8», «удали», «тоже хочу».
 * → { action, rating } или null. action: done | in_progress | delete | want | rate.
 */
export function parseCardReply(text) {
  const t = String(text || '').trim();
  const rating = parseRating(t);
  if (rating) return { action: 'rate', rating };
  if (/^(?:я\s+)?тоже\s+хочу[!.]*$/iu.test(t)) return { action: 'want', rating: null };
  const cut = cutRating(t);
  const verb = cut.title.replace(/^(мы|я)\s+(?:его|е[её]|это|их)\s+/iu, '').replace(LEAD_RE, '').replace(/[.!]+$/, '').replace(TRAIL_RE, '').replace(/\s+(?:его|е[её]|это|их)$/iu, '').trim();
  const action = actionOf(verb);
  return action && action !== 'rate' ? { action, rating: action === 'delete' ? null : cut.rating } : null;
}

// ---------- «добавь …», «хочу посмотреть …» ----------

const ASK_RE = /^(?:добавь(?:те)?|запиши(?:те)?|закинь|поставь|сохрани)\s+(?:(?:на|в)\s+(?:полку|список)\s+)?/iu;
const WISH_RE = /^(?:(?:я|мы|давай(?:те)?|ещ[её]|потом|надо|нужно|хочу|хотим|хочется|можно|бы)\s+)+(посмотреть|посмотрим|глянуть|глянем|досмотреть|почитать|прочитать|почитаем|послушать|поиграть|поиграем|пройти|купить|купим)\s+(?:в\s+|на\s+)?/iu;

/** Просьба вокруг названия: «добавь Дюну», «хочу почитать Дюну» → { text: 'Дюну', type: 'book' | … | null } или null. */
export function stripRequest(text) {
  const t = String(text || '').trim();
  const asked = t.replace(ASK_RE, '');
  const m = asked.match(WISH_RE);
  const rest = (m ? asked.slice(m[0].length) : asked).trim();
  if (rest === t || !rest) return null;
  const verb = (m?.[1] || '').toLowerCase();
  const type = /чита/.test(verb) ? 'book' : /игра|пройти/.test(verb) ? 'game' : /куп/.test(verb) ? 'purchase' : null;
  return { text: rest, type };
}

/** «Дюну» → «Дюна», «Зелёную милю» → «Зелёная миля»: в каталоге названия в именительном падеже. null, если менять нечего. */
export function nominative(title) {
  const out = String(title || '').split(/(\s+)/)
    .map((w) => (w.length < 4 || !/^[«"]?[а-яё-]+[»",:.]*$/iu.test(w) ? w
      : w.replace(/ую(?=[^а-яё]*$)/iu, 'ая').replace(/юю(?=[^а-яё]*$)/iu, 'яя').replace(/у(?=[^а-яё]*$)/iu, 'а').replace(/ю(?=[^а-яё]*$)/iu, 'я')))
    .join('');
  return out === title ? null : out;
}

// ---------- не название ----------

const THANKS_RE = /^(?:(?:большое|огромное)\s+)?(?:спасибо|спасибки|спс|благодарю|thanks|thank you|thx)(?:\s+(?:большое|огромное|тебе|вам))?[\s!.)❤️🙏]*$/iu;
const HELLO_RE = /^(?:привет(?:ик)?|здравствуй(?:те)?|добр(?:ое утро|ый день|ый вечер)|hi|hello)[\s!.)👋]*$/iu;
const OK_RE = /^(?:ок|окей|ok|okay|понятно|понял[аи]?|ясно)[\s!.)👍]*$/iu;

/** «спасибо», «привет», «ок»: ответить по-человечески, а не искать такой фильм. */
export function smallTalk(text) {
  const t = String(text || '').trim();
  return THANKS_RE.test(t) ? 'thanks' : HELLO_RE.test(t) ? 'hello' : OK_RE.test(t) ? 'ok' : null;
}

// «что у нас из комедий?», «что Таня хотела почитать», «есть ли у нас Дюна»
const QUESTION_HEAD = /^(что\s+у\s+нас|что\s+есть|что\s+мы\s+(?:уже\s+|ещ[её]\s+)?(?:хот|смотр|посмотр|чита|прочит|игра|добав|куп|планир|собир)\p{L}*|что\s+лежит|есть\s+ли|есть\s+у\s+нас|у\s+нас\s+есть|покажи|показать|какие\s+у\s+нас|какие\s+есть|сколько\s+у\s+нас|что\s+(?:из|по)\s+)/iu;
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

const LIST_HEAD_TYPES = [
  [/фильм|кино/iu, 'movie'], [/сериал/iu, 'series'], [/аниме/iu, 'anime'], [/книг|почитать|прочитать/iu, 'book'],
  [/игр|поиграть/iu, 'game'], [/купить|покупк/iu, 'purchase'],
];
const LIST_HEAD_RE = /(?:^|\s)(?:фильм\p{L}*|кино|сериал\p{L}*|аниме|мульт\p{L}*|книг\p{L}*|игр[аыу]?|игр|список|подборк\p{L}*|топ|посмотреть|глянуть|почитать|прочитать|поиграть|купить|покупк\p{L}*|хочу|хотим|добавь|добавить|вишлист)(?=\s|$)/iu;
const LIST_MAX_TITLES = 40;

/**
 * Несколько названий одним сообщением: по строкам или через запятую (от трёх штук).
 * «Дюна, Интерстеллар, Начало» → { titles: ['Дюна', 'Интерстеллар', 'Начало'], type: null, sure: false }.
 * Заголовок («Фильмы:», «Топ-10 книг») — не название, а подсказка типа.
 * sure: false — через запятую бывает и одно название («Карты, деньги, два ствола»), его надо сначала проверить.
 */
export function parseList(text) {
  const t = String(text || '').trim();
  if (!t || /https?:\/\//i.test(t)) return null;
  const NUMBERED = /^\s*(?:\d{1,2}[.)]\s*|[-–—•*·▪✅]\s*)/u;
  const clean = (s) => s.replace(NUMBERED, '').replace(/[.;,]+$/, '').trim();
  let lines = t.split(/\n+/).filter((l) => l.trim());
  let head = '';
  if (lines.length > 2) {
    // Первая строка — заголовок: кончается двоеточием или она одна без номера.
    const first = lines[0].trim();
    if (/:$/.test(first) || (!NUMBERED.test(first) && lines.slice(1).every((l) => NUMBERED.test(l)))) [head, ...lines] = lines;
  }
  let parts = lines.map(clean).filter(Boolean);
  let sure = parts.length > 1;
  if (parts.length < 2) {
    const one = (parts[0] || '').match(/^([^:,]{3,40}):\s*(.+)$/su);
    const headed = one && LIST_HEAD_RE.test(one[1]);
    if (headed) head = one[1];
    parts = (headed ? one[2] : parts[0] || '').split(/\s*[,;]\s*/).map(clean).filter(Boolean);
    sure = Boolean(headed);
    if (parts.length < (headed ? 2 : 3)) return null;
    if (parts.some((p) => p.split(/\s+/).length > 5)) return null;
  }
  if (parts.length > LIST_MAX_TITLES || parts.some((p) => p.length > 80)) return null;
  // Описание словами из нескольких строк — не список.
  if (parts.some((p) => /(^|\s)(где|который|которая|которые|в котором|про то)(\s|$)/iu.test(p))) return null;
  return { titles: parts, type: LIST_HEAD_TYPES.find(([re]) => re.test(head))?.[1] || null, sure };
}

/** Только названия из parseList. */
export function splitList(text) {
  return parseList(text)?.titles || null;
}

/** «Дюна, Барби» → два названия. Проверяем, только если такого целого названия нигде не нашлось. */
export function splitPair(text) {
  const parts = String(text || '').split(/\s*,\s*/).map((p) => p.trim()).filter(Boolean);
  return parts.length === 2 && parts.every((p) => p.split(/\s+/).length <= 5 && /\p{L}{2,}|\d{2,}/u.test(p)) ? parts : null;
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

const TAIL_TYPE_RE = /^(.+?)[\s,(—–-]+(фильм|кино|мультфильм|мультик|мульт|сериал|аниме|книга|игра|movie|series|book|game)\)?[.!]*$/iu;

/** Тип в конце: «Тьма сериал», «Дюна (книга)» → { forced: 'series', query: 'Тьма' } или null. */
export function splitTailType(text) {
  const m = String(text || '').trim().match(TAIL_TYPE_RE);
  if (!m) return null;
  const word = m[2].toLowerCase();
  const forced = /^мульт/.test(word) ? 'movie' : splitType(word).forced;
  return forced ? { forced, query: m[1].trim() } : null;
}

/** «кино на Дюну», «концерт Hozier», «фильм Дюна» → само название, без слова о том, что это. null, если такого слова нет. */
export function bareTitle(title) {
  const cinema = String(title || '').match(/^(?:кино|кинотеатр)\s+на\s+(.+)$/iu);
  if (cinema) return { forced: 'movie', query: cinema[1].trim() };
  const event = String(title || '').match(/^(?:концерт|спектакль|мюзикл|выставку|фестиваль|балет|оперу|стендап|ресторан|кафе|бар)\s+(.+)$/iu);
  if (event) return { forced: null, query: event[1].trim() };
  const typed = splitType(title);
  return typed.forced && typed.query ? typed : splitTailType(title);
}
