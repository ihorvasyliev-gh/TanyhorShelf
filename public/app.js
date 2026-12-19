// Полка: читает /api/items и показывает карточки с фильтрами.
// Все строки из базы вставляются только через textContent.
// Открытая из бота (Telegram Mini App) полка ещё и правится: статус, оценка, заметка, «тоже хочу».
import { searchList, wantersOf } from '/lib/search.js';

const tgApp = window.Telegram?.WebApp?.initData ? window.Telegram.WebApp : null;

/** Фильмы, сериалы и аниме: для них показываем, где посмотреть. */
const WATCH_TYPES = new Set(['movie', 'series', 'anime']);

const TYPES = {
  movie:    { label: 'Фильмы',  one: 'Фильм',   icon: '🎬' },
  series:   { label: 'Сериалы', one: 'Сериал',  icon: '📺' },
  anime:    { label: 'Аниме',   one: 'Аниме',   icon: '🌸' },
  book:     { label: 'Книги',   one: 'Книга',   icon: '📚' },
  game:     { label: 'Игры',    one: 'Игра',    icon: '🎮' },
  video:    { label: 'Видео',   one: 'Видео',   icon: '▶️' },
  purchase: { label: 'Покупки', one: 'Покупка', icon: '🛍️' },
  event:    { label: 'События', one: 'Событие', icon: '🎟️' },
  place:    { label: 'Места',   one: 'Место',   icon: '🍽️' },
  other:    { label: 'Другое',  one: 'Другое',  icon: '✨' },
};

const STATUSES = {
  want:        { label: 'Хочу' },
  in_progress: { label: 'В процессе' },
  done:        { label: 'Готово' },
};

const SORTS = [
  ['newest', 'Новые'],
  ['rating', 'По оценке'],
  ['year', 'По году'],
];

// Для разных типов «готово» звучит по-разному.
const DONE_LABEL = {
  movie: 'Посмотрено', series: 'Посмотрено', anime: 'Посмотрено',
  book: 'Прочитано', game: 'Пройдено', video: 'Посмотрено', purchase: 'Куплено',
  event: 'Сходили', place: 'Были',
};
const PROGRESS_LABEL = {
  movie: 'Смотрим', series: 'Смотрим', anime: 'Смотрим',
  book: 'Читаю', game: 'Играю', video: 'Смотрим', purchase: 'Выбираем',
  event: 'Есть билеты', place: 'Забронировали',
};

const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin' }).format(new Date());

const state = { items: [], type: 'all', status: 'all', who: 'all', sort: 'newest', q: '', itemId: null, me: null };

const $ = (sel) => document.querySelector(sel);
const grid = $('#grid');
const empty = $('#empty');
const summary = $('#summary');
const cardTpl = $('#card-tpl');
const dialog = $('#details');
const detailsBody = $('#details-body');

init();

