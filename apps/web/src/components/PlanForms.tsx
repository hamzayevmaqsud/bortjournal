/**
 * «Создать» в «Планах»: выбор (привычка, задача, заметка, важная дата) и формы привычки, заметки-стикера и важной даты.
 * Задача — общая форма TaskForm из листа приложения. Каждая форма сама отправляет запрос и сообщает onDone.
 */
import { useRef, useState } from 'react';
import { addDays, parseDay, parseMonthDay } from '@bortjournal/core';
import { api, ApiError, type Habit, type ImportantDate, type Note } from '../lib/api';
import { MONG } from '../lib/format';
import { g } from '../lib/gender';
import { buzz } from '../lib/motion';
import { localDay, runAction, type AssistAction, type Suggestion } from '../lib/assist';
import { Review } from './Assist';
import { MinutesField } from './Forms';
import { appendText, MicButton } from './Mic';
import { HabitMark } from './Habits';
import { Icon } from './Icon';
import { Glyph, GLYPH_NAMES, HABIT_GLYPHS } from './Glyph';
import { useToast } from './Toasts';

export type CreateKind = 'habit' | 'task' | 'note' | 'date';
const KINDS: Array<[CreateKind, string, string, string, string]> = [
  ['habit', 'Привычка', 'по дням недели, растёт серия', 'habit', 'var(--gym)'],
  ['task', 'Задача', 'дата, время, длительность', 'task', 'var(--orange)'],
  ['note', 'Заметка', 'стикер на каждый день до срока', 'note', 'var(--quiz)'],
  ['date', 'Важная дата', 'день рождения, годовщина', 'date', 'var(--water)'],
];
/** выбор, что создать: четыре плитки 2×2, стрелки и Enter работают как у обычных кнопок */
export function CreateMenu({ onPick }: { onPick: (k: CreateKind) => void }) {
  return <div className="cr-menu" role="list">{KINDS.map(([k, n, hint, ic, c], i) => <button key={k} role="listitem" className="cr-tile" autoFocus={i === 0} style={{ ['--c' as string]: c }} onClick={() => { buzz(6); onPick(k); }}>
    <span className="cr-ic"><Glyph name={ic} /></span><span className="mid"><b>{n}</b><small>{hint}</small></span><Icon name="plus" className="ic cr-plus" /></button>)}</div>;
}

function useRun(onDone: () => void) {
  const toast = useToast(), [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try { await fn(); buzz([8, 30, 8]); if (ok) toast(ok); onDone(); }
    catch (e) { toast(e instanceof ApiError ? e.message : 'Не получилось сохранить', { err: true }); }
    finally { setBusy(false); }
  };
  return { busy, run };
}

/** «это скорее …» / «тут несколько записей» / «список» / «повтор» / «когда» — записать действиями помощника и закрыть форму */
const actionsOf = (s: Suggestion): AssistAction[] => s.kind === 'as' ? [s.action] : s.kind === 'many' ? s.actions
  : s.kind === 'list' ? [{ type: 'task', title: s.title, day: null, time: null, minutes: null, note: null, subtasks: s.items, repeat: null }]
  : s.kind === 'repeat' ? [{ type: 'task', title: s.title, day: null, time: s.time, minutes: null, note: null, subtasks: [], repeat: s.rule }]
  : s.kind === 'when' ? [{ type: 'task', title: s.title, day: s.day ?? localDay(), time: s.time, minutes: null, note: null, subtasks: [], repeat: null }]
  : s.kind === 'minutes' ? [{ type: 'task', title: s.title, day: null, time: null, minutes: s.minutes, note: null, subtasks: [], repeat: null }] : [];
const runAll = (s: Suggestion) => async () => { for (const a of actionsOf(s)) await runAction(a, localDay()); };

const WD = [[1, 'пн'], [2, 'вт'], [3, 'ср'], [4, 'чт'], [5, 'пт'], [6, 'сб'], [0, 'вс']] as const;
export const HABIT_COLORS: Array<[string, string]> = [['orange', 'Терракота'], ['quiz', 'Горчица'], ['gym', 'Хвоя'], ['money', 'Изумруд'], ['steps', 'Бирюза'], ['water', 'Синий'], ['study', 'Графит'], ['books', 'Орех']];
export const HABIT_ICONS = HABIT_GLYPHS;

