// «Что выбрать?»: одна запись из «Хочу» крупно. Не то — следующая, без повторов, пока не пройдём все.
import { GROUPS, facts, groupOf } from '../lib/catalog.js';
import { wantersOf } from '../lib/search.js';
import { h, button } from './dom.js';
import { cover } from './cover.js';
import { closeSheet } from './sheet.js';
import { haptic } from './telegram.js';

const ASK = { watch: 'Посмотреть', read: 'Почитать', play: 'Поиграть', go: 'Сходить', video: 'Видео', buy: 'Купить', other: 'Другое' };
const START = { watch: 'Смотрим', read: 'Читаем', play: 'Играем', video: 'Смотрим' };

const EXTRAS = [
  ['short', 'До 2 часов', (i) => i.meta?.runtime && i.meta.runtime <= 120, ['watch']],
  ['stream', 'Есть в подписках', (i) => i.meta?.watch?.stream?.length, ['watch']],
  ['both', 'Хотим оба', (i) => wantersOf(i).length > 1, null],
];

let pick = { group: null, extras: new Set(), seen: new Set(), id: null };

export function renderPicker(dialog, ctx) {
  const wanted = ctx.items().filter((i) => i.status === 'want');
  const groups = Object.keys(GROUPS).filter((g) => wanted.some((i) => groupOf(i.type) === g));
  const start = groups.includes(ctx.start) ? ctx.start : groups[0];
  pick = { group: start, extras: new Set(), seen: new Set(), id: null };

  const pool = () => wanted.filter((i) => groupOf(i.type) === pick.group)
    .filter((i) => EXTRAS.every(([key, , test]) => !pick.extras.has(key) || test(i)));

  const next = () => {
    const all = pool();
    let rest = all.filter((i) => !pick.seen.has(i.id));
    if (!rest.length) { // прошли по кругу
      pick.seen = new Set(all.length > 1 ? [pick.id] : []);
      rest = all.filter((i) => !pick.seen.has(i.id));
    }
    const item = rest[Math.floor(Math.random() * rest.length)] || null;
    pick.id = item?.id ?? null;
    if (item) pick.seen.add(item.id);
    haptic('light');
    draw(item);
  };

  const draw = (item) => {
    const left = pool().length;
    const extras = EXTRAS.filter(([key, , test, only]) => (!only || only.includes(pick.group))
      && (pick.extras.has(key) || wanted.some((i) => groupOf(i.type) === pick.group && test(i))));
    const why = item && [
      wantersOf(item).length > 1 && 'Хотите оба',
      item.meta?.watch?.stream?.length && `есть на ${item.meta.watch.stream.slice(0, 2).join(' и ')}`,
    ].filter(Boolean).join(', ').replace(/^./, (x) => x.toUpperCase());
    dialog.querySelector('.sheet__body').replaceChildren(
      h('h2', { class: 'sheet__title' }, 'Что выбрать?'),
      groups.length > 1 ? h('div', { class: 'kinds', role: 'group', 'aria-label': 'Чем займёмся' }, groups.map((g) => h('button', {
        type: 'button', class: 'pill', 'aria-pressed': String(pick.group === g),
        onclick: () => { pick = { group: g, extras: new Set(), seen: new Set(), id: null }; next(); },
      }, ASK[g]))) : '',
      extras.length ? h('div', { class: 'kinds kinds--extra', role: 'group', 'aria-label': 'Уточнить' }, extras.map(([key, label]) => h('button', {
        type: 'button', class: 'pill pill--thin', 'aria-pressed': String(pick.extras.has(key)),
        onclick: () => { if (!pick.extras.delete(key)) pick.extras.add(key); pick.seen = new Set(); next(); },
      }, label))) : '',
      item ? h('button', { type: 'button', class: 'choice', onclick: () => { closeSheet(dialog); ctx.openItem(item); } },
        h('span', { class: 'choice__stand' }, cover(item, { lazy: false })),
        h('span', { class: 'choice__title' }, item.title),
        h('span', { class: 'choice__facts' }, [...facts(item), ...(item.meta?.genres || []).slice(0, 2)].join(' · ')),
        why && h('span', { class: 'choice__why' }, why),
        item.description && item.type !== 'video' && h('span', { class: 'choice__about' }, item.description))
        : h('p', { class: 'note' }, 'Под это в «Хочу» ничего нет.'),
      h('div', { class: 'sheet__foot' },
        left > 1 ? button('btn', 'Другое', next, { icon: 'dice' }) : '',
        item && ctx.canEdit && START[pick.group]
          ? button('btn btn--main', START[pick.group], async (e) => {
            e.currentTarget.disabled = true;
            const updated = await ctx.edit(item, 'status', 'in_progress');
            if (updated) { closeSheet(dialog); ctx.openItem(updated); } else draw(item);
          })
          : item ? button('btn btn--main', 'Открыть', () => { closeSheet(dialog); ctx.openItem(item); }) : ''));
  };

  next();
}