async function init() {
  if (tgApp) {
    document.body.classList.add('in-telegram');
    tgApp.ready();
    tgApp.expand();
  }
  readHash();
  $('#search').value = state.q;
  $('#search').addEventListener('input', (e) => {
    state.q = e.target.value.trim();
    render();
  });
  // «/» — сразу в поиск, как на многих сайтах.
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !e.ctrlKey && !e.metaKey && !/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName || '') && !dialog.open) {
      e.preventDefault();
      $('#search').focus();
    }
  });
  $('#random').addEventListener('click', openRandom);
  window.addEventListener('hashchange', () => {
    readHash();
    render();
    syncModalFromHash();
  });
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => {
    if (state.itemId) {
      state.itemId = null;
      writeHash();
    }
  });

  try {
    const res = await fetch('/api/items', { headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Ошибка ${res.status}`);
    state.items = Array.isArray(data.items) ? data.items : [];
  } catch (err) {
    showEmpty('Не получилось загрузить полку', err.message);
    return;
  }
  render();
  syncModalFromHash();
  if (tgApp) whoAmI();
}

function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  state.type = p.get('type') || 'all';
  state.status = p.get('status') || 'all';
  state.who = p.get('who') || 'all';
  const s = p.get('sort') || 'newest';
  state.sort = SORTS.some(([k]) => k === s) ? s : 'newest';
  state.q = p.get('q') || state.q || '';
  const id = Number(p.get('item'));
  state.itemId = Number.isInteger(id) && id > 0 ? id : null;
}

function writeHash() {
  const p = new URLSearchParams();
  if (state.type !== 'all') p.set('type', state.type);
  if (state.status !== 'all') p.set('status', state.status);
  if (state.who !== 'all') p.set('who', state.who);
  if (state.sort !== 'newest') p.set('sort', state.sort);
  if (state.q) p.set('q', state.q);
  if (state.itemId) p.set('item', String(state.itemId));
  const next = p.toString();
  if (next !== location.hash.slice(1)) history.replaceState(null, '', next ? `#${next}` : location.pathname);
}

function syncModalFromHash() {
  if (!state.itemId) {
    if (dialog.open) dialog.close();
    return;
  }
  const found = state.items.find((i) => i.id === state.itemId);
  if (found) openDetails(found, { fromHash: true });
}

const people = () => [...new Set(state.items.map((i) => i.added_by).filter(Boolean))].sort();

// Результат поиска считаем один раз на отрисовку: id → место по релевантности.
let searchRank = null;
function computeSearch() {
  searchRank = null;
  if (!state.q) return;
  searchRank = new Map(searchList(state.items, state.q, { names: people() }).map((it, i) => [it.id, i]));
}

function hasUpcomingTicket(item) {
  const td = (item.meta || {}).ticket_date;
  return Boolean(td && td >= today);
}

function matches(item, { skip } = {}) {
  if (skip !== 'type' && state.type !== 'all') {
    if (state.type === 'tickets') {
      if (!hasUpcomingTicket(item)) return false;
    } else if (item.type !== state.type) {
      return false;
    }
  }
  if (skip !== 'status' && state.status !== 'all' && item.status !== state.status) return false;
  if (skip !== 'who' && state.who === 'both' && wantersOf(item).length < 2) return false;
  if (skip !== 'who' && state.who !== 'all' && state.who !== 'both' && (item.added_by || '') !== state.who) return false;
  if (searchRank && !searchRank.has(item.id)) return false;
  return true;
}

function render() {
  writeHash();
  computeSearch();
  renderTypeChips();
  renderSegmented('#status-filter', 'status',
    [['all', 'Все'], ...Object.entries(STATUSES).map(([k, v]) => [k, v.label])]);

  const names = people();
  const whoEl = $('#who-filter');
  const anyBoth = state.items.some((i) => wantersOf(i).length > 1);
  whoEl.hidden = names.length < 2 && !anyBoth;
  renderSegmented('#who-filter', 'who', [
    ['all', 'Все'], ...names.map((p) => [p, p]), ...(anyBoth || state.who === 'both' ? [['both', 'Оба хотим']] : []),
  ]);
  renderSegmented('#sort-filter', 'sort', SORTS);

  const visible = state.items.filter((i) => matches(i));
  if (searchRank && state.sort === 'newest') {
    visible.sort((a, b) => searchRank.get(a.id) - searchRank.get(b.id));
  } else if (state.sort === 'rating') {
    visible.sort((a, b) => (b.rating || 0) - (a.rating || 0) || ((b.meta?.tmdb_rating || 0) - (a.meta?.tmdb_rating || 0)));
  } else if (state.sort === 'year') {
    visible.sort((a, b) => (b.year || 0) - (a.year || 0));
  } else if (state.type === 'tickets') {
    visible.sort(byTicketDate);
  } else if (state.type === 'event') {
    visible.sort(byEventDate);
  }

  // Посмотренное, прочитанное и купленное уезжает в конец списка (и затемняется в CSS).
  const sorted = state.status === 'done' ? visible : [...visible.filter((i) => i.status !== 'done'), ...visible.filter((i) => i.status === 'done')];
  grid.classList.toggle('grid--video', state.type === 'video');
  grid.classList.toggle('grid--only-done', state.status === 'done');
  grid.replaceChildren(...sorted.map(renderCard));
  $('#random').hidden = !visible.some((i) => i.status === 'want');

  if (!state.items.length) {
    summary.textContent = '';
    showEmpty('Полка пока пустая', 'Скоро здесь появится всё, что вы отправите боту.');
  } else if (!visible.length) {
    summary.textContent = '';
    showEmpty('Ничего не нашлось', 'Попробуйте другой фильтр или запрос.');
  } else {
    empty.hidden = true;
    summary.textContent = `${visible.length} ${plural(visible.length, ['запись', 'записи', 'записей'])}`;
  }
}

function renderTypeChips() {
  const counts = {};
  let ticketCount = 0;
  for (const item of state.items) {
    if (matches(item, { skip: 'type' })) {
      counts[item.type] = (counts[item.type] || 0) + 1;
      if (hasUpcomingTicket(item)) ticketCount += 1;
    }
  }
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const entries = [['all', 'Всё', '', total]];
  if (ticketCount || state.type === 'tickets') entries.push(['tickets', 'Билеты', '🎫', ticketCount]);
  for (const [key, t] of Object.entries(TYPES)) {
    if (counts[key] || state.type === key) entries.push([key, t.label, t.icon, counts[key] || 0]);
  }

  const el = $('#type-filter');
  el.replaceChildren(...entries.map(([key, label, icon, count]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = key === 'tickets' ? 'chip chip--tickets' : 'chip';
    b.setAttribute('aria-pressed', String(state.type === key));
    if (icon) {
      const i = document.createElement('span');
      i.className = 'chip__icon';
      i.textContent = icon;
      b.append(i);
    }
    b.append(label);
    const c = document.createElement('span');
    c.className = 'chip__count';
    c.textContent = count;
    b.append(c);
    b.addEventListener('click', () => { state.type = key; render(); });
    return b;
  }));
}

function renderSegmented(selector, key, options) {
  const el = $(selector);
  el.replaceChildren(...options.map(([value, label]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.setAttribute('aria-pressed', String(state[key] === value));
    b.addEventListener('click', () => { state[key] = value; render(); });
    return b;
  }));
}

function statusLabel(item) {
  if (item.status === 'done') return DONE_LABEL[item.type] || STATUSES.done.label;
  if (item.status === 'in_progress') return PROGRESS_LABEL[item.type] || STATUSES.in_progress.label;
  return STATUSES.want.label;
}

function eventDate(item) {
  const m = item.meta || {};
  return m.ticket_date || m.end_date || m.date || '';
}

function isPast(item) {
  return item.type === 'event' && eventDate(item) !== '' && eventDate(item) < today;
}

function byTicketDate(a, b) {
  const key = (it) => {
    const m = it.meta || {};
    return `${m.ticket_date || '9999'} ${m.ticket_time || '99:99'}`;
  };
  return key(a).localeCompare(key(b));
}

function byEventDate(a, b) {
  const pa = isPast(a);
  const pb = isPast(b);
  if (pa !== pb) return pa ? 1 : -1;
  const start = (m) => (m.ticket_date ? `${m.ticket_date} ${m.ticket_time || ''}` : m.date) || '9999';
  const da = start(a.meta || {});
  const db = start(b.meta || {});
  return pa ? db.localeCompare(da) : da.localeCompare(db);
}

function shortDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) return '';
  const sameYear = m[1] === today.slice(0, 4);
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}${sameYear ? '' : ` ${m[1]}`}`;
}

function subtitle(item) {
  const m = item.meta || {};
  const parts = [];
  if (item.type === 'event' && m.ticket_date) {
    parts.push(`🎫 ${shortDate(m.ticket_date)}${m.ticket_time ? `, ${m.ticket_time}` : ''}`);
    if (m.venue || m.city) parts.push([m.venue, m.city].filter(Boolean).join(', '));
    return parts.join(' · ');
  }
  if (item.type === 'event') {
    const when = [shortDate(m.date), m.end_date && m.end_date !== m.date ? `– ${shortDate(m.end_date)}` : ''].filter(Boolean).join(' ');
    if (when) parts.push(m.time ? `${when}, ${m.time}` : when);
    if (m.venue || m.city) parts.push([m.venue, m.city].filter(Boolean).join(', '));
    if (item.price) parts.push(item.price);
    return parts.join(' · ');
  }
  if (item.type === 'place') {
    if (m.cuisine) parts.push(m.cuisine);
    if (m.city) parts.push(m.city);
    if (item.price) parts.push(item.price);
    return parts.join(' · ');
  }
  if (m.ticket_date) {
    parts.push(`🍿 ${shortDate(m.ticket_date)}${m.ticket_time ? `, ${m.ticket_time}` : ''}${m.venue ? ` · ${m.venue}` : ''}`);
  }
  if (item.year) parts.push(String(item.year));
  if (m.author) parts.push(m.author);
  if (m.seasons) parts.push(`${m.seasons} ${plural(m.seasons, ['сезон', 'сезона', 'сезонов'])}`);
  if (m.episodes) parts.push(`${m.episodes} ${plural(m.episodes, ['серия', 'серии', 'серий'])}`);
  if (m.runtime) parts.push(formatRuntime(m.runtime));
  if (item.price) parts.push(item.price);
  return parts.join(' · ');
}

function renderCard(item) {
  const node = cardTpl.content.firstElementChild.cloneNode(true);
  const type = TYPES[item.type] || TYPES.other;
  node.dataset.status = item.status;
  if (isPast(item)) node.classList.add('card--past');

  fillPoster(node.querySelector('.card__poster'), item, type);
  const badges = node.querySelector('.card__badges');
  node.querySelector('.badge--type').textContent = `${type.icon} ${type.one}`;
  const st = node.querySelector('.badge--status');
  st.textContent = statusLabel(item);
  st.dataset.status = item.status;
  if (item.rating) badges.append(el('span', 'badge badge--rating', `★ ${item.rating}`));
  node.querySelector('.card__title').textContent = item.title;
  node.querySelector('.card__sub').textContent = subtitle(item);

  const open = () => openDetails(item);
  node.addEventListener('click', open);
  node.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
  });
  return node;
}

function isWidePoster(item) {
  const m = item.meta || {};
  return m.poster_kind === 'wide' || m.poster_kind === 'screenshot' || (item.type === 'video' && !m.is_short);
}

function applyWideFrame(container, img, url) {
  if (container.classList.contains('card__poster--wide')) return;
  container.classList.add('card__poster--wide');
  img.classList.add('poster-fg');
  const bg = document.createElement('img');
  bg.className = 'poster-bg';
  bg.src = url;
  bg.alt = '';
  bg.setAttribute('aria-hidden', 'true');
  bg.loading = 'lazy';
  bg.decoding = 'async';
  bg.referrerPolicy = 'no-referrer';
  container.prepend(bg);
}

function fillPoster(el, item, type) {
  const url = safeUrl(item.poster_url);
  if (url) {
    const img = document.createElement('img');
    img.src = url;
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('load', () => {
      if (img.naturalWidth > img.naturalHeight * 1.15) applyWideFrame(el, img, url);
    });
    img.addEventListener('error', () => {
      el.classList.remove('card__poster--wide');
      el.replaceChildren();
      placeholder(el, item, type);
    });
    el.append(img);
    if (isWidePoster(item)) applyWideFrame(el, img, url);
  } else {
    placeholder(el, item, type);
  }
}

function placeholder(el, item, type) {
  el.classList.add('card__poster--empty');
  el.style.setProperty('--hue', String(hashHue(item.title || '')));
  const icon = document.createElement('span');
  icon.className = 'poster-icon';
  icon.textContent = type.icon;
  el.append(icon);
}

function openDetails(item, { fromHash = false } = {}) {
  const type = TYPES[item.type] || TYPES.other;
  const m = item.meta || {};
  const frag = document.createDocumentFragment();

  const isWideVideo = item.type === 'video' && !m.is_short && Boolean(safeUrl(item.poster_url));
  const head = el('div', isWideVideo ? 'details__head details__head--wide' : 'details__head');
  const poster = el('div', 'details__poster');
  fillPoster(poster, item, type);
  head.append(poster);

  const info = el('div', 'details__info');
  const badges = el('div', 'card__badges');
  badges.append(el('span', 'badge badge--type', `${type.icon} ${type.one}`));
  const st = el('span', 'badge badge--status', statusLabel(item));
  st.dataset.status = item.status;
  badges.append(st);
  if (item.rating) badges.append(el('span', 'badge badge--rating', `★ ${item.rating}/10`));
  info.append(badges);
  info.append(el('h2', 'details__title', item.title));
  if (item.original_title && item.original_title !== item.title) {
    info.append(el('p', 'details__orig', item.original_title));
  }
  const sub = subtitle(item);
  if (sub) info.append(el('p', 'details__sub', sub));
  if (Array.isArray(m.genres) && m.genres.length) info.append(el('p', 'details__genres', m.genres.join(', ')));
  const crew = [m.director ? `Реж. ${m.director}` : '', Array.isArray(m.cast) && m.cast.length ? m.cast.slice(0, 4).join(', ') : ''].filter(Boolean).join(' · ');
  if (crew) info.append(el('p', 'details__genres', `🎭 ${crew}`));
  const r = ratingsLine(item);
  if (r) info.append(el('p', 'details__genres', `⭐ ${r}`));
  const prog = progressLine(m);
  if (prog && item.status === 'in_progress') info.append(el('p', 'details__genres', `📍 ${prog}`));
  const wanters = wantersOf(item);
  if (item.status === 'want' && wanters.length > 1) info.append(el('p', 'details__genres', `👍 Хотят: ${wanters.join(', ')}`));
  if (WATCH_TYPES.has(item.type)) {
    const w = m.watch;
    const line = w?.stream?.length ? w.stream.join(', ') : w?.rent?.length ? `аренда: ${w.rent.join(', ')}` : '';
    if (line) info.append(el('p', 'details__genres', `📺 ${line}`));
  }
  if (item.type === 'place' && m.address) info.append(el('p', 'details__genres', `📍 ${[m.address, m.city].filter(Boolean).join(', ')}`));
  if (item.type === 'place' && m.place_rating) info.append(el('p', 'details__genres', `★ ${m.place_rating}`));
  if (item.type === 'event' && m.ticket_date) {
    const range = [shortDate(m.date), m.end_date && m.end_date !== m.date ? `– ${shortDate(m.end_date)}` : ''].filter(Boolean).join(' ');
    if (range) info.append(el('p', 'details__genres', `Идёт: ${range}`));
  }
  if (isPast(item)) info.append(el('p', 'details__genres', 'Уже прошло'));
  head.append(info);
  frag.append(head);

  if (m.ticket_date) frag.append(ticketBox(item, m));
  if (item.description) frag.append(el('p', 'details__desc', item.description));
  if (item.note) {
    const note = el('blockquote', 'details__note', item.note);
    frag.append(note);
  }

  const foot = el('div', 'details__foot');
  const who = [item.added_by && `Добавил(а) ${item.added_by}`, formatDate(item.created_at)].filter(Boolean).join(' · ');
  foot.append(el('span', 'details__meta', who));
  const buttons = el('div', 'details__buttons');
  const addLink = (href, text, cls = 'btn') => {
    const url = safeUrl(href);
    if (!url) return;
    const a = el('a', cls, text);
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    buttons.append(a);
  };
  const LINK_TEXT = { purchase: 'Открыть в магазине', event: 'Билеты', place: 'Сайт', video: 'Открыть видео' };
  if (m.maps_url) addLink(m.maps_url, 'На карте', item.url ? 'btn btn--ghost' : 'btn');
  const btnText = (item.type === 'game' || item.type === 'video') && m.site
    ? `Открыть в ${m.site}`
    : LINK_TEXT[item.type] || 'Открыть ссылку';
  addLink(item.url, btnText);
  if (WATCH_TYPES.has(item.type)) {
    const q = item.original_title || item.title;
    addLink(m.watch_url || m.watch?.link || `https://www.justwatch.com/ie/search?q=${encodeURIComponent(q)}`, 'Где посмотреть', 'btn btn--ghost');
  }
  if (buttons.childElementCount) foot.append(buttons);
  frag.append(foot);
  if (tgApp) frag.append(editPanel(item));

  detailsBody.replaceChildren(frag);
  state.itemId = item.id;
  if (!fromHash) writeHash();
  if (!dialog.open) dialog.showModal();
}

