/**
 * «Сегодня» — и на компьютере, и на телефоне.
 * Телефон (≈2,5 экрана): шапка (дата, неделя, приветствие в строку, план · вес · серия) → вечером «Как прошёл день?» →
 * оценка дня тонкой строкой с «Осталось» → задачи (3 ближайшие) → привычки → еда (с фото) → вода → шаги → остальное → лента (свёрнута).
 * Компьютер: в шапке ещё оценка дня с «Осталось»; задачи | привычки; еда, вода, шаги плитками; лента во всю ширину; остальное.
 * Шапку на телефоне можно смахнуть влево-вправо — листает день.
 */
import { can } from '../lib/features';
import { g } from '../lib/gender';
import { useEffect, useRef, useState } from 'react';
import { addDays, diffDays, parseDay } from '@bortjournal/core';
import { api, type Subscription, type Today as TodayData } from '../lib/api';
import { fmt, fmt1, fmt2, MONG, plural, WDF } from '../lib/format';
import { buzz, spring, useCountUp } from '../lib/motion';
import { Icon } from '../components/Icon';
import { useLook } from '../lib/look';
import { HelpButton } from '../components/HelpButton';
import { WeekStrip } from '../components/WeekStrip';
import { Arc } from '../components/Ring';
import { Habits } from '../components/Habits';
import { Tasks } from '../components/Tasks';
import { TaskInput } from '../components/TaskInput';
import { marksOf, Timeline, type Mark } from '../components/Timeline';
import { useToast } from '../components/Toasts';
import { DayTip } from '../components/DayTip';
import { DayMood } from '../components/DayMood';

const MON = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
/** заморозки серии в ответе /api/today */
type TodayFz = TodayData & { freeze?: { left: number; max: number; usedYesterday: boolean; frozen: string[] } };
const FREEZE_HINT = 'Заморозка закрывает пустой день, и серия не прерывается. +1 за каждые 7 дней подряд, в запасе до 2.';
/** приветствие по времени суток — одной строкой; днём без второй строки */
const greet = (hm: string): [string, string] => {
  const h = +hm.slice(0, 2);
  return h >= 5 && h < 11 ? ['Доброе утро', 'Новый день — чистая страница']
    : h >= 11 && h < 17 ? ['Добрый день', '']
    : h >= 17 && h < 23 ? ['Добрый вечер', 'Самое время подвести итог']
    : ['Доброй ночи', 'Маяк горит — можно отдыхать'];
};
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
/** к карточке раздела: прокрутить и коротко подсветить */
const toCard = (id: string) => {
  const el = document.getElementById(id); if (!el) return;
  el.scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', block: 'center' });
  el.classList.remove('hl'); void el.offsetWidth; el.classList.add('hl'); setTimeout(() => el.classList.remove('hl'), 1300);
};

function Big({ v, of, unit, dec, dec2 }: { v: number; of?: string; unit?: string; dec?: boolean; dec2?: boolean }) {
  const n = useCountUp(v);
  return <div className="wbig"><b>{dec2 ? fmt2(n) : dec ? fmt1(n) : fmt(n)}</b>{of && <small>/ {of}</small>}{unit && <small>{unit}</small>}</div>;
}

/** «Оценка дня» на «Сегодня»: тонкая строка — кольцо и что осталось чипами; чип ведёт к своей карточке. Подробно — в статистике */
interface DayDetail { isToday: boolean; future: boolean; score: number | null; parts: Array<{ area: string; name: string; v: number }>;
  norms: { kcal: number; protein: number; water: number; steps: number; study: number }; facts: { kcal: number; protein: number; meals: number; waterMl: number; steps: number; tasks: number; tasksDone: number; studyMin: number; quizTotal: number; quizAnswered: number } }
