/**
 * Календарь «как в Outlook»: колонки дней, строки часов. Задачи со временем — блоки высотой по длительности
 * (без длительности — 30 минут), пересекающиеся встают рядом. Привычки со временем — маленькие блоки цвета привычки
 * в своём часу (без длительности — 20 минут). Сверху полоса «весь день»: важные даты, задачи без времени и привычки без времени. Нажатие на пустой час — новая задача на это время. Линия «сейчас» — в сегодняшнем дне.
 * Час — 80 px: в блок на 30 минут влезают название и время; получасы отмечены тонкой линией и «:30» у шкалы.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { parseDay, yearlyIn } from '@bortjournal/core';
import type { Habit, ImportantDate, TaskFull } from '../lib/api';
import { habitColor, HabitMark, hmText, minText, plannedOn } from './Habits';
import { Icon } from './Icon';

const HOUR = 80, WDS = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const hm = (s: string) => { const [h, m] = s.split(':').map(Number); return h! * 60 + m!; };
const hmOf = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };

type Item = { kind: 'task'; t: TaskFull } | { kind: 'habit'; h: Habit };
type Block = Item & { start: number; end: number; col: number; cols: number };
/** раскладка пересечений: группы пересекающихся задач и привычек делятся на колонки поровну */
function layout(ts: TaskFull[], hs: Habit[]): Block[] {
  const span = (time: string, min: number) => { const start = hm(time); return { start, end: Math.min(24 * 60, start + Math.max(15, min)), col: 0, cols: 1 }; };
  const bs: Block[] = [...ts.map(t => ({ kind: 'task' as const, t, ...span(t.time!, t.minutes ?? 30) })), ...hs.map(h => ({ kind: 'habit' as const, h, ...span(h.time!, h.minutes ?? 20) }))]
    .sort((a, b) => a.start - b.start || b.end - a.end);
  let group: Block[] = [], end = -1;
  const flush = () => { const n = Math.max(...group.map(b => b.col)) + 1; for (const b of group) b.cols = n; group = []; };
  for (const b of bs) {
    if (group.length && b.start >= end) { flush(); end = -1; }
    const used = new Set(group.filter(x => x.end > b.start).map(x => x.col));
    let c = 0; while (used.has(c)) c++;
    b.col = c; group.push(b); end = Math.max(end, b.end);
  }
  if (group.length) flush();
  return bs;
}

