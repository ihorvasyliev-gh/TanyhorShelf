// Разбор даты и времени, которые человек пишет боту: «25.07 19:30», «25 июля в 19», «завтра 20:00».

const MONTH_STEMS = [
  ['янв', 'jan'], ['фев', 'feb'], ['мар', 'mar'], ['апр', 'apr'], ['мая', 'май', 'may'], ['июн', 'jun'],
  ['июл', 'jul'], ['авг', 'aug'], ['сен', 'sep'], ['окт', 'oct'], ['ноя', 'nov'], ['дек', 'dec'],
];

const pad = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

function validDate(y, m, d) {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

function monthOf(word) {
  const w = word.toLowerCase();
  const i = MONTH_STEMS.findIndex((stems) => stems.some((s) => w.startsWith(s)));
  return i < 0 ? 0 : i + 1;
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
export function parseTicketDate(text, event = {}, today = new Date().toISOString().slice(0, 10)) {
  let s = ` ${String(text || '').toLowerCase().replace(/ё/g, 'е')} `;
  let date = null;
  let found = null;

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
    const shift = /послезавтра/.test(s) ? 2 : /завтра/.test(s) ? 1 : /сегодня/.test(s) ? 0 : null;
    const wd = s.match(/(понедельник|вторник|сред[уа]|четверг|пятниц[уа]|суббот[уа]|воскресень[ея]|mon|tue|wed|thu|fri|sat|sun)/);
    if (shift === null && wd) {
      const days = ['воскрес', 'понедел', 'вторн', 'сред', 'четв', 'пятн', 'суббот'];
      const en = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
      let want = days.findIndex((d) => wd[1].startsWith(d));
      if (want < 0) want = en.indexOf(wd[1]);
      base.setUTCDate(base.getUTCDate() + ((want - base.getUTCDay() + 7) % 7));
      date = base.toISOString().slice(0, 10);
      s = s.replace(wd[0], ' ');
    }
    if (shift !== null) {
      base.setUTCDate(base.getUTCDate() + shift);
      date = base.toISOString().slice(0, 10);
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
  // Что осталось после даты и времени: например, кинотеатр «Arc Cinema».
  const rest = String(text || '').trim() && s
    .replace(/(^|\s)(в|во|at|on|на|сеанс|сегодня|завтра|послезавтра)(?=\s|$)/g, ' ')
    .replace(/[\s,.;:–—-]+/g, ' ').trim();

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
  return words.every((w) => ok.test(w) || MONTH_STEMS.some((stems) => stems.some((st) => w.startsWith(st))));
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
