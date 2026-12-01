/**
 * Свои привычки: квадратная галочка цвета привычки, значок (линия из набора, своё фото или старый эмодзи),
 * под названием — длительность и дни недели, справа — серия, внизу строки — семь чёрточек недели.
 * В дне показываются только привычки по расписанию; дни вне расписания серию не рвут (считает сервер).
 * Отметка — сразу на экране (без сети встаёт в очередь), при ошибке откатывается.
 * «Изменить» переводит строки в правку: название, выше/ниже, в архив. В «Планах» (paper) строка открывает форму привычки.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, fromCache, type Habit, type HabitsDay } from '../lib/api';
import { plural } from '../lib/format';
import { buzz } from '../lib/motion';
import { Icon } from './Icon';
import { Glyph, hasGlyph } from './Glyph';
import { useLook } from '../lib/look';
import { useToast } from './Toasts';
import '../styles/habits.css';

const SUGGEST = ['Медитация', 'Витамины', 'Без сладкого', '10 000 шагов'];
const WDS = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'], WD_ORDER = [1, 2, 3, 4, 5, 6, 0];
export const habitColor = (h: Pick<Habit, 'color'>) => `var(--${h.color ?? 'orange'})`;
const err = (e: unknown) => e instanceof Error ? e.message : 'Не получилось';
/** дни недели словами: «каждый день», «по будням», «пн, ср, пт» */
export const daysText = (days: number[] | null | undefined) => {
  if (!days?.length || days.length === 7) return 'каждый день';
  const s = [...days].sort((a, b) => WD_ORDER.indexOf(a) - WD_ORDER.indexOf(b));
  if (s.join() === '1,2,3,4,5') return 'по будням';
  if (s.join() === '6,0') return 'по выходным';
  return s.map(d => WDS[d]).join(', ');
};
export const minText = (m: number | null | undefined) => !m ? '' : m < 60 ? `${m} мин` : m % 60 ? `${Math.floor(m / 60)} ч ${m % 60} мин` : `${m / 60} ч`;
/** стоит ли привычка в дне — как на сервере: по дням недели и не раньше начала */
export const plannedOn = (h: Pick<Habit, 'days' | 'startOn'>, day: string) => (!h.startOn || day >= h.startOn) && (!h.days?.length || h.days.includes(new Date(day + 'T12:00:00Z').getUTCDay()));

/** значок привычки: своё фото, линия из набора (ic:имя) или старый эмодзи; без значка — первая буква */
export function HabitMark({ h, size = 30 }: { h: Pick<Habit, 'icon' | 'photo' | 'title' | 'color'>; size?: number }) {
  return <span className={`hb-mark ${h.photo ? 'photo' : ''}`} style={{ ['--c' as string]: habitColor(h), width: size, height: size }} aria-hidden="true">
    {h.photo ? <img src={h.photo} alt="" loading="lazy" /> : h.icon?.startsWith('ic:') ? (hasGlyph(h.icon.slice(3)) ? <Glyph name={h.icon.slice(3)} /> : <Icon name={h.icon.slice(3)} />)
      : h.icon ? <span className="hb-emo" style={{ fontSize: Math.round(size * .52) }}>{h.icon}</span> : <b style={{ fontSize: Math.round(size * .44) }}>{[...h.title][0]?.toUpperCase()}</b>}
  </span>;
}

/**
 * compact — на «Сегодня»: строки плотнее, поле новой привычки — по «+» (пока привычек нет — сразу подсказки).
 * paper — в «Планах»: без поля добавления (есть «Создать»), без пустой карточки, нажатие на название — onOpen.
 */
