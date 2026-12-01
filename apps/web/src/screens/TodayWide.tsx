/**
 * «Сегодня» — и на компьютере, и на телефоне.
 * Телефон (≈2,5 экрана): шапка (дата, неделя, приветствие в строку, план · вес · серия) → вечером «Как прошёл день?» →
 * оценка дня тонкой строкой с «Осталось» → задачи (3 ближайшие) → привычки → еда (с фото) → вода → шаги → остальное → лента (свёрнута).
 * Компьютер: в шапке ещё оценка дня с «Осталось»; задачи | привычки; еда, вода, шаги плитками; лента во всю ширину; остальное.
 * Шапку на телефоне можно смахнуть влево-вправо — листает день.
 */
import { can } from '../lib/features';
import { useAiOn } from '../lib/ai';
import { g } from '../lib/gender';
import { useEffect, useRef, useState } from 'react';
import { addDays, diffDays, DRINKS, parseDay } from '@bortjournal/core';
import { api, type ImportantDate, type Subscription, type Today as TodayData } from '../lib/api';
import { useMoneyHidden } from '../lib/money';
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
function Big({ v, of, unit, dec, dec2 }: { v: number; of?: string; unit?: string; dec?: boolean; dec2?: boolean }) {
  const n = useCountUp(v);
  return <div className="wbig"><b>{dec2 ? fmt2(n) : dec ? fmt1(n) : fmt(n)}</b>{of && <small>/ {of}</small>}{unit && <small>{unit}</small>}</div>;
}

/** пустой раздел: карточка на месте, внутри — размытый пример, поверх — «Записать» */
function Mock({ on, label, onAdd, children }: { on: boolean; label: string; onAdd: () => void; children: React.ReactNode }) {
  if (!on) return <>{children}</>;
  return <div className="mock-wrap">
    <div className="mock" inert aria-hidden="true">{children}</div>
    <button type="button" className="mock-cta" onClick={onAdd}><Icon name="plus" />{label}</button>
  </div>;
}
/** нормы БЖУ: из настроек, а если не заданы — от калорий, как на сервере и в «Еде» (25% белки, 28% жиры, остальное углеводы) */
const macroNorm = (n: { kcal: number; protein: number; fat: number; carbs: number }): Record<string, number> => {
  const p = n.protein || Math.round(n.kcal * 0.25 / 4), f = n.fat || Math.round(n.kcal * 0.28 / 9);
  return { p, f, c: n.carbs || Math.max(0, Math.round((n.kcal - p * 4 - f * 9) / 4)) };
};
const MOCK_TASKS = ['Утренняя зарядка', 'Позвонить маме', 'Прочитать 20 страниц'];

/** кольцо БЖУ: круг из трёх третей — белки, жиры, углеводы; каждая треть заполняется к своей норме */
const MAC: Array<[string, string, string]> = [['p', 'Белки', 'var(--c-prot)'], ['f', 'Жиры', 'var(--c-fat)'], ['c', 'Углеводы', 'var(--c-carb)']];
function MacroRing({ v, n, size, sw, kcalPct }: { v: Record<string, number>; n: Record<string, number>; size: number; sw: number; kcalPct: number }) {
  const r = (size - sw) / 2, C = 2 * Math.PI * r, gap = 10, seg = C * (120 - gap) / 360;
  return <span className="mring" style={{ width: size, height: size }}>
    <svg viewBox={`0 0 ${size} ${size}`} aria-hidden="true">{MAC.map(([k, , c], i) => {
      const t = `rotate(${-90 + i * 120 + gap / 2} ${size / 2} ${size / 2})`, p = n[k] ? Math.min(1, v[k]! / n[k]!) : 0;
      return <g key={k} transform={t}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={c} strokeOpacity={0.18} strokeWidth={sw} strokeLinecap="round" strokeDasharray={`${seg} ${C}`} />
        {p > 0 && <circle className="mring-fg" cx={size / 2} cy={size / 2} r={r} fill="none" stroke={c} strokeWidth={sw} strokeLinecap="round" strokeDasharray={`${Math.max(0.5, seg * p)} ${C}`} />}
      </g>; })}</svg>
    <em><b>{kcalPct}%</b><small>ккал</small></em>
  </span>;
}

