/**
 * «Планы»: «Стена» — полоса целей (свёрнута, раскрывается по нажатию), неделя и колонки: задачи (день и «Без даты», повторы);
 * привычки и под ними заметки-стикеры; важные даты этого месяца — листками отрывного календаря (нет — одна строка «Ближайшая»,
 * все — по «Все даты»). Пустых блоков нет. Второй вид — календарь по часам (на телефоне — три дня). Вид запоминается на устройстве.
 * Всё новое — через «Создать» (привычка, задача, заметка, важная дата); при входе кнопка коротко светится.
 * Цели — внутри «Планов»: кнопка «Цели» и плитки полосы открывают полный вид (screens/Goals.tsx), #goals ведёт сюда же.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { addDays, mondayOf, parseDay, yearlyIn, type PeriodKind } from '@bortjournal/core';
import { api, ApiError, type Habit, type HabitsDay, type ImportantDate, type Note, type Subscription, type TaskFull } from '../lib/api';
import { can } from '../lib/features';
import { MONG, plural } from '../lib/format';
import { buzz } from '../lib/motion';
import { useWide } from '../lib/wide';
import { Icon } from '../components/Icon';
import { Glyph } from '../components/Glyph';
import { Goals, GoalsStrip } from './Goals';
import { HelpButton } from '../components/HelpButton';
import { Sheet } from '../components/Sheet';
import { Tasks } from '../components/Tasks';
import { Habits } from '../components/Habits';
import { WeekCal } from '../components/WeekCal';
import { CreateMenu, DateForm, HabitForm, NoteForm, NotesArchive, type CreateKind } from '../components/PlanForms';
import { useToast } from '../components/Toasts';
import '../styles/plans.css';

const WD = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
const WDF = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
const MONN = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
const MON3 = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);
const dayTitle = (d: string, today: string) => { const dt = parseDay(d), name = `${dt.getUTCDate()} ${MONG[dt.getUTCMonth()]}`;
  return d === today ? `Сегодня, ${name}` : d === addDays(today, 1) ? `Завтра, ${name}` : d === addDays(today, -1) ? `Вчера, ${name}` : `${cap(WDF[dt.getUTCDay()]!)}, ${name}`; };
const dShort = (d: string) => { const x = parseDay(d); return `${x.getUTCDate()} ${MON3[x.getUTCMonth()]}`; };
const whenText = (n: number) => n === 0 ? 'сегодня' : n === 1 ? 'завтра' : n < 60 ? `через ${n} ${plural(n, 'день', 'дня', 'дней')}` : `через ${Math.round(n / 30)} ${plural(Math.round(n / 30), 'месяц', 'месяца', 'месяцев')}`;
type View = 'paper' | 'cal';
const VIEW_KEY = 'lumi.plans.view';
type PlanSheet = null | { kind: 'create' } | { kind: 'dates' } | { kind: 'habit'; habit?: Habit } | { kind: 'note'; note?: Note } | { kind: 'date'; date?: ImportantDate } | { kind: 'archive' };
const SHEET_TITLE: Record<string, string> = { create: 'Создать', habit: 'Привычка', note: 'Заметка', date: 'Важная дата', archive: 'Архив заметок', dates: 'Важные даты' };

export function Plans({ today, sub, version, active = true, goalsAt, onAdd, onOpen, onPro, onChanged }: {
  today: string; sub: Subscription; version: number; active?: boolean;
  /** открыть цели (старая ссылка #goals, оплата «Цели и повторы»): t — чтобы повторный переход тоже сработал */
  goalsAt?: { kind?: PeriodKind; t: number };
  onAdd: (day: string | null, time?: string) => void; onOpen: (t: TaskFull) => void; onPro: (what: string) => void; onChanged: () => void;
}) {
  const pro = can(sub, 'plans'), toast = useToast(), wide = useWide();
  const [view, setView] = useState<View>(() => { try { return localStorage.getItem(VIEW_KEY) === 'cal' ? 'cal' : 'paper'; } catch { return 'paper'; } });
  const pickView = (v: View) => { setView(v); buzz(6); try { localStorage.setItem(VIEW_KEY, v); } catch { /* приватный режим */ } };
  const [day, setDay] = useState(today), [v, setV] = useState(0);
  const [items, setItems] = useState<TaskFull[] | null>(null), [overdue, setOverdue] = useState<TaskFull[]>([]);
  const [notes, setNotes] = useState<Note[]>([]), [dates, setDates] = useState<ImportantDate[]>([]), [habits, setHabits] = useState<Habit[]>([]), [archive, setArchive] = useState<Note[]>([]);
  const [series, setSeries] = useState<Array<{ id: string; title: string; time: string | null; text: string }>>([]);
  const [sheet, setSheet] = useState<PlanSheet>(null);
  // полный вид целей вместо «Стены»/календаря; kind — с какого периода открыть
  const [goals, setGoals] = useState<{ kind: PeriodKind; t: number } | null>(null);
  const openGoals = (kind: PeriodKind = 'week') => { setGoals({ kind, t: Date.now() }); buzz(6); };
  useEffect(() => { if (goalsAt) setGoals({ kind: goalsAt.kind ?? 'week', t: goalsAt.t }); }, [goalsAt?.t]); // eslint-disable-line react-hooks/exhaustive-deps

  // «Создать» коротко светится, когда человек открывает «Планы»
  const [glow, setGlow] = useState(false), wasActive = useRef(false);
  useEffect(() => {
    if (active && !wasActive.current) { setGlow(true); const id = setTimeout(() => setGlow(false), 2600); wasActive.current = true; return () => clearTimeout(id); }
    if (!active) wasActive.current = false;
  }, [active]);

  const mon = mondayOf(day), sun = addDays(mon, 6);
  // календарь: на компьютере — неделя дня, на телефоне — три дня с выбранного
  const calDays = wide ? Array.from({ length: 7 }, (_, i) => addDays(mon, i)) : [day, addDays(day, 1), addDays(day, 2)];
  const from = view === 'cal' ? calDays[0]! : mon, to = view === 'cal' ? calDays[calDays.length - 1]! : sun;
  const load = useCallback(async () => {
    try { setItems((await api<{ items: TaskFull[] }>(`/api/plans/tasks?from=${from}&to=${to}`)).items); } catch { setItems(x => x ?? []); }
    api<{ items: Note[] }>(`/api/plans/notes?day=${day}`).then(r => setNotes(r.items), () => {});
    api<{ items: ImportantDate[] }>('/api/plans/dates').then(r => setDates(r.items), () => {});
    api<HabitsDay>(`/api/habits?day=${day}`).then(r => setHabits(r.items), () => {});
    if (pro) api<{ items: Array<{ id: string; title: string; time: string | null; text: string }> }>('/api/plans/series').then(r => setSeries(r.items), () => setSeries([]));
    // просроченные: последние 60 дней, не сделаны, не из повтора (повторы не копятся)
    api<{ items: TaskFull[] }>(`/api/plans/tasks?from=${addDays(today, -60)}&to=${addDays(today, -1)}`).then(r => setOverdue(r.items.filter(t => t.day && !t.done && !t.repeat && !t.parentId)), () => {});
  }, [from, to, day, pro, today]);
  useEffect(() => { load(); }, [load, version, v]);
  useEffect(() => { if (sheet?.kind === 'archive') api<{ items: Note[] }>('/api/plans/notes?archive=1').then(r => setArchive(r.items), () => setArchive([])); }, [sheet, v]);

  const changed = () => { setV(x => x + 1); onChanged(); };
  const formDone = () => { setSheet(null); changed(); };
  const ofDay = (d: string | null) => (items ?? []).filter(t => t.day === d);
  const toggle = async (id: string) => { setItems(xs => xs?.map(t => t.id === id ? { ...t, done: !t.done } : t) ?? xs); await api(`/api/plans/tasks/${id}/toggle`, { method: 'POST' }).catch(() => {}); changed(); };
  const noteDone = async (n: Note) => {
    setNotes(ns => ns.filter(x => x.id !== n.id)); buzz([10, 30, 10]);
    try { await api(`/api/plans/notes/${n.id}`, { method: 'PUT', body: { done: true } }); toast('Заметка — в архиве', { undo: async () => { await api(`/api/plans/notes/${n.id}`, { method: 'PUT', body: { done: false } }).catch(() => {}); setV(x => x + 1); }, undoLabel: 'Вернуть' }); }
    catch { setV(x => x + 1); }
  };
  // подзадача: в день родителя, дерево раскрывается само
  const addSub = async (parentId: string, title: string) => {
    try { await api('/api/plans/tasks', { method: 'POST', body: { title, parentId } }); buzz(8); changed(); }
    catch (e) { toast(e instanceof ApiError ? e.message : 'Не получилось добавить подзадачу', { err: true }); }
  };
  const stopSeries = async (id: string, name: string) => {
    try { await api(`/api/plans/series/${id}`, { method: 'DELETE' }); toast(`«${name}» больше не повторяется`); changed(); }
    catch (e) { toast(e instanceof ApiError ? e.message : 'Не получилось', { err: true }); }
  };
  // перетаскивание задачи на день недели или в «Без даты» (мышью, на компьютере)
  const [over, setOver] = useState<string | null>(null);
  const moveTo = async (id: string, d: string | null) => {
    const t = (items ?? []).find(x => x.id === id); if (!t || t.day === d) return;
    setItems(xs => xs?.map(x => x.id === id ? { ...x, day: d } : x) ?? xs);
    try { await api(`/api/plans/tasks/${id}`, { method: 'PUT', body: { title: t.title, day: d, time: d ? t.time : null, minutes: t.minutes ?? null, prio: t.prio, note: t.note ?? '' } }); buzz(8); toast(d ? `«${t.title}» → ${dayTitle(d, today).toLowerCase()}` : `«${t.title}» — без даты`); }
    catch (e) { toast(e instanceof ApiError ? e.message : 'Не получилось перенести', { err: true }); }
    changed();
  };
  const drop = (d: string | null) => ({
    onDragOver: (e: React.DragEvent) => { if (e.dataTransfer.types.includes('text/x-task')) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setOver(d ?? 'none'); } },
    onDragLeave: () => setOver(o => o === (d ?? 'none') ? null : o),
    onDrop: (e: React.DragEvent) => { e.preventDefault(); setOver(null); const id = e.dataTransfer.getData('text/x-task'); if (id) moveTo(id, d); }
  });
  const moveOverdue = async () => {
    const list = overdue; setOverdue([]);
    for (const t of list) await api(`/api/plans/tasks/${t.id}`, { method: 'PUT', body: { title: t.title, day: today, time: t.time, minutes: t.minutes ?? null, prio: t.prio, note: t.note ?? '' } }).catch(() => {});
    toast(`Перенесено на сегодня: ${list.length}`); setDay(today); changed();
  };
  const pick = (k: CreateKind) => { if (k === 'task') { setSheet(null); onAdd(view === 'cal' || day >= today ? day : today); return; } setSheet({ kind: k }); };
  const openTask = (id: string, list: TaskFull[]) => { const t = list.find(x => x.id === id); if (t) onOpen(t); };

  /* ---------- закреплённая шапка: полоса недели (стена) и навигация календаря ---------- */
  const weekBar = () => <>
      <div className="wk-bar" data-tour="plans-week">
        <button className="nav" onClick={() => setDay(addDays(day, -7))} aria-label="Прошлая неделя"><Icon name="chevL" /></button>
        <div className="wk" role="tablist">{Array.from({ length: 7 }, (_, i) => addDays(mon, i)).map((d, i) => { const n = ofDay(d).filter(t => !t.parentId), dn = n.filter(t => t.done).length; return <button key={d} role="tab" aria-selected={d === day} className={`wk-d ${d === day ? 'on' : ''} ${d === today ? 'today' : ''} ${over === d ? 'drop' : ''}`} onClick={() => setDay(d)} {...drop(d)}>
          <span>{d === today ? 'сег' : WD[i]}</span><b>{parseDay(d).getUTCDate()}</b><i className={n.length && dn === n.length ? 'all' : ''}>{n.length ? `${dn}/${n.length}` : '·'}</i></button>; })}</div>
        <button className="nav" onClick={() => setDay(addDays(day, 7))} aria-label="Следующая неделя"><Icon name="chev" /></button>
      </div>
  </>;
  const calBar = () => {
    const step = wide ? 7 : 3, a = parseDay(calDays[0]!), b = parseDay(calDays[calDays.length - 1]!);
    const label = a.getUTCMonth() === b.getUTCMonth() ? `${a.getUTCDate()}–${b.getUTCDate()} ${MONG[b.getUTCMonth()]}` : `${dShort(calDays[0]!)} – ${dShort(calDays[calDays.length - 1]!)}`;
    const inRange = calDays.includes(today);
    return <>
      <div className="cal-bar">
        <button className="nav" onClick={() => setDay(addDays(day, -step))} aria-label={wide ? 'Прошлая неделя' : 'Раньше'}><Icon name="chevL" /></button>
        <b>{label}</b>
        <button className="nav" onClick={() => setDay(addDays(day, step))} aria-label={wide ? 'Следующая неделя' : 'Позже'}><Icon name="chev" /></button>
        {!inRange && <button className="btn-accent" onClick={() => setDay(today)}>Сегодня</button>}
      </div>
    </>;
  };

  /* ---------- газета ---------- */
  const paper = () => {
    const week = Array.from({ length: 7 }, (_, i) => addDays(mon, i)), list = ofDay(day), undated = ofDay(null), top = list.filter(t => !t.parentId), done = top.filter(t => t.done).length, undatedTop = undated.filter(t => !t.parentId).length;
    const hasTasks = top.length > 0 || undatedTop > 0 || series.length > 0, hasMid = habits.length > 0 || notes.length > 0;
    // листки — даты этого месяца (по дню месяца; прошедшие — бледнее), нет таких — одна строка о ближайшей
    const t0 = parseDay(today), y0 = t0.getUTCFullYear(), m0 = t0.getUTCMonth() + 1;
    const leaves = dates.filter(x => x.month === m0).map(x => ({ x, d: yearlyIn(x.month, x.day, y0) })).sort((a, b) => a.d.localeCompare(b.d));
    const soonest = leaves.length ? null : [...dates].sort((a, b) => a.daysLeft - b.daysLeft)[0] ?? null;
    const blank = items !== null && !hasTasks && !hasMid && !dates.length;
    return <>
      {day === today && overdue.length > 0 && <div className="overdue"><span><b>Просрочено {overdue.length}</b> · {overdue.slice(0, 2).map(t => t.title).join(', ')}{overdue.length > 2 ? '…' : ''}</span><button className="btn-accent" onClick={moveOverdue}>На сегодня</button></div>}
      {blank && <p className="np-blank">Здесь соберутся задачи, привычки, заметки и важные даты. Начни с «Создать».</p>}
      <div className="np-wrap"><div className="np-cols" data-tour="plans-cols">
        {hasTasks && <div className="np-col np-tasks">
          {(() => {
            // одна плоскость: задачи дня, «без даты» (с пометкой) и повторы, которых в этот день нет (бледнее, в конце)
            const both = [...list, ...undated], noDate = new Set(undated.map(t => t.id)), allTop = top.length + undatedTop;
            const here = new Set(list.filter(t => t.repeat).map(t => t.title.toLowerCase())), rest = series.filter(x => !here.has(x.title.toLowerCase()));
            if (!allTop && !rest.length) return null;
            return <section className={`np-sec np-box day-panel ${day === today ? 'is-today' : ''} ${over === 'none' ? 'drop' : ''}`} {...drop(null)} data-tour="plans-day" aria-labelledby="np-day">
              <div className="np-h"><h2 id="np-day">{dayTitle(day, today)}</h2>{/* счёт — как в полосе недели: только задачи этого дня; «без даты» — отдельной пометкой */}
                {allTop > 0 && <span style={{ display: 'inline-flex', alignItems: 'baseline', gap: 8 }}>
                  {top.length > 0 && <small className={done === top.length ? 'all' : ''}>{done} из {top.length}</small>}
                  {undatedTop > 0 && <small className="np-nodate">+{undatedTop} без даты</small>}</span>}</div>
              {items === null ? <div className="skel" style={{ height: 90 }} /> : allTop > 0 && <Tasks draggable tasks={both} undated={noDate} onAddSub={addSub} onToggle={toggle} onOpen={id => openTask(id, noDate.has(id) ? undated : list)} />}
              {rest.length > 0 && <div className="series-l">{rest.map(x => <div key={x.id} className="series-r">
                <Icon name="repeat" className="ic" /><span className="mid"><b>{x.title}</b><small>{x.text}{x.time ? ` · ${x.time.slice(0, 5)}` : ''}</small></span>
                <button className="ico" aria-label={`Перестать повторять «${x.title}»`} title="Перестать повторять" onClick={() => stopSeries(x.id, x.title)}><Icon name="trash" /></button></div>)}</div>}
            </section>;
          })()}
        </div>}
        {hasMid && <div className="np-col np-mid">
          {habits.length > 0 && <Habits day={day} today={today} isToday={day === today} paper version={v + version} onOpen={h => setSheet({ kind: 'habit', habit: h })} />}
          {notes.length > 0 && <section className="np-sec np-notes" aria-labelledby="np-notes" data-tour="plans-notes">
            <div className="np-h"><h2 id="np-notes">Заметки</h2><button className="link-btn np-arch" onClick={() => setSheet({ kind: 'archive' })}>Архив</button></div>
            <div className="sticky-board">{notes.map(n => <article key={n.id} className={`sticky c-${n.color ?? 'yellow'}`}>
              <button className="sticky-t" onClick={() => setSheet({ kind: 'note', note: n })} aria-label={`Изменить заметку: ${n.text.slice(0, 40)}`}>{n.source === 'voice' && <Icon name="mic" className="ic sticky-mic" />}{n.text}</button>
              <footer><small>{n.until ? (n.until === day ? 'последний день' : `до ${dShort(n.until)}`) : n.day && n.day < day ? `с ${dShort(n.day)}` : 'без срока'}</small>
                <button className="sticky-done" onClick={() => noteDone(n)} aria-label="Готово — убрать в архив" title="Готово"><Icon name="check" /></button></footer>
            </article>)}</div>
          </section>}
        </div>}
        {dates.length > 0 && <div className="np-col np-dates">
          <section className="np-sec" aria-labelledby="np-dates" data-tour="plans-dates">
            <div className="np-h"><h2 id="np-dates">Важные даты</h2><small>{MONN[m0 - 1]}</small></div>
            {leaves.length > 0 ? <ul className="leaves">{leaves.map(({ x, d }) => { const dd = parseDay(d), left = Math.round((dd.getTime() - t0.getTime()) / 864e5);
              return <li key={x.id}><button className={`leaf ${left === 0 ? 'is-now' : left < 0 ? 'is-past' : left <= 7 ? 'is-soon' : ''}`} onClick={() => setSheet({ kind: 'date', date: x })}
                aria-label={`${x.title}: ${dd.getUTCDate()} ${MONG[dd.getUTCMonth()]}, ${left < 0 ? 'уже было' : whenText(left)}`}>
                <span className="leaf-top" aria-hidden="true">{MONN[dd.getUTCMonth()]}</span>
                <b className="leaf-d" aria-hidden="true">{dd.getUTCDate()}</b>
                <span className="leaf-wd" aria-hidden="true">{WDF[dd.getUTCDay()]}</span>
                <span className="leaf-t">{x.title}</span>
                <small>{left < 0 ? 'уже было' : cap(whenText(left))}{x.years && left >= 0 ? ` · ${left === 0 ? 'исполняется' : 'исполнится'} ${x.years}` : ''}</small>
              </button></li>; })}</ul>
              : soonest && <button className="dt-next" onClick={() => setSheet({ kind: 'date', date: soonest })}>
                <span>В этом месяце дат нет. Ближайшая:</span> <b>{soonest.title}</b> — {dShort(soonest.next)}, {whenText(soonest.daysLeft)}</button>}
            <button className="link-btn np-more" onClick={() => setSheet({ kind: 'dates' })}>Все даты · {dates.length}</button>
          </section>
        </div>}
      </div></div>
    </>;
  };

  /* ---------- календарь ---------- */
  const cal = () => {
    return <>
      <WeekCal days={calDays} today={today} tasks={items ?? []} habits={habits} dates={dates}
        onOpenTask={onOpen} onNewTask={(d, t) => onAdd(d, t)} onOpenDate={x => setSheet({ kind: 'date', date: x })} onOpenHabit={h => setSheet({ kind: 'habit', habit: h })} />
    </>;
  };

  // закреплённая шапка: прилипает к самому краю экрана (сдвиг на отступ прокручиваемого контейнера),
  // а её высота — в --np-h: по ней ниже прилипает строка дней календаря
  const topRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = topRef.current; if (!el) return;
    let sp: HTMLElement | null = el.parentElement;
    while (sp && !/(auto|scroll)/.test(getComputedStyle(sp).overflowY)) sp = sp.parentElement;
    const pad = sp ? parseFloat(getComputedStyle(sp).paddingTop) || 0 : 0;
    const set = () => { el.style.top = `${-pad}px`; el.parentElement?.style.setProperty('--np-h', `${Math.max(0, el.offsetHeight - pad)}px`); };
    set(); const ro = new ResizeObserver(set); ro.observe(el); return () => ro.disconnect();
  }, [view, goals]);

  // строка-молния: важная дата в выбранный день
  const flash = dates.filter(x => x.next === day);
  const dt = parseDay(day);
  return <div className={`day plans-page np ${view === 'cal' ? 'np-cal' : ''} ${goals ? 'np-goalsview' : ''}`}>
    <div className="np-top" ref={topRef}>
    <header className="dayhead np-mast">
      <div className="daytitle"><span>{cap(WDF[dt.getUTCDay()]!)}, {dt.getUTCDate()} {MONG[dt.getUTCMonth()]}<i className="np-y"> {dt.getUTCFullYear()}</i></span><b>Планы</b></div>
      <div className="np-tools">
        <div className="seg-tabs np-view" role="tablist" aria-label="Вид" data-tour="plans-view">
          {([['paper', 'wall', 'Стена'], ['cal', 'calendar', 'Календарь']] as const).map(([k, ic, n]) => <button key={k} role="tab" aria-selected={!goals && view === k} className={!goals && view === k ? 'on' : ''} onClick={() => { setGoals(null); pickView(k); }}><Glyph name={ic} />{n}</button>)}
        </div>
        <button className={`np-goals ${goals ? 'on' : ''}`} onClick={() => goals ? setGoals(null) : openGoals()} aria-pressed={!!goals} title="Цели на неделю, месяц, квартал и год" data-tour="plans-goalsbtn"><Glyph name="goal" /><span>Цели</span></button>
      </div>
      <button className={`np-create ${glow ? 'glow' : ''}`} onClick={() => setSheet({ kind: 'create' })} data-tour="plans-create" aria-haspopup="dialog"><span className="np-plus"><Icon name="plus" /></span>Создать</button>
      <HelpButton tour={goals ? 'goals' : 'plans'} />
    </header>
    {flash.length > 0 && !goals && <p className="np-flash" role="note"><Glyph name="date" />{flash.map(x => `${x.title}${x.years ? ` · исполняется ${x.years}` : ''}`).join(' · ')}</p>}
    {!goals && <GoalsStrip today={today} sub={sub} version={v + version} onOpen={openGoals} onPro={onPro} />}
    {!goals && (view === 'cal' ? calBar() : weekBar())}
    </div>
    {goals ? <Goals today={today} sub={sub} version={v + version} start={goals} onPro={onPro} onBack={() => setGoals(null)} onChanged={changed}
      onOpenDay={d => { setDay(d); setGoals(null); if (view === 'cal') pickView('paper'); }} /> : view === 'cal' ? cal() : paper()}
    <Sheet open={!!sheet} onClose={() => setSheet(null)} title={sheet ? (sheet.kind === 'habit' && sheet.habit ? sheet.habit.title : sheet.kind === 'date' && sheet.date ? 'Важная дата' : sheet.kind === 'note' && sheet.note ? 'Заметка' : SHEET_TITLE[sheet.kind] ?? '') : ''}>
      {sheet?.kind === 'create' && <CreateMenu onPick={pick} />}
      {sheet?.kind === 'habit' && <HabitForm key={sheet.habit?.id ?? 'new'} habit={sheet.habit} today={today} onDone={formDone} />}
      {sheet?.kind === 'note' && <NoteForm key={sheet.note?.id ?? 'new'} note={sheet.note} today={day < today ? today : day} onDone={formDone} />}
      {sheet?.kind === 'date' && <DateForm key={sheet.date?.id ?? 'new'} date={sheet.date} today={today} onDone={formDone} />}
      {sheet?.kind === 'dates' && <button className="link-btn dt-add" onClick={() => setSheet({ kind: 'date' })}><Icon name="plus" />Новая дата</button>}
      {sheet?.kind === 'dates' && <ul className="dt-list">{dates.map(x => { const d = parseDay(x.next); return <li key={x.id}><button className={`dt-row ${x.daysLeft === 0 ? 'dt-now' : x.daysLeft <= 7 ? 'dt-soon' : ''}`} onClick={() => setSheet({ kind: 'date', date: x })}>
        <span className="dt-badge" aria-hidden="true"><b>{d.getUTCDate()}</b><small>{MON3[d.getUTCMonth()]}</small></span>
        <span className="mid"><b>{x.title}</b><small>{cap(whenText(x.daysLeft))}{x.years ? ` · ${x.daysLeft === 0 ? 'исполняется' : 'исполнится'} ${x.years}` : ''}</small></span></button></li>; })}</ul>}
      {sheet?.kind === 'archive' && <NotesArchive items={archive} today={today} onChanged={() => setV(x => x + 1)} />}
    </Sheet>
  </div>;
}
