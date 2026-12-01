/**
 * Строка новой задачи — одна на «Сегодня» и в «Планах». «Когда» разбирается на лету тем же parseWhen, что и при добавлении:
 * под полем чип «↻ каждый пн · первая 30 ноя» или «→ завтра · 19:00» — видно, что поймётся, ещё до Enter.
 * Повтор (Pro) — тост «Повтор: каждый понедельник, первая — 30 ноября» с «Показать»;
 * такой повтор уже есть — не плодим дубль молча, а спрашиваем «Объединить?».
 * Помощник: вставленный или набранный список — «Похоже на список покупок — создать?» (локально, сразу); после добавления
 * локальная проверка (без ИИ и без сети — фоновые проверки ИИ не стоят обращений) предлагает одну поправку строкой
 * «Да / Оставить как есть» (длительность, повтор, «когда»).
 * Микрофон в поле — надиктовать задачу.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { addDays, detectList, normText, parseDay, parseWhen, repeatHits, suggestLocal, type RepeatRule, type Suggestion } from '@bortjournal/core';
import { api, ApiError, type TaskFull } from '../lib/api';
import { items, runAction, worthReview } from '../lib/assist';
import { MONG } from '../lib/format';
import { buzz } from '../lib/motion';
import { SuggestLine } from './Assist';
import { Icon } from './Icon';
import { appendText, MicButton } from './Mic';
import { useToast } from './Toasts';

interface Series { id: string; title: string; time: string | null; prio: boolean; note: string | null; goalId: string | null; rule: RepeatRule; startOn: string; text: string }
const MON = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const WD = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
// «каждый понедельник», «каждую среду», «каждое воскресенье»
const EVERY = ['каждое воскресенье', 'каждый понедельник', 'каждый вторник', 'каждую среду', 'каждый четверг', 'каждую пятницу', 'каждую субботу'];
const EVERY_S = ['каждое вс', 'каждый пн', 'каждый вт', 'каждую ср', 'каждый чт', 'каждую пт', 'каждую сб'];
const ORDER = [1, 2, 3, 4, 5, 6, 0];

/** первый день повтора не раньше start (до двух месяцев вперёд) */
export function firstRepeat(rule: RepeatRule, start: string) {
  for (let i = 0; i < 62; i++) { const d = addDays(start, i); if (repeatHits({ rule, startOn: start }, d)) return d; }
  return start;
}
/** правило словами: коротко — для чипа, полностью — для тоста */
export function repeatWords(rule: RepeatRule, start: string, long: boolean) {
  const wd = parseDay(start).getUTCDay();
  if (rule.kind === 'daily') return 'каждый день';
  if (rule.kind === 'weekdays') return 'по будням';
  if (rule.kind === 'weekly') return (long ? EVERY : EVERY_S)[wd]!;
  if (rule.kind === 'monthly') return `каждое ${parseDay(start).getUTCDate()}-е число`;
  const days = [...(rule.days ?? [])].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  if (days.length === 1) return (long ? EVERY : EVERY_S)[days[0]!]!;
  if (days.length === 2 && days.includes(6) && days.includes(0)) return 'по выходным';
  return `по дням: ${days.map(d => WD[d]).join(', ')}`;
}
const dShort = (d: string) => { const x = parseDay(d); return `${x.getUTCDate()} ${MON[x.getUTCMonth()]}`; };
const dLong = (d: string) => { const x = parseDay(d); return `${x.getUTCDate()} ${MONG[x.getUTCMonth()]}`; };
const dayWord = (d: string, today: string) => d === today ? 'сегодня' : d === addDays(today, 1) ? 'завтра' : d === addDays(today, 2) ? 'послезавтра' : dShort(d);
const same = (a: string, b: string) => a.trim().toLocaleLowerCase('ru') === b.trim().toLocaleLowerCase('ru');
const errText = (e: unknown) => e instanceof ApiError || e instanceof Error ? e.message : 'Не получилось';