// ---------- правка из Telegram (Mini App) ----------

function ratingsLine(item) {
  const r = item.meta?.ratings;
  if (r && typeof r === 'object' && Object.keys(r).length) return Object.entries(r).map(([n, v]) => `${n} ${v}`).join(' · ');
  return '';
}

function progressLine(m = {}) {
  const p = m.progress;
  if (!p) return '';
  if (p.episode) return `${p.season || 1} сезон, ${p.episode} серия`;
  if (p.page) return `стр. ${p.page}${m.pages ? ` из ${m.pages}` : ''}`;
  if (p.percent != null) return `${p.percent}%`;
  return '';
}

function statusText(type, status) {
  if (status === 'done') return DONE_LABEL[type] || STATUSES.done.label;
  if (status === 'in_progress') return PROGRESS_LABEL[type] || STATUSES.in_progress.label;
  return STATUSES.want.label;
}

async function api(body) {
  const res = await fetch('/api/edit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Telegram-Init-Data': tgApp.initData },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(data.error || `Ошибка ${res.status}`);
  return data;
}

async function whoAmI() {
  try {
    state.me = (await api({ action: 'whoami' })).name;
    if (dialog.open && state.itemId) syncModalFromHash();
  } catch (err) {
    toast(err.message);
  }
}

/** Отправить правку; кнопка выключена, пока идёт её запрос. */
async function edit(item, action, value, btn) {
  if (btn) btn.disabled = true;
  try {
    const data = await api({ id: item.id, action, value });
    tgApp.HapticFeedback?.impactOccurred?.('light');
    if (data.deleted) {
      state.items = state.items.filter((i) => i.id !== item.id);
      dialog.close();
      render();
      toast('Удалено');
      return;
    }
    if (data.name) state.me = data.name;
    state.items = state.items.map((i) => (i.id === item.id ? data.item : i));
    render();
    openDetails(data.item, { fromHash: true });
  } catch (err) {
    toast(err.message);
    if (btn) btn.disabled = false;
  }
}