/** чип → карточка раздела и цвет точки */
const TO: Record<string, [string, string]> = { food: ['today-food', 'var(--food)'], protein: ['today-food', 'var(--c-prot)'], water: ['today-water', 'var(--water)'], steps: ['today-steps', 'var(--steps)'], study: ['today-more', 'var(--study)'], tasks: ['today-tasks', 'var(--orange)'], quiz: ['today-quiz', 'var(--quiz)'] };
function ScoreRow({ day, version, onStats }: { day: string; version: string; onStats: () => void }) {
  const [d, setD] = useState<DayDetail | null>(null);
  useEffect(() => { let live = true; api<DayDetail>(`/api/stats/day?day=${day}`).then(x => { if (live) setD(x); }, () => {}); return () => { live = false; }; }, [day, version]);
  if (!d || d.future || d.score === null || !d.parts.length) return null;
  const f = d.facts, n = d.norms, left: Array<[string, string]> = [];
  for (const p of d.parts) {
    if (p.v >= 99) continue;
    if (p.area === 'food' && f.kcal < n.kcal) left.push(['food', `${fmt(n.kcal - f.kcal)} ккал`]);
    else if (p.area === 'protein' && n.protein && f.protein < n.protein) left.push(['protein', `${fmt(n.protein - f.protein)} г белка`]);
    else if (p.area === 'water' && f.waterMl < n.water) left.push(['water', `${fmt1((n.water - f.waterMl) / 1000)} л`]);
    else if (p.area === 'steps' && f.steps < n.steps) left.push(['steps', `${fmt(n.steps - f.steps)} ${plural(n.steps - f.steps, 'шаг', 'шага', 'шагов')}`]);
    else if (p.area === 'study' && f.studyMin < n.study) left.push(['study', `${n.study - f.studyMin} мин учёбы`]);
    else if (p.area === 'tasks' && f.tasks > f.tasksDone) left.push(['tasks', `${f.tasks - f.tasksDone} ${plural(f.tasks - f.tasksDone, 'задача', 'задачи', 'задач')}`]);
    else if (p.area === 'quiz' && f.quizTotal > f.quizAnswered) left.push(['quiz', `${f.quizTotal - f.quizAnswered} ${plural(f.quizTotal - f.quizAnswered, 'вопрос', 'вопроса', 'вопросов')}`]);
  }
  // самое ходовое — первым, не больше четырёх чипов: строка остаётся тонкой
  const RANK = ['food', 'water', 'tasks', 'steps', 'quiz', 'protein', 'study'];
  left.sort((a, b) => RANK.indexOf(a[0]) - RANK.indexOf(b[0])).splice(4);
  const done = d.score >= 95 ? 'Идеальный день — всё в норме' : !left.length ? 'Всё главное сделано' : '';
  return <section className="ds-slim" data-tour="score" aria-label={`Оценка дня: ${d.score}%`}>
    <button type="button" className="ds-ring" onClick={onStats} title="Из чего сложилась оценка — в статистике" aria-label={`Оценка дня ${d.score}%. Подробно в статистике`}>
      <Arc size={56} sw={6} color="var(--good)" p={d.score / 100} /><em>{d.score}%</em>
    </button>
    <div className="ds-body">
      <span className="ds-k">Оценка дня · {d.isToday ? (left.length ? 'осталось' : 'день ещё идёт') : (left.length ? 'не хватило' : 'итог дня')}</span>
      {done ? <p className="ds-done">{done}</p> : <div className="ds-chips">{left.map(([area, text]) => {
        const [id, c] = TO[area] ?? ['', 'var(--good)'];
        // карточки раздела нет (выключен) — в статистику
        const go = () => { const to = [id, area === 'quiz' ? 'today-more' : ''].find(x => x && document.getElementById(x)); if (to) toCard(to); else onStats(); };
        return <button key={area} type="button" className="ds-chip" style={{ ['--c' as string]: c }} onClick={go}>{text}</button>;
      })}</div>}
    </div>
  </section>;
}

function RingBox({ v, max, color, size = 132, sw = 12 }: { v: number; max: number; color: string; size?: number; sw?: number }) {
  return <span className="ringbox"><Arc size={size} sw={sw} color={color} p={max ? v / max : 0} /><em>{max ? Math.round(v / max * 100) : 0}%</em></span>;
}

