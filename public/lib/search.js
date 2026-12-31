// Поиск по полке: общий для бота и сайта.
// Понимает окончания («дюну» → «Дюна»), опечатки («интерстелар»), неправильную раскладку («lzyf»),
// транслит («dyuna», «Гослинг» → Gosling) и фильтры словами («комедии хочу», «Таня книги», «90-е»).

const CYR_LAT = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm',
  н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya', і: 'i', ї: 'yi', є: 'ye', ґ: 'g',
};

// Клавиатура: та же клавиша в английской и русской раскладке.
const EN = "qwertyuiop[]asdfghjkl;'zxcvbnm,.`";
const RU = 'йцукенгшщзхъфывапролджэячсмитьбюё';
const EN_RU = Object.fromEntries([...EN].map((c, i) => [c, RU[i]]));
const RU_EN = Object.fromEntries([...RU].map((c, i) => [c, EN[i]]));

const ENDINGS = [
  'иями', 'ями', 'ами', 'ого', 'его', 'ому', 'ему', 'ыми', 'ими', 'ией', 'иях',
  'ая', 'яя', 'ое', 'ее', 'ые', 'ие', 'ий', 'ый', 'ой', 'ей', 'ую', 'юю', 'ом', 'ем', 'ам', 'ям',
  'ах', 'ях', 'ов', 'ев', 'ью', 'ия', 'ии', 'ье', 'ья', 'ию', 'ым', 'им',
  'а', 'я', 'о', 'е', 'ы', 'и', 'у', 'ю', 'ь', 'й',
];

/** Нижний регистр, ё → е, только буквы и цифры. */
export function norm(s) {
  return String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function words(s) {
  return norm(s).split(' ').filter(Boolean);
}

/** Простое отсечение русских окончаний: «дюну» и «дюна» → «дюн», «комедии» и «комедия» → «комед». */
export function stem(word) {
  const w = String(word || '');
  if (!/[а-я]/.test(w) || w.length < 4) return w;
  for (const e of ENDINGS) {
    if (w.endsWith(e) && w.length - e.length >= 3) return w.slice(0, -e.length);
  }
  return w;
}

export function translit(s) {
  return [...String(s || '')].map((c) => (c in CYR_LAT ? CYR_LAT[c] : c)).join('');
}

/** Текст, набранный не в той раскладке: «lzyf» → «дяна», «вгту» → «dune». */
export function swapLayout(s) {
  const t = String(s || '').toLowerCase();
  if (/[a-z]/.test(t) && !/[а-яё]/.test(t)) return [...t].map((c) => EN_RU[c] ?? c).join('');
  if (/[а-яё]/.test(t) && !/[a-z]/.test(t)) return [...t].map((c) => RU_EN[c] ?? c).join('');
  return null;
}

/** Расстояние Дамерау-Левенштейна с ранним выходом (нам нужно только «≤ max»). */
export function editDistance(a, b, max = 2) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const prev2 = new Array(b.length + 1).fill(0);
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
      if (v < best) best = v;
    }
    if (best > max) return max + 1;
    for (let j = 0; j <= b.length; j++) prev2[j] = prev[j];
    prev = cur;
  }
  return prev[b.length];
}

function allowedTypos(term) {
  if (term.length >= 9) return 2;
  if (term.length >= 5) return 1;
  return 0;
}

/** Слово из запроса совпадает со словом из записи? */
export function termMatchesWord(term, word) {
  if (!term || !word) return false;
  if (word.startsWith(term)) return true;
  const ts = stem(term);
  if (ts.length >= 3 && word.startsWith(ts)) return true;
  const typos = allowedTypos(term);
  if (!typos) return false;
  if (editDistance(term, word, typos) <= typos) return true;
  // Опечатка в начале длинного слова: «интерстелар» ~ «интерстеллара».
  if (word.length > term.length) return editDistance(term, word.slice(0, term.length + 1), typos) <= typos;
  return false;
}