function editPanel(item) {
  const m = item.meta || {};
  const box = el('section', 'edit');
  box.append(el('p', 'edit__title', state.me ? `Правка · ${state.me}` : 'Правка'));

  const statusRow = el('div', 'segmented edit__status');
  for (const s of ['want', 'in_progress', 'done']) {
    const b = el('button', '', statusText(item.type, s));
    b.type = 'button';
    b.setAttribute('aria-pressed', String(item.status === s));
    b.addEventListener('click', () => { if (item.status !== s) edit(item, 'status', s, b); });
    statusRow.append(b);
  }
  box.append(statusRow);

  const mine = state.me ? m.ratings?.[state.me] : null;
  const rateRow = el('div', 'edit__rating');
  rateRow.append(el('span', 'edit__label', 'Моя оценка'));
  for (let n = 1; n <= 10; n++) {
    const b = el('button', 'edit__star', String(n));
    b.type = 'button';
    b.setAttribute('aria-pressed', String(mine === n));
    b.addEventListener('click', () => edit(item, 'rate', mine === n ? null : n, b));
    rateRow.append(b);
  }
  box.append(rateRow);

  const actions = el('div', 'edit__actions');
  if (item.status === 'want' && state.me && item.added_by && item.added_by !== state.me) {
    const on = wantersOf(item).includes(state.me);
    const b = el('button', on ? 'btn' : 'btn btn--ghost', on ? '✓ Тоже хочу' : '👍 Тоже хочу');
    b.type = 'button';
    b.addEventListener('click', () => edit(item, 'want', null, b));
    actions.append(b);
  }
  if (item.status === 'in_progress' && (item.type === 'series' || item.type === 'anime')) {
    const b = el('button', 'btn btn--ghost', '➕ Серия');
    b.type = 'button';
    b.addEventListener('click', () => edit(item, 'progress', { next: true }, b));
    actions.append(b);
  }
  // Удаление в два тапа: подтверждение встаёт на место той же кнопки.
  const del = el('button', 'btn btn--ghost edit__delete', '🗑 Удалить');
  del.type = 'button';
  del.addEventListener('click', () => {
    if (del.dataset.confirm) return edit(item, 'delete', null, del);
    del.dataset.confirm = '1';
    del.textContent = '🗑 Да, удалить';
  });
  actions.append(del);
  box.append(actions);

  const note = document.createElement('textarea');
  note.className = 'edit__note';
  note.rows = 2;
  note.maxLength = 500;
  note.placeholder = 'Заметка';
  note.value = item.note || '';
  const save = el('button', 'btn btn--ghost', 'Сохранить заметку');
  save.type = 'button';
  save.addEventListener('click', () => edit(item, 'note', note.value, save));
  box.append(note, save);
  return box;
}

