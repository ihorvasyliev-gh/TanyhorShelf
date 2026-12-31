// Полка: читает /api/items и раскладывает записи по полкам.
// Открытая из бота (Telegram Mini App) полка ещё и правится, и умеет искать новое.
import { searchList, wantersOf, parseQuery, hasFilters, words } from '/lib/search.js';
import {
  TYPES, GROUPS, groupOf, count, plural, whenText, stubDate, hasUpcomingTicket, byTicket, byEvent, doneAt, isLastEpisode,
} from '/lib/catalog.js';
import { h, icon, button, toast } from '/ui/dom.js';
import { card } from '/ui/cover.js';
import { tg, setupTelegram, backButton, haptic, apiEdit, apiSearch } from '/ui/telegram.js';
import { setupSheet, openSheet, closeSheet } from '/ui/sheet.js';
import { renderDetails } from '/ui/details.js';
import { renderPicker } from '/ui/picker.js';

const BOT = 'https://t.me/tanyhorshelf_bot';
const CACHE_KEY = 'shelf:items:1';

const STATUSES = [['all', 'Любой'], ['want', 'Хочу'], ['in_progress', 'В процессе'], ['done', 'Готово']];
const SORTS = [['newest', 'Новые'], ['rating', 'С высокой оценкой'], ['year', 'По году']];

const DEFAULTS = { type: 'all', status: 'all', who: 'all', sort: 'newest', q: '' };
const state = { items: [], loaded: false, error: '', me: null, itemId: null, ...DEFAULTS };

const $ = (sel) => document.querySelector(sel);
const main = $('#main');
const searchInput = $('#search');
const sheets = { details: $('#details'), filters: $('#filters'), picker: $('#picker') };

let typeBeforeSearch = 'all';

function init() {
  setupTelegram();
  $('#search-icon').append(icon('search', 18));
  $('#search-clear').append(icon('close', 18));
  $('#filter-btn').append(icon('sliders', 20));
  $('#pick-btn').append(icon('dice', 20), h('span', { class: 'tool__text' }, 'Что выбрать?'));
  searchInput.placeholder = tg ? 'Найти или добавить' : matchMedia('(max-width: 420px)').matches ? 'Найти' : 'Найти на полке';

  readAddress();
  searchInput.value = state.q;
  searchInput.addEventListener('input', () => {
    const q = searchInput.value.trim();
    // Поиск идёт по всей полке; стёрли запрос — вернулись в тот же раздел.
    if (q && !state.q) {
      typeBeforeSearch = state.type;
      state.type = 'all';
    } else if (!q && state.q) state.type = typeBeforeSearch;
    state.q = q;
    render();
  });
  searchInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') searchInput.blur(); });
  $('#search-clear').addEventListener('click', () => {
    setFilters({ q: '', type: typeBeforeSearch });
    searchInput.focus();
  });
  $('#logo').addEventListener('click', (e) => {
    e.preventDefault();
    setFilters(DEFAULTS);
    window.scrollTo({ top: 0 });
  });
  $('#filter-btn').addEventListener('click', () => openSheet(sheets.filters, renderFilters));
  $('#pick-btn').addEventListener('click', openPicker);
  // «/» — сразу в поиск, как на многих сайтах.
  document.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
    if (e.key === '/' && !e.ctrlKey && !e.metaKey && !typing && !document.querySelector('dialog[open]')) {
      e.preventDefault();
      searchInput.focus();
    }
  });

  for (const dialog of Object.values(sheets)) {
    setupSheet(dialog, {
      onChange: updateBackButton,
      onClose: () => { if (dialog === sheets.details) itemClosed(); },
    });
  }
  window.addEventListener('popstate', () => {
    readAddress();
    searchInput.value = state.q;
    render();
    syncDetails();
  });
  // Вернулись на полку из бота или другого окна: подтянуть, что добавилось.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - loadedAt > 10_000) load();
  });

  // Прошлая копия показывается сразу, а свежая приходит следом.
  try {
    const saved = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    if (Array.isArray(saved) && saved.length) {
      state.items = saved;
      state.loaded = true;
    }
  } catch { /* хранилище закрыто или повреждено: просто ждём сеть */ }
  render();
  syncDetails();
  load();
  if (tg) whoAmI();
}