/** квадратное фото 256 px в JPEG — как обложки книг, только с обрезкой по центру */
async function squareJpeg(file: File) {
  const url = URL.createObjectURL(file), img = await new Promise<HTMLImageElement>((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = url; });
  const side = Math.min(img.naturalWidth, img.naturalHeight), c = document.createElement('canvas'); c.width = c.height = Math.min(256, side);
  c.getContext('2d')!.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
  return c.toDataURL('image/jpeg', 0.85);
}

/** привычка: название, описание, начало, время (по желанию), дни недели, длительность, цвет, значок из набора или своё фото */
export function HabitForm({ habit, today, onDone }: { habit?: Habit; today: string; onDone: () => void }) {
  const toast = useToast(), file = useRef<HTMLInputElement>(null);
  const [v, setV] = useState({ title: habit?.title ?? '', note: habit?.note ?? '', startOn: habit?.startOn ?? '', minutes: habit?.minutes ? String(habit.minutes) : '', time: habit?.time?.slice(0, 5) ?? '', color: habit?.color ?? 'gym', icon: habit?.icon ?? 'ic:drop' });
  const [days, setDays] = useState<number[]>(habit?.days?.length ? habit.days : [0, 1, 2, 3, 4, 5, 6]);
  // фото: data:URL нового (уйдёт после сохранения), null — убрать, undefined — не трогали
  const [photo, setPhoto] = useState<string | null | undefined>(undefined);
  const { busy, run } = useRun(onDone);
  const shown = photo === undefined ? habit?.photo ?? null : photo;
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV(x => ({ ...x, [k]: e.target.value }));
  const pick = async (f: File | undefined) => { if (!f) return; try { setPhoto(await squareJpeg(f)); } catch { toast('Это фото не открылось — попробуй другое', { err: true }); } };
  const body = { title: v.title, note: v.note, startOn: v.startOn || null, minutes: v.minutes ? Number(v.minutes) : null, time: v.time || null, color: v.color, icon: v.icon, days };
  const save = () => run(async () => {
    const h = habit ? await api<Habit>(`/api/habits/${habit.id}`, { method: 'PUT', body }) : await api<Habit>('/api/habits', { method: 'POST', body });
    if (photo) await api(`/api/habits/${h.id}/photo`, { method: 'POST', body: { image: photo.split(',')[1] } });
    else if (photo === null && habit?.photo) await api(`/api/habits/${h.id}/photo`, { method: 'DELETE' });
  }, habit ? 'Привычка сохранена' : `Привычка «${v.title.trim()}» — ${g('начал', 'начала')}!`);
  const all = days.length === 7, wk = days.length === 5 && [1, 2, 3, 4, 5].every(d => days.includes(d));
  const apply = (s: Suggestion) => {
    if (s.kind === 'title') setV(x => ({ ...x, title: s.title.slice(0, 60) }));
    else if (s.kind === 'as' && s.action.type === 'habit') { const a = s.action; setV(x => ({ ...x, title: a.title.slice(0, 60), minutes: a.minutes ? String(a.minutes) : x.minutes })); setDays(a.days); }
    else return run(runAll(s), 'Записано');
  };
  return <form className="form" onSubmit={e => { e.preventDefault(); if (days.length) save(); }}>
    <label className="fld"><span>Название</span><span className="with-mic"><input className="in" required maxLength={60} autoComplete="off" autoFocus={!habit} placeholder="Например: зарядка 10 минут" value={v.title} onChange={set('title')} />
      <MicButton context="habit" label="Надиктовать название" onText={t => setV(x => ({ ...x, title: appendText(x.title, t).slice(0, 60) }))} /></span></label>
    {!habit && <Review text={v.title} context="habit" today={today} onApply={apply} />}
    <label className="fld"><span>Описание <small>по желанию</small></span><span className="with-mic"><textarea className="in" rows={2} maxLength={500} placeholder="Зачем и как именно" value={v.note} onChange={set('note')} />
      <MicButton context="habit" label="Надиктовать описание" onText={t => setV(x => ({ ...x, note: appendText(x.note, t, true).slice(0, 500) }))} /></span></label>
    <div className="fld"><span>Дни недели</span>
      <div className="chips">
        <button type="button" className={`chip ${all ? 'on' : ''}`} aria-pressed={all} onClick={() => setDays([0, 1, 2, 3, 4, 5, 6])}>Каждый день</button>
        <button type="button" className={`chip ${wk ? 'on' : ''}`} aria-pressed={wk} onClick={() => setDays([1, 2, 3, 4, 5])}>По будням</button>
      </div>
      <div className="chips wd-chips" role="group" aria-label="Дни недели">{WD.map(([d, n]) => <button type="button" key={d} className={`chip ${days.includes(d) ? 'on' : ''}`} aria-pressed={days.includes(d)}
        onClick={() => setDays(x => x.includes(d) ? x.filter(y => y !== d) : [...x, d])}>{n}</button>)}</div>
      {!days.length && <small className="form-err">Выбери хотя бы один день</small>}
    </div>
    <div className="grid2">
      <label className="fld"><span>Начать с <small>по желанию</small></span><input className="in" type="date" min={habit ? undefined : today} value={v.startOn} onChange={set('startOn')} /></label>
      <div className="fld"><span>Время <small>по желанию</small></span><div className="hf-time"><input className="in" type="time" value={v.time} onChange={set('time')} aria-label="Время привычки (по желанию)" />
        {v.time && <button type="button" className="link-btn" onClick={() => setV(x => ({ ...x, time: '' }))} aria-label="Без времени">Убрать</button>}</div></div>
    </div>
    <MinutesField value={v.minutes} onChange={m => setV(x => ({ ...x, minutes: m }))} />
    <div className="fld"><span>Цвет</span><div className="sw-row" role="radiogroup" aria-label="Цвет привычки">{HABIT_COLORS.map(([k, n]) => <button type="button" key={k} role="radio" aria-checked={v.color === k} aria-label={n} title={n}
      className={`sw ${v.color === k ? 'on' : ''}`} style={{ ['--c' as string]: `var(--${k})` }} onClick={() => setV(x => ({ ...x, color: k }))} />)}</div></div>
    <div className="fld"><span>Значок</span>
      <div className="ic-grid" role="radiogroup" aria-label="Значок привычки">
        {HABIT_ICONS.map(n => { const on = !shown && v.icon === `ic:${n}`; return <button type="button" key={n} role="radio" aria-checked={on} aria-label={GLYPH_NAMES[n] ?? n} title={GLYPH_NAMES[n]} className={`ic-opt ${on ? 'on' : ''}`} style={{ ['--c' as string]: `var(--${v.color})` }}
          onClick={() => { setV(x => ({ ...x, icon: `ic:${n}` })); if (shown) setPhoto(null); }}><Glyph name={n} /></button>; })}
        <button type="button" className={`ic-opt ic-photo ${shown ? 'on' : ''}`} onClick={() => file.current?.click()} aria-label={shown ? 'Заменить своё фото' : 'Своё фото'} title="Своё фото">
          {shown ? <img src={shown} alt="" /> : <Icon name="camera" />}</button>
      </div>
      <input ref={file} type="file" accept="image/*" hidden onChange={e => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
      {shown && <button type="button" className="link-btn" style={{ alignSelf: 'flex-start' }} onClick={() => setPhoto(null)}>Убрать фото</button>}
    </div>
    <div className="hf-preview" aria-hidden="true"><HabitMark h={{ title: v.title || '?', color: v.color, icon: v.icon, photo: shown }} size={36} /><span><b>{v.title || 'Новая привычка'}</b><small>{[v.time, v.minutes && `${v.minutes} мин`, all ? 'каждый день' : wk ? 'по будням' : WD.filter(([d]) => days.includes(d)).map(([, n]) => n).join(', ')].filter(Boolean).join(' · ')}</small></span></div>
    <div className="row-btns">
      {habit && <button type="button" className="danger" disabled={busy} onClick={() => run(() => api(`/api/habits/${habit.id}/archive`, { method: 'POST' }), `«${habit.title}» — в архиве`)}>В архив</button>}
      <button className="primary" disabled={busy || !days.length}>{habit ? 'Сохранить' : 'Создать привычку'}</button>
    </div>
  </form>;
}

export const NOTE_COLORS: Array<[string, string]> = [['yellow', 'Жёлтая'], ['pink', 'Розовая'], ['blue', 'Голубая'], ['green', 'Зелёная'], ['orange', 'Персиковая']];
const dShort = (d: string) => { const x = parseDay(d); return `${x.getUTCDate()} ${MONG[x.getUTCMonth()]}`; };
/** заметка-стикер: текст, цвет бумаги и «действует до» (пусто — пока не уберёшь) */
export function NoteForm({ note, today, onDone }: { note?: Note; today: string; onDone: () => void }) {
  const [text, setText] = useState(note?.text ?? ''), [color, setColor] = useState(note?.color ?? 'yellow'), [until, setUntil] = useState(note?.until ?? '');
  const { busy, run } = useRun(onDone);
  const from = note?.day ?? today;
  const QUICK: Array<[string, string]> = [['', 'Без срока'], [today, 'Только сегодня'], [addDays(today, 1), 'До завтра'], [addDays(today, 6), 'Неделю']];
  const body = { text, color, until: until || null };
  const apply = (s: Suggestion) => s.kind === 'title' ? setText(s.title) : run(runAll(s), 'Записано');
  return <form className="form" onSubmit={e => { e.preventDefault(); run(() => note ? api(`/api/plans/notes/${note.id}`, { method: 'PUT', body }) : api('/api/plans/notes', { method: 'POST', body: { ...body, day: today } }), note ? 'Заметка сохранена' : 'Заметка приклеена'); }}>
    <div className={`sticky sticky-edit with-mic c-${color}`}>
      <textarea className="sticky-in" required autoFocus={!note} rows={5} maxLength={4000} value={text} onChange={e => setText(e.target.value)} placeholder="Что не забыть…" aria-label="Текст заметки" />
      <MicButton context="note" label="Надиктовать заметку" onText={t => setText(x => appendText(x, t, true))} />
    </div>
    {!note && <Review text={text} context="note" today={today} onApply={apply} />}
    <div className="fld"><span>Цвет бумаги</span><div className="sw-row" role="radiogroup" aria-label="Цвет заметки">{NOTE_COLORS.map(([k, n]) => <button type="button" key={k} role="radio" aria-checked={color === k} aria-label={n} title={n}
      className={`sw sw-paper c-${k} ${color === k ? 'on' : ''}`} onClick={() => setColor(k)} />)}</div></div>
    <div className="fld"><span>Висит до</span>
      <div className="chips">{QUICK.map(([d, n]) => <button type="button" key={n} className={`chip ${until === d ? 'on' : ''}`} aria-pressed={until === d} onClick={() => setUntil(d)}>{n}</button>)}</div>
      <input className="in" type="date" min={from} value={until} onChange={e => setUntil(e.target.value)} aria-label="Действует до (включительно)" />
      <small className="hint" style={{ textAlign: 'left' }}>{until ? `Будет видна каждый день по ${dShort(until)} включительно, потом уйдёт в архив.` : 'Будет видна каждый день, пока не отметишь «готово».'}</small>
    </div>
    <div className="row-btns">
      {note && <button type="button" className="danger" disabled={busy} onClick={() => run(() => api(`/api/plans/notes/${note.id}`, { method: 'DELETE' }), 'Заметка удалена')}>Удалить</button>}
      <button className="primary" disabled={busy || !text.trim()}>{note ? 'Сохранить' : 'Приклеить'}</button>
    </div>
  </form>;
}

/** архив заметок: сделанные и истёкшие — можно вернуть на сегодня или удалить насовсем */
export function NotesArchive({ items, today, onChanged }: { items: Note[]; today: string; onChanged: () => void }) {
  const toast = useToast();
  const back = async (n: Note) => { try { await api(`/api/plans/notes/${n.id}`, { method: 'PUT', body: { done: false, until: n.until && n.until < today ? null : n.until } }); toast('Заметка снова на месте'); onChanged(); } catch (e) { toast(e instanceof ApiError ? e.message : 'Не получилось', { err: true }); } };
  const del = async (n: Note) => { try { await api(`/api/plans/notes/${n.id}`, { method: 'DELETE' }); onChanged(); } catch { toast('Не получилось', { err: true }); } };
  if (!items.length) return <p className="hint">Архив пуст: сюда попадают сделанные и истёкшие заметки.</p>;
  return <div className="na-list">{items.map(n => <div key={n.id} className={`na-row c-${n.color ?? 'yellow'}`}>
    <span className="na-t">{n.text}<small>{n.done ? 'готово' : n.until ? `до ${dShort(n.until)}` : ''}</small></span>
    <button className="link-btn" onClick={() => back(n)}>Вернуть</button>
    <button className="ico" aria-label="Удалить насовсем" onClick={() => del(n)}><Icon name="trash" /></button>
  </div>)}</div>;
}

const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
/** важная дата: название, число и месяц, год — по желанию; повторяется каждый год */
export function DateForm({ date, today, onDone }: { date?: ImportantDate; today: string; onDone: () => void }) {
  // у новой даты число и месяц не подставляются сегодняшними: их выбирают или пишут в названии («… 14 марта»)
  const [v, setV] = useState({ title: date?.title ?? '', day: date ? String(date.day) : '', month: date ? String(date.month) : '', year: date?.year ? String(date.year) : '' });
  const { busy, run } = useRun(onDone);
  const max = v.month ? new Date(Date.UTC(2024, +v.month, 0)).getUTCDate() : 31;
  const chosen = !!v.day && !!v.month;
  // не выбрали в списках — дата из названия, сама дата из названия убирается
  const fromTitle = !chosen ? parseMonthDay(v.title) : null;
  const final = fromTitle ? { title: fromTitle.title, day: String(fromTitle.day), month: String(fromTitle.month), year: fromTitle.year && !v.year ? String(fromTitle.year) : v.year } : v;
  const body = { title: final.title, day: Number(final.day), month: Number(final.month), year: final.year ? Number(final.year) : null };
  const ready = chosen || !!fromTitle;
  const apply = (s: Suggestion) => {
    if (s.kind === 'title') setV(x => ({ ...x, title: s.title.slice(0, 120) }));
    else if (s.kind === 'as' && s.action.type === 'date') { const a = s.action; setV(x => ({ ...x, title: a.title.slice(0, 120), day: String(a.day), month: String(a.month), year: a.year ? String(a.year) : x.year })); }
    else return run(runAll(s), 'Записано');
  };
  return <form className="form" onSubmit={e => { e.preventDefault(); if (!ready) return; run(() => date ? api(`/api/plans/dates/${date.id}`, { method: 'PUT', body }) : api('/api/plans/dates', { method: 'POST', body }), date ? 'Сохранено' : `Запомнил${g('', 'а')}: ${final.title.trim()} — ${final.day} ${MONG[+final.month - 1]}`); }}>
    <label className="fld"><span>Что за дата</span><span className="with-mic"><input className="in" required maxLength={120} autoComplete="off" autoFocus={!date} placeholder="День рождения дочки 2 октября" value={v.title} onChange={e => setV(x => ({ ...x, title: e.target.value }))} />
      <MicButton context="date" label="Надиктовать дату" onText={t => setV(x => ({ ...x, title: appendText(x.title, t).slice(0, 120) }))} /></span></label>
    {!date && <Review text={v.title} context="date" today={today} onApply={apply} />}
    <div className="grid3f">
      <label className="fld"><span>Число</span><select className="in" value={v.day ? Math.min(+v.day, max) : ''} onChange={e => setV(x => ({ ...x, day: e.target.value }))}>{!v.day && <option value="" disabled>—</option>}{Array.from({ length: max }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</select></label>
      <label className="fld"><span>Месяц</span><select className="in" value={v.month} onChange={e => setV(x => ({ ...x, month: e.target.value, day: x.day && String(Math.min(+x.day, new Date(Date.UTC(2024, +e.target.value, 0)).getUTCDate())) }))}>{!v.month && <option value="" disabled>—</option>}{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select></label>
      <label className="fld"><span>Год <small>по желанию</small></span><input className="in" inputMode="numeric" maxLength={4} placeholder="2019" value={v.year} onChange={e => setV(x => ({ ...x, year: e.target.value.replace(/\D/g, '') }))} /></label>
    </div>
    {!chosen && <p className="hint" role="status" style={{ textAlign: 'left', margin: 0 }}>{fromTitle ? `Дата из названия: ${fromTitle.day} ${MONG[fromTitle.month - 1]}${fromTitle.year ? ` ${fromTitle.year}` : ''} — «${fromTitle.title}»` : 'Выбери число и месяц — или напиши их в названии, например «14 марта»'}</p>}
    <p className="hint" style={{ textAlign: 'left', margin: 0 }}>Повторяется каждый год. С годом видно, сколько исполнится. В сам день — напоминание утром, если напоминания включены.</p>
    <div className="row-btns">
      {date && <button type="button" className="danger" disabled={busy} onClick={() => run(() => api(`/api/plans/dates/${date.id}`, { method: 'DELETE' }), 'Дата удалена')}>Удалить</button>}
      <button className="primary" disabled={busy || !ready}>{date ? 'Сохранить' : 'Запомнить'}</button>
    </div>
  </form>;
}