/** Набор слов записи (и их транслит), по которым ищем. */
export function wordSet(text) {
  const out = new Set();
  for (const w of words(text)) {
    out.add(w);
    if (/[а-я]/.test(w)) out.add(translit(w));
  }
  return [...out];
}

function termVariants(term) {
  const v = new Set([term]);
  if (/[а-я]/.test(term)) v.add(translit(term));
  return [...v];
}

/** Все ли слова запроса нашлись среди слов записи. */
export function matchTerms(terms, hayWords, { fuzzy = true } = {}) {
  const hit = (tv, w) => (fuzzy ? termMatchesWord(tv, w) : (w.startsWith(tv) || (stem(tv).length >= 3 && w.startsWith(stem(tv)))));
  return terms.every((t) => termVariants(t).some((tv) => hayWords.some((w) => hit(tv, w))));
}

// ---------- фильтры словами ----------

const TYPE_WORDS = [
  [/^(фильм|кино|киношк|movie|film)/, ['movie']],
  [/^(сериал|series|show)/, ['series']],
  [/^(аниме|anime|анимешк)/, ['anime']],
  [/^(книг|книжк|book|почитать|читал|прочитать)/, ['book']],
  [/^(игр|игруш|game|поиграть)/, ['game']],
  [/^(видео|ролик|ютуб|youtube|video)/, ['video']],
  [/^(покупк|купить|товар)/, ['purchase']],
  [/^(событи|концерт|спектакл|театр|выставк|ивент)/, ['event']],
  [/^(мест[аоу]?|кафе|кафешк\p{L}*|бар[ыа]?|поесть|покушать|пообедать|поужинать)$/u, ['place']],
  [/^ресторан/, ['place']],
  [/^(посмотреть|глянуть|смотреть)$/, ['movie', 'series', 'anime', 'video']],
  [/^(сходить|пойти)$/, ['event', 'place']],
];

const STATUS_WORDS = [
  [/^(хочу|хотим|хотел|хотела|хотели|хочет|запланирован)/, 'want'],
  [/^(смотрим|смотрю|читаю|читаем|играю|играем|начали|начатые|в процессе|процесс)/, 'in_progress'],
  [/^(посмотрел|посмотрен|просмотрен|прочитал|прочитан|прочел|прочла|пройден|прошли|прошел|купил|куплен|сходили|были|готов|законч)/, 'done'],
];

const COUNTRY_WORDS = [
  [/^(корейск|корея|дорам)/, 'KR'], [/^(японск|япони)/, 'JP'], [/^(турецк|турци)/, 'TR'],
  [/^(британск|английск|англи)/, 'GB'], [/^(американск|сша)/, 'US'], [/^(французск|франци)/, 'FR'],
  [/^(испанск|испани)/, 'ES'], [/^(итальянск|итали)/, 'IT'], [/^(немецк|германи)/, 'DE'],
  [/^(индийск|индия|болливуд)/, 'IN'], [/^(китайск|кита)/, 'CN'], [/^(русск|российск)/, 'RU'],
  [/^(украинск|украин)/, 'UA'], [/^(шведск)/, 'SE'], [/^(датск)/, 'DK'], [/^(норвежск)/, 'NO'],
  [/^(ирландск)/, 'IE'], [/^(польск)/, 'PL'], [/^(канадск)/, 'CA'], [/^(австралийск)/, 'AU'],
];

const STOP = new Set([
  'что', 'у', 'нас', 'есть', 'ли', 'из', 'мы', 'какие', 'какой', 'какая', 'какое', 'покажи', 'показать', 'все', 'всё',
  'на', 'полке', 'полка', 'по', 'с', 'в', 'во', 'а', 'и', 'про', 'еще', 'ещё', 'что-нибудь', 'нибудь', 'то', 'бы',
  'сегодня', 'вечером', 'нам', 'мне', 'для', 'там', 'тут', 'найди', 'найти', 'есть-ли', 'это', 'эти', 'наши', 'наш',
  'добавил', 'добавила', 'добавили', 'список', 'нашей', 'нашем', 'наших', 'можно', 'хочется', 'какую', 'каких',
  'вдвоем', 'вдвоём', 'выбери', 'посоветуй', 'подбери', 'предложи', 'давай', 'ну',
]);

