/**
 * Формы в листах: приём пищи (с подсказками «моё»), напиток, шаги, вес, задача.
 * Каждая форма сама отправляет запрос и сообщает onDone — экран перечитывает день.
 */
import { useEffect, useRef, useState } from 'react';
import { DRINKS, PERIOD_NAMES, REPEAT_KINDS, REPEAT_NAMES, WD_ORDER, parseWhen, type RepeatKind } from '@bortjournal/core';
import { api, ApiError, type Drink, type Goal, type Meal, type TaskFull } from '../lib/api';
import { dayWords, localDay, runAction, type Suggestion } from '../lib/assist';
import { fmt, MONG } from '../lib/format';
import { buzz } from '../lib/motion';
import { useToast } from './Toasts';
import { Icon } from './Icon';
import { Review } from './Assist';
import { appendText, MicButton } from './Mic';

const SLOTS: Array<[string, string]> = [['breakfast', 'Завтрак'], ['lunch', 'Обед'], ['dinner', 'Ужин'], ['snack', 'Перекус']];
const guessSlot = (t: string) => { const h = +t.slice(0, 2); return h >= 5 && h < 11 ? 'breakfast' : h >= 11 && h < 16 ? 'lunch' : h >= 18 && h < 22 ? 'dinner' : 'snack'; };
const nowHm = () => { const d = new Date(); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

function useSubmit(onDone: () => void) {
  const toast = useToast(), [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try { await fn(); buzz([8, 30, 8]); if (ok) toast(ok); onDone(); }
    catch (e) { toast(e instanceof ApiError ? e.message : 'Не получилось сохранить', { err: true }); }
    finally { setBusy(false); }
  };
  return { busy, run };
}

export function MealForm({ day, time, meal, onDone }: { day: string; time?: string; meal?: Meal; onDone: () => void }) {
  // записано только калориями — БЖУ пустые, а не «0»
  const mac = meal && (meal.protein || meal.fat || meal.carbs || !meal.kcal) ? meal : null;
  const [v, setV] = useState({ name: meal?.name ?? '', kcal: meal ? String(meal.kcal) : '', protein: mac ? String(mac.protein) : '', fat: mac ? String(mac.fat) : '', carbs: mac ? String(mac.carbs) : '', time: meal?.time ?? time ?? nowHm(), slot: meal?.slot ?? '' });
  const [mine, setMine] = useState<Array<{ name: string; kcal: number; protein: number; fat: number; carbs: number; uses: number }>>([]);
  const { busy, run } = useSubmit(onDone);
  useEffect(() => { const id = setTimeout(() => api<{ items: typeof mine }>(`/api/food/mine?q=${encodeURIComponent(v.name.trim())}`).then(r => setMine(r.items), () => {}), 200); return () => clearTimeout(id); }, [v.name]);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV(x => ({ ...x, [k]: e.target.value }));
  const slot = v.slot || guessSlot(v.time);
  const body = { day, time: v.time, slot, name: v.name, kcal: v.kcal || 0, protein: v.protein || 0, fat: v.fat || 0, carbs: v.carbs || 0 };
  return <form className="form" onSubmit={e => { e.preventDefault(); run(() => meal ? api(`/api/food/meals/${meal.id}`, { method: 'PUT', body }) : api('/api/food/meals', { method: 'POST', body }), meal ? 'Сохранено' : `${v.name} — ${fmt(Number(v.kcal) || 0)} ккал`); }}>
    <label className="fld"><span>Что ел</span><input id="meal-name" className="in" value={v.name} onChange={set('name')} placeholder="Овсянка с бананом" required autoComplete="off" /></label>
    {mine.length > 0 && !meal && <div className="chips chips-scroll" aria-label="Мои блюда">{mine.slice(0, 8).map(f => <button type="button" key={f.name} className="chip" onClick={() => { setV(x => ({ ...x, name: f.name, kcal: String(f.kcal), protein: String(f.protein), fat: String(f.fat), carbs: String(f.carbs) })); buzz(6); }}>{f.name}<small>{fmt(f.kcal)}</small></button>)}</div>}
    <div className="grid4f">
      <label className="fld"><span>Ккал</span><input id="meal-kcal" className="in" inputMode="numeric" value={v.kcal} onChange={set('kcal')} placeholder="0" required /></label>
      <label className="fld"><span>Белки</span><input id="meal-p" className="in" inputMode="decimal" value={v.protein} onChange={set('protein')} placeholder="0" /></label>
      <label className="fld"><span>Жиры</span><input id="meal-f" className="in" inputMode="decimal" value={v.fat} onChange={set('fat')} placeholder="0" /></label>
      <label className="fld"><span>Углев.</span><input id="meal-c" className="in" inputMode="decimal" value={v.carbs} onChange={set('carbs')} placeholder="0" /></label>
    </div>
    <div className="chips" role="radiogroup" aria-label="Приём пищи">{SLOTS.map(([k, n]) => <button type="button" key={k} className={`chip ${slot === k ? 'on' : ''}`} onClick={() => setV(x => ({ ...x, slot: k }))}>{n}</button>)}
      <input id="meal-time" className="in" type="time" value={v.time} onChange={set('time')} style={{ width: 'auto', padding: '8px 12px', borderRadius: 999 }} aria-label="Время" /></div>
    <div className="row-btns sticky-cta">
      {meal && <button type="button" className="danger" onClick={() => run(() => api(`/api/food/entries/${meal.id}`, { method: 'DELETE' }), 'Удалено')}>Удалить</button>}
      <button className="primary" disabled={busy}>{meal ? 'Сохранить' : 'Записать'}</button>
    </div>
  </form>;
}

const DRINK_LIST = Object.entries(DRINKS).filter(([k]) => k !== 'custom');
export function DrinkForm({ day, time, drink, onDone }: { day: string; time?: string; drink?: Drink; onDone: () => void }) {
  const [type, setType] = useState(drink?.type ?? 'water'), [ml, setMl] = useState(drink ? String(drink.ml) : '250'), [t, setT] = useState(drink?.time ?? time ?? nowHm());
  const [custom, setCustom] = useState({ name: drink?.name ?? '', kcalPer100: drink?.kcalPer100 ? String(drink.kcalPer100) : '', sugarPer100: drink?.sugarPer100 ? String(drink.sugarPer100) : '' });
  const { busy, run } = useSubmit(onDone);
  const body = { day, time: t, type, ml: Number(ml), ...(type === 'custom' ? custom : {}) };
  return <form className="form" onSubmit={e => { e.preventDefault(); run(() => drink ? api(`/api/food/drinks/${drink.id}`, { method: 'PUT', body }) : api('/api/food/drinks', { method: 'POST', body }), drink ? 'Сохранено' : `${type === 'custom' ? custom.name || 'Напиток' : DRINKS[type]!.name}, ${ml} мл`); }}>
    <div className="chips">{[...DRINK_LIST, ['custom', DRINKS.custom!] as const].map(([k, d]) => <button type="button" key={k} className={`chip ${type === k ? 'on' : ''}`} onClick={() => setType(k)}>{d.name}</button>)}</div>
    {type === 'custom' && <div className="grid2">
      <label className="fld" style={{ gridColumn: '1/-1' }}><span>Название</span><input className="in" value={custom.name} onChange={e => setCustom(x => ({ ...x, name: e.target.value }))} placeholder="Лимонад" /></label>
      <label className="fld"><span>Ккал на 100 мл</span><input className="in" inputMode="decimal" value={custom.kcalPer100} onChange={e => setCustom(x => ({ ...x, kcalPer100: e.target.value }))} placeholder="0" /></label>
      <label className="fld"><span>Сахар на 100 мл</span><input className="in" inputMode="decimal" value={custom.sugarPer100} onChange={e => setCustom(x => ({ ...x, sugarPer100: e.target.value }))} placeholder="0" /></label>
    </div>}
    <div className="chips">{[200, 250, 330, 500, 1000].map(x => <button type="button" key={x} className={`chip ${Number(ml) === x ? 'on' : ''}`} onClick={() => setMl(String(x))}>{x} мл</button>)}</div>
    <div className="grid2">
      <label className="fld"><span>Объём, мл</span><input id="drink-ml" className="in" inputMode="numeric" value={ml} onChange={e => setMl(e.target.value)} required /></label>
      <label className="fld"><span>Время</span><input className="in" type="time" value={t} onChange={e => setT(e.target.value)} /></label>
    </div>
    <div className="row-btns">
      {drink && <button type="button" className="danger" onClick={() => run(() => api(`/api/food/entries/${drink.id}`, { method: 'DELETE' }), 'Удалено')}>Удалить</button>}
      <button className="primary" disabled={busy}>{drink ? 'Сохранить' : 'Записать'}</button>
    </div>
  </form>;
}

export function NumberForm({ kind, day, value, onDone }: { kind: 'steps' | 'weight'; day: string; value: number | null; onDone: (v: number | null) => void }) {
  const [v, setV] = useState(value ? String(value) : ''), { busy, run } = useSubmit(() => onDone(v === '' ? null : Number(v.replace(',', '.')) || null));
  const steps = kind === 'steps';
  return <form className="form" onSubmit={e => { e.preventDefault(); run(() => api('/api/body/day', { method: 'PUT', body: { day, [steps ? 'steps' : 'weightKg']: v === '' ? null : v } }), steps ? `Шаги: ${fmt(Number(v) || 0)}` : `Вес ${v} кг записан`); }}>
    <input id={`num-${kind}`} className="in big" inputMode={steps ? 'numeric' : 'decimal'} value={v} onChange={e => setV(e.target.value)} placeholder={steps ? '8 000' : '75,0'} autoFocus aria-label={steps ? 'Шагов за день' : 'Вес, кг'} />
    {steps && <div className="chips" style={{ justifyContent: 'center' }}>{[1000, 2000, 5000].map(x => <button type="button" key={x} className="chip" onClick={() => setV(s => String((Number(s) || 0) + x))}>+{fmt(x)}</button>)}</div>}
    <p className="hint">{steps ? 'Сколько шагов за день — из шагомера телефона или часов.' : 'Взвешивайся утром натощак — так цифры честнее.'}</p>
    <button className="primary" disabled={busy}>Сохранить</button>
  </form>;
}

const WDS = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
/**
 * Задача. С набором «Цели и повторы» — ещё цель (из целей недели, месяца, квартала и года этого дня) и повтор.
 * Новая задача с повтором — это серия; у задачи серии правка повтора меняет все будущие задачи.
 */
const DURS = [15, 30, 45, 60, 90];
/** длительность: чипы и своё число минут; пусто — не задана */
export function MinutesField({ value, onChange, label = 'Длительность' }: { value: string; onChange: (v: string) => void; label?: string }) {
  return <div className="fld"><span>{label}</span>
    <div className="chips dur-chips">{DURS.map(m => <button type="button" key={m} className={`chip ${value === String(m) ? 'on' : ''}`} aria-pressed={value === String(m)} onClick={() => onChange(value === String(m) ? '' : String(m))}>{m < 60 ? `${m} мин` : m === 60 ? '1 ч' : '1,5 ч'}</button>)}
      <input className="in dur-in" inputMode="numeric" value={value} onChange={e => onChange(e.target.value.replace(/\D/g, '').slice(0, 4))} placeholder="мин" aria-label={`${label}, минут`} /></div></div>;
}

/** onChanged — записали что-то, не закрывая лист (подзадачу): экран под листом перечитывается */
export function TaskForm({ day, time, task, plans = false, onDone, onChanged }: { day: string | null; time?: string; task?: TaskFull; plans?: boolean; onDone: () => void; onChanged?: () => void }) {
  const [v, setV] = useState({ title: task?.title ?? '', day: task ? task.day : day, time: task?.time ?? time ?? '', minutes: task?.minutes ? String(task.minutes) : '', prio: task?.prio ?? false, note: task?.note ?? '', goalId: task?.goalId ?? '' });
  const [subs, setSubs] = useState<string[]>([]);
  const [rep, setRep] = useState<{ kind: RepeatKind | ''; days: number[] }>({ kind: '', days: [] }), [series, setSeries] = useState<{ text: string; rule: { kind: RepeatKind; days?: number[] } } | null>(null);
  const [goals, setGoals] = useState<Goal[]>([]);
  const { busy, run } = useSubmit(onDone);
  const toast = useToast();
  // день выбрали сами (чип, календарь, подсказка) — тогда «завтра»/«14 марта» в названии не трогаем
  const [touched, setTouched] = useState(!!task);
  const pickDay = (d: string | null) => { setTouched(true); setV(x => ({ ...x, day: d, time: d ? x.time : '' })); };
  const [other, setOther] = useState(false), otherIn = useRef<HTMLInputElement>(null);
  const days = Array.from({ length: 7 }, (_, k) => { const d = new Date(); d.setDate(d.getDate() + k); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
  useEffect(() => { if (!plans) return; const ref = v.day ?? days[0]!; api<{ items: Goal[] }>(`/api/plans/goals?from=${ref}&to=${ref}`).then(r => setGoals(r.items), () => {}); }, [plans, v.day]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (plans && task?.seriesId) api<any>(`/api/plans/series/${task.seriesId}`).then(s => { setSeries(s); setRep({ kind: s.rule.kind, days: s.rule.days ?? [] }); }, () => {}); }, [plans, task?.seriesId]);
  // день не выбран вручную, а в названии есть «когда» — берём его оттуда (как подсказка помощника, только без нажатия)
  const w = !task && !touched && !rep.kind && v.title.trim() ? parseWhen(v.title.trim(), localDay()) : null;
  const auto = w && !w.repeat && (w.day || (w.time && v.day && !v.time)) ? w : null;
  const eff = auto ? { ...v, title: auto.title, day: auto.day ?? v.day, time: (!v.time && auto.time) || v.time } : v;
  const body = { ...eff, time: eff.time || null, minutes: v.minutes ? Number(v.minutes) : null, goalId: v.goalId || null };
  const repBody = () => ({ ...body, rule: { kind: rep.kind, days: rep.days }, startOn: v.day });
  const submit = () => {
    if (plans && rep.kind && !task) return run(() => api('/api/plans/series', { method: 'POST', body: repBody() }), 'Повторяющаяся задача добавлена');
    // описание повтора — общее для всех его задач (иначе следующие повторы приходили без него)
    if (plans && task?.seriesId && series && rep.kind && (rep.kind !== series.rule.kind || rep.days.join() !== (series.rule.days ?? []).join() || v.title !== task.title || v.time !== (task.time ?? '') || v.prio !== task.prio || v.note !== (task.note ?? '') || v.minutes !== (task.minutes ? String(task.minutes) : '')))
      return run(() => api(`/api/plans/series/${task.seriesId}`, { method: 'PUT', body: repBody() }), 'Все будущие повторы изменены');
    if (plans && task && !task.seriesId && rep.kind) return run(async () => { await api(`/api/plans/series`, { method: 'POST', body: repBody() }); await api(`/api/plans/tasks/${task.id}`, { method: 'DELETE' }); }, 'Теперь задача повторяется');
    // новая задача с подзадачами: сначала задача, потом шаги к ней
    const steps = subs.map(x => x.trim()).filter(Boolean);
    return run(async () => {
      if (task) return api(`/api/plans/tasks/${task.id}`, { method: 'PUT', body });
      const t = await api<{ id?: string }>('/api/plans/tasks', { method: 'POST', body });
      if (t.id) for (const title of steps) await api('/api/plans/tasks', { method: 'POST', body: { title, parentId: t.id } });
    }, task ? 'Сохранено' : steps.length ? `Задача и ${steps.length} ${steps.length === 1 ? 'подзадача' : steps.length < 5 ? 'подзадачи' : 'подзадач'}` : 'Задача добавлена');
  };
  // подзадача к уже созданной задаче: пишется сразу, лист не закрывается — остальные правки формы не теряются
  const [subTitle, setSubTitle] = useState(''), [kids, setKids] = useState<TaskFull[]>([]), [subBusy, setSubBusy] = useState(false), subIn = useRef<HTMLInputElement>(null);
  useEffect(() => { if (!task) return; const d = task.day ?? localDay(); api<{ items: TaskFull[] }>(`/api/plans/tasks?from=${d}&to=${d}`).then(r => setKids(r.items.filter(x => x.parentId === task.id)), () => {}); }, [task?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const addSub = async () => {
    const t = subTitle.trim(); if (!t || !task || subBusy) return;
    setSubBusy(true);
    try { const k = await api<TaskFull>('/api/plans/tasks', { method: 'POST', body: { title: t, parentId: task.id } }); setKids(x => [...x, k]); setSubTitle(''); buzz(8); onChanged?.(); }
    catch (e) { toast(e instanceof ApiError ? e.message : 'Не получилось добавить подзадачу', { err: true }); }
    finally { setSubBusy(false); subIn.current?.focus(); }
  };
  const far = !!eff.day && !days.includes(eff.day);
  const goalName = (g: Goal) => `${PERIOD_NAMES[g.period]}: ${g.title}`;
  // предложение помощника: поправить поля формы или записать другим видом (заметка, привычка, дата)
  const today = localDay();
  const apply = (s: Suggestion) => {
    if (s.kind === 'title') setV(x => ({ ...x, title: s.title }));
    else if (s.kind === 'when') { setTouched(true); setV(x => ({ ...x, title: s.title, day: s.day ?? x.day ?? today, time: s.time ?? x.time })); }
    else if (s.kind === 'minutes') setV(x => ({ ...x, title: s.title, minutes: String(s.minutes) }));
    else if (s.kind === 'repeat') { setV(x => ({ ...x, title: s.title, day: x.day ?? today, time: s.time ?? x.time })); setRep({ kind: s.rule.kind, days: s.rule.days ?? [] }); }
    else if (s.kind === 'list') { setV(x => ({ ...x, title: s.title })); setSubs(s.items); }
    else return run(async () => { for (const a of s.kind === 'as' ? [s.action] : s.actions) await runAction(a, today); }, 'Записано');
  };
  return <form className="form" onSubmit={e => { e.preventDefault(); if (rep.kind === 'days' && !rep.days.length) return; submit(); }}>
    <div className="with-mic"><input id="task-title" className="in" value={v.title} onChange={e => setV(x => ({ ...x, title: e.target.value }))} placeholder="Что нужно сделать?" required autoComplete="off" />
      <MicButton context="task" label="Надиктовать задачу" onText={t => setV(x => ({ ...x, title: appendText(x.title, t) }))} /></div>
    {!task && <Review text={v.title} context="task" today={today} onApply={apply} skip={plans ? [] : ['repeat']} />}
    {auto && <small className="hint" role="status" style={{ textAlign: 'left' }}>{`Из названия: ${[auto.day && dayWords(auto.day, today), !v.time && auto.time].filter(Boolean).join(', ')} — «${auto.title}»`}</small>}
    <div className="chips">{days.map((d, k) => <button type="button" key={d} className={`chip ${eff.day === d ? 'on' : ''}`} aria-pressed={eff.day === d} onClick={() => pickDay(d)}>{k === 0 ? 'Сегодня' : k === 1 ? 'Завтра' : `${WDS[new Date(d + 'T12:00').getDay()]} ${+d.slice(8)}`}</button>)}
      {!rep.kind && <button type="button" className={`chip ${!eff.day ? 'on' : ''}`} aria-pressed={!eff.day} onClick={() => pickDay(null)}>Без даты</button>}
      {/* дальше недели или в прошлое — своя дата (на телефоне — системный выбор даты) */}
      <button type="button" className={`chip ${far ? 'on' : ''}`} aria-expanded={other || far}
        onClick={() => { setOther(true); setTimeout(() => { const el = otherIn.current; if (!el) return; el.focus(); try { el.showPicker?.(); } catch { /* не везде можно без жеста */ } }, 0); }}>
        {far && eff.day ? `${+eff.day.slice(8)} ${MONG[+eff.day.slice(5, 7) - 1]}` : 'Другая дата…'}</button></div>
    {(other || far) && <input ref={otherIn} className="in" type="date" value={eff.day ?? ''} aria-label="Дата задачи" onChange={e => { if (e.target.value) pickDay(e.target.value); }} />}
    <div className="grid2">
      <label className="fld"><span>Время</span><input className="in" type="time" value={eff.time} disabled={!eff.day} onChange={e => setV(x => ({ ...x, time: e.target.value }))} /></label>
      <div className="fld"><span>Важность</span><button type="button" className={`chip ${v.prio ? 'on' : ''}`} aria-pressed={v.prio} style={{ padding: '13px' }} onClick={() => setV(x => ({ ...x, prio: !x.prio }))}>! Важная</button></div>
    </div>
    <MinutesField value={v.minutes} onChange={m => setV(x => ({ ...x, minutes: m }))} />
    {plans && goals.length > 0 && <label className="fld"><span>Цель</span><select className="in" value={v.goalId} onChange={e => setV(x => ({ ...x, goalId: e.target.value }))}><option value="">— без цели —</option>{goals.map(g => <option key={g.id} value={g.id}>{goalName(g)}</option>)}</select></label>}
    {plans && v.day && <div className="fld"><span>{series ? `Повтор · сейчас ${series.text}` : 'Повтор'}</span>
      <div className="chips">{(['', ...REPEAT_KINDS] as const).map(r => (!series || r) && <button type="button" key={r || 'none'} className={`chip ${rep.kind === r ? 'on' : ''}`} onClick={() => setRep(x => ({ ...x, kind: r }))}>{r ? REPEAT_NAMES[r] : 'Не повторять'}</button>)}</div>
      {rep.kind === 'days' && <div className="chips" style={{ marginTop: 8 }}>{WD_ORDER.map(w => <button type="button" key={w} className={`chip ${rep.days.includes(w) ? 'on' : ''}`} onClick={() => setRep(x => ({ ...x, days: x.days.includes(w) ? x.days.filter(d => d !== w) : [...x.days, w] }))}>{WDS[w]}</button>)}</div>}
      {rep.kind === 'days' && !rep.days.length && <small className="form-err">Выбери дни недели</small>}
      {series && <small className="hint" style={{ textAlign: 'left' }}>Название, время, длительность, важность, описание и повтор меняются у всех будущих задач этой серии. Цель — только у этой.</small>}
    </div>}
    <label className="fld"><span>Описание</span><span className="with-mic"><textarea className="in" rows={2} value={v.note} onChange={e => setV(x => ({ ...x, note: e.target.value }))} placeholder="Детали, ссылки" />
      <MicButton context="note" label="Надиктовать описание" onText={t => setV(x => ({ ...x, note: appendText(x.note, t, true) }))} /></span></label>
    {/* шаги новой задачи — сразу в форме (у повтора подзадач нет: они у каждой задачи свои) */}
    {!task && !rep.kind && <div className="fld"><span>Подзадачи</span>
      {subs.map((x, i) => <div key={i} className="sub-form task-sub"><input className="in" value={x} autoFocus={i === subs.length - 1 && !x} onChange={e => setSubs(s => s.map((y, j) => j === i ? e.target.value : y))} placeholder={`Шаг ${i + 1}`} aria-label={`Подзадача ${i + 1}`} autoComplete="off"
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (x.trim()) setSubs(s => [...s, '']); } }} />
        <button type="button" className="ico" aria-label={`Убрать подзадачу ${i + 1}`} onClick={() => setSubs(s => s.filter((_, j) => j !== i))}><Icon name="trash" /></button></div>)}
      <button type="button" className="add-row" onClick={() => setSubs(s => [...s, ''])}><Icon name="plus" />Подзадача</button></div>}
    {/* подзадача — отсюда: на телефоне «+» в строке задачи скрыт (наведения нет, кнопка мешала времени) */}
    {task && !task.done && <div className="fld"><span>{kids.length ? `Подзадачи · ${kids.filter(k => k.done).length} из ${kids.length}` : 'Подзадача'}</span>
      {kids.length > 0 && <ul className="tf-kids" aria-label="Подзадачи" style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 4 }}>{kids.map(k => <li key={k.id} style={{ display: 'flex', gap: 8, alignItems: 'baseline', fontSize: 14, color: k.done ? 'var(--text-3)' : undefined, textDecoration: k.done ? 'line-through' : undefined }}><span aria-hidden="true">{k.done ? '✓' : '·'}</span>{k.title}</li>)}</ul>}
      <div className="sub-form task-sub">
      <input ref={subIn} className="in" value={subTitle} onChange={e => setSubTitle(e.target.value)} placeholder="Добавить шаг к этой задаче" aria-label={`Новая подзадача к «${task.title}»`} autoComplete="off"
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void addSub(); } }} />
      <button type="button" className="primary" disabled={!subTitle.trim() || busy || subBusy} onClick={() => void addSub()} aria-label="Добавить подзадачу"><Icon name="plus" /></button>
    </div></div>}
    <div className="row-btns">
      {task && <button type="button" className="danger" onClick={() => run(() => api(`/api/plans/tasks/${task.id}`, { method: 'DELETE' }), 'Задача удалена')}>{task.seriesId ? 'Удалить только эту' : 'Удалить'}</button>}
      <button className="primary" disabled={busy}>{task ? 'Сохранить' : 'Добавить'}</button>
    </div>
    {task?.seriesId && plans && <button type="button" className="ghost danger" onClick={() => run(() => api(`/api/plans/series/${task.seriesId}`, { method: 'DELETE' }), 'Повторы удалены')}>Удалить все повторы</button>}
  </form>;
}
