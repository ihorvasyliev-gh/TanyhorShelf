// Билеты в календарь: ссылка на Google Календарь и файл .ics для Apple и Outlook (его отдаёт /api/ics).

const pad2 = (n) => String(n).padStart(2, '0');

/** Начало и конец события: время местное (Дублин), по умолчанию 2 часа; без времени — весь день. */
function ticketSpan(m) {
  const [y, mo, d] = m.ticket_date.split('-').map(Number);
  if (!m.ticket_time) {
    const next = new Date(Date.UTC(y, mo - 1, d + 1));
    return { allDay: true, start: m.ticket_date.replace(/-/g, ''), end: next.toISOString().slice(0, 10).replace(/-/g, '') };
  }
  const [h, mi] = m.ticket_time.split(':').map(Number);
  const minutes = m.runtime ? Number(m.runtime) + 20 : 120; // в кино ещё реклама
  const end = new Date(Date.UTC(y, mo - 1, d, h, mi + minutes));
  const stamp = (t) => `${t.getUTCFullYear()}${pad2(t.getUTCMonth() + 1)}${pad2(t.getUTCDate())}T${pad2(t.getUTCHours())}${pad2(t.getUTCMinutes())}00`;
  return { allDay: false, start: stamp(new Date(Date.UTC(y, mo - 1, d, h, mi))), end: stamp(end) };
}

const calendarTitle = (item) => (['movie', 'anime'].includes(item.type) ? `Кино: ${item.title}` : item.title);
const place = (m) => [m.venue, m.city].filter(Boolean).join(', ');
const about = (item) => [item.url ? `${item.type === 'event' ? 'Билеты' : 'Ссылка'}: ${item.url}` : '', item.description || ''].filter(Boolean).join('\n\n');

export function googleCalendarUrl(item, m) {
  const span = ticketSpan(m);
  const q = new URLSearchParams({
    action: 'TEMPLATE', text: calendarTitle(item), dates: `${span.start}/${span.end}`, ctz: 'Europe/Dublin',
    location: place(m), details: about(item).slice(0, 900),
  });
  return `https://calendar.google.com/calendar/render?${q}`;
}

const icsText = (v) => String(v || '').replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\r?\n/g, '\\n');

export function icsFile(item, m, now = new Date()) {
  const span = ticketSpan(m);
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const when = span.allDay
    ? [`DTSTART;VALUE=DATE:${span.start}`, `DTEND;VALUE=DATE:${span.end}`]
    : [`DTSTART;TZID=Europe/Dublin:${span.start}`, `DTEND;TZID=Europe/Dublin:${span.end}`];
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Shelf//Tickets//RU', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VTIMEZONE', 'TZID:Europe/Dublin',
    'BEGIN:STANDARD', 'DTSTART:19701025T020000', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0000', 'TZNAME:GMT', 'END:STANDARD',
    'BEGIN:DAYLIGHT', 'DTSTART:19700329T010000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'TZOFFSETFROM:+0000', 'TZOFFSETTO:+0100', 'TZNAME:IST', 'END:DAYLIGHT',
    'END:VTIMEZONE',
    'BEGIN:VEVENT', `UID:shelf-${item.id}-${span.start}@shelf`, `DTSTAMP:${stamp}`, ...when,
    `SUMMARY:${icsText(calendarTitle(item))}`,
    `LOCATION:${icsText(place(m))}`,
    `DESCRIPTION:${icsText(about(item))}`,
    ...(/^https?:\/\/\S+$/.test(item.url || '') ? [`URL:${item.url}`] : []),
    'BEGIN:VALARM', 'TRIGGER:-PT3H', 'ACTION:DISPLAY', `DESCRIPTION:${icsText(item.title)}`, 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR',
  ];
  return `${lines.join('\r\n')}\r\n`;
}