const DECADES = {
  двадцат: 1920, тридцат: 1930, сороков: 1940, пятидесят: 1950, шестидесят: 1960, семидесят: 1970,
  восьмидесят: 1980, девяност: 1990, нулев: 2000, десят: 2010, двухтысячн: 2000,
};

/** Имя → основа для узнавания в падежах: «Таня» → «тан», «Игорь» → «игор». */
function nameStem(name) {
  const n = norm(name);
  return n.length > 3 ? n.replace(/[аяьйоеиыу]$/, '') : n;
}

/**
 * Разбирает запрос на фильтры и оставшийся текст.
 * names — кто пользуется полкой (для «Таня», «Игоря»).
 */
export function parseQuery(query, names = []) {
  const raw = String(query || '').toLowerCase().replace(/ё/g, 'е');
  const out = {
    types: [], status: null, who: null, both: false, oldest: false,
    yearMin: null, yearMax: null, runtimeMax: null, runtimeMin: null, countries: [], terms: [],
  };
  let text = ` ${raw} `;
  const take = (re, fn) => {
    text = text.replace(re, (...m) => { fn(m); return ' '; });
  };

  take(/(?:^|\s)(?:до|меньше|не больше|не дольше)\s+(\d{1,3})\s*(час\p{L}*|ч|мин\p{L}*)(?=\s|$)/gu, (m) => {
    const n = Number(m[1]);
    out.runtimeMax = /^ч/.test(m[2]) ? n * 60 : n;
  });
  take(/(?:^|\s)(до|меньше)\s+(часа|полутора часов|двух часов|трех часов|трёх часов)(?=\s|$)/g, (m) => {
    out.runtimeMax = { часа: 60, 'полутора часов': 90, 'двух часов': 120, 'трех часов': 180, 'трёх часов': 180 }[m[2]];
  });
  take(/(?:^|\s)на\s+(час|часик|полтора часа|пару часов|два часа)(?=\s|$)/g, (m) => {
    out.runtimeMax = { час: 75, часик: 75, 'полтора часа': 100, 'пару часов': 130, 'два часа': 130 }[m[1]];
  });
  take(/(?:^|\s)(коротк\p{L}*|недлинн\p{L}*|небольш\p{L}*)(?=\s|$)/gu, () => { out.runtimeMax = out.runtimeMax || 105; });
  take(/(?:^|\s)(длинн\p{L}*|долг\p{L}*)(?=\s|$)/gu, () => { out.runtimeMin = 140; });
  take(/(?:^|\s)(оба|обоих|вместе|общие|общее|общих)(?:\s+(?:хотим|хотят|хочем))?(?=\s|$)/g, () => { out.both = true; });
  take(/(?:^|\s)(давно\s+лежит|давно\s+лежат|давно|залежал\p{L}*|самое старое|самые старые)(?=\s|$)/gu, () => { out.oldest = true; });
  take(/(?:^|\s)(?:19|20)?(\d0)\s*-?\s*(?:е|х|ые|ых|s)(?=\s|$)/g, (m) => {
    const d = Number(m[1]);
    const start = d >= 30 ? 1900 + d : 2000 + d;
    out.yearMin = start;
    out.yearMax = start + 9;
  });
  take(/(?:^|\s)((?:19|20)\d{2})(?:\s*(?:год\p{L}*|г\.?))?(?=\s|$)/gu, (m) => {
    out.yearMin = Number(m[1]);
    out.yearMax = Number(m[1]);
  });
  take(/(?:^|\s)(новинк\p{L}*|новые|новое|свеж\p{L}*)(?=\s|$)/gu, () => { out.yearMin = new Date().getUTCFullYear() - 1; });
  take(/(?:^|\s)(старые|старое|старый|классик\p{L}*)(?=\s|$)/gu, () => { out.yearMax = 1999; });
  take(/(?:^|\s)в\s+процессе(?=\s|$)/g, () => { out.status = 'in_progress'; });

  const stems = names.map((n) => [n, nameStem(n)]).filter(([, s]) => s.length >= 3);
  for (const w of words(text)) {
    if (STOP.has(w)) continue;
    const dec = Object.entries(DECADES).find(([k]) => w.startsWith(k));
    if (dec && /[ыи]е$|[ыи]х$/.test(w)) { out.yearMin = dec[1]; out.yearMax = dec[1] + 9; continue; }
    const person = stems.find(([n, s]) => w.startsWith(s) && w.length <= norm(n).length + 3);
    if (person) { out.who = person[0]; continue; }
    const st = STATUS_WORDS.find(([re]) => re.test(w));
    if (st) { out.status = st[1]; continue; }
    const country = COUNTRY_WORDS.find(([re]) => re.test(w));
    if (country) { if (!out.countries.includes(country[1])) out.countries.push(country[1]); continue; }
    const tp = TYPE_WORDS.find(([re]) => re.test(w));
    if (tp) { for (const t of tp[1]) if (!out.types.includes(t)) out.types.push(t); continue; }
    out.terms.push(w);
  }
  return out;
}

