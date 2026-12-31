// Разбор даты и времени, которые человек пишет боту: «25.07 19:30», «25 июля в 19», «завтра 20:00».

// Слово целиком, а не его начало: «12 марта» — дата, а «12 маршалов» — нет.
const MONTHS = [
  'янв(?:ар[ья])?|jan(?:uary)?', 'фев(?:рал[ья])?|feb(?:ruary)?', 'март?а?|mar(?:ch)?', 'апр(?:ел[ья])?|apr(?:il)?', 'ма[йя]|may',
  'июн[ья]?|june?', 'июл[ья]?|july?', 'авг(?:уста?)?|aug(?:ust)?', 'сен(?:т|тябр[ья])?|sep(?:t|tember)?', 'окт(?:ябр[ья])?|oct(?:ober)?',
  'ноя(?:бр[ья])?|nov(?:ember)?', 'дек(?:абр[ья])?|dec(?:ember)?',
].map((m) => new RegExp(`^(?:${m})$`));

const START = String.raw`(?<![a-zа-я\d])`; // \b не работает с кириллицей
const END = String.raw`(?![a-zа-я\d])`;
const DAY_RE = new RegExp(`${START}(послезавтра|завтра|сегодня)${END}`);
const WEEKDAY_RE = new RegExp(`${START}(понедельник|вторник|сред[уа]|четверг|пятниц[уа]|суббот[уа]|воскресень[ея]|(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?)${END}`);
const CINEMA_RE = /cinema|imax|omniplex|odeon|vue|cineworld|lighthouse|синема|кино|аймакс|омниплекс|одеон/;

const pad = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

