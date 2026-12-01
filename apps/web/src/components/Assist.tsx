/**
 * «Скажи — Lumi запишет»: одна фраза голосом или текстом → карточка с предложенными записями (каждую можно поправить или убрать)
 * → «Записать всё». Записи уходят обычными маршрутами по одной; не получилось — видно у строки, остальные не теряются.
 * SuggestLine — одна строка-предложение «Да / Оставить как есть»; Review — предложения под полем формы и «✨ Проверить».
 * Тариф: записи платных разделов (трата — «Бюджет», учёба, повтор — «Цели и повторы») бесплатному показываются
 * с «PRO» и ссылкой на подписку и не отправляются — подтверждение не упирается в 402 (тот же can(sub, …), что везде; в бете — всё открыто).
 * Без ключа ИИ на сервере нет голоса и «✨ Проверить»; фраза разбирается сервером без ИИ, не узналась — плитки «Записать как…».
 */
import { useEffect, useMemo, useState } from 'react';
import { DRINKS, suggestLocal, type AssistAction, type AssistContext, type LocalAs, type MealItem, type Suggestion } from '@bortjournal/core';
import { useAiOn } from '../lib/ai';
import { api, ApiError, type Subscription } from '../lib/api';
import { actionText, assistCommand, review, runAction, SLOT_NAMES, suggestionText, worthReview, type AssistReply } from '../lib/assist';
import { can } from '../lib/features';
import { MONG } from '../lib/format';
import { buzz } from '../lib/motion';
import { Icon } from './Icon';
import { canRecord, clock, useRecorder } from './Mic';
import { useToast } from './Toasts';

const errText = (e: unknown) => e instanceof ApiError || e instanceof Error ? e.message : 'Не получилось';
const ICON: Record<AssistAction['type'], [string, string]> = {
  task: ['task', 'var(--orange)'], note: ['note', 'var(--quiz)'], meal: ['food', 'var(--food)'], drink: ['drop', 'var(--water)'], steps: ['steps', 'var(--steps)'],
  weight: ['scale', 'var(--study)'], habitCheck: ['check', 'var(--gym)'], habit: ['repeat', 'var(--gym)'], expense: ['money', 'var(--money)'], date: ['gift', 'var(--water)'], study: ['study', 'var(--study)']
};
const NAMES: Record<AssistAction['type'], string> = { task: 'Задача', note: 'Заметка', meal: 'Еда', drink: 'Напиток', steps: 'Шаги', weight: 'Вес', habitCheck: 'Привычка', habit: 'Новая привычка', expense: 'Трата', date: 'Важная дата', study: 'Учёба' };

/* ---------- одна строка-предложение ---------- */
export function SuggestLine({ s, today, busy, onYes, onNo, context }: { s: Suggestion; today: string; busy?: boolean; onYes: () => void; onNo: () => void; context?: AssistContext }) {
  return <div className="as-line" role="status">
    <span className="as-t"><Icon name="star" />{suggestionText(s, today, context)}</span>
    <span className="as-b">
      <button type="button" className="btn-accent" disabled={busy} onClick={onYes}>{busy ? <span className="spin" /> : 'Да'}</button>
      <button type="button" className="link-btn" disabled={busy} onClick={onNo}>Оставить как есть</button>
    </span>
  </div>;
}
const keyOf = (s: Suggestion) => JSON.stringify(s);

/**
 * Предложения под полем формы: локальные — сразу, пока печатаешь; ИИ — по «✨ Проверить» (без согласия — окно согласия).
 * onApply решает, что сделать с предложением в этой форме (поменять поля или записать другим видом).
 */