/** Есть ли в разборе хоть один фильтр, кроме текста. */
export function hasFilters(p) {
  return Boolean(p.types.length || p.status || p.who || p.both || p.yearMin || p.yearMax || p.runtimeMax
    || p.runtimeMin || p.countries.length);
}

// ---------- запись → текст для поиска ----------

function metaOf(item) {
  const m = item?.meta;
  if (!m) return {};
  if (typeof m === 'object') return m;
  try { return JSON.parse(m) || {}; } catch { return {}; }
}

/** Кто хочет запись: добавивший и все, кто нажал «тоже хочу». */
export function wantersOf(item) {
  const m = metaOf(item);
  const list = Array.isArray(m.wants) ? m.wants.slice() : [];
  if (item.added_by && !list.includes(item.added_by)) list.unshift(item.added_by);
  return list;
}

export function itemTitleText(item) {
  const m = metaOf(item);
  return [item.title, item.original_title, m.author].filter(Boolean).join(' ');
}

/** Короткие поля записи (люди, жанры, места): в них прощаем опечатки. */
export function itemTagText(item) {
  const m = metaOf(item);
  return [
    m.author, m.director, m.venue, m.city, m.cuisine, m.site, m.developer,
    ...(Array.isArray(m.cast) ? m.cast : []),
    ...(Array.isArray(m.genres) ? m.genres : []),
    ...(Array.isArray(m.keywords) ? m.keywords : []),
  ].filter(Boolean).join(' ');
}

/** Длинные поля (описание, заметка): только по началу слова. */
export function itemBodyText(item) {
  return [item.note, item.description].filter(Boolean).join(' ');
}

/** Подходит ли запись под фильтры (без текста). */
export function passesFilters(item, p) {
  const m = metaOf(item);
  if (p.types.length && !p.types.includes(item.type)) return false;
  if (p.status && item.status !== p.status) return false;
  if (p.who && item.added_by !== p.who && !(Array.isArray(m.wants) && m.wants.includes(p.who))) return false;
  if (p.both && wantersOf(item).length < 2) return false;
  const year = Number(item.year) || null;
  if (p.yearMin && (!year || year < p.yearMin)) return false;
  if (p.yearMax && (!year || year > p.yearMax)) return false;
  const runtime = Number(m.runtime) || null;
  if (p.runtimeMax && (!runtime || runtime > p.runtimeMax)) return false;
  if (p.runtimeMin && (!runtime || runtime < p.runtimeMin)) return false;
  if (p.countries.length) {
    const codes = [...(Array.isArray(m.countries) ? m.countries : []), m.lang ? ({ ko: 'KR', ja: 'JP', tr: 'TR', ru: 'RU', uk: 'UA', fr: 'FR', es: 'ES', it: 'IT', de: 'DE', hi: 'IN', zh: 'CN', sv: 'SE', da: 'DK', no: 'NO', pl: 'PL' })[m.lang] : null].filter(Boolean);
    if (!p.countries.some((c) => codes.includes(c))) return false;
  }
  return true;
}

