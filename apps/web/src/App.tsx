/**
 * Каркас: вход → анкета (если не пройдена) → экраны с нижней панелью.
 * Один лист снизу на все формы. Платное без Pro открывает экран тарифов.
 * Данные дня кэшируются по дате; действия срабатывают на экране сразу,
 * удаление отправляется через 5 секунд, если не нажали «Вернуть».
 */
import { can } from './lib/features';
import { aiOn, setAiOn, useAiOn } from './lib/ai';
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { addDays } from '@bortjournal/core';
import { api, ApiError, flushOutbox, forgetLocal, fromCache, pendingCount, setOwner, type Drink, type FoodDay, type FoodDraft, draftPending, type Meal, type Me, type Subscription, type TaskFull, type Today as TodayData } from './lib/api';
import { fmt, fmt1, plural } from './lib/format';
import { buzz } from './lib/motion';
import { DrinkForm, MealForm, NumberForm, TaskForm } from './components/Forms';
import { Icon } from './components/Icon';
import { LighthouseToggle } from './components/ThemeToggle';
import { LevelUp, Looks, type LookState } from './components/Looks';
import { applyLook } from './lib/look';
import { Sheet } from './components/Sheet';
import { useToast } from './components/Toasts';
import type { Mark } from './components/Timeline';
import { Food } from './screens/Food';
import { InstallHelp, More, SettingsForm } from './screens/More';
import { Plans } from './screens/Plans';
import { takeAuthResult } from './lib/oauth';
import { Reminders } from './components/Reminders';
import { AssistCapture } from './components/Assist';
import { AiConsent } from './components/AiConsent';
import { FeedbackForm } from './components/Feedback';
import { WhatsNew, shouldShowWhatsNew } from './components/WhatsNew';
import { Boundary } from './components/Boundary';
import { DemoBanner } from './components/DemoBanner';
import { Tour } from './components/Tour';
import { TourStart } from './components/HelpButton';
import { isTour, tourKey, tourSteps, type TourId } from './components/tours';
import { setSex } from './lib/gender';
import { ResetPassword } from './screens/Reset';
import type { StatsTab } from './screens/Stats';
import { TodayWide } from './screens/TodayWide';
import { useWide } from './lib/wide';
import { applyTheme, type Theme } from './lib/theme';
// стили отложенных экранов — в общем файле и на прежнем месте каскада (до app.css), чтобы ничего не сдвинулось
import './styles/onboarding.css';
import './styles/stats2.css';
import './styles/assist.css';

// тяжёлые экраны и листы — отдельными кусками: стартовый JS — только «Сегодня», «Планы», «Еда», «Ещё»
const Login = lazy(() => import('./screens/Login').then(m => ({ default: m.Login })));
const Onboarding = lazy(() => import('./screens/Onboarding').then(m => ({ default: m.Onboarding })));
const Stats = lazy(() => import('./screens/Stats').then(m => ({ default: m.Stats })));
const Study = lazy(() => import('./screens/Study').then(m => ({ default: m.Study })));
const Gym = lazy(() => import('./screens/Gym').then(m => ({ default: m.Gym })));
const Books = lazy(() => import('./screens/Books').then(m => ({ default: m.Books })));
const Budget = lazy(() => import('./screens/Budget').then(m => ({ default: m.Budget })));
const Goal = lazy(() => import('./screens/Goal').then(m => ({ default: m.Goal })));
const Profile = lazy(() => import('./screens/Profile').then(m => ({ default: m.Profile })));
const Admin = lazy(() => import('./screens/Admin').then(m => ({ default: m.Admin })));
const Paywall = lazy(() => import('./components/Paywall').then(m => ({ default: m.Paywall })));
const WeekRecap = lazy(() => import('./components/WeekRecap').then(m => ({ default: m.WeekRecap })));
const FoodAi = lazy(() => import('./components/FoodPro').then(m => ({ default: m.FoodAi })));
const FoodSearch = lazy(() => import('./components/FoodPro').then(m => ({ default: m.FoodSearch })));
// на этом устройстве ещё никто не входил — скорее всего, будет вход: кусок входа качаем сразу, вместе с /api/me
try { if (!localStorage.getItem('bj-owner')) void import('./screens/Login'); } catch { /* приватный режим */ }
// когда всё показано и браузер свободен — подтягиваем остальные экраны, чтобы переход был мгновенным
const warmUp = () => { for (const f of [() => import('./screens/Stats'), () => import('./screens/Study'), () => import('./screens/Gym'), () => import('./screens/Books'), () => import('./screens/Budget'), () => import('./screens/Goal'), () => import('./screens/Profile'), () => import('./components/Paywall'), () => import('./components/FoodPro'), () => import('./components/WeekRecap')]) void f().catch(() => {}); };
/** пока кусок экрана грузится — спокойный пустой фон того же цвета, без мигания */
const Wait = ({ children }: { children: ReactNode }) => <Suspense fallback={<div className="lazy-wait" aria-busy="true" />}>{children}</Suspense>;

const TABS: Array<[string, string, string]> = [['today', 'today', 'Сегодня'], ['plans', 'plans', 'Планы'], ['add', 'plus', 'Записать'], ['food', 'food', 'Еда'], ['more', 'more', 'Ещё']];
/** ссылка из напоминания «Фото разобрано»: #food?draft=<id> */
const GCAL_BACK: Record<string, [string, boolean]> = { connected: ['Google Календарь подключён — задачи появятся в календаре «Lumi» через пару минут', false], denied: ['Доступ к календарю не выдан', true], failed: ['Не получилось подключить календарь — попробуй ещё раз', true] };
const draftLink = (h: string) => /^food\?draft=([0-9a-f-]{36})$/.exec(h)?.[1] ?? null;
const ORDER = ['today', 'plans', 'goals', 'food', 'study', 'gym', 'budget', 'books', 'goal', 'stats', 'more', 'profile', 'settings', 'admin'];
// разделы, открываемые поверх вкладок (на телефоне — с кнопкой «назад»); платные — с ключом своего набора
const SECTIONS: Record<string, string | null> = { goal: null, stats: null, study: 'study', gym: 'gym', budget: 'budget', books: 'books' };
const SECTION_NAME: Record<string, string> = { study: 'Учёба', gym: 'Зал', budget: 'Бюджет', books: 'Книги' };
// на компьютере в панели — и переехавшие разделы Pro
const WIDE_TABS: Array<[string, string, string]> = [['today', 'today', 'Сегодня'], ['plans', 'plans', 'Планы'], ['food', 'food', 'Еда'], ['study', 'study', 'Учёба'], ['gym', 'gym', 'Зал'], ['budget', 'money', 'Бюджет'], ['books', 'books', 'Книги'], ['goal', 'target', 'Цель'], ['stats', 'stats', 'Статистика'], ['more', 'more', 'Ещё']];
// разделы Pro, у которых уже есть свой экран
const PRO_TABS: Record<string, string> = { 'Цели и повторы': 'goals', 'Цели на период': 'goals', 'Анализ еды': 'food', 'Учёба': 'study:study', 'Учёба и вопросы': 'study:study', 'Вопросы дня': 'study:quiz', 'Вопросы': 'study:quiz', 'Зал': 'gym', 'Тренировка': 'gym', 'Бюджет': 'budget', 'Трата': 'budget', 'Книги': 'books', 'Чтение': 'books', 'Цель и прогноз': 'goal', 'Цель и план': 'goal', 'Статистика': 'stats', 'Статистика и итог недели': 'stats', 'Достижения': 'stats:awards', 'Итог недели': 'stats:week' };
// пояс телефона — серверу, чтобы «сегодня» и «сейчас» совпадали с часами человека
const ME = '/api/me';