export function TaskInput({ day, today, pro, onPro, onAdded, onMore, onShow, wideBtn = false, tour, moreLabel = 'Время, повтор, цель, заметка' }: {
  /** куда добавлять без даты в тексте (null — «без даты») */
  day: string | null; today: string; pro: boolean; onPro: (what: string) => void;
  /** добавили: задача (day — куда ушла) или повтор (series, day — первый день) */
  onAdded: (r: { title: string; day: string | null; series: boolean }) => void;
  onMore?: () => void; onShow?: (day: string) => void; wideBtn?: boolean; tour?: string; moreLabel?: string;
}) {
  const toast = useToast(), [title, setTitle] = useState(''), [busy, setBusy] = useState(false), [ask, setAsk] = useState<Series | null>(null);
  const [series, setSeries] = useState<Series[] | null>(null), loading = useRef<Promise<Series[]> | null>(null);
  const loadSeries = () => loading.current ??= api<{ items: Series[] }>('/api/plans/series').then(r => { setSeries(r.items); return r.items; }, () => { loading.current = null; return []; });

  const t = title.trim(), w = t ? parseWhen(t, today) : null;
  // список (вставили столбик или «купить молоко, яйца, лаваш») — предложить задачу с подзадачами; «Оставить как есть» — до новой правки
  const [noList, setNoList] = useState(''), list = useMemo(() => t && t !== noList ? detectList(t) : null, [t, noList]);
  // проверка после добавления (локальная): одна поправка к только что созданной задаче
  const [after, setAfter] = useState<{ task: TaskFull; s: Suggestion } | null>(null), [applying, setApplying] = useState(false);
  const changed = (task: { title: string; day: string | null }) => onAdded({ title: task.title, day: task.day, series: true }); // series — просто «обнови список»
  const check = (text: string, task: TaskFull) => {
    if (!worthReview(text) || !task?.id) return;
    const s = suggestLocal(text, today, 'task').find(x => !(x.kind === 'when' && x.day === task.day && (x.time ?? null) === (task.time?.slice(0, 5) ?? null))
      && !(x.kind === 'title' && normText(x.title) === normText(task.title)) && !(x.kind === 'minutes' && x.minutes === task.minutes));
    if (s) setAfter({ task, s });
  };
  const applyAfter = async () => {
    if (!after) return;
    const { task: c, s } = after, put = (x: Partial<TaskFull>) => api(`/api/plans/tasks/${c.id}`, { method: 'PUT', body: { title: c.title, day: c.day, time: c.time, prio: c.prio, note: c.note ?? '', minutes: c.minutes ?? null, ...x } });
    if (s.kind === 'repeat' && !pro) { onPro('Цели и повторы'); return; }
    setApplying(true);
    try {
      if (s.kind === 'title') await put({ title: s.title });
      else if (s.kind === 'when') await put({ title: s.title, day: s.day ?? c.day, time: s.time });
      else if (s.kind === 'minutes') await put({ title: s.title, minutes: s.minutes });
      else if (s.kind === 'list') { await put({ title: s.title }); for (const x of s.items) await api('/api/plans/tasks', { method: 'POST', body: { title: x, parentId: c.id } }); }
      else if (s.kind === 'repeat') { await api('/api/plans/series', { method: 'POST', body: { title: s.title, time: s.time, rule: s.rule, startOn: c.day && c.day > today ? c.day : today } }); await api(`/api/plans/tasks/${c.id}`, { method: 'DELETE' }); }
      else { for (const a of s.kind === 'as' ? [s.action] : s.actions) await runAction(a, today); await api(`/api/plans/tasks/${c.id}`, { method: 'DELETE' }); }
      toast('Готово — поправил'); setAfter(null); changed(c);
    } catch (e) { toast(errText(e), { err: true }); } finally { setApplying(false); }
  };
  const makeList = async () => {
    if (!list || busy) return;
    setBusy(true);
    try {
      await runAction({ type: 'task', title: list.title, day, time: null, minutes: null, note: null, subtasks: list.items, repeat: null }, today);
      toast(`«${list.title}» — ${items(list.items.length)}`); done(); changed({ title: list.title, day });
    } catch (e) { toast(errText(e), { err: true }); } finally { setBusy(false); }
  };
  // вставка столбика в однострочное поле: строки не слипаются, а идут через «; » — список узнаётся
  const onPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const raw = e.clipboardData.getData('text'); if (!raw.trim().includes('\n')) return;
    e.preventDefault();
    const lines = raw.split(/\r?\n/).map(x => x.trim()).filter(Boolean).join('; ');
    const el = e.currentTarget, a = el.selectionStart ?? title.length, b = el.selectionEnd ?? title.length;
    setTitle(title.slice(0, a) + lines + title.slice(b));
  };
  const start = w?.repeat ? (w.day && w.day > today ? w.day : day && day > today ? day : today) : today;
  const first = w?.repeat ? firstRepeat(w.repeat, start) : null;
  const dup = w?.repeat && series ? series.find(s => same(s.title, w.title)) ?? null : null;
  // повтор в тексте — подгрузить уже заведённые, чтобы заметить дубль ещё до Enter
  useEffect(() => { if (w?.repeat && pro) void loadSeries(); }, [!!w?.repeat, pro]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (ask && (!w?.repeat || !same(ask.title, w.title))) setAsk(null); }, [t]); // eslint-disable-line react-hooks/exhaustive-deps

  const to = w ? w.day ?? (w.time ? day ?? today : day) : day;
  const chip = !w ? '' : w.repeat ? `↻ ${repeatWords(w.repeat, start, false)}${w.time ? ` · ${w.time}` : ''} · первая ${dShort(first!)}${!pro ? ' · Pro' : ''}`
    : w.day || w.time ? `→ ${to ? dayWord(to, today) : 'без даты'}${w.time ? ` · ${w.time}` : ''}` : '';

  const done = () => { setTitle(''); setAsk(null); buzz([8, 30, 8]); };
  const makeSeries = async (merge: Series | null) => {
    if (!w?.repeat) return;
    const words = repeatWords(w.repeat, start, true);
    if (merge) {
      await api(`/api/plans/series/${merge.id}`, { method: 'PUT', body: { title: merge.title, time: w.time ?? merge.time, prio: merge.prio, note: merge.note ?? '', goalId: merge.goalId, rule: w.repeat } });
      toast(`«${merge.title}» теперь ${words}${w.time ?? merge.time ? ` в ${(w.time ?? merge.time)!.slice(0, 5)}` : ''}`, onShow ? { undo: () => onShow(first!), undoLabel: 'Показать' } : undefined);
    } else {
      await api('/api/plans/series', { method: 'POST', body: { title: w.title, time: w.time, rule: w.repeat, startOn: start } });
      toast(`Повтор: ${words}${w.time ? ` в ${w.time}` : ''}, первая — ${dLong(first!)}`, onShow ? { undo: () => onShow(first!), undoLabel: 'Показать' } : undefined);
    }
    loading.current = null; setSeries(null);
    done(); onAdded({ title: merge?.title ?? w.title, day: first, series: true });
  };

  const submit = async (merge?: Series | null) => {
    if (!w || busy) return;
    if (w.repeat && !pro) { onPro('Цели и повторы'); return; }
    setBusy(true);
    try {
      if (w.repeat) {
        // такой повтор уже есть — спросить, а не заводить второй молча
        const twin = merge !== undefined ? merge : (await loadSeries()).find(s => same(s.title, w.title)) ?? null;
        if (merge === undefined && twin) { setAsk(twin); return; }
        await makeSeries(merge ?? null); return;
      }
      const made = await api<TaskFull>('/api/plans/tasks', { method: 'POST', body: { title: w.title, day: to, time: w.time } });
      setAfter(null); check(t, made);
      if (to !== day) toast(to ? `«${w.title}» → ${dayWord(to, today)}${w.time ? `, ${w.time}` : ''}` : `«${w.title}» — без даты`, to && onShow ? { undo: () => onShow(to), undoLabel: 'Показать' } : undefined);
      done(); onAdded({ title: w.title, day: to, series: false });
    } catch (e) { toast(errText(e), { err: true }); } finally { setBusy(false); }
  };

  return <div className="ti">
    <form className="task-add" data-tour={tour} onSubmit={e => { e.preventDefault(); void submit(); }}>
      <input className="in" value={title} onChange={e => setTitle(e.target.value)} onPaste={onPaste} placeholder="Задача… например, «зарядка каждый день в 7»" aria-label="Новая задача"
        aria-describedby={chip ? 'ti-chip' : undefined} enterKeyHint="done" maxLength={200} />
      <MicButton context="task" label="Надиктовать задачу" onText={x => setTitle(cur => appendText(cur, x))} />
      {onMore && <button type="button" className="more-btn" onClick={onMore} aria-label={moreLabel} title={moreLabel}>•••</button>}
      <button className="primary" disabled={!t || busy} aria-label="Добавить"><Icon name="plus" />{wideBtn && 'Добавить'}</button>
    </form>
    {list && !ask && <SuggestLine s={{ kind: 'list', ...list }} today={today} busy={busy} onYes={() => void makeList()} onNo={() => setNoList(t)} />}
    {chip && !ask && !list && <p id="ti-chip" className={`ti-chip ${w?.repeat ? 'rep' : ''}`} aria-live="polite">{chip}{dup && <em> · такой повтор уже есть</em>}</p>}
    {ask && <div className="ti-ask" role="alert">
      <span>«{ask.title}» уже повторяется: {repeatWords(ask.rule, ask.startOn, false)}{ask.time ? ` в ${ask.time.slice(0, 5)}` : ''}. Объединить?</span>
      <span className="ti-ask-b">
        <button type="button" className="btn-accent" disabled={busy} onClick={() => void submit(ask)}>Объединить</button>
        <button type="button" className="link-btn" disabled={busy} onClick={() => void submit(null)}>Отдельный</button>
      </span>
    </div>}
    {after && !t && <SuggestLine s={after.s} today={today} busy={applying} onYes={() => void applyAfter()} onNo={() => setAfter(null)} />}
  </div>;
}