function emptyQuery(terms = []) {
  return {
    types: [], status: null, who: null, both: false, oldest: false,
    yearMin: null, yearMax: null, runtimeMax: null, runtimeMin: null, countries: [], terms,
  };
}

function rank(items, p, raw, titleOnly) {
  const variants = [p.terms];
  const swapped = swapLayout(raw);
  if (swapped) variants.push(words(swapped).filter((w) => !STOP.has(w)));
  const scored = [];
  items.forEach((it, i) => {
    if (!passesFilters(it, p)) return;
    if (!p.terms.length) { scored.push({ it, score: 3, i }); return; }
    const titleWords = wordSet(itemTitleText(it));
    let score = null;
    for (const terms of variants) {
      if (!terms.length) continue;
      const joined = terms.join(' ');
      if (joined === norm(it.title) || (it.original_title && joined === norm(it.original_title))) { score = 0; break; }
      if (matchTerms(terms, titleWords)) { score = Math.min(score ?? 9, 1); continue; }
      if (titleOnly) continue;
      const tags = wordSet(itemTagText(it));
      const all = [...titleWords, ...tags];
      if (matchTerms(terms, all) || matchTerms(terms, [...all, ...wordSet(itemBodyText(it))], { fuzzy: false })) {
        score = Math.min(score ?? 9, 2);
      }
    }
    if (score != null) scored.push({ it, score, i });
  });
  scored.sort((a, b) => a.score - b.score || a.i - b.i);
  return scored.map((x) => x.it);
}

/**
 * Поиск по списку записей (свежие первыми). Возвращает записи по релевантности:
 * сначала совпадение в названии, потом в остальном (актёры, жанры, заметки).
 * titleOnly — искать только в названии (проверка «уже есть на полке»).
 * Если фильтры словами ничего не дали («Игра престолов» — это не тип «игра»), ищем просто по тексту.
 */
export function searchList(items, query, { names = [], titleOnly = false, parsed = null } = {}) {
  const raw = String(query || '');
  // «🔥» и «???» — не «показать всё», а «ничего не нашлось».
  if (raw.trim() && !words(raw).length) return [];
  const p = parsed || (titleOnly ? emptyQuery(words(raw)) : parseQuery(raw, names));
  let res = rank(items, p, raw, titleOnly);
  if (!res.length && !titleOnly && hasFilters(p) && words(raw).length) {
    res = rank(items, emptyQuery(words(raw).filter((w) => !STOP.has(w))), raw, false);
  }
  if (p.oldest) res = res.slice().reverse();
  return res;
}

/** Совпадает ли название записи с запросом почти целиком (для «посмотрели Дюну»). */
export function sameTitle(item, query) {
  const q = words(query).map(stem).join(' ');
  if (!q) return false;
  return [item.title, item.original_title].filter(Boolean).some((t) => words(t).map(stem).join(' ') === q);
}

/**
 * Строгая проверка «это та же запись»: каждое слово запроса (без окончания) есть в названии.
 * «Дюну» ~ «Дюна: Часть вторая», но «Он» не совпадает с «Она».
 */
export function titleContains(item, query) {
  const q = words(query).map(stem);
  if (!q.length) return false;
  return [item.title, item.original_title].filter(Boolean).some((t) => {
    const tw = words(t).map(stem);
    return q.every((w) => tw.some((x) => x === w || (w.length >= 5 && editDistance(w, x, 1) <= 1)));
  });
}