// ---------- данные ----------

let loadedAt = 0;
let fresh = false; // полка пришла с сервера, а не из прошлой копии
async function load() {
  loadedAt = Date.now();
  try {
    const res = await fetch('/api/items', { headers: { Accept: 'application/json' }, cache: 'no-store' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Сервер ответил ошибкой ${res.status}.`);
    setItems(Array.isArray(data.items) ? data.items : []);
    fresh = true;
    state.error = '';
  } catch (err) {
    // Есть сохранённая копия — оставляем её и говорим, что она не свежая.
    if (state.loaded) toast('Не получилось обновить полку, показана прошлая копия.');
    else state.error = err instanceof TypeError ? 'Нет связи. Проверьте интернет.' : err.message;
  }
  state.loaded = state.loaded || !state.error;
  render();
  syncDetails();
}

function setItems(items) {
  state.items = items;
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(items)); } catch { /* не страшно */ }
}

async function whoAmI() {
  try {
    state.me = (await apiEdit({ action: 'whoami' })).name;
    render();
    syncDetails();
  } catch (err) {
    toast(err.message);
  }
}

const people = () => [...new Set(state.items.flatMap((i) => wantersOf(i)))].filter(Boolean).sort();

/** Отправить правку и обновить всё, что её показывает. Возвращает новую запись, null после удаления или undefined при ошибке. */
async function edit(item, action, value) {
  try {
    const data = await apiEdit({ id: item.id, action, value });
    if (data.deleted) {
      haptic('success');
      setItems(state.items.filter((i) => i.id !== item.id));
      closeSheet(sheets.details);
      render();
      toast('Убрано с полки', { label: 'Вернуть', run: () => putBack(data.undo) });
      return null;
    }
    haptic();
    if (data.name) state.me = data.name;
    setItems(state.items.map((i) => (i.id === item.id ? data.item : i)));
    render();
    if (sheets.details.open && state.itemId === item.id) syncDetails();
    return data.item;
  } catch (err) {
    haptic('error');
    if (err.gone) {
      setItems(state.items.filter((i) => i.id !== item.id));
      closeSheet(sheets.details);
      render();
    }
    toast(err.message);
    return undefined;
  }
}

async function putBack(undo) {
  try {
    const { item } = await apiEdit({ action: 'restore', value: undo });
    haptic('success');
    setItems([...state.items, item].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.id - a.id));
    render();
    toast('Снова на полке');
  } catch (err) {
    toast(err.message);
  }
}

// ---------- адрес страницы ----------
// #type=watch&status=want&q=… — вид полки, #item=12 — открытая карточка. Старые ссылки (#type=movie) тоже работают.

function readAddress() {
  const p = new URLSearchParams(location.hash.slice(1));
  const type = p.get('type') || 'all';
  state.type = type === 'tickets' || GROUPS[type] || TYPES[type] ? type : 'all';
  state.status = STATUSES.some(([k]) => k === p.get('status')) ? p.get('status') : 'all';
  state.who = p.get('who') || 'all';
  state.sort = SORTS.some(([k]) => k === p.get('sort')) ? p.get('sort') : 'newest';
  state.q = p.get('q') || '';
  // ?item=12 — так на карточку ведут кнопки бота: адрес после # занимает сам Telegram.
  const id = Number(p.get('item') || new URLSearchParams(location.search).get('item'));
  state.itemId = Number.isInteger(id) && id > 0 ? id : null;
}

function address() {
  const p = new URLSearchParams();
  for (const k of ['type', 'status', 'who', 'sort', 'q']) if (state[k] !== DEFAULTS[k]) p.set(k, state[k]);
  if (state.itemId) p.set('item', String(state.itemId));
  return location.pathname + (p.size ? `#${p}` : '');
}

const saveAddress = () => history.replaceState(history.state, '', address());

function setFilters(patch) {
  const moved = patch.type !== undefined && patch.type !== state.type;
  Object.assign(state, patch);
  searchInput.value = state.q;
  render();
  if (moved) window.scrollTo({ top: 0 });
}

// ---------- окна ----------

function openItem(item) {
  if (state.itemId === item.id && sheets.details.open) return;
  state.itemId = item.id;
  // Своя запись в истории: «Назад» закроет карточку, а не уйдёт с полки.
  history.pushState({ sheet: true }, '', address());
  haptic('tick');
  syncDetails();
}

function itemClosed() {
  if (!state.itemId) return;
  if (history.state?.sheet) history.back();
  else {
    state.itemId = null;
    saveAddress();
  }
}

/** Привести окно карточки к тому, что в адресе. */
function syncDetails() {
  const item = state.itemId ? state.items.find((i) => i.id === state.itemId) : null;
  if (!item) {
    if (sheets.details.open) sheets.details.close();
    // Записи из ссылки уже нет. Проверяем по свежей полке: в прошлой копии новой записи ещё нет.
    if (state.itemId && fresh) {
      state.itemId = null;
      saveAddress();
      toast('Этой записи уже нет на полке');
    }
    return;
  }
  openSheet(sheets.details, (dialog) => renderDetails(dialog, item, {
    names: people(), me: state.me, edit, canEdit: Boolean(tg), bot: BOT,
  }));
}

function openPicker() {
  openSheet(sheets.picker, (dialog) => renderPicker(dialog, {
    items: () => state.items, names: people(), openItem, edit, canEdit: Boolean(tg),
    start: GROUPS[state.type] ? state.type : TYPES[state.type] ? groupOf(state.type) : null,
  }));
}

function updateBackButton() {
  const top = [...document.querySelectorAll('dialog[open]')].pop();
  backButton(top ? () => closeSheet(top) : null);
}

// ---------- что показать ----------

function typesOf(type) {
  if (GROUPS[type]) return GROUPS[type].types;
  return TYPES[type] ? [type] : null;
}

function matches(item, { type = state.type, status = state.status, who = state.who } = {}) {
  if (type === 'tickets') {
    if (!hasUpcomingTicket(item)) return false;
  } else {
    const types = typesOf(type);
    if (types && !types.includes(item.type)) return false;
  }
  if (status !== 'all' && item.status !== status) return false;
  if (who === 'both') return wantersOf(item).length > 1;
  return who === 'all' || wantersOf(item).includes(who);
}

function visibleItems() {
  let list = state.items.filter((i) => matches(i));
  if (state.q) {
    const rank = new Map(searchList(state.items, state.q, { names: people() }).map((it, i) => [it.id, i]));
    list = list.filter((i) => rank.has(i.id));
    if (state.sort === 'newest') list.sort((a, b) => rank.get(a.id) - rank.get(b.id));
  }
  if (state.sort === 'rating') {
    list.sort((a, b) => (b.rating || 0) - (a.rating || 0) || (b.meta?.tmdb_rating || 0) - (a.meta?.tmdb_rating || 0));
  } else if (state.sort === 'year') list.sort((a, b) => (b.year || 0) - (a.year || 0));
  else if (state.type === 'tickets') list.sort(byTicket);
  else if (state.type === 'event') list.sort(byEvent);
  else if (state.status === 'done' && !state.q) list.sort((a, b) => doneAt(b).localeCompare(doneAt(a)));
  // Посмотренное, прочитанное и купленное — в конце (и приглушено в CSS).
  return state.status === 'done' ? list : [...list.filter((i) => i.status !== 'done'), ...list.filter((i) => i.status === 'done')];
}

const filterCount = () => ['status', 'who', 'sort'].filter((k) => state[k] !== DEFAULTS[k]).length;

function render() {
  saveAddress();
  renderTabs();
  $('#search-clear').hidden = !state.q;
  const n = filterCount();
  $('#filter-btn').classList.toggle('is-on', n > 0);
  $('#filter-btn').setAttribute('aria-label', n ? `Фильтры и порядок, включено: ${n}` : 'Фильтры и порядок');
  $('#pick-btn').disabled = !state.items.some((i) => i.status === 'want');
  main.setAttribute('aria-busy', String(!state.loaded && !state.error));

  const home = state.type === 'all' && !state.q && !n;
  document.documentElement.classList.toggle('is-home', home);
  if (!state.loaded) main.replaceChildren(state.error ? errorView() : skeleton());
  else if (!state.items.length && !state.q) main.replaceChildren(emptyShelf());
  else if (home) renderHome();
  else renderList();
  if (state.q) lookOutside(); else stopLooking();
}

const cardOf = (item, extra) => card(item, { names: people(), onOpen: openItem, ...extra });

// ---------- вкладки ----------

function renderTabs() {
  const present = new Set(state.items.map((i) => groupOf(i.type)));
  const active = GROUPS[state.type] || state.type === 'tickets' || state.type === 'all' ? state.type : groupOf(state.type);
  const tabs = [['all', 'Вся полка']];
  if (state.items.some(hasUpcomingTicket) || active === 'tickets') tabs.push(['tickets', 'Билеты']);
  for (const [key, g] of Object.entries(GROUPS)) if (present.has(key) || active === key) tabs.push([key, g.label]);
  const nav = $('#tabs');
  const left = nav.scrollLeft;
  nav.replaceChildren(...tabs.map(([key, label]) => h('button', {
    type: 'button', class: 'tab', 'aria-current': active === key ? 'page' : null,
    onclick: () => setFilters(key === 'all' && !state.q ? { ...DEFAULTS } : { type: key }),
  }, label)));
  nav.scrollLeft = left;
  nav.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// ---------- главная ----------

function shelf(title, items, { onAll = null, total = items.length, cls = '', cards = (i) => cardOf(i) } = {}) {
  return h('section', { class: `shelf ${cls}`.trim(), 'data-shelf': title },
    h('div', { class: 'shelf__head' }, h('h2', { class: 'shelf__title' }, onAll
      ? h('button', { type: 'button', class: 'shelf__all', onclick: onAll },
        title, total > 3 && h('span', { class: 'shelf__count' }, String(total)), icon('right', 18))
      : h('span', { class: 'shelf__plain' }, title))),
    h('div', { class: 'shelf__row' }, items.map(cards)));
}

const ROW_LIMIT = 16;

function renderHome() {
  const now = state.items.filter((i) => i.status === 'in_progress' && i.type !== 'event');
  const parts = [];
  const tickets = state.items.filter(hasUpcomingTicket).sort(byTicket);
  if (tickets.length) parts.push(ticketStrip(tickets));

  const shelves = [];
  if (now.length) shelves.push(shelf('Сейчас', now, { cls: 'shelf--now', cards: (i) => cardOf(i, { action: nextEpisode(i) }) }));
  for (const [key, g] of Object.entries(GROUPS)) {
    const items = state.items.filter((i) => g.types.includes(i.type) && (i.status === 'want' || (i.type === 'event' && i.status === 'in_progress')));
    if (key === 'go') items.sort(byEvent);
    if (items.length) shelves.push(shelf(g.label, items.slice(0, ROW_LIMIT), { total: items.length, onAll: () => setFilters({ type: key }) }));
  }
  const done = state.items.filter((i) => i.status === 'done').sort((a, b) => doneAt(b).localeCompare(doneAt(a)));
  if (done.length) {
    shelves.push(shelf('Готово', done.slice(0, ROW_LIMIT), { cls: 'shelf--done', total: done.length, onAll: () => setFilters({ status: 'done' }) }));
  }
  parts.push(h('div', { class: 'shelves' }, shelves));

  // Прокрутка полок вбок не должна сбрасываться, когда приходят свежие данные.
  const rows = () => [...main.querySelectorAll('[data-shelf]')].map((s) => [s.dataset.shelf, s.querySelector('.shelf__row')]);
  const offsets = new Map(rows().map(([title, row]) => [title, row.scrollLeft]));
  main.replaceChildren(...parts);
  for (const [title, row] of rows()) if (offsets.get(title)) row.scrollLeft = offsets.get(title);
}

/** «+1 серия» прямо на полке: самое частое, что отмечают у сериала. */
function nextEpisode(item) {
  if (!tg || !['series', 'anime'].includes(item.type) || isLastEpisode(item.meta)) return null;
  return button('card__plus', 'серия', (e) => {
    e.currentTarget.disabled = true;
    edit(item, 'progress', { next: true }).then((updated) => { if (updated === undefined) render(); });
  }, { icon: 'plus', 'aria-label': `${item.title}: отметить следующую серию` });
}

function ticketStrip(items) {
  return h('section', { class: 'tickets', 'aria-label': 'Ближайшие билеты' }, items.slice(0, 6).map((item) => {
    const m = item.meta;
    const stub = stubDate(m.ticket_date);
    const when = whenText(m.ticket_date, m.ticket_time);
    return h('button', { type: 'button', class: 'pass', onclick: () => openItem(item) },
      h('span', { class: 'pass__stub' }, h('b', {}, stub.day), stub.month),
      h('span', { class: 'pass__body' },
        h('span', { class: 'pass__title' }, item.title),
        h('span', { class: 'pass__when' }, [when[0].toUpperCase() + when.slice(1), m.venue].filter(Boolean).join(' · '))));
  }));
}

// ---------- список раздела или результат поиска ----------

function renderList() {
  const items = visibleItems();
  const nodes = [];

  // Внутри «Посмотреть» — фильмы, сериалы, аниме; внутри «Сходить» — события и места.
  const group = GROUPS[state.type] ? state.type : TYPES[state.type] ? groupOf(state.type) : null;
  const kinds = group ? GROUPS[group].types.filter((t) => state.items.some((i) => i.type === t)) : [];
  if (kinds.length > 1) {
    nodes.push(h('div', { class: 'kinds', role: 'group', 'aria-label': 'Тип' },
      [[group, 'Все'], ...kinds.map((t) => [t, TYPES[t].label])].map(([key, label]) => h('button', {
        type: 'button', class: 'pill', 'aria-pressed': String(state.type === key), onclick: () => setFilters({ type: key }),
      }, label))));
  }

  if (items.length) {
    const open = items.filter((i) => i.status !== 'done').length;
    const shut = items.length - open;
    const words = state.status === 'all' && open && shut
      ? `${open} впереди, ${shut} уже готово`
      : count(items.length, ['запись', 'записи', 'записей']);
    nodes.push(h('div', { class: 'list__head' }, h('p', { class: 'list__count', role: 'status' }, words), activeFilters()));
    const wide = items.every((i) => i.type === 'video');
    nodes.push(h('section', { class: ['grid', wide && 'grid--wide', state.status === 'done' && 'grid--done'].filter(Boolean).join(' '), 'aria-label': 'Записи' },
      items.map((i) => cardOf(i))));
  } else {
    nodes.push(h('div', { class: 'list__head' }, activeFilters()), nothingFound());
  }
  if (state.q) nodes.push(h('section', { class: 'outside', id: 'outside', 'aria-live': 'polite' }));
  main.replaceChildren(...nodes);
}

/** Включённые фильтры — кнопками, которые их убирают. */
function activeFilters() {
  const on = [];
  const off = (key, label) => on.push(h('button', {
    type: 'button', class: 'pill pill--off', 'aria-label': `Убрать фильтр «${label}»`, onclick: () => setFilters({ [key]: DEFAULTS[key] }),
  }, label, icon('close', 14)));
  if (state.status !== 'all') off('status', STATUSES.find(([k]) => k === state.status)[1]);
  if (state.who !== 'all') off('who', state.who === 'both' ? 'Хотим оба' : state.who);
  if (state.sort !== 'newest') off('sort', SORTS.find(([k]) => k === state.sort)[1]);
  return on.length ? h('div', { class: 'kinds' }, on) : null;
}

function nothingFound() {
  // В Telegram сразу под этой строкой идут варианты, что добавить.
  if (state.q && tg && state.type === 'all' && !filterCount()) return h('p', { class: 'list__miss' }, 'На полке такого нет.');
  if (state.q) {
    return h('div', { class: 'note' },
      h('p', { class: 'note__title' }, `На полке нет «${state.q}»`),
      state.type !== 'all' || filterCount()
        ? button('btn', 'Искать по всей полке', () => setFilters({ ...DEFAULTS, q: state.q }))
        : h('p', {}, 'Чтобы добавить, отправьте название боту.'),
      !tg && h('a', { class: 'btn', href: BOT, target: '_blank', rel: 'noopener' }, icon('send', 18), h('span', {}, 'Открыть бота')));
  }
  return h('div', { class: 'note' },
    h('p', { class: 'note__title' }, 'Здесь пока пусто'),
    filterCount()
      ? button('btn', 'Сбросить фильтры', () => setFilters({ status: 'all', who: 'all', sort: 'newest' }))
      : h('p', {}, tg ? 'Напишите название в поиске, и я найду, что добавить.' : 'Отправьте боту название, ссылку или скриншот.'));
}

function emptyShelf() {
  return h('div', { class: 'note' },
    h('p', { class: 'note__title' }, 'Полка пока пустая'),
    h('p', {}, tg
      ? 'Напишите название в поиске сверху или отправьте боту ссылку, скриншот или голосовое.'
      : 'Отправьте боту название, ссылку, скриншот или голосовое, и запись появится здесь.'),
    !tg && h('a', { class: 'btn', href: BOT, target: '_blank', rel: 'noopener' }, icon('send', 18), h('span', {}, 'Открыть бота')));
}

function errorView() {
  return h('div', { class: 'note' },
    h('p', { class: 'note__title' }, 'Полка не загрузилась'),
    h('p', {}, state.error),
    button('btn', 'Попробовать ещё раз', () => { state.error = ''; render(); load(); }, { icon: 'refresh' }));
}

function skeleton() {
  return h('div', { class: 'shelves', 'aria-hidden': 'true' }, [5, 3, 4].map((n) => h('section', { class: 'shelf shelf--empty' },
    h('div', { class: 'shelf__head' }, h('span', { class: 'bone bone--title' })),
    h('div', { class: 'shelf__row' }, Array.from({ length: n }, () => h('span', { class: 'bone bone--cover' }))))));
}

// ---------- поиск нового, если полку открыли в Telegram ----------

let lookTimer = null;
let lookAbort = null;
let found = { q: '', results: null, error: '' };

function stopLooking() {
  clearTimeout(lookTimer);
  lookAbort?.abort();
}

function lookOutside() {
  const q = state.q;
  const box = $('#outside');
  if (!tg || !box) return;
  // «комедии до 2 часов» — это вопрос к полке, а не название.
  const link = /^https?:\/\/\S+$/i.test(q);
  if (q.length < 2 || !words(q).length || (!link && hasFilters(parseQuery(q, people())) && visibleItems().length)) return stopLooking();
  if (found.q === q && (found.results || found.error)) return drawFound();
  stopLooking();
  box.replaceChildren(h('h2', { class: 'outside__title' }, 'Добавить на полку'), h('p', { class: 'outside__wait' }, 'Ищу в каталогах…'));
  lookTimer = setTimeout(async () => {
    lookAbort = new AbortController();
    try {
      const data = await apiSearch(q, lookAbort.signal);
      found = { q, results: data.results, error: '' };
    } catch (err) {
      if (lookAbort.signal.aborted) return;
      found = { q, results: null, error: err.message };
    }
    if (state.q === q) drawFound();
  }, link ? 50 : 450);
}

function drawFound() {
  const box = $('#outside');
  if (!box) return;
  const rows = (found.results || []).map((c) => addRow(c));
  box.replaceChildren(h('h2', { class: 'outside__title' }, 'Добавить на полку'),
    found.error ? h('p', { class: 'outside__wait' }, found.error) : h('div', { class: 'found' }, rows));
}

function addRow(c) {
  const type = TYPES[c.type] || TYPES.other;
  const own = c.on_shelf && state.items.find((i) => i.id === c.on_shelf);
  const sub = c.kind === 'raw' ? 'Без обложки и описания' : c.kind === 'link' ? 'Название и картинку возьму со страницы' : [type.one, c.year, c.author, c.original_title].filter(Boolean).join(' · ');
  const row = h('button', {
    type: 'button', class: 'found__row',
    onclick: async () => {
      if (own) return openItem(own);
      row.disabled = true;
      row.classList.add('is-busy');
      try {
        const data = await apiEdit({ action: 'add', value: c.pick });
        haptic('success');
        if (!state.items.some((i) => i.id === data.item.id)) setItems([data.item, ...state.items]);
        found = { q: '', results: null, error: '' };
        setFilters({ ...DEFAULTS });
        openItem(state.items.find((i) => i.id === data.item.id));
        toast(data.duplicate ? 'Это уже есть на полке' : 'Поставил на полку');
        if (!data.item.poster_url) setTimeout(load, 6000); // обложку бот ищет чуть дольше
      } catch (err) {
        haptic('error');
        toast(err.message);
        row.disabled = false;
        row.classList.remove('is-busy');
      }
      return null;
    },
  },
  h('span', { class: 'found__cover' }, c.thumb
    ? h('img', { alt: '', referrerPolicy: 'no-referrer', loading: 'lazy', onerror: (e) => e.currentTarget.replaceWith(icon(type.icon, 20)), src: c.thumb })
    : icon(c.kind === 'raw' ? 'pencil' : c.kind === 'link' ? 'link' : type.icon, 20)),
  h('span', { class: 'found__text' }, h('b', {}, c.kind === 'raw' ? `Добавить «${c.title}» как есть` : c.title), h('span', {}, sub)),
  h('span', { class: 'found__act' }, own ? 'На полке' : icon('plus', 20)));
  return row;
}

// ---------- фильтры ----------

function renderFilters(dialog) {
  const names = people();
  const redraw = (patch) => {
    haptic('tick');
    setFilters(patch);
    renderFilters(dialog);
  };
  const choice = (title, key, options) => h('fieldset', { class: 'field' },
    h('legend', {}, title),
    h('div', { class: 'kinds' }, options.map(([value, label]) => h('button', {
      type: 'button', class: 'pill', 'aria-pressed': String(state[key] === value), onclick: () => redraw({ [key]: value }),
    }, label))));
  const n = visibleItems().length;
  dialog.querySelector('.sheet__body').replaceChildren(
    h('h2', { class: 'sheet__title' }, 'Что показать'),
    choice('Статус', 'status', STATUSES),
    names.length > 1 ? choice('Кто хочет', 'who', [['all', 'Неважно'], ...names.map((x) => [x, x]), ['both', 'Оба']]) : '',
    choice('Сначала', 'sort', SORTS),
    h('div', { class: 'sheet__foot' },
      filterCount() ? button('btn btn--quiet', 'Сбросить', () => redraw({ status: 'all', who: 'all', sort: 'newest' })) : '',
      button('btn btn--main', n ? `Показать ${n} ${plural(n, ['запись', 'записи', 'записей'])}` : 'Ничего не нашлось', () => closeSheet(dialog))));
}

init();