/** маленькая плитка «Сегодня»: значок, подпись, крупное значение и строка под ним; extra — кнопка справа (глаз) */
function Mini({ id, icon, c, label, value, sub, onOpen, blur, extra }: { id?: string; icon: string; c: string; label: string; value: string; sub?: string; onOpen: () => void; blur?: boolean; extra?: React.ReactNode }) {
  return <section id={id} className="wc mini" style={{ ['--c' as string]: c }}>
    <span className="mini-ic"><Icon name={icon} /></span>
    <button type="button" className="mini-body" onClick={onOpen}><small>{label}</small><b className={blur ? 'money-blur' : undefined}>{value}</b>{sub && <span className={blur ? 'money-blur' : undefined}>{sub}</span>}</button>
    {extra}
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

  // важные даты: сегодня и в ближайшие 3 дня — строкой под шапкой
  const [dates, setDates] = useState<ImportantDate[]>([]);
  useEffect(() => { let live = true; api<{ items: ImportantDate[] }>('/api/plans/dates').then(r => { if (live) setDates(r.items); }, () => {}); return () => { live = false; }; }, [today]);
  const soon = data?.isToday ? dates.filter(d => d.daysLeft >= 0 && d.daysLeft <= 3).sort((a, b) => a.daysLeft - b.daysLeft) : [];
  const [moneyHidden, setMoneyHidden] = useMoneyHidden();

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
    water: food ? `${fmt1(food.waterMl / 1000)} из ${fmt1(food.norm.water / 1000)} л${food.norm.water > 0 && food.waterMl >= food.norm.water ? ' · норма ✓' : ''}` : '—',
    study: study?.minutes ? `${study.minutes} мин` : '—',
    gym: gym?.workouts.length ? `${gym.workouts.length} ${plural(gym.workouts.length, 'тренировка', 'тренировки', 'тренировок')}` : '—',
    task: tasks.length ? `${done} из ${tasks.length}` : '—',
  };
  const photoLock = !can(sub, 'Фото и описание еды'), ai = useAiOn();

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
            aria-label={data.streak ? `Серия: ${data.streak} ${plural(data.streak, 'день', 'дня', 'дней')} подряд${fz ? `, заморозок в запасе: ${fz.left}${fz.usedYesterday ? ', вчера заморожен' : ''}` : ''}. Открыть статистику` : 'Серии пока нет — начни её сегодня. Открыть статистику'}>
            <i><Icon name={look.streak} />серия</i>
            {/* пустая серия — не «0 дней · 0 заморозок», а приглашение начать */}
            {data.streak ? <b>{data.streak}<small>{plural(data.streak, 'день', 'дня', 'дней')}</small></b> : <b className="st-go">Начни серию сегодня</b>}
            {/* заморозки словами: «1 заморозка», а не голый значок с цифрой */}
            {(data.streak > 0 || !!fz?.left) && <span>{fz ? <em className="st-fz"><Icon name="snow" className="" />{fz.usedYesterday ? 'вчера заморожен' : `${fz.left} ${plural(fz.left, 'заморозка', 'заморозки', 'заморозок')}`}</em> : 'подряд'}</span>}</button>
        </div>}
      </div>
    </header>

    <DayTip data={data} today={today} onMeal={onMeal} onWater={onWater} onSteps={onSteps} onGo={onGo} onPro={onPro} />


    {soon.length > 0 && <div className="dates-strip" role="note">{soon.map(d => <button key={d.id} type="button" className={`ds-date ${d.daysLeft === 0 ? 'is-today' : ''}`} onClick={() => onGo('plans')}>
      <Icon name="star" /><b>{d.daysLeft === 0 ? 'Сегодня' : d.daysLeft === 1 ? 'Завтра' : `Через ${d.daysLeft} ${plural(d.daysLeft, 'день', 'дня', 'дней')}`}</b>
      <span>{d.title}{d.years ? ` · ${d.daysLeft === 0 ? 'исполняется' : 'исполнится'} ${d.years}` : ''}</span></button>)}</div>}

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
        {/* компьютер: лента дня — сразу под шапкой, как раньше */}
        {wide && timeline}
        {food && has('food') && (() => { const e = !food.kcal, f = e ? { ...food, kcal: Math.round(food.norm.kcal * 0.62), protein: Math.round(food.norm.protein * 0.6), fat: 46, carbs: 138 } : food;
          return <section id="today-food" className={`wc c-food t-food ${e ? 'is-mock' : ''}`} style={{ ['--i' as string]: 2 }}>
          <div className="card-head"><h2>Еда</h2>{!e && <div className="card-actions"><button type="button" className="link-btn food-all" onClick={() => onGo('food')} aria-label="Все приёмы пищи">Все приёмы<Icon name="chev" /></button><button className="btn-accent" onClick={onMeal}><Icon name="plus" />Приём</button></div>}</div>
          <Mock on={e} label="Записать еду" onAdd={onMeal}>
          {(() => { const mn = macroNorm(f.norm), mv = { p: f.protein, f: f.fat, c: f.carbs };
            return <div className="ring-row"><MacroRing v={mv} n={mn} size={wide ? 132 : 104} sw={wide ? 13 : 11} kcalPct={f.norm.kcal ? Math.round(f.kcal / f.norm.kcal * 100) : 0} />
            <div className="ring-meta"><Big v={f.kcal} of={`${fmt(f.norm.kcal)} ккал`} />
              <ul className="mlist">{MAC.map(([k, name, c]) => <li key={k} style={{ ['--c' as string]: c }}><i /><span>{name}</span><b>{fmt(mv[k as 'p'])}</b><small>/ {fmt(mn[k]!)} г</small></li>)}</ul></div>
          </div>; })()}
          </Mock>
          {/* главное действие — фото тарелки — прямо в карточке еды */}
          <div className="food-acts">
            {ai ? <button type="button" className="food-snap" data-tour="photo" onClick={() => onPro('Фото и описание еды')}><Icon name="camera" /><span><b>Сфотографировать еду</b><small>ИИ посчитает калории</small></span>{photoLock && <span className="lock">PRO</span>}</button>
              // без ключа ИИ фото не разобрать: не тупик, а описание словами по справочнику
              : <button type="button" className="food-snap" data-tour="photo" onClick={() => onPro('Описание еды')}><Icon name="edit" /><span><b>Описать еду словами</b><small>фото недоступно без ИИ — посчитаю по справочнику</small></span>{photoLock && <span className="lock">PRO</span>}</button>}
          </div>
        </section>; })()}

        {food && has('water') && (() => {
          // вода — только вода (с газом и без); остальные напитки — отдельными строками, их калории уже в еде
          const ds = food.drinks ?? [], plain = ds.filter(d => d.type === 'water' || d.type === 'soda').reduce((x, d) => x + d.ml, 0), other = ds.filter(d => d.type !== 'water' && d.type !== 'soda');
          const e = !food.waterMl, ml = e ? Math.round(food.norm.water * 0.6) : plain, all = e ? ml : food.waterMl;
          return <section id="today-water" className={`wc solid s-navy c-water t-water ${e ? 'is-mock' : ''}`} style={{ ['--i' as string]: 3 }}>
          <div className="card-head"><h2>Вода</h2>{!e && <div className="card-actions"><button className="btn-accent" onClick={onWater}><Icon name="plus" />Напиток</button></div>}</div>
          <Mock on={e} label="Записать воду" onAdd={onWater}>
          <div className="wtr">
            <span className="wtr-drop"><Icon name="drop" /></span>
            <div className="wtr-main"><Big v={ml / 1000} dec unit="л воды" />
              <span className="wbar"><i style={{ width: `${Math.min(100, all / (food.norm.water || 1) * 100)}%` }} /></span>
              <small className="wtr-sub">{all > ml ? `всего жидкости ${fmt1(all / 1000)} из ${fmt1(food.norm.water / 1000)} л` : `из ${fmt1(food.norm.water / 1000)} л`}{!e && food.norm.water > 0 && all >= food.norm.water && <b className="wtr-ok"> · норма ✓</b>}</small></div>
          </div>
          <div className="chips-row" data-tour="water"><button className="chip" onClick={() => onAddWater(250)}>+250 мл</button><button className="chip" onClick={() => onAddWater(500)}>+500 мл</button></div>
          {other.length > 0 && <ul className="drinks">{other.map(d => <li key={d.type + d.name} style={{ ['--c' as string]: DRINKS[d.type]?.color ?? '#A19682' }}>
            <i /><span>{d.name}</span><b>{fmt(d.ml)} мл</b>{d.kcal > 0 && <small>{fmt(d.kcal)} ккал</small>}</li>)}</ul>}
          </Mock>
        </section>; })()}

        {(body && has('steps')) || (P.budget && has('budget')) ? <div className="t-stack">
        {body && has('steps') && (() => { const e = !body.steps, st = e ? Math.round(body.stepsGoal * 0.6) : body.steps;
          return <section id="today-steps" className={`wc solid s-mustard c-steps t-steps compact ${e ? 'is-mock' : ''}`} style={{ ['--i' as string]: 4 }}>
          <div className="card-head"><h2>Шаги</h2>{!e && <div className="card-actions"><button className="btn-accent" onClick={onSteps} aria-label="Записать шаги"><Icon name="plus" /></button></div>}</div>
          <Mock on={e} label="Записать шаги" onAdd={onSteps}>
          <div className="ring-row"><RingBox v={st} max={body.stepsGoal} color="var(--navy)" size={64} sw={7} />
            <div className="ring-meta"><Big v={st} of={`${fmt(body.stepsGoal)}`} />
              <p className="card-note">{st >= body.stepsGoal ? 'Цель выполнена' : `осталось ${fmt(body.stepsGoal - st)}`}</p></div>
          </div>
          </Mock>
        </section>; })()}
        {P.budget && has('budget') && (() => {
          // траты за день; лимит дня — строкой ниже, если бюджет настроен. Глаз прячет суммы и здесь, и в «Бюджете»
          const bd = P.budget, cur = bd.currency ?? '', spent = bd.spentToday ?? 0, left = bd.configured && bd.leftToday !== undefined ? bd.leftToday : null;
          return <Mini id="today-money" icon="money" c="var(--money)" label="Траты сегодня" value={`${fmt2(spent)} ${cur}`} blur={moneyHidden}
            sub={left === null ? (spent ? undefined : 'трат сегодня нет') : left >= 0 ? `можно ещё ${fmt2(left)} ${cur}` : `перерасход ${fmt2(-left)} ${cur}`} onOpen={() => onPro('Бюджет')}
            extra={<button type="button" className="link-btn eye-btn" onClick={() => setMoneyHidden(!moneyHidden)} aria-pressed={moneyHidden} aria-label={moneyHidden ? 'Показать суммы' : 'Скрыть суммы'} title={moneyHidden ? 'Показать суммы' : 'Скрыть суммы'}><Icon name={moneyHidden ? 'eyeOff' : 'eye'} /></button>} />;
        })()}
        </div> : null}

        {/* учёба и чтение — отдельными плитками */}
        {((study && has('study')) || (P.books?.reading && has('books'))) && <div className="t-minis">
          {study && has('study') && <Mini id="today-study" icon="study" c="var(--study)" label="Время в учёбе" value={`${study.minutes} мин`}
            sub={study.minutes ? `цель ${study.goal} мин` : g('сегодня ещё не занимался', 'сегодня ещё не занималась')} onOpen={() => onPro('Учёба')} />}
          {P.books?.reading && has('books') && <Mini id="today-books" icon="books" c="var(--books)" label="Прочитано сегодня" value={`${P.books.reading.todayPages} ${plural(P.books.reading.todayPages, 'страница', 'страницы', 'страниц')}`}
            sub={`${P.books.reading.title} · ${P.books.reading.pct}%`} onOpen={() => onPro('Книги')} />}
        </div>}

        {has('tasks') && <section id="today-tasks" className={`wc c-tasks t-tasks ${tasks.length ? '' : 'is-mock'}`} data-tour="tasks" style={{ ['--i' as string]: 0 }}>
          <div className="card-head"><h2>Задачи</h2><div className="card-actions">{tasks.length > 0 && <span className="count">{done} из {tasks.length}</span>}<button className="btn-accent" onClick={() => onGo('plans')}>Планы</button></div></div>
          {!tasks.length ? <Mock on label="Добавить задачу" onAdd={onTaskOpen}>
            <div className="mock-tasks">{MOCK_TASKS.map(t => <div key={t} className="mock-task"><span /><b>{t}</b></div>)}</div>
          </Mock> : <>
          <TaskInput day={day} today={today} pro={can(sub, 'Цели и повторы')} onPro={onPro} wideBtn={wide} onMore={wide ? onTaskOpen : undefined} moreLabel="Время, важность, заметка"
            onShow={() => onGo('plans')} onAdded={r => { if (!r.series && r.day === day) onTaskAdded(r.title); else onChanged?.(); }} />
          {/* три ближайшие; остальное — по «Ещё N» */}
          <Tasks tasks={tasks} limit={3} onToggle={onToggleTask} onOpen={() => onGo('plans')} empty="Задач на этот день нет." />
          </>}
        </section>}

        <Habits id="today-habits" day={day} today={today} isToday={data.isToday} compact index={1} />

        {(() => {
          // второстепенные разделы — компактными строками: одна карточка вместо четырёх
          // на телефоне «Вопросы дня» — строкой в «Остальном», на компьютере — своей плиткой
          const quizRow = !!study?.quiz?.left && has('study') && !wide, quiz = !!study?.quiz?.left && has('study') && wide;
          const rows: Array<[string, string, string, string, () => void, boolean?]> = [];
          if (quizRow) rows.push(['quiz', 'var(--quiz)', 'Вопросы дня', `${study!.quiz!.left} ${plural(study!.quiz!.left, 'вопрос', 'вопроса', 'вопросов')} на сегодня · по конспектам`, () => onPro('Вопросы дня')]);
          if (gym && has('gym')) rows.push(['gym', 'var(--gym)', 'Зал', gym.workouts.length ? gym.workouts.map(w => w.title).join(', ') : gym.plan ? `по плану: ${gym.plan.name}${gym.plan.time ? ` в ${gym.plan.time}` : ''}` : 'сегодня без тренировки', () => onPro('Зал')]);
          return <>
            {quiz && <section id="today-quiz" className={`wc solid s-orange c-study t-quiz ${rows.length ? '' : 'solo'}`} style={{ ['--i' as string]: 5 }}>
              <div className="card-head"><h2>Вопросы дня</h2><div className="card-actions"><button className="btn-accent" onClick={() => onPro('Вопросы дня')}>Ответить</button></div></div>
              <Big v={study!.quiz!.left} unit={`${plural(study!.quiz!.left, 'вопрос', 'вопроса', 'вопросов')} на сегодня`} />
              <p className="card-note">{study!.quiz!.total > study!.quiz!.left ? `${g('Уже ответил', 'Уже ответила')} на ${study!.quiz!.total - study!.quiz!.left}` : 'По твоим конспектам'}</p>
            </section>}
            {rows.length > 0 && <section id="today-more" className={`wc c-more t-more ${quiz ? 'with-quiz' : ''}`} style={{ ['--i' as string]: 6 }}>
              <div className="card-head"><h2>Остальное сегодня</h2>{rows.some(r => r[5]) && <div className="card-actions">
                <button type="button" className="link-btn eye-btn" onClick={() => setMoneyHidden(!moneyHidden)} aria-pressed={moneyHidden} aria-label={moneyHidden ? 'Показать суммы' : 'Скрыть суммы'} title={moneyHidden ? 'Показать суммы' : 'Скрыть суммы'}><Icon name={moneyHidden ? 'eyeOff' : 'eye'} /></button></div>}</div>
              <div className="today-rows">{rows.map(([ic, c, name, sum, go, money]) => <button key={ic} className="today-row" onClick={go}>
                <span className="chip-ic" style={{ ['--c' as string]: c }}><Icon name={ic} /></span><span className="mid"><b>{name}</b><small className={money && moneyHidden ? 'money-blur' : undefined}>{sum}</small></span><Icon name="chev" className="ic chev" /></button>)}</div>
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