let toastTimer = null;
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2500);
}

/** Случайная запись из «Хочу» среди того, что сейчас на экране. */
function openRandom() {
  const pool = state.items.filter((i) => matches(i) && i.status === 'want');
  if (!pool.length) return;
  openDetails(pool[Math.floor(Math.random() * pool.length)]);
}

// ---------- helpers ----------

// ---------- билеты в календарь ----------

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

function googleCalendarUrl(item, m) {
  const span = ticketSpan(m);
  const q = new URLSearchParams({
    action: 'TEMPLATE', text: calendarTitle(item), dates: `${span.start}/${span.end}`, ctz: 'Europe/Dublin',
    location: [m.venue, m.city].filter(Boolean).join(', '),
    details: [item.url ? `${item.type === 'event' ? 'Билеты' : 'Ссылка'}: ${item.url}` : '', item.description || ''].filter(Boolean).join('\n\n').slice(0, 900),
  });
  return `https://calendar.google.com/calendar/render?${q}`;
}

const icsText = (v) => String(v || '').replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\r?\n/g, '\\n');

/** .ics для Apple Календаря, Outlook и других. */
function downloadIcs(item, m) {
  const span = ticketSpan(m);
  const now = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const when = span.allDay
    ? [`DTSTART;VALUE=DATE:${span.start}`, `DTEND;VALUE=DATE:${span.end}`]
    : [`DTSTART;TZID=Europe/Dublin:${span.start}`, `DTEND;TZID=Europe/Dublin:${span.end}`];
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Shelf//Tickets//RU', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VTIMEZONE', 'TZID:Europe/Dublin',
    'BEGIN:STANDARD', 'DTSTART:19701025T020000', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0000', 'TZNAME:GMT', 'END:STANDARD',
    'BEGIN:DAYLIGHT', 'DTSTART:19700329T010000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'TZOFFSETFROM:+0000', 'TZOFFSETTO:+0100', 'TZNAME:IST', 'END:DAYLIGHT',
    'END:VTIMEZONE',
    'BEGIN:VEVENT', `UID:shelf-${item.id}-${span.start}@shelf`, `DTSTAMP:${now}`, ...when,
    `SUMMARY:${icsText(calendarTitle(item))}`,
    `LOCATION:${icsText([m.venue, m.city].filter(Boolean).join(', '))}`,
    `DESCRIPTION:${icsText([item.url ? `${item.type === 'event' ? 'Билеты' : 'Ссылка'}: ${item.url}` : '', item.description || ''].filter(Boolean).join('\n\n'))}`,
    ...(safeUrl(item.url) ? [`URL:${safeUrl(item.url)}`] : []),
    'BEGIN:VALARM', 'TRIGGER:-PT3H', 'ACTION:DISPLAY', `DESCRIPTION:${icsText(item.title)}`, 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR',
  ];
  const blob = new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/calendar;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  // Только латиница в имени файла: браузеры иногда отбрасывают кириллические имена.
  const slug = item.title.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50);
  a.download = `${slug || (item.type === 'event' ? 'event' : 'kino')}-${m.ticket_date}.ics`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function ticketBox(item, m) {
  const box = el('div', 'ticket');
  const [y, mo, d] = m.ticket_date.split('-').map(Number);
  const when = `${d} ${MONTHS[mo - 1]} ${y}${m.ticket_time ? `, ${m.ticket_time}` : ''}`;
  const info = el('div', 'ticket__info');
  info.append(el('span', 'ticket__label', item.type === 'event' ? '🎫 Наши билеты' : `🍿 Идём в кино${m.venue ? ` · ${m.venue}` : ''}`));
  info.append(el('strong', 'ticket__when', when));
  box.append(info);
  const actions = el('div', 'ticket__actions');
  const g = el('a', 'btn', '📅 Google Календарь');
  g.href = googleCalendarUrl(item, m);
  g.target = '_blank';
  g.rel = 'noopener noreferrer';
  const ics = el('button', 'btn btn--ghost', '⬇ .ics (Apple, Outlook)');
  ics.type = 'button';
  ics.addEventListener('click', () => downloadIcs(item, m));
  actions.append(g, ics);
  box.append(actions);
  return box;
}

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

function showEmpty(title, text) {
  grid.replaceChildren();
  const h = el('p', 'empty__title', title);
  const p = el('p', 'empty__text', text || '');
  empty.replaceChildren(h, p);
  empty.hidden = false;
}

function safeUrl(value) {
  if (!value) return null;
  try {
    const u = new URL(value, location.origin);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

function plural(n, [one, few, many]) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

function formatRuntime(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `${h} ч ${m ? `${m} мин` : ''}`.trim() : `${m} мин`;
}

function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
}

function hashHue(s) {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h % 360;
}