export function WeekCal({ days, today, tasks, habits, dates, onOpenTask, onNewTask, onOpenDate, onOpenHabit }: {
  days: string[]; today: string; tasks: TaskFull[]; habits: Habit[]; dates: ImportantDate[];
  onOpenTask: (t: TaskFull) => void; onNewTask: (day: string, time: string) => void; onOpenDate: (d: ImportantDate) => void; onOpenHabit: (h: Habit) => void;
}) {
  const body = useRef<HTMLDivElement>(null), [now, setNow] = useState(nowMin);
  useEffect(() => { const id = setInterval(() => setNow(nowMin()), 60e3); return () => clearInterval(id); }, []);
  // при открытии: есть сегодня — с начала часа за час до «сейчас»; иначе к утру (или к самой ранней задаче, если она раньше 7:00)
  const first = days.includes(today) ? Math.max(0, Math.floor(nowMin() / 60 - 1) * 60) : Math.min(7 * 60, ...tasks.filter(t => t.time && days.includes(t.day ?? '') && !t.parentId).map(t => hm(t.time!)), ...habits.filter(h => h.time).map(h => hm(h.time!)));
  useLayoutEffect(() => { if (body.current) body.current.scrollTop = Math.max(0, first / 60 * HOUR - 8); }, [days.join()]); // eslint-disable-line react-hooks/exhaustive-deps

  const top = tasks.filter(t => !t.parentId);
  const datesOn = (d: string) => dates.filter(x => yearlyIn(x.month, x.day, +d.slice(0, 4)) === d);
  const click = (d: string, e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    const y = e.nativeEvent.offsetY, m = Math.max(0, Math.min(23 * 60 + 30, Math.floor(y / HOUR * 2) * 30));
    onNewTask(d, hmOf(m));
  };
  return <div className="wcal" style={{ ['--n' as string]: days.length, ['--hour' as string]: `${HOUR}px` }}>
    <div className="wcal-head">
      <span className="wcal-corner" />
      {days.map(d => { const x = parseDay(d); return <div key={d} className={`wcal-dh ${d === today ? 'today' : ''} ${x.getUTCDay() % 6 === 0 ? 'we' : ''}`}><span>{WDS[x.getUTCDay()]}</span><b>{x.getUTCDate()}</b></div>; })}
    </div>
    <div className="wcal-all" aria-label="Весь день">
      <span className="wcal-corner wcal-lbl">весь день</span>
      {days.map(d => <div key={d} className="wcal-ad">
        {datesOn(d).map(x => <button key={x.id} className="wcal-chip wc-date" onClick={() => onOpenDate(x)} title={x.title}><Icon name="gift" />{x.title}{x.years ? ` · ${x.years}` : ''}</button>)}
        {top.filter(t => t.day === d && !t.time).map(t => <button key={t.id} className={`wcal-chip ${t.done ? 'wc-done' : ''} ${t.prio ? 'wc-prio' : ''}`} onClick={() => onOpenTask(t)} title={t.title}>{t.title}</button>)}
        {(() => { const hs = habits.filter(h => !h.time && plannedOn(h, d)); return hs.length > 0 && <div className="wcal-hb">{hs.map(h => { const tip = `${h.title}${h.minutes ? ` · ${minText(h.minutes)}` : ''}`; return <button key={h.id} style={{ ['--c' as string]: habitColor(h) }} onClick={() => onOpenHabit(h)} title={tip} aria-label={`Привычка: ${tip}`}><HabitMark h={h} size={22} /></button>; })}</div>; })()}
      </div>)}
    </div>
    <div className="wcal-body" ref={body}>
      <div className="wcal-grid">
        <div className="wcal-hours" aria-hidden="true">{Array.from({ length: 24 }, (_, h) => <span key={h} style={{ top: h * HOUR }}>{h ? `${String(h).padStart(2, '0')}:00` : ''}</span>)}
          {Array.from({ length: 24 }, (_, h) => <span key={`h${h}`} className="half" style={{ top: h * HOUR + HOUR / 2 }}>:30</span>)}</div>
        {days.map(d => <div key={d} className={`wcal-col ${d === today ? 'today' : ''}`} onClick={e => click(d, e)} role="group" aria-label={`${parseDay(d).getUTCDate()}, ${WDS[parseDay(d).getUTCDay()]}: нажми на час, чтобы добавить задачу`}>
          {layout(top.filter(t => t.day === d && t.time), habits.filter(h => h.time && plannedOn(h, d))).map(b => {
            const size = b.end - b.start <= 20 ? 'short' : b.end - b.start <= 30 ? 'half' : '';
            const style = { top: b.start / 60 * HOUR, height: Math.max(22, (b.end - b.start) / 60 * HOUR - 3), left: `calc(${b.col / b.cols * 100}% + 2px)`, width: `calc(${100 / b.cols}% - 4px)` };
            if (b.kind === 'habit') { const h = b.h, at = hmText(h.time), till = h.minutes ? `–${hmOf(b.start + h.minutes)}` : '', tip = `${at}${till} · привычка «${h.title}»`;
              return <button key={`h${h.id}`} className={`wcal-ev wcal-hev ${size}`} style={{ ...style, ['--c' as string]: habitColor(h) }} onClick={() => onOpenHabit(h)} title={tip} aria-label={tip}>
                <b><HabitMark h={h} size={16} /><span>{h.title}</span></b><small>{at}{size === 'short' ? '' : till}</small></button>; }
            const t = b.t;
            return <button key={t.id} className={`wcal-ev ${t.done ? 'done' : ''} ${t.prio ? 'prio' : ''} ${size}`} style={style}
              onClick={() => onOpenTask(t)} title={`${t.time!.slice(0, 5)}–${hmOf(b.end)} ${t.title}`}>
              <b>{t.title}</b><small>{t.time!.slice(0, 5)}{t.minutes ? `–${hmOf(b.end)}` : ''}{t.repeat ? ' ↻' : ''}</small></button>; })}
          {d === today && <i className="wcal-now" style={{ top: now / 60 * HOUR }} aria-hidden="true" />}
        </div>)}
      </div>
    </div>
  </div>;
}