type SheetState =
  | { kind: 'none' } | { kind: 'add'; at?: string } | { kind: 'meal'; at?: string; meal?: Meal; day?: string } | { kind: 'drink'; at?: string; drink?: Drink; day?: string }
  | { kind: 'steps' } | { kind: 'weight' } | { kind: 'task'; day: string | null; time?: string; task?: TaskFull }
  | { kind: 'paywall'; focus?: string } | { kind: 'settings' } | { kind: 'install' } | { kind: 'reminders' } | { kind: 'voice' } | { kind: 'aiConsent'; then?: SheetState } | { kind: 'feedback' } | { kind: 'whatsnew' }
  | { kind: 'search'; at?: string; day?: string } | { kind: 'ai'; at?: string; mode: 'photo' | 'text'; day?: string } | { kind: 'draft'; id: string } | { kind: 'week'; end?: string } | { kind: 'looks' } | { kind: 'levelup'; state: LookState };
const TITLES: Record<string, string> = { looks: 'Внешний вид', levelup: 'Новый уровень!', whatsnew: 'Что нового', add: 'Записать', meal: 'Приём пищи', drink: 'Напиток', steps: 'Шаги за день', weight: 'Вес', task: 'Задача', paywall: '', settings: 'Профиль и нормы', install: 'На экран «Домой»', reminders: 'Напоминания', voice: 'Скажи — Lumi запишет', aiConsent: 'ИИ-помощник', feedback: 'Написать разработчику', search: 'Поиск еды', ai: 'Еда по фото или описанию', draft: 'Проверь приём пищи', week: 'Итог недели' };