export function Habits({ day, today, isToday, index = 8, compact = false, paper = false, version = 0, onOpen, id }: { day: string; today: string; isToday: boolean; index?: number; compact?: boolean; paper?: boolean; version?: number; onOpen?: (h: Habit) => void; id?: string }) {
  const toast = useToast(), look = useLook(), [adding, setAdding] = useState(false);
  const [all, setAll] = useState<Habit[] | null>(null), [limit, setLimit] = useState(20);
  const [title, setTitle] = useState(''), [busy, setBusy] = useState(false), [edit, setEdit] = useState(false);
  const want = useRef(day), list = useRef<Habit[] | null>(null);
  list.current = all;

  const load = useCallback(async (d: string) => {
    want.current = d;
    try {
      const r = await api<HabitsDay>(`/api/habits?day=${d}`);
      if (want.current !== d) return;
      // копия без сети не затирает то, что человек только что отметил
      if (fromCache(r) && list.current) return;
      setAll(r.items); setLimit(r.limit);
    } catch { if (want.current === d) setAll(x => x ?? []); }
  }, []);
  useEffect(() => { setAll(null); void load(day); }, [day, load]);
  useEffect(() => { if (version) void load(want.current); }, [version, load]);
  useEffect(() => { const on = () => void load(want.current); addEventListener('bj-synced', on); return () => removeEventListener('bj-synced', on); }, [load]);

  // в дне — только по расписанию (старый сервер planned не присылает — тогда все); в правке — все
  const items = all && (edit ? all : all.filter(h => h.planned !== false)), off = all?.filter(h => h.planned === false) ?? [];
  const setItems = (fn: (xs: Habit[]) => Habit[]) => setAll(xs => xs && fn(xs));
  const future = day > today;
  const toggle = async (h: Habit) => {
    if (future) return;
    const done = !h.done, last7 = [...h.last7.slice(0, 6), done];
    buzz(done ? [10, 30, 10] : 8);
    setItems(xs => xs.map(x => x.id === h.id ? { ...x, done, streak: Math.max(0, x.streak + (done ? 1 : -1)), last7 } : x));
    try {
      const r = await api<{ queued?: boolean; done: boolean; streak: number; last7: boolean[] }>(`/api/habits/${h.id}/check`, { method: 'PUT', body: { day, done } });
      if (!r.queued && want.current === day) setItems(xs => xs.map(x => x.id === h.id ? { ...x, done: r.done, streak: r.streak, last7: r.last7 } : x));
    } catch (e) {
      setItems(xs => xs.map(x => x.id === h.id ? h : x));
      toast(err(e), { err: true });
    }
  };

  const add = async (t: string) => {
    t = t.trim(); if (!t || busy) return;
    setBusy(true);
    try {
      const h = await api<Habit>('/api/habits', { method: 'POST', body: { title: t } });
      // новая привычка пришла на «сегодня» — на другой день просто перечитываем
      if (day === today) setAll(xs => [...(xs ?? []), h]); else void load(day);
      setTitle(''); buzz(8);
    } catch (e) { toast(err(e), { err: true }); } finally { setBusy(false); }
  };

  const rename = async (h: Habit, v: string) => {
    v = v.replace(/\s+/g, ' ').trim();
    if (!v || v === h.title) return;
    setItems(xs => xs.map(x => x.id === h.id ? { ...x, title: v } : x));
    try { await api(`/api/habits/${h.id}`, { method: 'PUT', body: { title: v } }); }
    catch (e) { setItems(xs => xs.map(x => x.id === h.id ? { ...x, title: h.title } : x)); toast(err(e), { err: true }); }
  };

  const move = async (i: number, dir: -1 | 1) => {
    const xs = all; if (!xs) return;
    const j = i + dir; if (j < 0 || j >= xs.length) return;
    const next = [...xs]; [next[i], next[j]] = [next[j]!, next[i]!];
    setAll(next); buzz(6);
    try { await api('/api/habits/order', { method: 'PUT', body: { ids: next.map(x => x.id) } }); }
    catch (e) { setAll(xs); toast(err(e), { err: true }); }
  };

  const archive = async (h: Habit) => {
    const xs = all;
    setAll(xs?.filter(x => x.id !== h.id) ?? null);
    try { await api(`/api/habits/${h.id}/archive`, { method: 'POST' }); toast(`«${h.title}» — в архиве`); }
    catch (e) { setAll(xs); toast(err(e), { err: true }); }
  };

  const total = all?.length ?? 0, n = items?.length ?? 0, done = items?.filter(h => h.done).length ?? 0;
  // в «Планах» пустой карточки нет: привычек ещё нет — блока нет
  if (paper && all !== null && total === 0) return null;
  const showAdd = !paper && (!compact || adding);
  const meta = (h: Habit) => [minText(h.minutes), paper || h.days?.length ? daysText(h.days) : ''].filter(Boolean).join(' · ');
  return <section id={id} className={`wc span7 c-habits ${compact ? 'hb-compact' : ''} ${paper ? 'hb-paper' : ''}`} data-tour="habits" style={{ ['--i' as string]: index }} aria-labelledby={`hb-h${paper ? '-p' : ''}`}>
    <div className="card-head">
      <h2 id={`hb-h${paper ? '-p' : ''}`}>Привычки</h2>
      <div className="card-actions">
        {n > 0 && !edit && <span className="count">{done} из {n}</span>}
        {total > 0 && <button className="link-btn hb-edit" onClick={() => setEdit(e => !e)} aria-pressed={edit}>{edit ? 'Готово' : 'Изменить'}</button>}
        {compact && total > 0 && !edit && total < limit && <button className="link-btn hb-plus" onClick={() => setAdding(a => !a)} aria-expanded={adding} aria-label="Новая привычка" title="Новая привычка"><Icon name="plus" /></button>}
      </div>
    </div>

    {items === null ? <div className="hb-skel" aria-hidden="true"><i /><i /></div>
      : total === 0 ? <div className="hb-empty">
        <p>Своё маленькое «каждый день»: отмечай — и смотри, как растёт серия.</p>
        <div className="hb-sugg">{SUGGEST.map(t => <button key={t} className="chip" disabled={busy} onClick={() => add(t)}><Icon name="plus" />{t}</button>)}</div>
      </div>
      : <ul className={`hb-list ${edit ? 'editing' : ''}`}>
        {items.map((h, i) => <li key={h.id} className={`hb-row ${h.done ? 'on' : ''}`} style={{ ['--c' as string]: habitColor(h) }}>
          {edit ? <>
            <input className="in hb-name" defaultValue={h.title} maxLength={60} aria-label={`Название привычки «${h.title}»`}
              onBlur={e => rename(h, e.currentTarget.value)}
              onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.currentTarget.value = h.title; e.currentTarget.blur(); } }} />
            <button className="hb-tool up" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`«${h.title}» выше`}><Icon name="chev" /></button>
            <button className="hb-tool down" onClick={() => move(i, 1)} disabled={i === n - 1} aria-label={`«${h.title}» ниже`}><Icon name="chev" /></button>
            <button className="hb-tool del" onClick={() => archive(h)} aria-label={`«${h.title}» в архив`}><Icon name="trash" /></button>
          </> : <>
            <button className="hb-check" onClick={() => toggle(h)} disabled={future} aria-pressed={h.done}
              aria-label={`Сделано: ${h.title}`} title={future ? 'Этот день ещё не наступил' : undefined}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7" /></svg>
            </button>
            <HabitMark h={h} />
            <div className="hb-mid">
              {onOpen ? <button type="button" className="hb-title hb-open" onClick={() => onOpen(h)} aria-label={`Изменить привычку «${h.title}»`}>{h.title}</button>
                : <span className="hb-title">{h.title}</span>}
              {meta(h) && <span className="hb-meta">{meta(h)}</span>}
              <span className="hb-dots" role="img" aria-label={`За 7 дней: ${h.last7.filter(Boolean).length} из ${h.plan7 ? h.plan7.filter(Boolean).length : 7}`}>
                {h.last7.map((on, k) => <i key={k} className={`${on ? 'on' : ''} ${k === 6 ? 'cur' : ''} ${h.plan7 && !h.plan7[k] ? 'off' : ''}`} />)}
              </span>
            </div>
            <span className={`hb-streak ${h.streak ? 'hot' : ''}`} aria-label={`Серия: ${h.streak} ${plural(h.streak, 'день', 'дня', 'дней')}`}>
              <Icon name={look.streak} /><b>{h.streak}</b>
            </span>
          </>}
        </li>)}
      </ul>}

    {/* в дне вне расписания — одной строкой, чтобы их было где найти */}
    {!edit && off.length > 0 && (paper || n === 0) && <p className="hb-off">{isToday ? 'Сегодня' : 'В этот день'} не по расписанию: {off.map((h, k) => <span key={h.id}>{k > 0 && ', '}{onOpen ? <button type="button" className="link-btn" onClick={() => onOpen(h)}>{h.title}</button> : h.title} <small>({daysText(h.days)})</small></span>)}</p>}

    {items !== null && !edit && !paper && (showAdd || total === 0 || total >= limit) && (total < limit
      ? <form className="task-add hb-add" onSubmit={e => { e.preventDefault(); void add(title); }}>
        <input className="in" autoFocus={compact && adding} value={title} onChange={e => setTitle(e.target.value)} maxLength={60} placeholder="Новая привычка…" aria-label="Новая привычка" />
        <button className="primary" disabled={!title.trim() || busy}><Icon name="plus" />Привычка</button>
      </form>
      : <p className="card-note">Это все {limit} привычек. Чтобы добавить новую, убери одну в архив.</p>)}
  </section>;
}