export function Review({ text, context, today, onApply, skip = [] }: { text: string; context: AssistContext; today: string; onApply: (s: Suggestion) => Promise<void> | void; skip?: Suggestion['kind'][] }) {
  const toast = useToast(), t = text.trim(), aiOn = useAiOn();
  const [ai, setAi] = useState<{ text: string; list: Suggestion[]; note?: string } | null>(null), [busy, setBusy] = useState<'check' | 'apply' | null>(null), [no, setNo] = useState<Set<string>>(new Set());
  const [slow, setSlow] = useState(t);
  useEffect(() => { const id = setTimeout(() => setSlow(t), 250); return () => clearTimeout(id); }, [t]);
  const local = useMemo(() => suggestLocal(slow, today, context), [slow, today, context]);
  const list = [...(ai?.text === t ? ai.list : []), ...local].filter(s => !skip.includes(s.kind) && !no.has(keyOf(s)))
    .filter((s, i, a) => a.findIndex(x => x.kind === s.kind) === i).slice(0, 2);
  const check = async () => {
    setBusy('check');
    try {
      const r = await review(t, context);
      setAi({ text: t, list: r.suggestions ?? [], note: r.reason ? r.message : !r.suggestions?.length ? 'Всё хорошо — править нечего.' : undefined });
      if (r.reason === 'consent') dispatchEvent(new Event('bj-consent'));
    } finally { setBusy(null); }
  };
  const yes = async (s: Suggestion) => { setBusy('apply'); try { await onApply(s); setNo(x => new Set(x).add(keyOf(s))); } catch (e) { toast(errText(e), { err: true }); } finally { setBusy(null); } };
  if (!t) return null;
  return <div className="as-review">
    {list.map(s => <SuggestLine key={keyOf(s)} s={s} today={today} context={context} busy={busy === 'apply'} onYes={() => void yes(s)} onNo={() => setNo(x => new Set(x).add(keyOf(s)))} />)}
    {aiOn && worthReview(t) && ai?.text !== t && <button type="button" className="as-check" disabled={!!busy} onClick={() => void check()}>{busy === 'check' ? <span className="spin" /> : '✨'} Проверить</button>}
    {ai?.text === t && ai.note && !list.length && <small className="as-note" role="status">{ai.note}</small>}
  </div>;
}

/* ---------- карточка подтверждения ---------- */
interface Row { id: number; a: AssistAction; state?: 'ok' | 'err' | 'busy'; err?: string }
/** запись платного раздела: ключ для can(sub, …) и название для экрана подписки; null — открыто всем */
export const proOf = (a: AssistAction): [string, string] | null =>
  a.type === 'expense' ? ['budget', 'Бюджет'] : a.type === 'study' ? ['study', 'Учёба'] : a.type === 'task' && a.repeat ? ['plans', 'Цели и повторы'] : null;
/** что мешает записать строку: позиция еды без калорий и т. п. */
const missing = (a: AssistAction) => a.type === 'meal' ? a.items.find(i => i.unknown && !(i.kcal > 0)) : undefined;
type Cats = { out: Array<{ key: string; name: string; icon: string; archived: boolean }>; in: Array<{ key: string; name: string; icon: string; archived: boolean }> };
const r1 = (n: number) => Math.round(n * 10) / 10, dec = (n: number) => String(r1(n)).replace('.', ',');
const scaleItem = (it: MealItem, grams: number): MealItem => {
  if (!it.grams || !(grams > 0)) return { ...it, grams };
  const k = grams / it.grams, m = (v?: number) => v === undefined ? undefined : r1(v * k);
  return { ...it, grams, kcal: Math.round(it.kcal * k), protein: m(it.protein)!, fat: m(it.fat)!, carbs: m(it.carbs)!, fiber: m(it.fiber), sugar: m(it.sugar), salt: m(it.salt) };
};
const numIn = (v: string) => { const x = Number(v.replace(',', '.')); return Number.isFinite(x) ? x : 0; };

