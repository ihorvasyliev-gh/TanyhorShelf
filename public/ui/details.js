// Открытая карточка: что это, где посмотреть, билеты; внутри Telegram ещё и правка.
import {
  TYPES, WATCH_TYPES, statusText, facts, ratings, shortDate, whenText, stubDate, cleanDescription, progressText, isPast, isLastEpisode,
} from '../lib/catalog.js';
import { wantersOf } from '../lib/search.js';
import { googleCalendarUrl } from '../lib/calendar.js';
import { h, icon, button, link } from './dom.js';
import { cover, avatar } from './cover.js';

const LINK_TEXT = { purchase: 'Открыть в магазине', event: 'Страница события', place: 'Сайт', video: 'Смотреть видео', book: 'Страница книги' };

export function renderDetails(dialog, item, ctx) {
  const m = item.meta || {};
  const { canEdit } = ctx;
  const body = dialog.querySelector('.sheet__body');
  // Что было раскрыто, остаётся раскрытым, когда запись обновилась после правки.
  const same = dialog.dataset.item === String(item.id);
  // Полка обновилась, а эта запись прежняя: перерисовывать нечего.
  const version = JSON.stringify([item, ctx.me, ctx.names, canEdit]);
  if (same && dialog.open && versions.get(dialog) === version) return;
  versions.set(dialog, version);
  const drafts = same && dialog.open ? takeDrafts(body) : [];
  const opened = same ? [...body.querySelectorAll('details[open]')].map((d) => d.dataset.part) : [];
  dialog.dataset.item = String(item.id);
  dialog.setAttribute('aria-label', item.title);

  const face = cover(item, { lazy: false });
  const nodes = [
    h('header', { class: 'item__head' },
      h('div', { class: 'item__stand' }, face),
      h('div', { class: 'item__name' },
        h('h2', { class: 'item__title' }, item.title),
        item.original_title && item.original_title !== item.title && h('p', { class: 'item__orig' }, item.original_title),
        h('p', { class: 'item__facts' }, facts(item).join(' · ')),
        Array.isArray(m.genres) && m.genres.length ? h('p', { class: 'item__facts' }, m.genres.slice(0, 4).join(', ')) : null,
        m.tmdb_rating ? h('p', { class: 'item__facts' }, `TMDB ${m.tmdb_rating}`) : null)),
    canEdit ? statusSwitch(item, ctx) : statusLine(item, ctx),
    scores(item, ctx),
    m.ticket_date ? ticket(item, m, ctx) : null,
    canEdit && item.status === 'in_progress' ? progress(item, m, ctx) : null,
    actions(item, m, ctx),
    about(item, m),
    note(item, ctx),
    footer(item, m, ctx),
  ];
  body.replaceChildren(h('div', { class: 'item' }, nodes));
  for (const part of opened) {
    const d = body.querySelector(`details[data-part="${part}"]`);
    if (d) d.open = true;
  }
  putDrafts(body, drafts);
}

const versions = new WeakMap();

// ---------- недописанное ----------
// Карточка перерисовывается после каждой правки. То, что человек набрал и не сохранил, остаётся в полях.

/** Пометить поле: key — чтобы найти его после перерисовки, data-was — что в нём было сохранено. */
function draft(field, key) {
  field.dataset.draft = key;
  field.dataset.was = field.value;
  return field;
}

function takeDrafts(body) {
  return [...body.querySelectorAll('[data-draft]')]
    .filter((f) => f.value !== f.dataset.was || f === document.activeElement)
    .map((f) => ({
      key: f.dataset.draft, value: f.value, typed: f.value !== f.dataset.was, focused: f === document.activeElement,
      at: f.type === 'date' || f.type === 'time' ? null : [f.selectionStart, f.selectionEnd],
    }));
}

function putDrafts(body, drafts) {
  for (const { key, value, typed, focused, at } of drafts) {
    const field = body.querySelector(`[data-draft="${key}"]`);
    if (!field) continue;
    if (typed) {
      field.value = value;
      field.dispatchEvent(new Event('input'));
    }
    if (!focused) continue;
    field.focus({ preventScroll: true });
    if (at) field.setSelectionRange(...at);
  }
}

// ---------- статус и оценки ----------