export function App() {
  const toast = useToast(), wide = useWide();
  // телефон: панель разделов уезжает вниз вместе с прокруткой (на столько же пикселей), листаешь вверх — так же выезжает;
  // когда прокрутка остановилась, панель плавно доезжает до ближайшего положения. Стиль пишем прямо в элемент — без перерисовки React
  const tabsRef = useRef<HTMLElement>(null), shift = useRef(0), goRef = useRef<(name: string, fromHistory?: boolean) => void>(() => {}), openRef = useRef<(s: SheetState) => void>(() => {});
  // ссылка на черновик открывает «Еду» и проверку фото
  // возврат со страницы Google после подключения календаря: #settings?gcal=connected|denied|failed
  const openGcalBack = (h: string) => { const g = /^(?:profile|settings)\?gcal=(\w+)$/.exec(h)?.[1]; if (!g) return false; goRef.current('settings'); const m = GCAL_BACK[g]; if (m) toast(m[0], m[1] ? { err: true } : undefined); history.replaceState(null, '', location.pathname); return true; };
  const openDraftLink = (h: string) => { const id = draftLink(h); if (!id) return false; goRef.current('food'); openRef.current({ kind: 'draft', id }); history.replaceState(null, '', location.pathname); return true; };
  // уведомление ведёт в раздел: «/#plans» при открытии или сообщение от service worker, если окно уже открыто
  useEffect(() => {
    const nav = (h: string) => { if (openGcalBack(h) || openDraftLink(h)) return; if (h === 'voice' || h === 'week') { openRef.current({ kind: h }); history.replaceState(null, '', location.pathname); return; } if (ORDER.includes(h)) { goRef.current(h, true); history.replaceState({ lumi: 'tab', tab: h }, '', location.pathname + location.search + (h === 'today' ? '' : `#${h}`)); } };
    const onMsg = (e: MessageEvent) => { if (typeof e.data?.nav === 'string') nav(e.data.nav); };
    // свои шаги истории (экран, лист) помечены state.lumi — их обрабатывает popstate, а не разбор ссылки
    const onHash = () => { if ((history.state as { lumi?: string } | null)?.lumi) return; nav(location.hash.slice(1)); };
    navigator.serviceWorker?.addEventListener('message', onMsg); addEventListener('hashchange', onHash);
    return () => { navigator.serviceWorker?.removeEventListener('message', onMsg); removeEventListener('hashchange', onHash); };
  }, []);
  const showTabs = useCallback(() => { const n = tabsRef.current; shift.current = 0; if (n) { n.style.transition = ''; n.style.transform = ''; } }, []);
  useEffect(() => {
    if (wide) { showTabs(); return; }
    const last = new WeakMap<EventTarget, number>(); let idle = 0;
    const set = (v: number, smooth: boolean) => { const n = tabsRef.current; if (!n) return; shift.current = v; n.style.transition = smooth ? 'transform .25s var(--ease)' : 'none'; n.style.transform = v ? `translateY(${v}px)` : ''; };
    const on = (e: Event) => {
      const el = e.target as HTMLElement, n = tabsRef.current; if (!n || !el.classList?.contains('screen')) return;
      const y = el.scrollTop, d = y - (last.get(el) ?? y), h = n.offsetHeight; last.set(el, y);
      const edge = y <= 0 || y + el.clientHeight >= el.scrollHeight - 2;
      if (edge) { if (shift.current) set(0, true); return; }
      set(Math.max(0, Math.min(h, shift.current + d)), false);
      clearTimeout(idle);
      idle = window.setTimeout(() => { const v = shift.current; if (v > 0 && v < h) set(v > h / 2 ? h : 0, true); }, 140);
    };
    document.addEventListener('scroll', on, { capture: true, passive: true });
    return () => { clearTimeout(idle); document.removeEventListener('scroll', on, { capture: true }); };
  }, [wide, showTabs]);
  const [me, setMe] = useState<Me | null | undefined>(undefined), [redo, setRedo] = useState(false);
  const ready = !!me?.profile?.heightCm;
  // ссылка для нового пароля: /#reset=…
  const [resetToken, setResetToken] = useState(() => /^#reset=([\w-]{20,})$/.exec(location.hash)?.[1] ?? '');
  useEffect(() => { const h = location.hash.slice(1); if (!ready) return; if (openGcalBack(h)) { /* вернулись от Google */ } else if (openDraftLink(h)) { /* открыт черновик */ } else if (h === 'voice' || h === 'week') { openRef.current({ kind: h }); history.replaceState(null, '', location.pathname); } else if (ORDER.includes(h)) { goRef.current(h, true); history.replaceState({ lumi: 'tab', tab: h }, '', location.pathname + location.search + (h === 'today' ? '' : `#${h}`)); } }, [ready]);
  // вернулись после привязки Google или Apple из профиля — сказать, что вышло, и открыть профиль
  useEffect(() => { if (!ready) return; const r = takeAuthResult(); if (!r) return; toast(r.error ?? r.ok!, r.error ? { err: true } : undefined); goRef.current('profile'); }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps
  const [tab, setTab] = useState('today');
  // вид на компьютере: 'side' — меню слева (по умолчанию), 'old' — прежняя плавающая панель внизу; выбор в «Ещё»
  const [desk, setDesk] = useState<'side' | 'old'>(() => { try { return localStorage.getItem('lumi.desk') === 'old' ? 'old' : 'side'; } catch { return 'side'; } });
  // меню слева: свёрнуто до иконок — по выбору (стрелка после LUMI), иначе само на экранах уже 1200 px
  const [sidePref, setSidePref] = useState<'mini' | 'full' | null>(() => { try { const v = localStorage.getItem('lumi.side'); return v === 'mini' || v === 'full' ? v : null; } catch { return null; } });
  const [narrow, setNarrow] = useState(() => typeof matchMedia !== 'undefined' && matchMedia('(max-width: 1199px)').matches);
  useEffect(() => { const m = matchMedia('(max-width: 1199px)'), on = () => setNarrow(m.matches); m.addEventListener('change', on); return () => m.removeEventListener('change', on); }, []);
  const sideMini = sidePref ? sidePref === 'mini' : narrow;
  const toggleSide = () => { const v = sideMini ? 'full' : 'mini'; setSidePref(v); try { localStorage.setItem('lumi.side', v); } catch { /* приватный режим */ } };
  const switchDesk = (v: 'side' | 'old') => { setDesk(v); try { localStorage.setItem('lumi.desk', v); } catch { /* приватный режим */ } };
  const [day, setDay] = useState<string | null>(null), [today, setToday] = useState<string | null>(null);
  const [days, setDays] = useState<Record<string, TodayData>>({});
  const [version, setVersion] = useState(0);
  const [sheet, setSheet] = useState<SheetState>({ kind: 'none' }), [sheetOpen, setSheetOpen] = useState(false);
  const [still, setStill] = useState(false);
  const ai = useAiOn();
  const sub: Subscription = me?.subscription ?? { pro: false, source: null, expiresAt: null, daysLeft: null, plan: null, autoRenew: false };

  // «Назад» в браузере и жест на телефоне: сначала закрывает лист, потом возвращает на прошлый экран.
  // Открытый лист — шаг истории (state.lumi = 'sheet'); второй лист поверх первого шаг не добавляет
  const sheetOpenRef = useRef(false); sheetOpenRef.current = sheetOpen;
  const open = (s: SheetState) => {
    if (!sheetOpenRef.current) history.pushState({ lumi: 'sheet' }, '', location.href);
    sheetOpenRef.current = true; setSheet(s); setSheetOpen(true);
  };
  openRef.current = open;
  const close = useCallback(() => {
    if ((history.state as { lumi?: string } | null)?.lumi === 'sheet') history.back(); // popstate закроет лист
    else setSheetOpen(false);
  }, []);
  const fail = useCallback((e: unknown) => {
    if (e instanceof ApiError && e.status === 401) { setMe(null); return; }
    // без сети экран просто остаётся с последними данными — об этом говорит плашка и тост очереди
    if (e instanceof ApiError && e.status === 0) return;
    toast(e instanceof Error ? e.message : 'Что-то пошло не так', { err: true });
  }, [toast]);

  // без сети и без сохранённой копии — не выкидываем на вход, а пробуем ещё раз
  const meAt = useRef(0);
  const loadMe = useCallback(async () => {
    meAt.current = Date.now();
    try {
      const m = await api<Me>(ME); setOwner(m.username); setSex(m.profile?.sex); setMe(m); setAiOn(m.ai !== false);
      if (!fromCache(m)) applyLook(m.profile?.settings?.look as Record<string, string> | undefined); // тема за уровень — общая для устройств
      // часовой пояс устройства сменился (перелёт) — отдельной записью, GET ничего не меняет.
      // Шлём, только когда пояс сменился у ЭТОГО устройства: два устройства в разных поясах не перетягивают «сегодня» по очереди
      const tz = -new Date().getTimezoneOffset(), key = `bj-tz-sent:${m.username}`;
      let sent: string | null = null; try { sent = localStorage.getItem(key); } catch { /* приватный режим */ }
      if (!fromCache(m) && m.tzOffset !== tz && sent !== String(tz)) void api('/api/me/tz', { method: 'PUT', body: { tz } }).then(() => { try { localStorage.setItem(key, String(tz)); } catch { /* приватный режим */ } setMe(x => x && { ...x, tzOffset: tz }); }).catch(() => {});
    } catch (e) { if (e instanceof ApiError && e.status === 0) setTimeout(() => loadMeRef.current(), 5000); else setMe(null); }
  }, []);
  const loadMeRef = useRef(loadMe); loadMeRef.current = loadMe;
  const todayRef = useRef(today); todayRef.current = today;
  const loadDay = useCallback(async (d?: string) => {
    try {
      const t = await api<TodayData>(`/api/today${d ? `?day=${d}` : ''}`);
      // без сети — не затираем экран старой копией: там уже видно только что записанное
      setDays(x => fromCache(t) && x[t.day] ? x : { ...x, [t.day]: t });
      if (!d) { setToday(t.now.day); setDay(cur => cur ?? t.now.day); }
      // наступила полночь: «сегодня» сдвигается, и если смотрели на вчерашнее «сегодня» — переходим на новое
      else if (!fromCache(t) && todayRef.current && t.now.day !== todayRef.current) {
        const was = todayRef.current; todayRef.current = t.now.day;
        setToday(t.now.day); setDay(cur => cur === was ? t.now.day : cur);
      }
      return t;
    } catch (e) { fail(e); return null; }
  }, [fail]);

  useEffect(() => { loadMe(); }, [loadMe]);
  // тема из профиля — одна на телефоне и компьютере
  const theme = me?.profile?.settings?.theme as Theme | undefined;
  // темы в профиле нет — «как в системе», а не тема прошлого человека на этом устройстве
  const signedIn = !!me;
  useEffect(() => { if (signedIn) applyTheme(theme || 'system'); }, [theme, signedIn]);
  useEffect(() => { if (me) loadDay(); }, [me?.username]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (me && day && !days[day]) loadDay(day); }, [me, day, days, loadDay]);

  const data = day ? days[day] ?? null : null;
  const patch = (fn: (t: TodayData) => TodayData) => { if (!day) return; setStill(true); setDays(x => x[day] ? { ...x, [day]: fn(structuredClone(x[day]!)) } : x); };
  // после любой записи: перечитать день, еду и списки; подписку — тоже (её мог изменить экран Pro)
  const refresh = useCallback(() => { setStill(true); if (day) loadDay(day); if (today && day !== today) loadDay(today); setVersion(v => v + 1); }, [day, today, loadDay]);
  // после записи: открылось ли новое достижение (Pro) — поздравляем
  const checkAwards = async () => {
    if (!can(sub, 'stats')) return;
    try {
      const { fresh } = await api<{ fresh: Array<{ name: string; tier: number; tierName: string }> }>('/api/awards/check', { method: 'POST' });
      if (!fresh.length) return;
      const top = fresh.slice().sort((a, b) => b.tier - a.tier)[0]!;
      buzz([10, 40, 10, 40, 20]);
      toast(`${fresh.length > 1 ? `Новые достижения: ${fresh.length}` : 'Новое достижение'} — ${top.name} · ${top.tierName}`, { undo: () => { setStatsTab('awards'); go('stats'); }, undoLabel: 'Смотреть' });
    } catch { /* поздравление не обязательно */ }
  };
  // новый уровень (из достижений) — поздравление и что открылось; не поверх уже открытого листа
  const checkLevel = async () => {
    try { const st = await api<LookState>('/api/look'); if (st.fresh.length && !sheetOpenRef.current) open({ kind: 'levelup', state: st }); } catch { /* не обязательно */ }
  };
  const checkLevelRef = useRef(checkLevel); checkLevelRef.current = checkLevel;
  const done = () => { close(); refresh(); setTimeout(checkAwards, 600); setTimeout(() => void checkLevelRef.current(), 1400); };
  // при открытии — не пришёл ли новый уровень, пока человека не было (демо и анкету не трогаем)
  useEffect(() => { if (!ready || !me || me.demo) return; const t = setTimeout(() => void checkLevelRef.current(), 2500); return () => clearTimeout(t); }, [ready, me?.username]); // eslint-disable-line react-hooks/exhaustive-deps

  // записал на телефоне — видно на компьютере: перечитываем, когда окно снова на виду, и раз в минуту — «сегодня».
  // Пока висит отложенное удаление, не трогаем — иначе удалённое вернётся на экран до отправки.
  const sync = useRef(refresh); sync.current = refresh;
  // записи без сети: сколько ждут отправки; отправились — перечитываем экран
  const [queued, setQueued] = useState(pendingCount);
  useEffect(() => {
    let last = pendingCount();
    const onBox = () => { const n = pendingCount(); if (n > last) toast('Нет связи — запись сохранена на телефоне и уйдёт, когда появится сеть'); last = n; setQueued(n); };
    const onSync = (e: Event) => { const { sent, dropped } = (e as CustomEvent<{ sent: number; dropped: number }>).detail; if (sent) toast(`Отправлено записей: ${sent}`); if (dropped) toast(`Сервер не принял записей: ${dropped}`, { err: true }); setDays({}); sync.current(); };
    const onPay = () => openRef.current({ kind: 'paywall' });
    const onConsent = () => openRef.current({ kind: 'aiConsent' });
    addEventListener('bj-consent', onConsent);
    // очередь общая для вкладок: другая вкладка отправила записи — эта тоже узнаёт
    const onStore = (e: StorageEvent) => { if (e.key === 'bj-outbox') { onBox(); if (pendingCount() === 0) { setDays({}); sync.current(); } } };
    addEventListener('storage', onStore);
    addEventListener('bj-outbox', onBox); addEventListener('bj-synced', onSync); addEventListener('bj-paywall', onPay); void flushOutbox();
    return () => { removeEventListener('bj-outbox', onBox); removeEventListener('bj-synced', onSync); removeEventListener('bj-paywall', onPay); removeEventListener('bj-consent', onConsent); removeEventListener('storage', onStore); };
  }, [toast]);
  // остальные экраны — заранее, когда журнал уже показан и браузер свободен
  useEffect(() => { if (!ready) return; const t = setTimeout(() => { if ('requestIdleCallback' in window) requestIdleCallback(warmUp, { timeout: 5000 }); else warmUp(); }, 4000); return () => clearTimeout(t); }, [ready]);
  const loadDayRef = useRef(loadDay); loadDayRef.current = loadDay;
  useEffect(() => {
    if (!me) return;
    // кто вошёл и подписка меняются редко — /api/me не чаще раза в 3 минуты
    const meIfOld = () => { if (Date.now() - meAt.current > 3 * 60e3) loadMe(); };
    // вернулись в окно — перечитываем всё сразу (focus и visibilitychange приходят парой — второй раз не шлём)
    let shown = 0;
    const back = () => { if (document.visibilityState !== 'visible' || pending.current.size || Date.now() - shown < 2000) return; shown = Date.now(); void flushOutbox(); sync.current(); meIfOld(); };
    // окно на виду и в фокусе — раз в минуту только «сегодня»; списки «Планов» и «Еды» — по возвращению и после действий
    const tick = () => { if (document.visibilityState !== 'visible' || !document.hasFocus() || pending.current.size) return; void flushOutbox(); if (todayRef.current) void loadDayRef.current(todayRef.current); meIfOld(); };
    const id = setInterval(tick, 60e3);
    document.addEventListener('visibilitychange', back); addEventListener('focus', back);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', back); removeEventListener('focus', back); };
  }, [me?.username]); // eslint-disable-line react-hooks/exhaustive-deps

  // фото еды в фоне: черновики приёма. Пока что-то разбирается — спрашиваем чаще; разобралось — сообщаем внутри журнала
  const [drafts, setDrafts] = useState<FoodDraft[]>([]), seenDrafts = useRef(new Map<string, string>());
  const loadDrafts = useCallback(async () => {
    if (!me || !can(sub, 'food')) { setDrafts([]); return; }
    try {
      const list = (await api<{ items: FoodDraft[] }>('/api/food/drafts')).items;
      for (const d of list) {
        const was = seenDrafts.current.get(d.id);
        if (was && was !== d.state && d.state === 'ready') { toast(d.questions.length ? 'Фото разобрано, есть вопрос' : 'Фото разобрано — проверь и сохрани', { undo: () => openRef.current({ kind: 'draft', id: d.id }), undoLabel: 'Открыть' }); refresh(); }
        if (was && was !== d.state && d.state === 'failed') toast('Не получилось разобрать фото', { err: true, undo: () => openRef.current({ kind: 'draft', id: d.id }), undoLabel: 'Открыть' });
      }
      seenDrafts.current = new Map(list.map(d => [d.id, d.state]));
      setDrafts(list);
    } catch { /* сеть — попробуем в следующий раз */ }
  }, [me?.username, sub.pro, sub.plan]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void loadDrafts(); const on = () => { void loadDrafts(); }; addEventListener('bj-drafts', on); addEventListener('focus', on); return () => { removeEventListener('bj-drafts', on); removeEventListener('focus', on); }; }, [loadDrafts]);
  const draftsBusy = drafts.some(draftPending);
  // по таймеру — только пока что-то разбирается; новые черновики приходят событием bj-drafts и при возвращении в окно
  useEffect(() => { if (!draftsBusy) return; const id = setInterval(() => { if (document.visibilityState === 'visible') void loadDrafts(); }, 4000); return () => clearInterval(id); }, [draftsBusy, loadDrafts]);

  useEffect(() => {
    if (!wide) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.closest('input,textarea,select,[contenteditable="true"]') || document.querySelector('.sheet[aria-hidden="false"]'))) return;
      if (['n', 'N', 'т', 'Т', '+'].includes(e.key)) { e.preventDefault(); openRef.current({ kind: 'add' }); }
    };
    addEventListener('keydown', onKey); return () => removeEventListener('keydown', onKey);
  }, [wide]);

  const goDay = useCallback((dir: number) => {
    setStill(false);
    setDay(d => { if (!d || !today) return d; const next = addDays(d, dir); return next > addDays(today, 7) ? d : next; });
  }, [today]);

  const addWater = async (ml: number, at?: string) => {
    if (!day || !data) return;
    const time = at ?? (data.isToday ? data.now.hm : '12:00');
    close(); buzz([8, 40, 8]);
    patch(t => { if (t.parts.food) t.parts.food.waterMl += ml; t.events.push({ id: `tmp-${Date.now()}`, module: 'food', kind: 'drink', time, title: 'Вода без газа', value: ml, unit: 'ml', data: null }); return t; });
    toast(`+${ml} мл воды`);
    try { await api('/api/food/drinks', { method: 'POST', body: { day, time, type: 'water', ml } }); refresh(); } catch (e) { fail(e); loadDay(day); }
  };

  const pending = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const deleteMark = (m: Mark) => {
    if (!day) return; buzz(14);
    const before = days[day], d = day;
    patch(t => { t.events = t.events.filter(e => e.id !== m.id); if (t.parts.food) { if (m.kcal) t.parts.food.kcal -= m.kcal; if (m.ml) t.parts.food.waterMl -= m.ml; } return t; });
    pending.current.set(m.id, setTimeout(async () => {
      pending.current.delete(m.id);
      try { await api(`/api/food/entries/${m.id}`, { method: 'DELETE' }); refresh(); } catch (e) { fail(e); loadDay(d); }
    }, 5000));
    toast(`«${m.title}» удалено`, { undo: () => { clearTimeout(pending.current.get(m.id)); pending.current.delete(m.id); if (before) setDays(x => ({ ...x, [d]: before })); } });
  };
  const editMark = async (m: Mark) => {
    if (!day) return;
    try {
      const f = await api<FoodDay>(`/api/food/day?day=${day}`);
      const meal = f.meals.find(x => x.id === m.id); if (meal) return open({ kind: 'meal', meal });
      const drink = f.drinks.find(x => x.id === m.id); if (drink) return open({ kind: 'drink', drink });
    } catch (e) { fail(e); }
  };
  const toggleTask = async (id: string) => {
    if (!day) return;
    patch(t => { const x = t.parts.plans?.tasks.find(k => k.id === id); if (x) x.done = !x.done; return t; });
    try { await api(`/api/plans/tasks/${id}/toggle`, { method: 'POST' }); setVersion(v => v + 1); } catch (e) { fail(e); loadDay(day); }
  };
  // платное: без Pro — экран тарифов; с доступом — открываем раздел или нужный лист
  // разделы, которые уже переехали: с Pro открываются по-настоящему
  const PRO_OPEN: Record<string, (at?: string, d?: string) => SheetState> = {
    'Фото и описание еды': (at, d) => ({ kind: 'ai', at, mode: 'photo', day: d }), 'Описание еды': (at, d) => ({ kind: 'ai', at, mode: 'text', day: d }),
    'Напоминания': () => ({ kind: 'reminders' }),
    'Поиск еды': (at, d) => ({ kind: 'search', at, day: d }), 'Поиск по базе продуктов': (at, d) => ({ kind: 'search', at, day: d }),
  };
  const pro = (what: string, at?: string, inDay?: string) => { if (!can(sub, what)) { open({ kind: 'paywall', focus: what }); return; } if (PRO_OPEN[what]) { const next = PRO_OPEN[what]!(at, inDay); if ((next.kind === 'ai') && aiOn() && !me?.profile?.settings?.aiConsent) { open({ kind: 'aiConsent', then: next }); return; } open(next); return; } if (PRO_TABS[what]) { close(); const [t, st] = PRO_TABS[what]!.split(':'); if (t === 'study') setStudyTab(st as 'study' | 'quiz'); else setStatsTab(st as StatsTab | undefined); go(t!); return; } close(); toast(`«${what}» скоро появится`); };
  const setSub = (s: Subscription) => { setMe(m => m ? { ...m, subscription: s } : m); setDays({}); if (day) loadDay(day); };
  // цели живут в «Планах»: go('goals') и старые ссылки #goals открывают их там
  const [plansGoals, setPlansGoals] = useState<{ t: number } | null>(null);
  const [quick, setQuick] = useState<{ tab: string; t: number } | null>(null), [back, setBack] = useState('today'), [statsTab, setStatsTab] = useState<StatsTab | undefined>(), [studyTab, setStudyTab] = useState<'study' | 'quiz' | undefined>();
  const go = (name: string, fromHistory = false) => {
    if (name === 'add') { open({ kind: 'add' }); return; }
    if (name === 'goals') { setPlansGoals({ t: Date.now() }); name = 'plans'; }
    // подписка кончилась — свои записи смотреть можно; не было подписки — сначала тарифы
    if (SECTIONS[name] && !can(sub, SECTIONS[name]!) && !sub.ended) { open({ kind: 'paywall', focus: SECTION_NAME[name] }); return; }
    if ((name === 'goal' || name === 'stats') && !can(sub, name)) { open({ kind: 'paywall', focus: name === 'goal' ? 'Цель и прогноз' : 'Статистика' }); return; }
    if (name in SECTIONS) setBack(tab in SECTIONS ? back : tab);
    if (name === 'profile' || name === 'settings' || name === 'admin') setBack(tab === name ? back : tab);
    // свой адрес у экрана: «Назад» возвращает сюда, обновление страницы открывает его же
    if (!fromHistory && name !== tab) history.pushState({ lumi: 'tab', tab: name }, '', location.pathname + location.search + (name === 'today' ? '' : `#${name}`));
    setTab(name); showTabs(); buzz(6);
    try { sessionStorage.setItem('bj-tab', name); } catch { /* без памяти */ }
  };
  goRef.current = go;
  // компьютер: горячие клавиши — N «Записать», 1–7 разделы по порядку меню; не мешают набору текста и сочетаниям
  useEffect(() => {
    if (!wide) return;
    const KEYS: Record<string, string> = { n: 'add', т: 'add', '1': 'today', '2': 'plans', '3': 'food', '4': 'study', '5': 'gym', '6': 'budget', '7': 'books' };
    const on = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || sheetOpenRef.current) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      const to = KEYS[e.key.toLowerCase()]; if (!to) return;
      e.preventDefault(); goRef.current(to);
    };
    addEventListener('keydown', on); return () => removeEventListener('keydown', on);
  }, [wide]);
  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      if (sheetOpenRef.current) { sheetOpenRef.current = false; setSheetOpen(false); return; }
      const st = e.state as { lumi?: string; tab?: string } | null, h = location.hash.slice(1);
      const name = st?.lumi === 'tab' && st.tab ? st.tab : ORDER.includes(h) ? h : 'today';
      goRef.current(name, true);
    };
    addEventListener('popstate', onPop);
    return () => removeEventListener('popstate', onPop);
  }, []);
  // после обновления — один раз «Что нового» (тем, кто уже пользовался; не новичку и не демо)
  useEffect(() => {
    if (me && shouldShowWhatsNew(!me.demo && me.profile?.settings?.onboarded === true)) open({ kind: 'whatsnew' });
  }, [me?.username]); // eslint-disable-line react-hooks/exhaustive-deps
  // обучение: у каждой страницы своё, запускается «?» в шапке. Само — один раз и только когда ничего не открыто:
  // «Сегодня» — гостю демо и новичку сразу после анкеты; остальные страницы — гостю демо при первом заходе
  const [tour, setTour] = useState<TourId | null>(null);
  const store = (k: string, v?: string) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { /* без памяти */ } return null; };
  // обучение привязано к разделу, где его начали: ушли в другой раздел — оно закрывается, а не висит поверх чужого экрана
  const tourTab = useRef(tab);
  const startTour = (id: TourId, on = tab) => { if (tour || !me) return; close(); store(tourKey(me.username, id), '1'); tourTab.current = on; setTour(id); };
  const tourHere = () => { if (isTour(tab)) startTour(tab); else { go('today'); startTour('today', 'today'); } };
  useEffect(() => { if (tour && tab !== tourTab.current) setTour(null); }, [tab, tour]);
  useEffect(() => {
    // сам запускается только тур «Сегодня»; остальные страницы — по «?», когда человек сам захочет
    if (!me || !data || tour || sheetOpen || tab !== 'today') return;
    const t: TourId = tab, u = me.username;
    // старый ключ lumi.tour.<логин> — гость уже видел прежнее обучение «Сегодня»
    if (store(tourKey(u, t)) || (t === 'today' && store(`lumi.tour.${u}`))) return;
    if (!me.demo && !(t === 'today' && store(`lumi.tour.${u}.fresh`))) return;
    const id = setTimeout(() => startTour(t), 600);
    return () => clearTimeout(id);
  }, [me?.demo, me?.username, !!data, tab, sheetOpen, tour]); // eslint-disable-line react-hooks/exhaustive-deps

  if (resetToken) return <ResetPassword token={resetToken} onDone={async () => { setResetToken(''); await loadMe(); setDays({}); loadDay(); }} />;
  if (me === undefined) return <div className="app" />;
  if (me === null) return <Suspense fallback={<div className="app" />}><Login onDone={loadMe} /></Suspense>;
  if ((!me.profile?.heightCm && me.profile?.settings?.onboarded !== true) || redo) {
    const p = me.profile, w = data?.parts.body?.weight?.kg ?? p?.startWeightKg;
    // повтор анкеты: прошлые ответы — тело из профиля, цели, разделы, имя и напоминания из настроек
    const planned = String((p as { plannedSteps?: number } | null)?.plannedSteps ?? '');
    const initial = p?.heightCm ? { name: String(p.settings?.name ?? ''), sex: (p.sex === 'f' ? 'f' : 'm') as 'm' | 'f', age: p.age ? String(p.age) : '', height: String(p.heightCm), weight: w ? String(w).replace('.', ',') : '', goal: (p.goal ?? 'maintain') as 'lose' | 'maintain' | 'gain', pace: (p.pace ?? 'mid') as 'soft' | 'mid' | 'hard', target: p.targetKg ? String(p.targetKg).replace('.', ',') : '', ...(['3000', '6000', '9000', '12000'].includes(planned) ? { steps: planned } : {}) } : undefined;
    return <Suspense fallback={<div className="app" />}><Onboarding initial={initial} settings={redo ? p?.settings : undefined} onCancel={redo ? () => setRedo(false) : undefined} onDone={async () => { if (!redo) store(`lumi.tour.${me.username}.fresh`, '1'); setRedo(false); setTab('today'); await loadMe(); setDays({}); loadDay(); }} /></Suspense>;
  }

  // «Ещё»: короткая живая сводка каждого раздела вместо «открыть»
  const P = data?.parts as any, moreSummary: Record<string, string> = {};
  if (P) {
    if (P.body?.weight) moreSummary.goal = `вес ${fmt1(P.body.weight.kg)} кг · прогноз и вехи`;
    if (P.gym) moreSummary.gym = P.gym.workouts?.length ? `сегодня: ${P.gym.workouts.map((w: any) => w.title).join(', ')}` : P.gym.plan ? `по плану: ${P.gym.plan.name}` : 'сегодня без тренировки';
    if (P.study) moreSummary.study = P.study.quiz?.left ? `${P.study.quiz.left} ${plural(P.study.quiz.left, 'вопрос', 'вопроса', 'вопросов')} на сегодня` : P.study.minutes ? `${P.study.minutes} мин сегодня` : 'конспекты и вопросы';
    if (P.budget) moreSummary.budget = P.budget.configured && P.budget.leftToday !== undefined ? (P.budget.leftToday >= 0 ? `${fmt(Math.round(P.budget.leftToday))} ${P.budget.currency} можно сегодня` : `перерасход ${fmt(Math.round(-P.budget.leftToday))} ${P.budget.currency}`) : 'задай бюджет на месяц';
    if (P.books) moreSummary.books = P.books.reading ? `читаю: ${P.books.reading.title} · ${P.books.reading.pct}%` : 'полка и цель года';
    moreSummary.stats = data!.streak ? `серия ${data!.streak} ${plural(data!.streak, 'день', 'дня', 'дней')} · оценки дней` : 'начни серию сегодня · оценки дней';
    moreSummary.awards = 'награды за серии и рекорды';
  }
  moreSummary.reminders = me.profile?.settings?.remind?.off ? 'выключены' : 'вода, еда, задачи, тренировки';
  // телефон: четвёртая вкладка — первый выбранный раздел (еда, учёба, зал, бюджет, книги)
  const chosen = me.profile?.settings?.sections as string[] | undefined;
  const fourth = (chosen ? (['food', 'study', 'gym', 'budget', 'books'] as const).find(k => chosen.includes(k)) : 'food') ?? 'food';
  const FOURTH: Record<string, [string, string, string]> = { food: ['food', 'food', 'Еда'], study: ['study', 'study', 'Учёба'], gym: ['gym', 'gym', 'Зал'], budget: ['budget', 'money', 'Бюджет'], books: ['books', 'books', 'Книги'] };
  const phoneTabs = TABS.map(t => t[0] === 'food' ? FOURTH[fourth]! : t);
  const logout = async () => { await api('/api/auth/logout', { method: 'POST' }).catch(() => {}); forgetLocal(); setMe(null); setDays({}); setDay(null); setToday(null); setTab('today'); };
  const pos = (name: string) => name === tab ? 'center' : ORDER.indexOf(name) < ORDER.indexOf(tab) ? 'left' : 'right';
  const foodPart = data?.parts.food, body = data?.parts.body;
  // плитка листа «Записать»: раздел открывается сразу на действии (тренировка, занятие, расход, страница книги)
  const QUICK: Record<string, string> = { 'Зал': 'gym', 'Учёба': 'study', 'Трата': 'budget', 'Чтение': 'books' };
  const lockTile = (name: string, ic: string, c: string) => <button key={name} className="tile" onClick={() => { if (QUICK[name] && can(sub, name)) setQuick({ tab: QUICK[name]!, t: Date.now() }); pro(name, sheet.kind === 'add' ? sheet.at : undefined); }}><span className="chip-ic" style={{ ['--c' as string]: c }}><Icon name={ic} /></span>{name}{!can(sub, name) && <span className="lock">PRO</span>}</button>;

  return <TourStart.Provider value={startTour}><div className={`app ${wide ? 'wide' : ''} ${wide && desk === 'side' ? `desk-side ${sideMini ? 'side-mini' : ''}` : ''} ${me.demo ? 'demo-on' : ''} ${queued > 0 || drafts.length > 0 ? 'bar-on' : ''}`}>
    {me.demo && <DemoBanner onTour={tourHere} onLogout={logout} onClaimed={async () => { await loadMe(); toast('Аккаунт сохранён — записи на месте'); }} />}
    {tab in SECTIONS && SECTIONS[tab] && sub.ended && !can(sub, SECTIONS[tab]!) && <button className="ro-bar" onClick={() => open({ kind: 'paywall', focus: SECTION_NAME[tab] })}><Icon name="file" />Только просмотр — Pro закончился. Продлить</button>}
    {queued === 0 && drafts.length > 0 && (() => {
      const ready = drafts.filter(d => d.state === 'ready'), failed = drafts.filter(d => d.state === 'failed'), busy = drafts.filter(draftPending);
      const first = ready[0] ?? failed[0] ?? busy[0]!;
      const text = ready.length ? `Фото разобрано${ready.length > 1 ? ` (${ready.length})` : ''} — проверь и сохрани` : failed.length ? 'Фото не разобралось — открыть' : `Фото разбирается${busy.length > 1 ? ` (${busy.length})` : ''}…`;
      return <button className={`outbox-bar drafts-bar ${ready.length ? 'ready' : ''}`} onClick={() => open({ kind: 'draft', id: first.id })}><Icon name={ready.length ? 'check' : 'camera'} />{text}</button>;
    })()}
    {queued > 0 && <button className="outbox-bar" onClick={() => void flushOutbox()}><Icon name="repeat" />Без сети: {queued} {queued % 10 === 1 && queued % 100 !== 11 ? 'запись ждёт' : 'записей ждут'} отправки — нажми, чтобы отправить сейчас</button>}
    <main className="screens">
      <section className="screen" data-pos={pos('today')} aria-hidden={tab !== 'today'} inert={tab !== 'today'}>
        <Boundary name="today" onFeedback={() => open({ kind: 'feedback' })}>
        {day && today && <TodayWide wide={wide} data={data} day={day} today={today} still={still} sub={sub} settings={me.profile?.settings ?? {}} onReminders={() => open({ kind: 'reminders' })} onSettingsSaved={st => setMe(m => m && m.profile ? { ...m, profile: { ...m.profile, settings: st } } : m)} onDay={goDay} onAdd={at => open({ kind: 'add', at })} onDelete={deleteMark} onEdit={editMark} onToggleTask={toggleTask} onGo={go}
          onPro={pro} onPaywall={() => open({ kind: 'paywall' })} onSteps={() => open({ kind: 'steps' })} onWeight={() => open({ kind: 'weight' })} onWater={() => open({ kind: 'drink' })}
          onMeal={() => open({ kind: 'meal' })} onWeek={() => open({ kind: 'week' })} onAddWater={ml => addWater(ml)} onTaskAdded={title => { patch(t => { if (t.parts.plans && !t.parts.plans.tasks.some(x => x.title === title && !x.done)) t.parts.plans.tasks.push({ id: `tmp-${Date.now()}`, title, time: null, done: false, prio: false, repeat: false }); return t; }); toast('Задача добавлена'); refresh(); }} onTaskOpen={() => open({ kind: 'task', day })} onJournal={refresh} onChanged={refresh} />}
        </Boundary>
      </section>
      <section className="screen" data-pos={pos('plans')} aria-hidden={tab !== 'plans'} inert={tab !== 'plans'}>
        <Boundary name="plans" onFeedback={() => open({ kind: 'feedback' })}>
        {today && <Plans today={today} sub={sub} version={version} active={tab === 'plans'} goalsAt={plansGoals ?? undefined} onAdd={(d, time) => open({ kind: 'task', day: d, time })} onOpen={t => open({ kind: 'task', day: t.day, task: t })} onPro={pro} onChanged={() => { if (day) loadDay(day); }} />}
        </Boundary>
      </section>
      <section className="screen" data-pos={pos('food')} aria-hidden={tab !== 'food'} inert={tab !== 'food'}>
        <Boundary name="food" onFeedback={() => open({ kind: 'feedback' })}>
        {today && tab === 'food' && <Food today={today} sub={sub} version={version} wide={wide} onChanged={() => { setStill(true); if (day) loadDay(day); }}
          onAddMeal={d => open({ kind: 'meal', day: d })} onAddDrink={d => open({ kind: 'drink', day: d })} onMeal={meal => open({ kind: 'meal', meal })} onDrink={drink => open({ kind: 'drink', drink })} onPro={(w, d) => pro(w, undefined, d)} />}
        </Boundary>
      </section>
      <section className="screen" data-pos={pos('study')} aria-hidden={tab !== 'study'} inert={tab !== 'study'}>
        <Boundary name="study" onFeedback={() => open({ kind: 'feedback' })}><Wait>
        {tab === 'study' && <Study wide={wide} version={version} tab={studyTab} quick={quick?.tab === 'study' ? quick.t : undefined} onBack={() => setTab(back)} onChanged={() => { setStill(true); if (day) loadDay(day); setTimeout(checkAwards, 600); }} />}</Wait>
        </Boundary>
      </section>
      <section className="screen" data-pos={pos('gym')} aria-hidden={tab !== 'gym'} inert={tab !== 'gym'}>
        <Boundary name="gym" onFeedback={() => open({ kind: 'feedback' })}><Wait>
        {tab === 'gym' && <Gym wide={wide} version={version} quick={quick?.tab === 'gym' ? quick.t : undefined} restSec={Number(me.profile?.settings?.rest) || 90} onBack={() => setTab(back)} onChanged={() => { setStill(true); if (day) loadDay(day); setTimeout(checkAwards, 600); }} />}</Wait>
        </Boundary>
      </section>
      <section className="screen" data-pos={pos('budget')} aria-hidden={tab !== 'budget'} inert={tab !== 'budget'}>
        <Boundary name="budget" onFeedback={() => open({ kind: 'feedback' })}><Wait>
        {tab === 'budget' && <Budget wide={wide} version={version} quick={quick?.tab === 'budget' ? quick.t : undefined} onBack={() => setTab(back)} onChanged={() => { setStill(true); if (day) loadDay(day); }} />}</Wait>
        </Boundary>
      </section>
      <section className="screen" data-pos={pos('books')} aria-hidden={tab !== 'books'} inert={tab !== 'books'}>
        <Boundary name="books" onFeedback={() => open({ kind: 'feedback' })}><Wait>
        {tab === 'books' && <Books wide={wide} version={version} quick={quick?.tab === 'books' ? quick.t : undefined} onBack={() => setTab(back)} onChanged={() => { setStill(true); if (day) loadDay(day); setTimeout(checkAwards, 600); }} />}</Wait>
        </Boundary>
      </section>
      <section className="screen" data-pos={pos('goal')} aria-hidden={tab !== 'goal'} inert={tab !== 'goal'}>
        <Boundary name="goal" onFeedback={() => open({ kind: 'feedback' })}><Wait>
        {tab === 'goal' && <Goal wide={wide} onBack={() => setTab(back)} onWeigh={() => open({ kind: 'weight' })} onRedo={() => setRedo(true)} onChanged={() => { setDays({}); if (day) loadDay(day); }} />}</Wait>
        </Boundary>
      </section>
      <section className="screen" data-pos={pos('stats')} aria-hidden={tab !== 'stats'} inert={tab !== 'stats'}>
        <Boundary name="stats" onFeedback={() => open({ kind: 'feedback' })}><Wait>
        {tab === 'stats' && <Stats wide={wide} tab={statsTab} has={f => can(sub, f)} onBack={() => setTab(back)} onOpenDay={d => { setStill(false); setDay(today && d > today ? today : d); go('today'); }} />}</Wait>
        </Boundary>
      </section>
      <section className="screen" data-pos={pos('profile')} aria-hidden={tab !== 'profile'} inert={tab !== 'profile'}>
        <Boundary name="profile" onFeedback={() => open({ kind: 'feedback' })}><Wait>
        {tab === 'profile' && <Profile me={me} wide={wide} onBack={() => setTab(back)} onSaved={st => { setMe(m => m && m.profile ? { ...m, profile: { ...m.profile, settings: st } } : m); setDays({}); if (day) loadDay(day); }}
          onRedo={() => setRedo(true)} onFeedback={() => open({ kind: 'feedback' })} onReminders={() => open({ kind: 'reminders' })} onPaywall={() => open({ kind: 'paywall' })} onLogout={logout}
          onDeleted={() => { toast('Аккаунт удалён'); setMe(null); setDays({}); setDay(null); setToday(null); setTab('today'); }} />}</Wait>
        </Boundary>
      </section>
      <section className="screen" data-pos={pos('settings')} aria-hidden={tab !== 'settings'} inert={tab !== 'settings'}>
        <Boundary name="settings" onFeedback={() => open({ kind: 'feedback' })}><Wait>
        {tab === 'settings' && <Profile part="settings" me={me} wide={wide} onBack={() => setTab(back)} onSaved={st => { setMe(m => m && m.profile ? { ...m, profile: { ...m.profile, settings: st } } : m); setDays({}); if (day) loadDay(day); }}
          onRedo={() => setRedo(true)} onFeedback={() => open({ kind: 'feedback' })} onReminders={() => open({ kind: 'reminders' })} onPaywall={() => open({ kind: 'paywall' })} onLogout={logout}
          onDeleted={() => { toast('Аккаунт удалён'); setMe(null); setDays({}); setDay(null); setToday(null); setTab('today'); }} />}</Wait>
        </Boundary>
      </section>
      <section className="screen" data-pos={pos('admin')} aria-hidden={tab !== 'admin'} inert={tab !== 'admin'}>
        <Boundary name="admin" onFeedback={() => open({ kind: 'feedback' })}><Wait>
        {tab === 'admin' && me.admin && <Admin wide={wide} onBack={() => setTab(back)} />}</Wait>
        </Boundary>
      </section>
      <section className="screen" data-pos={pos('more')} aria-hidden={tab !== 'more'} inert={tab !== 'more'}>
        <Boundary name="more" onFeedback={() => open({ kind: 'feedback' })}>
        <More me={me} wide={wide} desk={desk} onDesk={switchDesk} onLooks={() => open({ kind: 'looks' })} summary={moreSummary} onFeedback={() => open({ kind: 'feedback' })} onWhatsNew={() => open({ kind: 'whatsnew' })} onTour={() => { go('today'); startTour('today'); }} onAdmin={() => go('admin')} onPro={pro} onSaved={st => setMe(m => m && m.profile ? { ...m, profile: { ...m.profile, settings: st } } : m)} onPaywall={focus => open({ kind: 'paywall', focus })} onProfile={() => go('profile')} onSettings={() => go('settings')} onInstall={() => open({ kind: 'install' })}
          onLogout={logout} />
        </Boundary>
      </section>
    </main>
    {wide && desk === 'side' && (() => {
      // разделы: сначала выбранные в анкете, остальные — ниже, в «Других»
      const SEC: Array<[string, string, string]> = [['food', 'food', 'Еда'], ['study', 'study', 'Учёба'], ['gym', 'gym', 'Зал'], ['budget', 'money', 'Бюджет'], ['books', 'books', 'Книги']];
      const mine = SEC.filter(x => !chosen || chosen.includes(x[0])), rest = SEC.filter(x => chosen && !chosen.includes(x[0]));
      const item = ([name, icon, label]: [string, string, string]) => <button key={name} className="side-i" title={label} aria-label={label} aria-current={tab === name ? 'page' : undefined} onClick={() => go(name)}>
        <Icon name={icon} /><span>{label}</span>{SECTIONS[name] && !can(sub, SECTIONS[name]!) && <span className="lock">PRO</span>}</button>;
      return <nav className="side" aria-label="Разделы">
        <div className="side-brand">
          <LighthouseToggle className="side-mark" onSaved={st => setMe(m => m && m.profile ? { ...m, profile: { ...m.profile, settings: st } } : m)} />
          <b>Lumi</b>
          <button type="button" className="side-fold" onClick={toggleSide} aria-label={sideMini ? 'Развернуть меню' : 'Свернуть меню'} title={sideMini ? 'Развернуть меню' : 'Свернуть меню'} aria-expanded={!sideMini}><Icon name={sideMini ? 'chev' : 'chevL'} /></button>
        </div>
        <button className="side-add" title="Записать · клавиша N" aria-label="Записать" aria-keyshortcuts="N" onClick={() => go('add')}><Icon name="plus" /><span>Записать</span></button>
        <div className="side-list">
          {item(['today', 'today', 'Сегодня'])}{item(['plans', 'plans', 'Планы'])}
          {mine.map(item)}
          <p className="side-h">Обзор</p>
          {item(['goal', 'target', 'Цель и вес'])}{item(['stats', 'stats', 'Статистика'])}
          {rest.length > 0 && <><p className="side-h">Другие разделы</p>{rest.map(item)}</>}
        </div>
        <div className="side-foot">
          {item(['settings', 'gear', 'Настройки'])}
          {item(['more', 'more', 'Ещё'])}
          <button className="side-i side-me" title="Профиль" aria-label="Профиль" aria-current={tab === 'profile' ? 'page' : undefined} onClick={() => go('profile')}><span className="side-ava">{(me.profile?.settings?.name || me.username).slice(0, 1).toUpperCase()}</span><span>{me.profile?.settings?.name || me.username}</span></button>
        </div>
      </nav>;
    })()}
    <nav ref={tabsRef} className="tabs" aria-label="Разделы" hidden={wide && desk === 'side'}>
      {(wide ? WIDE_TABS : phoneTabs).map(([name, icon, label]) => <button key={name} data-tab={name} className={`tab ${name === 'add' ? 'add' : ''}`} aria-current={tab === name ? 'page' : undefined} onClick={() => go(name)} aria-label={label}>
        <span className="pill"><Icon name={icon} /></span>{label}{SECTIONS[name] && !can(sub, SECTIONS[name]!) && <span className="lock dock-lock">PRO</span>}</button>)}
    </nav>

    <Sheet open={sheetOpen} onClose={close} tall={sheet.kind === 'paywall' || sheet.kind === 'search' || sheet.kind === 'ai' || sheet.kind === 'week'} title={sheet.kind === 'add' && sheet.at ? `Записать на ${sheet.at}` : TITLES[sheet.kind] ?? ''}>
      <Boundary key={sheet.kind} name={`лист ${sheet.kind}`}>
      {sheet.kind === 'add' && <>
        <div className="big2">
          <button className="bigt" style={{ background: 'var(--fill-orange)' }} onClick={() => open({ kind: 'meal', at: sheet.at })}><span className="chip-ic"><Icon name="food" /></span><b>Приём пищи</b><small>калории и БЖУ вручную</small></button>
          {ai ? <button className="bigt" style={{ background: 'var(--navy)' }} onClick={() => pro('Фото и описание еды', sheet.at)}><span className="chip-ic"><Icon name="camera" /></span><b>Фото еды</b><small>калории посчитает ИИ</small>{!can(sub, 'food') && <span className="lock">PRO</span>}</button>
            // без ключа ИИ фото не разобрать — вместо тупика описание словами по справочнику
            : <button className="bigt" style={{ background: 'var(--navy)' }} onClick={() => pro('Описание еды', sheet.at)}><span className="chip-ic"><Icon name="edit" /></span><b>Описать еду</b><small>фото недоступно без ИИ — посчитаю по справочнику</small>{!can(sub, 'food') && <span className="lock">PRO</span>}</button>}
        </div>
        <button className="voice-row" onClick={() => open({ kind: 'voice' })}><span className="chip-ic" style={{ ['--c' as string]: 'var(--orange)' }}><Icon name="mic" /></span><span className="mid"><b>Скажи — Lumi запишет</b><small>еда, вода, шаги, задачи, траты — голосом или фразой, сначала покажу</small></span><Icon name="chev" className="ic chev" /></button>
        <div className="water">
          <span className="chip-ic" style={{ ['--c' as string]: 'var(--water)' }}><Icon name="drop" /></span>
          <span className="mid"><b>Вода</b><small>{fmt1((foodPart?.waterMl ?? 0) / 1000)} из {fmt1((foodPart?.norm.water ?? 2000) / 1000)} л{(foodPart?.waterMl ?? 0) >= (foodPart?.norm.water ?? 2000) ? ' · норма ✓' : ''}</small></span>
          <button className="ml" onClick={() => addWater(250, sheet.at)}>+250</button><button className="ml" onClick={() => addWater(500, sheet.at)}>+500</button>
          <button className="ml" onClick={() => open({ kind: 'drink', at: sheet.at })} aria-label="Другой напиток">…</button>
        </div>
        <div className="grid4">
          <button className="tile" onClick={() => open({ kind: 'weight' })}><span className="chip-ic" style={{ ['--c' as string]: 'var(--study)' }}><Icon name="scale" /></span>Вес</button>
          <button className="tile" onClick={() => open({ kind: 'steps' })}><span className="chip-ic" style={{ ['--c' as string]: 'var(--steps)' }}><Icon name="steps" /></span>Шаги</button>
          <button className="tile" onClick={() => open({ kind: 'task', day })}><span className="chip-ic" style={{ ['--c' as string]: 'var(--quiz)' }}><Icon name="task" /></span>Задача</button>
          {lockTile('Поиск еды', 'search', 'var(--food)')}
          {lockTile('Зал', 'gym', 'var(--gym)')}{lockTile('Учёба', 'study', 'var(--study)')}{lockTile('Трата', 'money', 'var(--money)')}{lockTile('Чтение', 'books', 'var(--books)')}
        </div>
      </>}
      {sheet.kind === 'meal' && day && <MealForm key={sheet.meal?.id ?? 'new'} day={sheet.meal?.day ?? sheet.day ?? day} time={sheet.at} meal={sheet.meal} onDone={done} />}
      {sheet.kind === 'drink' && day && <DrinkForm key={sheet.drink?.id ?? 'new'} day={sheet.drink?.day ?? sheet.day ?? day} time={sheet.at} drink={sheet.drink} onDone={done} />}
      {sheet.kind === 'steps' && day && <NumberForm kind="steps" day={day} value={body?.steps || null} onDone={v => { patch(t => { if (t.parts.body) t.parts.body.steps = v ?? 0; return t; }); done(); }} />}
      {sheet.kind === 'weight' && day && <NumberForm kind="weight" day={day} value={body?.weight?.today ? body.weight.kg : null} onDone={v => { patch(t => { if (t.parts.body && v) t.parts.body.weight = { kg: v, day, today: true }; return t; }); done(); }} />}
      {sheet.kind === 'task' && <TaskForm key={sheet.task?.id ?? `new-${sheet.day}-${sheet.time ?? ''}`} day={sheet.day} time={sheet.time} task={sheet.task} plans={can(sub, 'plans')} onDone={done} onChanged={refresh} />}
      {sheet.kind === 'paywall' && <Wait><Paywall sub={sub} focus={sheet.focus} onChange={setSub} onClose={close} /></Wait>}
      {sheet.kind === 'settings' && <SettingsForm me={me} onDone={s => { setMe(m => m && m.profile ? { ...m, profile: { ...m.profile, settings: s } } : m); done(); setDays({}); }} onRedo={() => { close(); setRedo(true); }} />}
      {sheet.kind === 'install' && <InstallHelp />}
      {sheet.kind === 'reminders' && <Reminders onInstall={() => open({ kind: 'install' })} />}
      {sheet.kind === 'aiConsent' && <AiConsent onDone={async ok => { if (!ok) { close(); return; } try { const r = await api<{ settings: Record<string, unknown> }>('/api/profile/settings', { method: 'PUT', body: { aiConsent: true } }); setMe(m => m && m.profile ? { ...m, profile: { ...m.profile, settings: r.settings } } : m); if (sheet.then) open(sheet.then); else { close(); toast('ИИ-помощник включён — повтори действие'); } } catch (e) { fail(e); } }} />}
      {sheet.kind === 'feedback' && <FeedbackForm onDone={close} />}
      {sheet.kind === 'whatsnew' && <WhatsNew />}
      {sheet.kind === 'looks' && <Looks onSaved={look => setMe(m => m && m.profile ? { ...m, profile: { ...m.profile, settings: { ...m.profile.settings, look } } } : m)} />}
      {sheet.kind === 'levelup' && <LevelUp state={sheet.state} onDone={close} />}
      {sheet.kind === 'week' && <Wait><WeekRecap end={sheet.end} /></Wait>}
      {sheet.kind === 'voice' && <AssistCapture day={day ?? today ?? ''} today={today ?? day ?? ''} sub={sub} onPro={what => open({ kind: 'paywall', focus: what })} onDone={() => { setVersion(v => v + 1); if (day) loadDay(day); }} />}
      {sheet.kind === 'search' && day && <Wait><FoodSearch day={sheet.day ?? day} time={sheet.at} onDone={done} /></Wait>}
      {sheet.kind === 'ai' && day && <Wait><FoodAi key={sheet.mode} day={sheet.day ?? day} time={sheet.at} mode={sheet.mode} onDone={done} /></Wait>}
      {sheet.kind === 'draft' && day && <Wait><FoodAi key={sheet.id} day={day} mode="photo" draftId={sheet.id} onDone={done} /></Wait>}
      </Boundary>
    </Sheet>
    {tour && <Tour key={tour} steps={tourSteps(tour, { demo: !!me.demo, wide })} onClose={() => setTour(null)} />}
  </div></TourStart.Provider>;
}