function Fields({ a, set, today, cats }: { a: AssistAction; set: (a: AssistAction) => void; today: string; cats: Cats | null }) {
  const day = (d: string, label = 'День') => <input className="in sm" type="date" value={d} max={today} onChange={e => e.target.value && set({ ...a, day: e.target.value } as AssistAction)} aria-label={label} />;
  switch (a.type) {
    case 'task': return <>
      <input className="in" value={a.title} maxLength={200} onChange={e => set({ ...a, title: e.target.value })} aria-label="Название задачи" />
      {!a.repeat && <div className="ac-two"><input className="in sm" type="date" value={a.day ?? ''} onChange={e => set({ ...a, day: e.target.value || null })} aria-label="День задачи" />
        <input className="in sm" type="time" value={a.time ?? ''} disabled={!a.day} onChange={e => set({ ...a, time: e.target.value || null })} aria-label="Время" /></div>}
      {a.subtasks.length > 0 && <ul className="ac-subs">{a.subtasks.map((s, i) => <li key={i}><input className="in sm" value={s} maxLength={200} aria-label={`Пункт ${i + 1}`} onChange={e => set({ ...a, subtasks: a.subtasks.map((x, j) => j === i ? e.target.value : x) })} />
        <button type="button" className="ac-x sm" aria-label={`Убрать «${s}»`} onClick={() => set({ ...a, subtasks: a.subtasks.filter((_, j) => j !== i) })}>×</button></li>)}</ul>}
    </>;
    case 'note': return <textarea className="in" rows={2} value={a.text} maxLength={4000} onChange={e => set({ ...a, text: e.target.value })} aria-label="Текст заметки" />;
    case 'meal': return <>
      <div className="ac-two"><select className="in sm" value={a.slot ?? ''} onChange={e => set({ ...a, slot: (e.target.value || null) as typeof a.slot })} aria-label="Приём пищи">
        <option value="">Без приёма</option>{Object.entries(SLOT_NAMES).map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select>{day(a.day)}</div>
      <ul className="ac-items">{a.items.map((it, i) => <li key={i}>
        <input className="in sm" value={it.name} maxLength={80} aria-label="Продукт" onChange={e => set({ ...a, items: a.items.map((x, j) => j === i ? { ...x, name: e.target.value } : x) })} />
        <label className="ac-g"><input className="in sm" inputMode="numeric" value={it.grams || ''} aria-label={`Порция «${it.name}», граммов`} onChange={e => set({ ...a, items: a.items.map((x, j) => j === i ? scaleItem(x, numIn(e.target.value)) : x) })} />г</label>
        {a.items.length > 1 ? <button type="button" className="ac-x sm" aria-label={`Убрать «${it.name}»`} onClick={() => set({ ...a, items: a.items.filter((_, j) => j !== i) })}>×</button> : <span />}
        {it.unknown ? <label className="ac-k ac-est"><input className="in sm" inputMode="numeric" value={it.kcal || ''} placeholder="ккал" aria-label={`Калории «${it.name}» — оценить вручную`}
            onChange={e => set({ ...a, items: a.items.map((x, j) => j === i ? { ...x, kcal: Math.round(numIn(e.target.value)) } : x) })} />ккал · нет в справочнике — оцени сам</label>
          : <small className="ac-k">{it.kcal} ккал · Б {dec(it.protein)} Ж {dec(it.fat)} У {dec(it.carbs)}</small>}
      </li>)}</ul>
    </>;
    case 'drink': return <div className="ac-two">
      <select className="in sm" value={a.drink} onChange={e => set({ ...a, drink: e.target.value })} aria-label="Напиток">{Object.entries(DRINKS).filter(([k]) => k !== 'custom' || a.drink === 'custom').map(([k, d]) => <option key={k} value={k}>{k === 'custom' ? a.name ?? d.name : d.name}</option>)}</select>
      <label className="ac-g"><input className="in sm" inputMode="numeric" value={a.ml || ''} onChange={e => set({ ...a, ml: Math.round(numIn(e.target.value)) })} aria-label="Объём, мл" />мл</label></div>;
    case 'steps': return <div className="ac-two"><label className="ac-g"><input className="in sm" inputMode="numeric" value={a.steps || ''} onChange={e => set({ ...a, steps: Math.round(numIn(e.target.value)) })} aria-label="Шагов" />шагов</label>{day(a.day)}</div>;
    case 'weight': return <div className="ac-two"><label className="ac-g"><input className="in sm" inputMode="decimal" defaultValue={String(a.kg).replace('.', ',')} onChange={e => set({ ...a, kg: numIn(e.target.value) })} aria-label="Вес, кг" />кг</label>{day(a.day)}</div>;
    case 'habitCheck': return <div className="ac-two"><span className="ac-fixed">«{a.title}» — сделано</span>{day(a.day)}</div>;
    case 'habit': return <input className="in" value={a.title} maxLength={60} onChange={e => set({ ...a, title: e.target.value })} aria-label="Название привычки" />;
    case 'expense': {
      const list = (cats?.[a.kind] ?? []).filter(c => !c.archived || c.key === a.category);
      return <>
        <div className="ac-two"><label className="ac-g"><input className="in sm" inputMode="decimal" defaultValue={String(a.amount).replace('.', ',')} onChange={e => set({ ...a, amount: numIn(e.target.value) })} aria-label="Сумма" />{a.kind === 'in' ? '+' : '−'}</label>
          {list.length ? <select className="in sm" value={a.category} onChange={e => set({ ...a, category: e.target.value, categoryName: list.find(c => c.key === e.target.value)?.name ?? '' })} aria-label="Категория">
            {list.map(c => <option key={c.key} value={c.key}>{c.icon} {c.name}</option>)}</select> : <span className="ac-fixed">{a.categoryName}</span>}</div>
        <div className="ac-two"><input className="in sm" value={a.note ?? ''} maxLength={80} placeholder="Заметка" onChange={e => set({ ...a, note: e.target.value || null })} aria-label="Заметка к трате" />{day(a.day)}</div>
      </>;
    }
    case 'date': return <>
      <input className="in" value={a.title} maxLength={120} onChange={e => set({ ...a, title: e.target.value })} aria-label="Что за дата" />
      <div className="ac-two"><select className="in sm" value={a.day} onChange={e => set({ ...a, day: +e.target.value })} aria-label="Число">{Array.from({ length: new Date(Date.UTC(2024, a.month, 0)).getUTCDate() }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</select>
        <select className="in sm" value={a.month} onChange={e => set({ ...a, month: +e.target.value, day: Math.min(a.day, new Date(Date.UTC(2024, +e.target.value, 0)).getUTCDate()) })} aria-label="Месяц">{MONG.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select></div>
    </>;
    case 'study': return <div className="ac-two"><input className="in sm" value={a.topic} maxLength={200} onChange={e => set({ ...a, topic: e.target.value })} aria-label="Предмет" />
      <label className="ac-g"><input className="in sm" inputMode="numeric" value={a.minutes || ''} onChange={e => set({ ...a, minutes: Math.round(numIn(e.target.value)) })} aria-label="Минут" />мин</label></div>;
  }
}

/** карточка: список предложенных записей → «Записать всё» */
export function ConfirmCard({ actions, today, sub, onPro, onDone, onCancel }: { actions: AssistAction[]; today: string; sub?: Subscription | null; onPro?: (what: string) => void; onDone: (n: number) => void; onCancel: () => void }) {
  const toast = useToast();
  // без sub (старые места) — не запираем: решит сервер
  const locked = (a: AssistAction) => { const k = proOf(a); return !!k && !!sub && !can(sub, k[0]); };
  const [rows, setRows] = useState<Row[]>(() => actions.map((a, i) => ({ id: i, a }))), [busy, setBusy] = useState(false), [cats, setCats] = useState<Cats | null>(null);
  useEffect(() => { if (rows.some(r => r.a.type === 'expense')) api<Cats>('/api/budget/categories').then(setCats, () => {}); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const left = rows.filter(r => r.state !== 'ok' && !locked(r.a)), shut = rows.filter(r => r.state !== 'ok' && locked(r.a));
  const save = async () => {
    // позиция еды без калорий — сразу подсветить, а не записывать ноль
    const holes = left.filter(r => missing(r.a));
    if (holes.length) { setRows(x => x.map(y => { const it = missing(y.a); return it ? { ...y, state: 'err', err: `Оцени калории «${it.name}» или убери позицию.` } : y; })); return; }
    setBusy(true); let ok = 0, bad = 0;
    for (const r of left) {
      setRows(x => x.map(y => y.id === r.id ? { ...y, state: 'busy', err: undefined } : y));
      try { await runAction(r.a, today); ok++; setRows(x => x.map(y => y.id === r.id ? { ...y, state: 'ok' } : y)); }
      catch (e) { bad++; setRows(x => x.map(y => y.id === r.id ? { ...y, state: 'err', err: errText(e) } : y)); }
    }
    setBusy(false);
    if (ok) buzz([8, 30, 8]);
    if (!bad) { toast(ok === 1 ? `Записано: ${actionText(left[0]!.a, today)}` : `Записано ${ok}: ${left.map(r => actionText(r.a, today)).join('; ')}`.slice(0, 220)); onDone(ok); }
    else toast(`Записано ${ok} из ${ok + bad} — посмотри, что не получилось`, { err: true });
    if (ok && bad) onDone(ok);
  };
  if (!rows.length) return <p className="hint">Нечего записывать. <button type="button" className="link-btn" onClick={onCancel}>Сказать ещё раз</button></p>;
  const what = (a: AssistAction) => proOf(a)?.[1] ?? '';
  return <div className="ac-card">
    <ul className="ac-list" aria-label="Что записать">{rows.map(r => {
      const [ic, c] = ICON[r.a.type], lock = r.state !== 'ok' && locked(r.a);
      return <li key={r.id} className={`ac-row ${r.state ?? ''} ${lock ? 'ac-locked' : ''}`}>
        <span className="chip-ic" style={{ ['--c' as string]: c }}><Icon name={r.state === 'ok' ? 'check' : ic} /></span>
        <div className="ac-body">
          <b className="ac-h">{NAMES[r.a.type]}{lock && <span className="lock">PRO</span>}{r.a.type === 'meal' && <small> · {Math.round(r.a.items.reduce((s, i) => s + i.kcal, 0))} ккал</small>}{r.a.type === 'task' && r.a.repeat && <small> · ↻ {actionText(r.a, today).split('» ')[1]}</small>}</b>
          {r.state === 'ok' ? <small className="ac-done">{actionText(r.a, today)} — записано</small>
            : lock ? <div className="ac-pro"><small>{actionText(r.a, today)}</small>
              <small>«{what(r.a)}» — в Pro. Эта запись не уйдёт, остальные запишутся.</small>
              <span className="as-b"><button type="button" className="btn-accent" onClick={() => onPro?.(what(r.a))}>Открыть Pro</button>
                {r.a.type === 'task' && <button type="button" className="link-btn" onClick={() => setRows(x => x.map(y => y.id === r.id && y.a.type === 'task' ? { ...y, a: { ...y.a, repeat: null, day: y.a.day ?? today } } : y))}>Без повтора, на сегодня</button>}</span></div>
            : <fieldset disabled={busy} className="ac-f"><Fields a={r.a} today={today} cats={cats} set={a => setRows(x => x.map(y => y.id === r.id ? { ...y, a, state: undefined, err: undefined } : y))} /></fieldset>}
          {r.err && <small className="form-err" role="alert">{r.err}</small>}
        </div>
        {r.state !== 'ok' && <button type="button" className="ac-x" disabled={busy} aria-label={`Убрать: ${actionText(r.a, today)}`} onClick={() => setRows(x => x.filter(y => y.id !== r.id))}>×</button>}
      </li>;
    })}</ul>
    {!left.length && <div className="row-btns"><button type="button" className="ghost" onClick={onCancel}>{rows.some(r => r.state === 'ok') ? 'Записать ещё' : 'Отмена'}</button></div>}
    {left.length > 0 && <div className="row-btns">
      <button type="button" className="ghost" disabled={busy} onClick={onCancel}>Отмена</button>
      <button type="button" className="primary" disabled={busy} onClick={() => void save()}>{busy ? <span className="spin" /> : left.length + shut.length === rows.length && !rows.some(r => r.state) ? (left.length === 1 ? 'Записать' : `Записать ${shut.length ? '' : 'всё '}(${left.length})`) : `Повторить (${left.length})`}</button>
    </div>}
  </div>;
}

/* ---------- «Скажи — Lumi запишет» ---------- */
/** фраза не узналась без ИИ — чем записать: плитки вместо молчаливой заметки */
const AS_TILES: Array<[LocalAs, string, string, string]> = [['meal', 'Еда', 'food', 'var(--food)'], ['drink', 'Вода', 'drop', 'var(--water)'], ['expense', 'Трата', 'money', 'var(--money)'], ['task', 'Задача', 'task', 'var(--orange)'], ['note', 'Заметка', 'note', 'var(--quiz)']];

export function AssistCapture({ day, today, sub, onPro, onDone }: { day: string; today: string; sub?: Subscription | null; onPro?: (what: string) => void; onDone: () => void }) {
  const toast = useToast(), ai = useAiOn(), [text, setText] = useState(''), [res, setRes] = useState<AssistReply | null>(null), [sending, setSending] = useState(false), [n, setN] = useState(0);
  const send = async (body: { text?: string; audio?: { data: string; mime: string }; as?: LocalAs }) => {
    setSending(true);
    try { const r = await assistCommand({ ...body, day }); setRes(r); setN(k => k + 1); setText(''); if (r.message && ai) toast(r.message); }
    catch (e) { if (!(e instanceof ApiError && e.status === 428)) toast(errText(e), { err: true }); }
    finally { setSending(false); }
  };
  const { state, sec, start, stop, cancel } = useRecorder(audio => send({ audio }));
  const busy = sending || state === 'busy', rec = canRecord() && ai;
  return <div className="form voice assist">
    {!res && !ai && <p className="card-note ac-noai">ИИ не подключён: голоса нет, но фразу разберу сам — вода, шаги, вес, траты, еда по справочнику, задачи.</p>}
    {!res && <p className="card-note">Скажи как есть, можно несколько дел сразу: «На обед курица с рисом, выпил два стакана воды», «прошёл восемь тысяч шагов», «потратил 1200 на продукты», «каждый день здороваться с вахтёром». Сначала покажу, что понял, — записывается только после «Записать».</p>}
    {res && <p className="ac-heard"><small>Услышал:</small> «{res.heard}»</p>}
    {res?.unsure ? <div className="ac-as" role="group" aria-label="Записать как">
        <p className="card-note">Не понял, что это. Записать как…</p>
        <div className="ac-as-tiles">{AS_TILES.map(([k, name, ic, c]) => {
          const lock = k === 'expense' && !!sub && !can(sub, 'budget');
          return <button key={k} type="button" className="ac-as-tile" disabled={busy} style={{ ['--c' as string]: c }} onClick={() => lock ? onPro?.('Бюджет') : void send({ text: res.heard, as: k })}>
            <span className="chip-ic"><Icon name={ic} /></span>{name}{lock && <span className="lock">PRO</span>}</button>;
        })}</div>
        <button type="button" className="link-btn" onClick={() => setRes(null)}>Сказать иначе</button>
      </div>
      : res && <ConfirmCard key={n} actions={res.actions} today={today} sub={sub} onPro={onPro} onCancel={() => setRes(null)} onDone={() => onDone()} />}
    {!res && rec && (state === 'rec'
      ? <div className="voice-btn rec" role="group" aria-label="Идёт запись">
        <b role="timer">Слушаю… {clock(sec)}</b>
        <span className="as-b"><button type="button" className="btn-light" onClick={stop}><Icon name="check" />Готово</button><button type="button" className="link-btn light" onClick={cancel}>Отмена (Esc)</button></span>
      </div>
      : <button type="button" className={`voice-btn ${busy ? 'busy' : ''}`} disabled={busy} onClick={() => void start()} aria-label="Начать запись">
        {busy ? <span className="spin" /> : <Icon name="mic" />}
        <b>{busy ? 'Разбираю…' : 'Нажми и говори'}</b><small>до минуты · можно несколько записей сразу</small>
      </button>)}
    {!res && <form className="voice-text" onSubmit={e => { e.preventDefault(); if (text.trim()) void send({ text }); }}>
      <input className="in" value={text} onChange={e => setText(e.target.value)} placeholder={rec ? 'или напиши фразу' : 'Напиши: «выпил стакан воды и прошёл 8000 шагов»'} enterKeyHint="send" aria-label="Фраза для записи" />
      <button className="primary" disabled={!text.trim() || busy} aria-label="Разобрать"><Icon name="check" /></button>
    </form>}
  </div>;
}