function validDate(y, m, d) {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

function monthOf(word) {
  return MONTHS.findIndex((re) => re.test(word.toLowerCase())) + 1;
}

/** Год для «25.07» без года: внутри периода события, иначе ближайший будущий. */
function guessYear(m, d, event, today) {
  for (const y of [event.date, event.end_date].filter(Boolean).map((v) => Number(v.slice(0, 4)))) {
    const v = iso(y, m, d);
    if ((!event.date || v >= event.date) && (!event.end_date || v <= event.end_date)) return y;
  }
  const y = Number(today.slice(0, 4));
  return iso(y, m, d) >= today ? y : y + 1;
}

/**
 * Текст → { date: 'YYYY-MM-DD', time: 'HH:MM' | null } или null.
 * event — meta события (date, end_date, time): помогает с годом и с «только время».
 */
export function parseTicketDate(text, event = {}, today = dublinParts().date) {
  let s = ` ${String(text || '').toLowerCase().replace(/ё/g, 'е')} `;
  let date = null;
  let found = null;
  let loose = false; // дата названа только словом: «завтра», «в пятницу»

  // 2027-07-25
  if ((found = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/)) && validDate(+found[1], +found[2], +found[3])) {
    date = iso(+found[1], +found[2], +found[3]);
  }
  // 25 июля [2027] / 25 jul
  if (!date && (found = s.match(/(\d{1,2})\s+([a-zа-я]{3,})\.?(?:\s+(\d{4}))?/))) {
    const m = monthOf(found[2]);
    const d = +found[1];
    const y = found[3] ? +found[3] : (m ? guessYear(m, d, event, today) : 0);
    if (m && validDate(y, m, d)) date = iso(y, m, d);
    else found = null;
  }
  // 25.07[.2027] или 25/07 (первое подходящее, чтобы «19.30 25.07» тоже работало)
  if (!date) {
    found = null;
    for (const c of s.matchAll(/(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?(?![\d:])/g)) {
      const d = +c[1];
      const m = +c[2];
      if (m < 1 || m > 12) continue;
      let y = c[3] ? +c[3] : guessYear(m, d, event, today);
      if (y < 100) y += 2000;
      if (validDate(y, m, d)) { date = iso(y, m, d); found = c; break; }
    }
  }
  if (date && found) s = s.replace(found[0], ' ');
  if (!date) {
    const base = new Date(`${today}T00:00:00Z`);
    const day = s.match(DAY_RE);
    const wd = !day && s.match(WEEKDAY_RE);
    if (day) {
      base.setUTCDate(base.getUTCDate() + { сегодня: 0, завтра: 1, послезавтра: 2 }[day[1]]);
    } else if (wd) {
      const days = ['воскрес', 'понедел', 'вторн', 'сред', 'четв', 'пятн', 'суббот'];
      const en = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
      let want = days.findIndex((d) => wd[1].startsWith(d));
      if (want < 0) want = en.indexOf(wd[1].slice(0, 3));
      base.setUTCDate(base.getUTCDate() + ((want - base.getUTCDay() + 7) % 7));
    }
    if (day || wd) {
      date = base.toISOString().slice(0, 10);
      loose = true;
      s = s.replace((day || wd)[0], ' ');
    }
  }

  // Время: 19:30, 19.30, 7:30pm, «в 19», «в 7 вечера»
  let time = null;
  const t = s.match(/(\d{1,2})[:.](\d{2})\s*(am|pm)?/) || s.match(/(\d{1,2})()\s*(am|pm)/) || s.match(/(?:^|\s)(?:в|at)\s*(\d{1,2})()\s*(am|pm|вечера|утра|дня|ч\b|час)?/);
  if (t) {
    let h = +t[1];
    const min = t[2] ? +t[2] : 0;
    const suffix = t[3] || '';
    if ((suffix === 'pm' || suffix === 'вечера' || suffix === 'дня') && h < 12) h += 12;
    if (suffix === 'am' && h === 12) h = 0;
    if (h <= 23 && min <= 59) time = `${pad(h)}:${pad(min)}`;
    s = s.replace(t[0], ' ');
  }
  // «в пятницу 19»: одинокое число после дня — это час.
  if (loose && !time && /^\s*во?\s/.test(s)) {
    s = s.replace(/(?<!\d)(1\d|2[0-3])(?!\d)/, (h) => { time = `${h}:00`; return ' '; });
  }
  // Что осталось после даты и времени: например, кинотеатр «Arc Cinema».
  const rest = String(text || '').trim() && s
    .replace(/(^|\s)(в|во|at|on|на|сеанс|сегодня|завтра|послезавтра)(?=\s|$)/g, ' ')
    .replace(/[\s,.;:–—-]+/g, ' ').trim();

  // «Завтрак у Тиффани», «Пятница 13» — новое название, а не ответ про сеанс: рядом с днём нет ни времени, ни кинотеатра.
  if (loose && !time && rest && !CINEMA_RE.test(rest)) return null;

  // Только время, а событие в один день: берём дату события.
  if (!date && time && event.date && (!event.end_date || event.end_date === event.date)) date = event.date;
  if (!date) return null;
  if (!time && event.time && /^\d{1,2}:\d{2}$/.test(event.time) && (!event.end_date || event.end_date === event.date)) {
    time = event.time.padStart(5, '0');
  }
  return { date, time, rest: /\p{L}{2,}/u.test(rest || '') ? rest : '' };
}

/** Похоже ли сообщение на попытку написать дату (а не на новое название вроде «Терминатор 2»). */
export function looksLikeDate(text) {
  const s = String(text || '').toLowerCase();
  if (!/\d/.test(s)) return false;
  const words = s.replace(/[\d.,:/\-]+/g, ' ').split(/\s+/).filter(Boolean);
  const ok = /^(в|во|at|am|pm|утра|вечера|дня|ночи|ч|час|часов|года?|г|сегодня|завтра|послезавтра|понедельник|вторник|среду|четверг|пятницу|субботу|воскресенье)$/;
  return words.every((w) => ok.test(w) || monthOf(w) > 0);
}

// ---------- время по Дублину (напоминания, сводка) ----------

const TZ = 'Europe/Dublin';

/** Дата и время по Дублину: { date: '2026-12-19', hour: 20, weekday: 'Sat' }. */
export function dublinParts(now = new Date()) {
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23',
  });
  const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute), weekday: p.weekday };
}

/** Местное время в Дублине → момент в UTC (учитывает летнее время). */
export function dublinToUtc(date, time = '00:00') {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const p = dublinParts(new Date(guess));
  const [gy, gmo, gd] = p.date.split('-').map(Number);
  const shown = Date.UTC(gy, gmo - 1, gd, p.hour, p.minute);
  return new Date(guess - (shown - guess));
}

export function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