export function TodayWide({ wide = true, data, day, today, sub, still, settings = {}, onReminders, onSettingsSaved, onDay, onAdd, onDelete, onEdit, onToggleTask, onGo, onPro, onPaywall, onSteps, onWeight, onWater, onMeal, onAddWater, onTaskAdded, onTaskOpen, onWeek, onJournal, onChanged }: {
  wide?: boolean; data: TodayData | null; day: string; today: string; sub: Subscription; still: boolean; settings?: Record<string, any>; onReminders?: () => void; onSettingsSaved?: (s: Record<string, unknown>) => void;
  onDay: (dir: number) => void; onAdd: (time?: string) => void; onDelete: (m: Mark) => void; onEdit: (m: Mark) => void; onToggleTask: (id: string) => void;
  onGo: (tab: string) => void; onPro: (what: string) => void; onPaywall: () => void;
  onSteps: () => void; onWeight: () => void; onWater: () => void; onMeal: () => void; onAddWater: (ml: number) => void; onTaskAdded: (title: string) => void; onTaskOpen: () => void; onWeek?: () => void;
  /** отметили настроение — серия могла измениться */
  onJournal?: () => void;
  /** задачи поменялись не в этом дне (повтор, другой день) — перечитать */
  onChanged?: () => void;
}) {
  const toast = useToast();
  const look = useLook(); // значок серии — за уровень
  // «Итог недели» — чипом в шапке, только по воскресеньям и понедельникам
  const weekLink = !!onWeek && day === today && [0, 1].includes(parseDay(today).getUTCDay());
  const dt = parseDay(day), off = Math.round((dt.getTime() - parseDay(today).getTime()) / 864e5);
  const rel = off === 0 ? 'сегодня' : off === -1 ? 'вчера' : off === 1 ? 'завтра' : '';
  const P = data?.parts ?? {}, food = P.food, body = P.body, study = P.study, gym = P.gym, tasks = P.plans?.tasks ?? [];
  const marks = data ? marksOf(data.events, tasks, data.calendar) : [];
  const done = tasks.filter(t => t.done).length;
  // что человек выбрал вести (в анкете или профиле); не выбрано ничего — показываем всё
  const chosen = settings.sections as string[] | undefined, has = (k: string) => !chosen || chosen.includes(k);
  // лента на телефоне свёрнута: всё главное — выше, ленту открывают, когда нужно время
  const [tlOpen, setTlOpen] = useState(false);
  // чек-лист первого дня: пока не пройден и не скрыт
  const steps: Array<[string, boolean, () => void]> = [];
  if (has('food') && food) steps.push([g('Запиши, что ел сегодня', 'Запиши, что ела сегодня'), food.kcal > 0, onMeal]);
  if (has('water') && food) steps.push(['Выпей стакан воды — нажми «+250»', food.waterMl > 0, () => onAddWater(250)]);
  if (has('tasks')) steps.push(['Добавь задачу на сегодня', tasks.length > 0, onTaskOpen]);
  steps.push(['Включи напоминания', !!settings.remindSeen, () => { onReminders?.(); saveSettings({ remindSeen: true }); }]);
  const saveSettings = async (body: Record<string, unknown>) => { try { const r = await api<{ settings: Record<string, unknown> }>('/api/profile/settings', { method: 'PUT', body }); onSettingsSaved?.(r.settings); } catch { /* не страшно */ } };
  const showList = !settings.checklistDone && !!data?.isToday && steps.some(s => !s[1]);
  // заморозки серии; вчера спасла заморозка — сказать один раз за день
  const fz = (data as TodayFz | null)?.freeze;
  useEffect(() => {
    if (!fz?.usedYesterday || !data) return;
    const k = `lumi.freeze.${data.now.day}`;
    try { if (localStorage.getItem(k)) return; localStorage.setItem(k, '1'); } catch { /* без памяти — скажем ещё раз, не страшно */ }
    toast(`Вчера серию спасла заморозка — ${fz.left ? `${plural(fz.left, 'осталась', 'осталось', 'осталось')} ${fz.left}` : 'заморозок больше нет'}`);
  }, [fz?.usedYesterday, fz?.left, data?.now.day]); // eslint-disable-line react-hooks/exhaustive-deps

  // смахивание шапки на телефоне: тянется за пальцем, отпущенная — листает день или возвращается
  const head = useRef<HTMLElement>(null), page = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = head.current; if (!el || wide) return;
    const slide = (x: number) => { if (page.current) page.current.style.transform = x ? `translateX(${x}px)` : ''; };
    let x0: number | null = null, y0 = 0, t0 = 0, lock: boolean | null = null;
    const down = (e: PointerEvent) => { if ((e.target as HTMLElement).closest('button')) return; x0 = e.clientX; y0 = e.clientY; t0 = performance.now(); lock = null; };
    const move = (e: PointerEvent) => { if (x0 === null) return; const dx = e.clientX - x0, dy = e.clientY - y0; if (lock === null && Math.hypot(dx, dy) > 8) lock = Math.abs(dx) > Math.abs(dy); if (lock) slide(dx * 0.5); };
    const up = (e: PointerEvent) => { if (x0 === null) return; const dx = e.clientX - x0, v = dx / Math.max(1, performance.now() - t0); x0 = null;
      if (lock && (Math.abs(dx) > 70 || Math.abs(v) > 0.5)) { slide(0); onDay(dx < 0 ? 1 : -1); } else spring(dx * 0.5, 0, slide); };
    el.addEventListener('pointerdown', down); el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    return () => { el.removeEventListener('pointerdown', down); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
  }, [onDay, wide]);
  // новый день приезжает с той стороны, куда листали
  const lastDay = useRef(day);
  useEffect(() => {
    if (lastDay.current === day || !page.current) { lastDay.current = day; return; }
    const dir = day > lastDay.current ? 1 : -1, el = page.current; lastDay.current = day; buzz(8);
    spring(dir * 50, 0, x => { el.style.transform = x ? `translateX(${x}px)` : ''; el.style.opacity = String(1 - Math.abs(x) / 70); }, { stiffness: 300, damping: 26 });
  }, [day]);

  const sums: Record<string, string> = {
    food: food?.kcal ? `${fmt(food.kcal)} ккал` : 'нет записей',
    water: food ? `${fmt1(food.waterMl / 1000)} из ${fmt1(food.norm.water / 1000)} л` : '—',
    study: study?.minutes ? `${study.minutes} мин` : '—',
    gym: gym?.workouts.length ? `${gym.workouts.length} ${plural(gym.workouts.length, 'тренировка', 'тренировки', 'тренировок')}` : '—',
    task: tasks.length ? `${done} из ${tasks.length}` : '—',
  };
  const photoLock = !can(sub, 'Фото и описание еды');
  // пересчитать оценку, когда меняются записи дня: еда, вода, шаги, задачи
  const scoreV = `${food?.kcal ?? 0}|${food?.waterMl ?? 0}|${body?.steps ?? 0}|${done}|${tasks.length}`;
  const score = data && <ScoreRow day={day} version={scoreV} onStats={() => onPro('Статистика')} />;

  const timeline = data && <section className={`panel tl-panel ${!wide && !tlOpen ? 'tl-shut' : ''}`} data-tour="timeline">
    {wide || tlOpen ? <>
      <Timeline marks={marks} allDay={(data.calendar ?? []).filter(c => !c.time).map(c => c.title)} now={data.isToday ? data.now.hm : null} still={still} pro={can(sub, 'study') || can(sub, 'gym')} has={has} sums={wide ? sums : undefined} onAdd={t => onAdd(t)} onDelete={onDelete} onEdit={onEdit} onToggleTask={onToggleTask} />
      <p className="tl-hint">{wide ? 'Нажми на пустое место дорожки — добавишь запись на это время. Нажми на отметку — изменишь её.' : 'Нажми пустое место — запись на это время, отметку — изменить.'}
        {!wide && <button type="button" className="link-btn tl-fold" onClick={() => setTlOpen(false)}>Свернуть</button>}</p>
    </> : <button type="button" className="tl-open" onClick={() => setTlOpen(true)} aria-expanded={false}>
      <Icon name="today" /><span><b>Показать ленту дня</b><small>{marks.length ? `${marks.length} ${plural(marks.length, 'отметка', 'отметки', 'отметок')} по времени` : 'записи дня по времени'}</small></span><Icon name="chev" className="ic chev" />
    </button>}
  </section>;

  return <div className={`wide-page today2 ${wide ? '' : 'narrow'}`} ref={page}>
    <header className="hero" ref={head}>
      <div className="hero-left">
        <span className="hero-wd">{rel ? `${rel} · ` : ''}{WDF[dt.getUTCDay()]}</span>
        <h1 className="hero-day">{dt.getUTCDate()}<span>{MONG[dt.getUTCMonth()]}</span></h1>
        <WeekStrip day={day} today={today} onPick={d => onDay(diffDays(day, d))} />
        {wide && weekLink && <button type="button" className="week-link hero-week" onClick={onWeek}><Icon name="stats" />Итог недели<Icon name="chev" /></button>}
      </div>
      <div className="hero-side">
        <HelpButton tour="today" />
        {data && (() => { const [hi, line] = greet(data.now.hm), name = data.name && data.name !== 'Гость' ? data.name : '';
          return <div className="greet-row"><p className="greet"><span className="greet-hi">{hi}{name ? `, ${name}` : ''}</span>{wide && line && <span className="greet-line">{line}</span>}</p>
            {!wide && weekLink && <button type="button" className="week-chip" onClick={onWeek}><Icon name="stats" />Итог недели</button>}</div>; })()}
        {data && <div className="statgroup" data-tour="stats">
          {has('food') && <button onClick={() => onPro('Цель и прогноз')}><i><Icon name="today" />план</i><b>{fmt(data.plan.kcal)}<small>ккал</small></b><span>{data.plan.protein ? `белок ${fmt(data.plan.protein)} г` : 'норма по анкете'}</span></button>}
          {has('food') && <button onClick={onWeight}><i><Icon name="steps" />вес</i><b>{body?.weight ? fmt1(body.weight.kg) : '—'}<small>кг</small></b><span className={body?.weight?.today ? '' : 'go'}>{body?.weight?.today ? (data.isToday ? 'сегодня' : 'в этот день') : 'взвеситься →'}</span></button>}
          <button className="hot" onClick={() => onPro('Статистика')} title={fz ? FREEZE_HINT + (fz.frozen.length ? ` Заморожено: ${fz.frozen.map(d => d === addDays(data.now.day, -1) ? 'вчера' : `${+d.slice(8)} ${MON[+d.slice(5, 7) - 1]}`).join(', ')}.` : '') : undefined}
            aria-label={`Серия: ${data.streak} ${plural(data.streak, 'день', 'дня', 'дней')} подряд${fz ? `, заморозок в запасе: ${fz.left}${fz.usedYesterday ? ', вчера заморожен' : ''}` : ''}. Открыть статистику`}>
            <i><Icon name={look.streak} />серия</i><b>{data.streak}<small>{plural(data.streak, 'день', 'дня', 'дней')}</small></b>
            {/* заморозки словами: «1 заморозка», а не голый значок с цифрой */}
            <span>{fz ? <em className="st-fz"><Icon name="snow" className="" />{fz.usedYesterday ? 'вчера заморожен' : `${fz.left} ${plural(fz.left, 'заморозка', 'заморозки', 'заморозок')}`}</em> : 'подряд'}</span></button>
        </div>}
        {wide && score}
      </div>
    </header>

    {/* вечером — первым делом «Как прошёл день?»; днём карточки нет */}
    {data && <DayMood day={day} today={today} minutes={data.now.minutes} onSaved={onJournal} />}
    <DayTip data={data} today={today} onMeal={onMeal} onWater={onWater} onSteps={onSteps} onGo={onGo} onPro={onPro} />
    {!wide && score}

    {sub.source === 'trial' && <button className="trial-bar" onClick={onPaywall}><Icon name="flame" /><span>Пробный Pro: <b>ещё {sub.daysLeft} {plural(sub.daysLeft ?? 0, 'день', 'дня', 'дней')}</b> — потом еда, вода, шаги, задачи, цель и статистика остаются бесплатными</span><em>Тарифы</em></button>}
    {!sub.pro && sub.ended && <button className="trial-bar" onClick={onPaywall}><Icon name="flame" /><span>Pro закончился — еда, вода, шаги, задачи, цель и статистика остаются</span><em>Продлить</em></button>}

    {showList && <section className="panel first-day">
      <div className="panel-h"><h2>Первые шаги</h2><button className="link-btn" onClick={() => saveSettings({ checklistDone: true })}>Скрыть</button></div>
      <div className="fd-list">{steps.map(([t, ok, go]) => <button key={t} className={`fd-i ${ok ? 'ok' : ''}`} onClick={ok ? undefined : go} disabled={ok}>
        <span className={`cbx ${ok ? 'on' : ''}`}><Icon name="check" className="" /></span><span>{t}</span>{!ok && <Icon name="chev" className="ic chev" />}</button>)}</div>
      <span className="wbar"><i style={{ width: `${steps.filter(s => s[1]).length / steps.length * 100}%`, background: 'var(--good)' }} /></span>
    </section>}

    {!data ? <div className="wgrid"><div className="skel" style={{ gridColumn: 'span 12', height: 260 }} /><div className="skel" style={{ gridColumn: 'span 4', height: 230 }} /><div className="skel" style={{ gridColumn: 'span 4', height: 230 }} /><div className="skel" style={{ gridColumn: 'span 4', height: 230 }} /></div> :
      <div className="wgrid">
        {has('tasks') && <section id="today-tasks" className="wc c-tasks t-tasks" data-tour="tasks" style={{ ['--i' as string]: 0 }}>
          <div className="card-head"><h2>Задачи</h2><div className="card-actions"><span className="count">{done} из {tasks.length}</span><button className="btn-accent" onClick={() => onGo('plans')}>Планы</button></div></div>
          <TaskInput day={day} today={today} pro={can(sub, 'Цели и повторы')} onPro={onPro} wideBtn={wide} onMore={wide ? onTaskOpen : undefined} moreLabel="Время, важность, заметка"
            onShow={() => onGo('plans')} onAdded={r => { if (!r.series && r.day === day) onTaskAdded(r.title); else onChanged?.(); }} />
          {/* три ближайшие; остальное — по «Ещё N» */}
          <Tasks tasks={tasks} limit={3} onToggle={onToggleTask} onOpen={() => onGo('plans')} empty="Задач на этот день нет." />
        </section>}

        <Habits id="today-habits" day={day} today={today} isToday={data.isToday} compact index={1} />

        {food && has('food') && <section id="today-food" className="wc c-food t-food" style={{ ['--i' as string]: 2 }}>
          <div className="card-head"><h2>Еда</h2><div className="card-actions"><button type="button" className="link-btn food-all" onClick={() => onGo('food')} aria-label="Все приёмы пищи">Все приёмы<Icon name="chev" /></button><button className="btn-accent" onClick={onMeal}><Icon name="plus" />Приём</button></div></div>
          <div className="ring-row"><RingBox v={food.kcal} max={food.norm.kcal} color="var(--food)" size={wide ? 132 : 96} sw={wide ? 12 : 10} />
            <div className="ring-meta"><Big v={food.kcal} of={`${fmt(food.norm.kcal)} ккал`} />
              <div className="wmacros"><span><em>Б</em>{fmt(food.protein)}<i>/{fmt(food.norm.protein)}</i></span><span><em>Ж</em>{fmt(food.fat)}</span><span><em>У</em>{fmt(food.carbs)}</span></div></div>
          </div>
          {/* главное действие — фото тарелки — прямо в карточке еды */}
          <div className="food-acts">
            <button type="button" className="food-snap" data-tour="photo" onClick={() => onPro('Фото и описание еды')}><Icon name="camera" /><span><b>Сфотографировать еду</b><small>ИИ посчитает калории</small></span>{photoLock && <span className="lock">PRO</span>}</button>
          </div>
        </section>}

        {food && has('water') && <section id="today-water" className="wc solid s-navy c-water t-water" style={{ ['--i' as string]: 3 }}>
          <div className="card-head"><h2>Вода</h2><div className="card-actions"><button className="btn-accent" onClick={onWater}><Icon name="plus" />Напиток</button></div></div>
          <div className="ring-row"><RingBox v={food.waterMl} max={food.norm.water} color="var(--water-on-navy)" size={wide ? 132 : 72} sw={wide ? 12 : 8} />
            <div className="ring-meta"><Big v={food.waterMl / 1000} dec of={`${fmt1(food.norm.water / 1000)} л`} />
              <div className="chips-row" data-tour="water"><button className="chip" onClick={() => onAddWater(250)}>+250 мл</button><button className="chip" onClick={() => onAddWater(500)}>+500 мл</button></div></div>
          </div>
          {wide && <p className="card-note">{food.waterMl >= food.norm.water ? 'Норма воды на сегодня выпита' : `Ещё ${fmt1((food.norm.water - food.waterMl) / 1000)} л до нормы`}</p>}
        </section>}

        {body && has('steps') && <section id="today-steps" className="wc solid s-mustard c-steps t-steps" style={{ ['--i' as string]: 4 }}>
          <div className="card-head"><h2>Шаги</h2><div className="card-actions"><button className="btn-accent" onClick={onSteps}><Icon name="plus" />Записать</button></div></div>
          <div className="ring-row"><RingBox v={body.steps} max={body.stepsGoal} color="var(--navy)" size={wide ? 132 : 72} sw={wide ? 12 : 8} />
            <div className="ring-meta"><Big v={body.steps} of={`${fmt(body.stepsGoal)} шагов`} />
              {!wide && <p className="card-note">{!body.steps ? 'Ещё не записаны' : body.steps >= body.stepsGoal ? 'Цель выполнена' : `Осталось ${fmt(body.stepsGoal - body.steps)}`}</p>}</div>
          </div>
          {wide && <p className="card-note">{!body.steps ? 'Шаги за день ещё не записаны' : body.steps >= body.stepsGoal ? 'Цель по шагам выполнена' : `Осталось ${fmt(body.stepsGoal - body.steps)} шагов`}</p>}
        </section>}

        {wide && timeline}

        {(() => {
          // второстепенные разделы — компактными строками: одна карточка вместо четырёх
          // на телефоне «Вопросы дня» — строкой в «Остальном», на компьютере — своей плиткой
          const quizRow = !!study?.quiz?.left && has('study') && !wide, quiz = !!study?.quiz?.left && has('study') && wide;
          const rows: Array<[string, string, string, string, () => void]> = [];
          if (quizRow) rows.push(['quiz', 'var(--quiz)', 'Вопросы дня', `${study!.quiz!.left} ${plural(study!.quiz!.left, 'вопрос', 'вопроса', 'вопросов')} на сегодня · по конспектам`, () => onPro('Вопросы дня')]);
          if (study && !quiz && !quizRow && has('study')) rows.push(['study', 'var(--study)', 'Учёба', study.minutes ? `${study.minutes} из ${study.goal} мин сегодня` : g('сегодня ещё не занимался', 'сегодня ещё не занималась'), () => onPro('Учёба')]);
          if (gym && has('gym')) rows.push(['gym', 'var(--gym)', 'Зал', gym.workouts.length ? gym.workouts.map(w => w.title).join(', ') : gym.plan ? `по плану: ${gym.plan.name}${gym.plan.time ? ` в ${gym.plan.time}` : ''}` : 'сегодня без тренировки', () => onPro('Зал')]);
          if (P.budget?.configured && P.budget.leftToday !== undefined && has('budget')) rows.push(['money', 'var(--money)', 'Бюджет', P.budget.leftToday >= 0 ? `${fmt2(P.budget.leftToday)} ${P.budget.currency} можно сегодня` : `перерасход ${fmt2(-P.budget.leftToday)} ${P.budget.currency}`, () => onPro('Бюджет')]);
          if (P.books?.reading && has('books')) rows.push(['books', 'var(--books)', 'Читаю', `${P.books.reading.title} · ${P.books.reading.pct}%${P.books.reading.todayPages ? ` · +${P.books.reading.todayPages} стр.` : ''}`, () => onPro('Книги')]);
          return <>
            {quiz && <section id="today-quiz" className={`wc solid s-orange c-study t-quiz ${rows.length ? '' : 'solo'}`} style={{ ['--i' as string]: 5 }}>
              <div className="card-head"><h2>Вопросы дня</h2><div className="card-actions"><button className="btn-accent" onClick={() => onPro('Вопросы дня')}>Ответить</button></div></div>
              <Big v={study!.quiz!.left} unit={`${plural(study!.quiz!.left, 'вопрос', 'вопроса', 'вопросов')} на сегодня`} />
              <p className="card-note">{study!.quiz!.total > study!.quiz!.left ? `${g('Уже ответил', 'Уже ответила')} на ${study!.quiz!.total - study!.quiz!.left}` : 'По твоим конспектам'}</p>
            </section>}
            {rows.length > 0 && <section id="today-more" className={`wc c-more t-more ${quiz ? 'with-quiz' : ''}`} style={{ ['--i' as string]: 6 }}>
              <div className="card-head"><h2>Остальное сегодня</h2></div>
              <div className="today-rows">{rows.map(([ic, c, name, sum, go]) => <button key={ic} className="today-row" onClick={go}>
                <span className="chip-ic" style={{ ['--c' as string]: c }}><Icon name={ic} /></span><span className="mid"><b>{name}</b><small>{sum}</small></span><Icon name="chev" className="ic chev" /></button>)}</div>
            </section>}
            {!rows.length && !quiz && !sub.pro && <section className="wc solid s-navy pro-teaser c-teaser t-more" style={{ ['--i' as string]: 6 }}>
              <div><span className="lock">PRO</span><h3>Зал, учёба, бюджет, книги</h3><p className="card-note">Фото еды с подсчётом ИИ, цели на год и повторы. Бери весь Pro или только нужные разделы — со скидкой за набор.</p></div>
              <button className="btn-accent" onClick={onPaywall}>Посмотреть тарифы<Icon name="chev" /></button>
            </section>}
          </>;
        })()}

        {!wide && timeline}
      </div>}
  </div>;
}