function statusSwitch(item, { edit }) {
  const row = h('div', { class: 'switch', role: 'group', 'aria-label': 'Статус' });
  for (const s of ['want', 'in_progress', 'done']) {
    row.append(h('button', {
      type: 'button', 'aria-pressed': String(item.status === s),
      onclick: async (e) => {
        if (item.status === s) return;
        // Отмечаем сразу, не дожидаясь сервера; если он откажет, карточка перерисуется с прежним статусом.
        for (const b of row.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
        if (await edit(item, 'status', s) === undefined) {
          [...row.children].forEach((b, i) => b.setAttribute('aria-pressed', String(['want', 'in_progress', 'done'][i] === item.status)));
        }
      },
    }, statusText(item.type, s)));
  }
  return row;
}

function statusLine(item, { names }) {
  const wanters = item.status === 'want' ? wantersOf(item) : [];
  const text = item.status !== 'want' ? statusText(item.type, item.status)
    : wanters.length > 1 ? `Хотят ${wanters.join(' и ')}` : wanters.length ? `Хочет ${wanters[0]}` : 'Хочу';
  const p = item.status === 'in_progress' ? progressText(item.meta) : '';
  return h('p', { class: `item__status is-${item.status}` },
    wanters.length ? h('span', { class: 'people' }, wanters.map((n) => avatar(n, names))) : null,
    [text, p].filter(Boolean).join(' · '), isPast(item) ? ' · уже прошло' : '');
}

function scores(item, { names, me, edit, canEdit }) {
  const list = ratings(item);
  const mine = me ? item.meta?.ratings?.[me] : null;
  const canRate = canEdit && (item.status === 'done' || mine != null);
  if (!list.length && !canRate) return null;
  const box = h('section', { class: 'scores' });
  if (list.length) {
    box.append(h('div', { class: 'scores__list' }, list.map(([name, n]) => h('span', { class: 'score' },
      name ? avatar(name, names) : icon('star', 18), h('b', {}, String(n)), name && h('span', { class: 'score__name' }, name)))));
  }
  if (canRate) {
    box.append(
      h('p', { class: 'scores__ask' }, mine ? 'Ваша оценка' : 'Как вам? Поставьте свою оценку'),
      h('div', { class: 'scale', role: 'group', 'aria-label': 'Ваша оценка от 1 до 10' }, Array.from({ length: 10 }, (_, i) => i + 1).map((n) => h('button', {
        type: 'button', 'aria-pressed': String(mine === n), class: mine && n < mine ? 'is-under' : null,
        onclick: () => edit(item, 'rate', mine === n ? null : n),
      }, String(n)))));
  }
  return box;
}

// ---------- прогресс ----------

function progress(item, m, { edit }) {
  const p = m.progress || {};
  if (item.type === 'series' || item.type === 'anime') return episodes(item, m, edit);
  if (item.type === 'book') {
    const input = h('input', { class: 'input input--short', inputMode: 'numeric', value: p.page ? String(p.page) : '', placeholder: '0', 'aria-label': 'Страница' });
    draft(input, 'page');
    input.addEventListener('change', () => {
      const n = Number(input.value.replace(/\D/g, ''));
      if (n > 0 && n !== p.page) edit(item, 'progress', { page: n });
    });
    return h('label', { class: 'steps steps--page' }, 'Остановились на странице', input, m.pages ? `из ${m.pages}` : '');
  }
  return null;
}

const stepping = new Map(); // id записи → сезон и серия, которые ещё сохраняются

/** Сезон и серия: число меняется сразу. Быстрые тапы копятся и уходят одним запросом, как только вернулся прошлый. */
function episodes(item, m, edit) {
  const saved = { season: m.progress?.season || 1, episode: m.progress?.episode || 0 };
  const s = stepping.get(item.id) || { ...saved };
  s.saved = saved;
  const box = h('section', { class: 'steps', 'aria-label': 'Где остановились' });
  const step = (label, value, last, set) => {
    const [less, more] = [-1, 1].map((d) => h('button', {
      type: 'button', 'aria-label': `${label}: ${d < 0 ? 'меньше' : 'больше'}`, disabled: d < 0 ? value() <= 1 : last(), onclick: () => save(set(value() + d)),
    }, icon(d < 0 ? 'minus' : 'plus', 18)));
    const number = h('b', {}, String(value()));
    box.append(h('div', { class: 'step' }, h('span', { class: 'step__label' }, label), less, number, more));
    return () => {
      number.textContent = String(value());
      less.disabled = value() <= 1;
      more.disabled = last();
    };
  };
  const redraw = [
    step('Сезон', () => s.season, () => false, (season) => ({ season, episode: 1 })),
    step('Серия', () => s.episode, () => isLastEpisode(m, s.episode), (episode) => ({ episode })),
  ];
  // Карточка могла перерисоваться, пока шёл запрос: показываем в той, что на экране.
  s.show = () => redraw.forEach((f) => f());

  async function save(next) {
    Object.assign(s, next);
    s.show();
    if (stepping.has(item.id)) return;
    stepping.set(item.id, s);
    let sent;
    let res;
    do {
      sent = { season: s.season, episode: s.episode };
      res = await edit(item, 'progress', sent);
    } while (res && (sent.season !== s.season || sent.episode !== s.episode));
    stepping.delete(item.id);
    if (res === undefined) {
      Object.assign(s, s.saved);
      s.show();
    }
  }
  return box;
}

// ---------- билет ----------

function ticket(item, m, { canEdit, edit }) {
  const stub = stubDate(m.ticket_date);
  const when = whenText(m.ticket_date, m.ticket_time);
  return h('section', { class: 'pass pass--open' },
    h('div', { class: 'pass__stub' }, h('b', {}, stub.day), stub.month),
    h('div', { class: 'pass__body' },
      h('p', { class: 'pass__title' }, when[0].toUpperCase() + when.slice(1)),
      h('p', { class: 'pass__when' }, [m.venue, m.city].filter(Boolean).join(', ') || (item.type === 'event' ? 'Билеты есть' : 'Сеанс в кино')),
      h('div', { class: 'pass__links' },
        link(googleCalendarUrl(item, m), 'textlink', 'В Google Календарь'),
        link(`/api/ics?item=${item.id}`, 'textlink', 'В другой календарь')),
      canEdit && ticketForm(item, m, edit, 'Изменить билет')));
}

function ticketForm(item, m, edit, label) {
  const date = h('input', { class: 'input', type: 'date', value: m.ticket_date || (m.date && (!m.end_date || m.end_date === m.date) ? m.date : ''), required: true });
  const time = h('input', { class: 'input', type: 'time', value: m.ticket_time || (/^\d{2}:\d{2}$/.test(m.time || '') ? m.time : '') });
  const venue = h('input', { class: 'input', value: m.venue || '', maxLength: 60, placeholder: item.type === 'event' ? 'Площадка' : 'Кинотеатр' });
  draft(date, 'date');
  draft(time, 'time');
  draft(venue, 'venue');
  return h('details', { class: 'fold', 'data-part': 'ticket' },
    h('summary', {}, icon('ticket', 18), label),
    h('form', {
      class: 'form',
      onsubmit: async (e) => {
        e.preventDefault();
        e.currentTarget.closest('details').open = false;
        await edit(item, 'ticket', { date: date.value, time: time.value || null, venue: venue.value.trim() });
      },
    },
    h('div', { class: 'form__pair' }, h('label', {}, 'Дата', date), h('label', {}, 'Время', time)),
    h('label', {}, 'Где', venue),
    h('div', { class: 'form__foot' },
      h('button', { class: 'btn btn--main', type: 'submit' }, 'Сохранить'),
      m.ticket_date && button('btn btn--quiet', 'Убрать билет', () => edit(item, 'ticket', null)))));
}

// ---------- ссылки и действия ----------

function actions(item, m, { me, edit, canEdit }) {
  const out = [];
  if (WATCH_TYPES.has(item.type) && item.status !== 'done') {
    const w = m.watch || {};
    const where = w.stream?.length ? w.stream.join(', ') : w.rent?.length ? `Аренда: ${w.rent.join(', ')}` : '';
    const url = m.watch_url || w.link || `https://www.justwatch.com/ie/search?q=${encodeURIComponent(item.original_title || item.title)}`;
    out.push(h('a', { class: 'where', href: url, target: '_blank', rel: 'noopener noreferrer' }, icon('play', 20),
      h('span', { class: 'where__text' }, h('b', {}, 'Где посмотреть'), h('span', {}, m.watch_url ? 'Своя ссылка' : where || 'Поискать на JustWatch')), icon('external', 16)));
  }
  if (item.type === 'place' && (m.maps_url || m.address)) {
    out.push(h('a', {
      class: 'where', target: '_blank', rel: 'noopener noreferrer',
      href: m.maps_url || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([item.title, m.address, m.city].filter(Boolean).join(', '))}`,
    }, icon('pin', 20), h('span', { class: 'where__text' }, h('b', {}, [m.address, m.city].filter(Boolean).join(', ') || 'На карте'),
      h('span', {}, [m.cuisine, m.place_rating && `★ ${m.place_rating}`].filter(Boolean).join(' · '))), icon('external', 16)));
  }
  const buttons = [
    canEdit && item.status === 'want' && me && item.added_by && item.added_by !== me
      && button(`btn${wantersOf(item).includes(me) ? ' is-on' : ''}`, 'Тоже хочу', () => edit(item, 'want', null), { icon: wantersOf(item).includes(me) ? 'check' : 'heart', 'aria-pressed': String(wantersOf(item).includes(me)) }),
    ['purchase', 'event', 'video', 'game', 'book', 'place', 'other'].includes(item.type)
      && link(item.url, 'btn', item.type === 'game' && m.site ? `Открыть в ${m.site}` : LINK_TEXT[item.type] || 'Открыть ссылку', 'external'),
  ].filter(Boolean);
  if (buttons.length) out.push(h('div', { class: 'item__buttons' }, buttons));
  // Кино спрашиваем только про новое: старые фильмы в прокате не идут.
  const inCinema = ['movie', 'anime'].includes(item.type) && Number(item.year) >= new Date().getFullYear() - 1;
  if (canEdit && !m.ticket_date && item.status !== 'done' && (item.type === 'event' || inCinema)) {
    out.push(ticketForm(item, m, edit, item.type === 'event' ? 'Есть билеты?' : 'Идёте в кино?'));
  }
  return out.length ? h('section', { class: 'item__actions' }, out) : null;
}

// ---------- текст ----------

function about(item, m) {
  const text = item.type === 'video' ? cleanDescription(item.description) : item.description;
  const crew = [
    m.director && ['Режиссёр', m.director],
    Array.isArray(m.cast) && m.cast.length && ['В ролях', m.cast.slice(0, 4).join(', ')],
  ].filter(Boolean);
  if (!text && !crew.length) return null;
  const long = text && (text.length > 260 || text.split('\n').length > 5);
  const p = text && h('p', { class: `item__desc${long ? ' is-cut' : ''}` }, text);
  return h('section', { class: 'item__about' }, p,
    long && h('button', { type: 'button', class: 'textlink', onclick: (e) => { p.classList.remove('is-cut'); e.currentTarget.remove(); } }, 'Читать дальше'),
    crew.length ? h('dl', { class: 'crew' }, crew.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])) : null);
}

function note(item, { edit, canEdit }) {
  if (!canEdit) return item.note ? h('blockquote', { class: 'item__note' }, item.note) : null;
  const field = h('textarea', { class: 'input', rows: 1, maxLength: 500, placeholder: 'Заметка', 'aria-label': 'Заметка', value: item.note || '' });
  draft(field, 'note');
  const save = button('btn btn--main', 'Сохранить', () => edit(item, 'note', field.value));
  const foot = h('div', { class: 'form__foot', hidden: true }, save);
  const fit = () => { field.style.height = 'auto'; field.style.height = `${field.scrollHeight + 2}px`; };
  field.addEventListener('input', () => { fit(); foot.hidden = field.value.trim() === (item.note || ''); });
  requestAnimationFrame(fit);
  return h('div', { class: 'item__edit-note' }, field, foot);
}

function footer(item, m, { edit, canEdit, bot }) {
  const created = item.created_at ? shortDate(item.created_at.slice(0, 10)) : '';
  const meta = h('p', { class: 'item__meta' }, [item.added_by, created && `на полке с ${created}`].filter(Boolean).join(', '),
    /themoviedb\.org/.test(item.url || '') ? [' · ', link(item.url, 'textlink', 'TMDB')] : null);
  if (!canEdit) {
    return h('footer', { class: 'item__foot' }, meta,
      h('a', { class: 'textlink', href: `${bot}?start=i_${item.id}`, target: '_blank', rel: 'noopener' }, 'Изменить в Telegram'));
  }
  const remove = button('btn btn--danger', 'Убрать с полки', () => {
    if (remove.dataset.sure) return edit(item, 'delete', null);
    remove.dataset.sure = '1';
    remove.querySelector('span').textContent = 'Точно убрать?';
    return null;
  }, { icon: 'trash' });
  return h('footer', { class: 'item__foot item__foot--edit' }, meta,
    h('details', { class: 'fold', 'data-part': 'more' },
      h('summary', {}, icon('more', 18), 'Тип и удаление'),
      h('div', { class: 'form' },
        h('div', { class: 'kinds', role: 'group', 'aria-label': 'Тип записи' }, Object.entries(TYPES).map(([key, t]) => h('button', {
          type: 'button', class: 'pill', 'aria-pressed': String(item.type === key), onclick: () => { if (item.type !== key) edit(item, 'type', key); },
        }, t.one))),
        h('div', { class: 'form__foot' }, remove))));
}
