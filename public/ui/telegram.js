// Всё, что связано с Telegram Mini App: кто смотрит, тема, кнопка «Назад», вибрация и запросы к /api/*.
export const tg = window.Telegram?.WebApp?.initData ? window.Telegram.WebApp : null;

const has = (v) => Boolean(tg?.isVersionAtLeast?.(v));

export function setupTelegram() {
  if (!tg) return;
  document.documentElement.classList.add('in-telegram');
  tg.ready();
  tg.expand();
  if (has('7.7')) tg.disableVerticalSwipes(); // иначе прокрутка вниз сворачивает полку
  const theme = () => {
    document.documentElement.dataset.theme = tg.colorScheme === 'light' ? 'light' : 'dark';
    if (!has('6.1')) return;
    const wall = tg.colorScheme === 'light' ? '#e8ede7' : '#14211e';
    tg.setHeaderColor(wall);
    tg.setBackgroundColor(wall);
    if (has('7.10')) tg.setBottomBarColor(wall);
  };
  theme();
  tg.onEvent('themeChanged', theme);
}

export function haptic(kind = 'light') {
  if (!has('6.1')) return;
  if (kind === 'success' || kind === 'error') tg.HapticFeedback.notificationOccurred(kind);
  else if (kind === 'tick') tg.HapticFeedback.selectionChanged();
  else tg.HapticFeedback.impactOccurred(kind);
}

let onBack = null;
/** Кнопка «Назад» в шапке Telegram (и системная на Android): закрывает верхнее окно, а не всю полку. */
export function backButton(handler) {
  if (!has('6.1')) return;
  if (onBack) tg.BackButton.offClick(onBack);
  onBack = handler;
  if (handler) {
    tg.BackButton.onClick(handler);
    tg.BackButton.show();
  } else tg.BackButton.hide();
}

async function request(url, init = {}) {
  let res;
  try {
    res = await fetch(url, { ...init, headers: { ...init.headers, 'X-Telegram-Init-Data': tg.initData } });
  } catch {
    throw new Error('Нет связи. Проверьте интернет и попробуйте ещё раз.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    const err = new Error(data.error || 'Не получилось сохранить, попробуйте ещё раз.');
    err.gone = res.status === 404 && Boolean(data.error); // записи уже нет: её убрали в боте или со второго телефона
    throw err;
  }
  return data;
}

export const apiEdit = (body) => request('/api/edit', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

export const apiSearch = (q, signal) => request(`/api/search?q=${encodeURIComponent(q)}`, { signal });
