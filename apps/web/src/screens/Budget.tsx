/**
 * «Бюджет» (раздел Pro) — по мотивам Budget OK: сумма на месяц делится на оставшиеся дни. Сколько можно потратить
 * сегодня, что будет завтра, остаток месяца, запись расхода и дохода по своим категориям (значок и цвет),
 * ежемесячные платежи «к оплате», траты по дням и по категориям. Глаз в шапке размывает все суммы.
 */
import { useQuick } from '../lib/quick';
import { useCallback, useEffect, useRef, useState } from 'react';
import { addDays, CURRENCIES, defaultCurrency, guessCat, parseAmount } from '@bortjournal/core';
import { api, ApiError } from '../lib/api';
import { num, plural } from '../lib/format';
import { useMoneyHidden } from '../lib/money';
import { buzz } from '../lib/motion';
import { Bars, Donut, human } from '../components/Charts';
import { Icon } from '../components/Icon';
import { appendText, MicButton } from '../components/Mic';
import { HelpButton } from '../components/HelpButton';
import { Arc } from '../components/Ring';
import { Sheet } from '../components/Sheet';
import { useToast } from '../components/Toasts';
import '../styles/budget.css';

export interface Cat { id: string; kind: 'out' | 'in'; key: string; name: string; icon: string; color: string; sort: number; archived: boolean }
interface Rec { id: string; title: string; amount: number; category: string; dayOfMonth: number; endDay: string | null; next: string | null; ended: boolean; thisMonth: 'paid' | 'skip' | null }
interface Due { id: string; month: string; due: string; title: string; amount: number; category: string }
type SheetState = null | 'settings' | 'cats' | { entry: any } | { cat: Cat | null; kind: 'out' | 'in' } | { rec: Rec | null };

const nowHm = () => { const d = new Date(); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const money = (v: number, cur: string) => `${num(Math.round(v * 100) / 100, 2)} ${cur}`;
const NOCAT: Cat = { id: '', kind: 'out', key: 'other', name: 'Другое', icon: '📦', color: '#A19682', sort: 0, archived: false };
const catOf = (cats: Cat[], kind: string, k: string) => cats.find(c => c.kind === (kind === 'in' ? 'in' : 'out') && c.key === k) ?? cats.find(c => c.kind === kind && c.key === 'other') ?? NOCAT;
const errText = (x: unknown) => x instanceof ApiError ? x.message : 'Не получилось';

/** ₽ по умолчанию; ₼ — если браузер на азербайджанском или в поясе Asia/Baku */
const localCurrency = () => { try { return defaultCurrency({ lang: navigator.languages?.join(',') || navigator.language, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }); } catch { return '₽'; } };
function Setup({ s, onDone }: { s?: { amount: number; startDay: number; savings: number; currency: string }; onDone: () => void }) {
  const toast = useToast(), [v, setV] = useState({ amount: s ? String(s.amount) : '', startDay: s?.startDay ?? 1, savings: s?.savings ? String(s.savings) : '', currency: s?.currency ?? localCurrency() });
  return <form className="form" onSubmit={async e => {
    e.preventDefault();
    try { await api('/api/budget/settings', { method: 'PUT', body: v }); buzz([8, 30, 8]); toast('Бюджет настроен'); onDone(); }
    catch (x) { toast(errText(x), { err: true }); }
  }}>
    <div className="grid2">
      <label className="fld"><span>Сумма на месяц, {v.currency}</span><input className="in big" inputMode="decimal" required placeholder={v.currency === '₽' ? 'например, 60 000' : 'например, 1500'} value={v.amount} onChange={e => setV({ ...v, amount: e.target.value })} /></label>
      <label className="fld"><span>Отложить в копилку</span><input className="in big" inputMode="decimal" placeholder="0" value={v.savings} onChange={e => setV({ ...v, savings: e.target.value })} /></label>
    </div>
    <div className="fld"><span>Месяц начинается</span><div className="chips">{[1, 5, 10, 15, 20, 25].map(d => <button type="button" key={d} className={`chip ${v.startDay === d ? 'on' : ''}`} onClick={() => setV({ ...v, startDay: d })}>{d}-го</button>)}
      <input className="in" inputMode="numeric" style={{ width: 70, padding: '8px 10px' }} value={v.startDay} onChange={e => setV({ ...v, startDay: Math.min(28, Math.max(1, Number(e.target.value) || 1)) })} aria-label="Число" /></div></div>
    <div className="fld"><span>Валюта</span><div className="chips">{CURRENCIES.map(c => <button type="button" key={c} className={`chip ${v.currency === c ? 'on' : ''}`} onClick={() => setV({ ...v, currency: c })}>{c}</button>)}</div></div>
    <p className="card-note">Например, день зарплаты. Копилка вычитается из суммы сразу, а доходы внутри месяца к ней прибавляются.</p>
    <button className="primary">{s ? 'Сохранить' : 'Начать'}</button>
  </form>;
}

/** выбор категории: значок + название, цвет — рамка; «Своя» — открыть создание */
function CatPicker({ cats, value, onChange, onNew }: { cats: Cat[]; value: string; onChange: (k: string) => void; onNew?: () => void }) {
  return <div className="m-cats" role="radiogroup" aria-label="Категория">
    {cats.map(c => <button type="button" key={c.key} role="radio" aria-checked={value === c.key} className={`m-cat bc-chip ${value === c.key ? 'on' : ''}`} style={{ ['--dot' as string]: c.color }} onClick={() => onChange(c.key)}><span className="bc-ic" aria-hidden="true">{c.icon}</span>{c.name}</button>)}
    {onNew && <button type="button" className="m-cat bc-chip bc-new" onClick={onNew}><Icon name="plus" />Своя</button>}
  </div>;
}

function EntryForm({ day, cur, entry, cats, hidden, onNewCat, onDone }: { day: string; cur: string; entry?: any; cats: Cat[]; hidden: boolean; onNewCat: (kind: 'out' | 'in') => void; onDone: () => void }) {
  const toast = useToast(), [kind, setKind] = useState<'out' | 'in'>(entry?.kind ?? 'out');
  const [v, setV] = useState({ amount: entry ? String(entry.amount) : '', category: entry?.category ?? 'food', note: entry?.note ?? '', time: entry?.time ?? nowHm() });
  // архивные не предлагаем, но у старой записи её категория остаётся
  const list = cats.filter(c => c.kind === kind && (!c.archived || (entry && c.key === entry.category && kind === entry.kind)));
  const cat = list.some(c => c.key === v.category) ? v.category : list[0]?.key ?? 'other', total = parseAmount(v.amount);
  const save = async () => {
    try {
      await api(entry ? `/api/budget/entries/${entry.id}` : '/api/budget/entries', { method: entry ? 'PUT' : 'POST', body: { day: entry?.day ?? day, kind, category: cat, amount: v.amount, note: v.note, time: v.time } }); buzz([8, 30, 8]);
      toast(hidden ? (kind === 'in' ? 'Доход записан' : 'Расход записан') : `${kind === 'in' ? '+' : '−'}${money(total, cur)}${v.note ? ` · ${v.note}` : ''}`); setV({ ...v, amount: '', note: '' }); onDone();
    } catch (x) { toast(errText(x), { err: true }); }
  };
  return <form className="form m-form" onSubmit={e => { e.preventDefault(); save(); }}>
    <div className="seg2" role="tablist"><button type="button" role="tab" aria-selected={kind === 'out'} className={kind === 'out' ? 'on' : ''} onClick={() => setKind('out')}>Расход</button><button type="button" role="tab" aria-selected={kind === 'in'} className={kind === 'in' ? 'on' : ''} onClick={() => setKind('in')}>Доход</button></div>
    <div className={`m-amount ${kind}`}><span className="m-sign">{kind === 'in' ? '+' : '−'}</span><input inputMode="decimal" autoComplete="off" required placeholder="0" value={v.amount} onChange={e => setV({ ...v, amount: e.target.value })} aria-label="Сумма" /><span className="m-cur">{cur}</span></div>
    {v.amount.includes('+') && total > 0 && <p className="card-note">= {money(total, cur)}</p>}
    <CatPicker cats={list} value={cat} onChange={k => setV({ ...v, category: k })} onNew={entry ? undefined : () => onNewCat(kind)} />
    <div className="grid2"><span className="with-mic"><input className="in" maxLength={80} placeholder="Заметка: что купил, где" aria-label="Заметка" value={v.note} onChange={e => setV({ ...v, note: e.target.value })} />
      <MicButton context="expense" label="Надиктовать заметку" onText={t => setV(x => ({ ...x, note: appendText(x.note, t).slice(0, 80) }))} /></span><input className="in" type="time" value={v.time} onChange={e => setV({ ...v, time: e.target.value })} aria-label="Время" /></div>
    <button className={`primary ${kind === 'in' ? 'in' : ''}`}><Icon name="plus" />{entry ? 'Сохранить' : kind === 'in' ? 'Добавить доход' : 'Добавить расход'}</button>
  </form>;
}

/**
 * Категория: название, значок и цвет. Пока пишешь название — подсказка по словам (без сети);
 * «Подобрать» — один запрос к ИИ (значок, цвет и аккуратное название); без ИИ сервер ответит той же подсказкой по словам.
 */
function CatEditor({ cat, kind, icons, colors, onDone }: { cat: Cat | null; kind: 'out' | 'in'; icons: string[]; colors: string[]; onDone: (c?: Cat) => void }) {
  const toast = useToast(), [v, setV] = useState({ name: cat?.name ?? '', icon: cat?.icon ?? '', color: cat?.color ?? '' }), [busy, setBusy] = useState(false), [hint, setHint] = useState('');
  // своё не перетираем: подсказка меняет значок и цвет, только пока их не выбрали руками
  const [touched, setTouched] = useState(!!cat);
  const icon = v.icon || guessCat(v.name)?.icon || (kind === 'in' ? '💰' : '📦'), color = v.color || guessCat(v.name)?.color || '#A19682';
  const suggest = async () => {
    if (!v.name.trim()) { toast('Сначала название', { err: true }); return; }
    setBusy(true);
    try { const r = await api<{ name: string; icon: string; color: string; source: 'ai' | 'local'; note?: string }>('/api/budget/categories/suggest', { method: 'POST', body: { name: v.name, kind } }); setV({ name: r.name, icon: r.icon, color: r.color }); setTouched(true); setHint(r.source === 'ai' ? 'Подобрал ИИ' : r.note ? 'Подобрано по словам: ИИ сейчас недоступен' : 'Подобрано по словам'); buzz(8); }
    catch (x) { toast(errText(x), { err: true }); }
    finally { setBusy(false); }
  };
  const save = async () => {
    try {
      const body = { kind, name: v.name, icon, color };
      const c = await api<Cat>(cat ? `/api/budget/categories/${cat.id}` : '/api/budget/categories', { method: cat ? 'PUT' : 'POST', body });
      buzz([8, 30, 8]); toast(cat ? 'Категория сохранена' : `Категория «${c.name}» добавлена`); onDone(c);
    } catch (x) { toast(errText(x), { err: true }); }
  };
  const archive = async (on: boolean) => { try { await api(`/api/budget/categories/${cat!.id}`, { method: 'PUT', body: { archived: on } }); toast(on ? 'Категория в архиве — старые записи с ней остались' : 'Категория снова в списке'); onDone(); } catch (x) { toast(errText(x), { err: true }); } };
  const remove = async () => { try { await api(`/api/budget/categories/${cat!.id}`, { method: 'DELETE' }); toast('Категория удалена'); onDone(); } catch (x) { toast(errText(x), { err: true }); } };
  return <form className="form bc-edit" onSubmit={e => { e.preventDefault(); save(); }}>
    <div className="bc-preview" style={{ ['--dot' as string]: color }}><span className="bc-big" aria-hidden="true">{icon}</span><b>{v.name.trim() || 'Новая категория'}</b><small>{kind === 'in' ? 'доход' : 'расход'}</small></div>
    <div className="fld"><span><label htmlFor="bc-name">Название</label></span>
      <div className="bc-name"><input id="bc-name" className="in" maxLength={30} required autoFocus={!cat} placeholder={kind === 'in' ? 'например, Кэшбэк' : 'например, Коммуналка'} value={v.name}
        onChange={e => { const name = e.target.value; setV(touched ? { ...v, name } : { name, icon: '', color: '' }); setHint(''); }} />
        <MicButton context="expense" label="Надиктовать название" onText={t => { const name = t.replace(/[.!?]+$/, '').slice(0, 30); setV(touched ? { ...v, name } : { name, icon: '', color: '' }); setHint(''); }} />
        <button type="button" className="btn-accent" onClick={suggest} disabled={busy} aria-busy={busy}><Icon name="star" />{busy ? 'Подбираю…' : 'Подобрать'}</button></div>
      {hint && <small className="bc-hint" role="status">{hint}</small>}</div>
    <div className="fld"><span id="bc-icons">Значок</span><div className="bc-icons" role="radiogroup" aria-labelledby="bc-icons">{icons.map(i => <button type="button" key={i} role="radio" aria-checked={icon === i} aria-label={i} className={icon === i ? 'on' : ''} onClick={() => { setV({ ...v, icon: i, color }); setTouched(true); }}>{i}</button>)}</div></div>
    <div className="fld"><span id="bc-colors">Цвет</span><div className="bc-colors" role="radiogroup" aria-labelledby="bc-colors">{colors.map(c => <button type="button" key={c} role="radio" aria-checked={color === c} aria-label={`Цвет ${c}`} className={color === c ? 'on' : ''} style={{ ['--dot' as string]: c }} onClick={() => { setV({ ...v, color: c, icon }); setTouched(true); }} />)}</div></div>
    <button className="primary">{cat ? 'Сохранить' : 'Добавить категорию'}</button>
    {cat && cat.key !== 'other' && <div className="bc-row-btns">
      <button type="button" className="ghost" onClick={() => archive(!cat.archived)}>{cat.archived ? 'Вернуть из архива' : 'В архив'}</button>
      <button type="button" className="ghost bc-del" onClick={remove}>Удалить</button></div>}
  </form>;
}

function CatManager({ cats, onEdit }: { cats: Cat[]; onEdit: (c: Cat | null, kind: 'out' | 'in') => void }) {
  const [kind, setKind] = useState<'out' | 'in'>('out'), list = cats.filter(c => c.kind === kind), live = list.filter(c => !c.archived), arch = list.filter(c => c.archived);
  const row = (c: Cat) => <li key={c.id}><button className="bc-item" onClick={() => onEdit(c, kind)} style={{ ['--dot' as string]: c.color }}><span className="bc-ic" aria-hidden="true">{c.icon}</span><b>{c.name}</b><Icon name="edit" /></button></li>;
  return <div className="form">
    <div className="seg2" role="tablist"><button type="button" role="tab" aria-selected={kind === 'out'} className={kind === 'out' ? 'on' : ''} onClick={() => setKind('out')}>Расходы</button><button type="button" role="tab" aria-selected={kind === 'in'} className={kind === 'in' ? 'on' : ''} onClick={() => setKind('in')}>Доходы</button></div>
    <ul className="bc-list">{live.map(row)}</ul>
    <button className="primary" onClick={() => onEdit(null, kind)}><Icon name="plus" />Новая категория</button>
    {arch.length > 0 && <><p className="card-note">В архиве — не предлагаются для новых записей:</p><ul className="bc-list arch">{arch.map(row)}</ul></>}
  </div>;
}

/** ежемесячный платёж: что, сколько, категория, число месяца, до какой даты */
function RecForm({ rec, cats, cur, onNewCat, onDone }: { rec: Rec | null; cats: Cat[]; cur: string; onNewCat: () => void; onDone: () => void }) {
  const toast = useToast(), [v, setV] = useState({ title: rec?.title ?? '', amount: rec ? String(rec.amount) : '', category: rec?.category ?? 'home', dayOfMonth: String(rec?.dayOfMonth ?? new Date().getDate()), endDay: rec?.endDay ?? '' });
  const list = cats.filter(c => c.kind === 'out' && (!c.archived || c.key === rec?.category)), cat = list.some(c => c.key === v.category) ? v.category : list[0]?.key ?? 'other';
  const save = async () => {
    try { await api(rec ? `/api/budget/recurring/${rec.id}` : '/api/budget/recurring', { method: rec ? 'PUT' : 'POST', body: { ...v, category: cat, endDay: v.endDay || null } }); buzz([8, 30, 8]); toast(rec ? 'Платёж сохранён' : 'Платёж добавлен — в свой день спросим, оплачен ли'); onDone(); }
    catch (x) { toast(errText(x), { err: true }); }
  };
  const remove = async () => { try { await api(`/api/budget/recurring/${rec!.id}`, { method: 'DELETE' }); toast('Платёж удалён, записанные расходы остались'); onDone(); } catch (x) { toast(errText(x), { err: true }); } };
  return <form className="form m-form" onSubmit={e => { e.preventDefault(); save(); }}>
    <label className="fld"><span>Что за платёж</span><input className="in" required maxLength={60} placeholder="Аренда, коммуналка, интернет, подписка" value={v.title} onChange={e => setV({ ...v, title: e.target.value })} /></label>
    <div className="grid2">
      <label className="fld"><span>Сумма, {cur}</span><input className="in" inputMode="decimal" required placeholder="0" value={v.amount} onChange={e => setV({ ...v, amount: e.target.value })} /></label>
      <label className="fld"><span>Число месяца</span><input className="in" inputMode="numeric" required value={v.dayOfMonth} onChange={e => setV({ ...v, dayOfMonth: e.target.value.replace(/\D/g, '').slice(0, 2) })} /></label>
    </div>
    <div className="fld"><span>Категория</span><CatPicker cats={list} value={cat} onChange={k => setV({ ...v, category: k })} onNew={onNewCat} /></div>
    <label className="fld"><span>Платить до (необязательно)</span><input className="in" type="date" value={v.endDay} onChange={e => setV({ ...v, endDay: e.target.value })} /></label>
    <p className="card-note">31-е в коротком месяце — последний день. В свой день платёж появится «к оплате»: одно касание — и расход записан.</p>
    <button className="primary"><Icon name={rec ? 'check' : 'plus'} />{rec ? 'Сохранить' : 'Добавить платёж'}</button>
    {rec && <button type="button" className="ghost bc-del" onClick={remove}>Удалить платёж</button>}
  </form>;
}

/** «Ежемесячные платежи»: к оплате (оплачено / пропустить), список с ближайшей датой и сумма в месяц */
function Recurring({ r, cats, cur, mb, today, onPay, onSkip, onEdit }: { r: { items: Rec[]; due: Due[]; monthTotal: number }; cats: Cat[]; cur: string; mb: string; today: string; onPay: (d: Due) => void; onSkip: (d: Due) => void; onEdit: (x: Rec | null) => void }) {
  const inDays = (d: string) => { const n = Math.round((Date.parse(d) - Date.parse(today)) / 864e5); return n === 1 ? 'завтра' : n < 7 ? `через ${n} ${plural(n, 'день', 'дня', 'дней')}` : human(d); };
  return <section className="wc span12 rec-card" data-tour="bud-rec" aria-labelledby="rec-h">
    <div className="card-head"><h2 id="rec-h">Ежемесячные платежи</h2>{r.items.length > 0 && <span className="count rec-total"><b className={mb}>{money(r.monthTotal, cur)}</b> в месяц</span>}</div>
    {r.due.length > 0 && <ul className="rec-due">{r.due.map(d => { const c = catOf(cats, 'out', d.category); return <li key={`${d.id}-${d.month}`} style={{ ['--dot' as string]: c.color }}>
      <span className="bc-ic" aria-hidden="true">{c.icon}</span>
      <span className="rec-txt"><b>{d.title}</b><small>{d.due === today ? 'сегодня' : `с ${human(d.due)}`} · <span className={mb}>{money(d.amount, cur)}</span></small></span>
      <span className="rec-ask">Оплачено?</span>
      <span className="rec-btns"><button className="rec-yes" onClick={() => onPay(d)}><Icon name="check" />Да</button><button className="ghost rec-skip" onClick={() => onSkip(d)} aria-label={`Пропустить «${d.title}» в этом месяце`}>Не в этот раз</button></span>
    </li>; })}</ul>}
    {r.items.length ? <ul className="rec-list">{r.items.map(x => { const c = catOf(cats, 'out', x.category); return <li key={x.id} className={x.ended ? 'ended' : ''}>
      <button className="rec-item" onClick={() => onEdit(x)} style={{ ['--dot' as string]: c.color }}>
        <span className="bc-ic" aria-hidden="true">{c.icon}</span>
        <span className="rec-txt"><b>{x.title}</b><small>{x.ended ? 'закончился' : `${x.dayOfMonth}-го · ${r.due.some(d => d.id === x.id) ? 'к оплате' : x.thisMonth === 'paid' ? 'в этом месяце оплачено' : x.thisMonth === 'skip' ? 'в этом месяце пропущен' : x.next ? inDays(x.next) : ''}`}{x.endDay && !x.ended ? ` · до ${human(x.endDay)}` : ''}</small></span>
        <b className={`m-sum ${mb}`}>{money(x.amount, cur)}</b></button></li>; })}</ul>
      : <p className="card-note">Аренда, коммуналка, связь, подписки — заведи один раз, и в свой день журнал спросит «Оплачено?».</p>}
    <button className="btn-accent rec-add" onClick={() => onEdit(null)}><Icon name="plus" />Платёж</button>
  </section>;
}

export function Budget({ wide, version, onBack, onChanged, quick }: { wide: boolean; version: number; onBack: () => void; onChanged: () => void; quick?: number }) {
  const toast = useToast(), [day, setDay] = useState<string | null>(null), [o, setO] = useState<any>(null), [sheet, setSheet] = useState<SheetState>(null);
  const [hidden, setHidden] = useMoneyHidden(), mb = hidden ? 'money-blur' : '';
  const [pal, setPal] = useState<{ icons: string[]; colors: string[] } | null>(null);
  // после новой категории из формы — вернуться туда, откуда пришли
  const [back, setBack] = useState<SheetState>(null);
  const load = useCallback(async () => { try { setO(await api<any>(`/api/budget/overview${day ? `?day=${day}` : ''}`)); } catch (e) { toast(e instanceof ApiError ? e.message : 'Не получилось загрузить', { err: true }); } }, [day, toast]);
  useEffect(() => { load(); }, [load, version]);
  useQuick(quick, !!o, () => { const i = document.querySelector<HTMLInputElement>('.screen[data-pos="center"] .m-amount input'); i?.scrollIntoView({ block: 'center', behavior: 'smooth' }); i?.focus({ preventScroll: true }); });
  const done = () => { setSheet(null); load(); onChanged(); };
  // удаление — как в «Еде»: сразу с экрана, на сервер — через 5 секунд, если не нажали «Вернуть»
  const gone = useRef(new Set<string>()), [, force] = useState(0);
  const remove = (e: any, label: string) => {
    gone.current.add(e.id); force(x => x + 1); buzz(14);
    const tm = setTimeout(async () => {
      try { await api(`/api/budget/entries/${e.id}`, { method: 'DELETE' }); await load(); onChanged(); }
      catch (x) { toast(errText(x), { err: true }); }
      finally { gone.current.delete(e.id); force(x => x + 1); }
    }, 5000);
    toast(`«${label}» удалено`, { undo: () => { clearTimeout(tm); gone.current.delete(e.id); force(x => x + 1); } });
  };
  // отметку «оплачено»/«пропущен» можно снять сразу из уведомления (расход, если был, уходит вместе с ней)
  const unmark = (d: Due) => async () => { try { await api(`/api/budget/recurring/${d.id}/mark/${d.month}`, { method: 'DELETE' }); load(); onChanged(); } catch (x) { toast(errText(x), { err: true }); } };
  const editCat = async (cat: Cat | null, kind: 'out' | 'in', from: SheetState = null) => {
    if (!pal) try { const r = await api<{ icons: string[]; colors: string[] }>('/api/budget/categories'); setPal({ icons: r.icons, colors: r.colors }); } catch (x) { toast(errText(x), { err: true }); return; }
    setBack(from); setSheet({ cat, kind });
  };
  const catDone = () => { load(); setSheet(back); setBack(null); };
  const pay = async (d: Due) => { try { await api(`/api/budget/recurring/${d.id}/pay`, { method: 'POST', body: { month: d.month } }); buzz([8, 30, 8]); toast(hidden ? `«${d.title}» записан` : `«${d.title}» −${money(d.amount, o.settings.currency)}`, { undo: unmark(d) }); done(); } catch (x) { toast(errText(x), { err: true }); } };
  const skip = async (d: Due) => { try { await api(`/api/budget/recurring/${d.id}/skip`, { method: 'POST', body: { month: d.month } }); toast('В этом месяце пропущен', { undo: unmark(d) }); done(); } catch (x) { toast(errText(x), { err: true }); } };

  const eye = <button className={`nav eye ${hidden ? 'on' : ''}`} onClick={() => { setHidden(!hidden); buzz(6); }} aria-pressed={hidden} aria-label={hidden ? 'Показать суммы' : 'Скрыть суммы'} title={hidden ? 'Показать суммы' : 'Скрыть суммы'}><Icon name={hidden ? 'eyeOff' : 'eye'} /></button>;
  const head = <header className="dayhead">
    {!wide && <button className="nav" onClick={onBack} aria-label="Назад"><Icon name="chevL" /></button>}
    <div className="daytitle"><span>{o?.configured ? `${human(o.from)} — ${human(o.to)}` : 'сколько можно потратить сегодня'}</span><b>Бюджет</b></div>
    {eye}
    {o?.configured && <button className="nav" data-tour="bud-edit" onClick={() => setSheet('settings')} aria-label="Настроить" title="Настроить"><Icon name="edit" /></button>}
    <HelpButton tour="budget" />
  </header>;
  if (!o) return <div className="day budget-page">{head}<div className="skel" style={{ height: 200 }} /><div className="skel" style={{ height: 300 }} /></div>;
  if (!o.configured) return <div className="day budget-page">{head}<section className="wc" data-tour="bud-setup"><div className="card-head"><h2>Сколько у тебя на месяц?</h2></div>
    <p className="card-note">Журнал разделит сумму на дни и каждый день будет показывать, сколько можно потратить. Потратил меньше — остаток перейдёт на следующие дни, перерасход — завтрашний лимит станет меньше.</p><Setup onDone={done} /></section></div>;

  const ops = o.ops.filter((x: any) => !gone.current.has(x.id));
  const cats: Cat[] = o.categories ?? [], cur = o.settings.currency, d = o.day, isToday = d === o.now, over = o.leftToday < 0, k = o.allow ? Math.min(1, o.today / o.allow) : o.today ? 1 : 0;
  const title = sheet === 'settings' ? 'Настройки бюджета' : sheet === 'cats' ? 'Категории' : sheet && 'cat' in sheet ? (sheet.cat ? 'Категория' : 'Новая категория') : sheet && 'rec' in sheet ? (sheet.rec ? 'Платёж' : 'Ежемесячный платёж') : 'Запись';
  return <div className="day budget-page">
    {head}
    <div className="bud-nav"><div className="datenav">
      <button onClick={() => setDay(addDays(d, -1))} aria-label="Предыдущий день"><Icon name="chevL" /></button>
      <button className={`cur ${isToday ? '' : 'not-today'}`} onClick={() => setDay(null)}>{isToday ? 'сегодня' : human(d)}</button>
      <button onClick={() => setDay(addDays(d, 1))} aria-label="Следующий день"><Icon name="chev" /></button></div></div>
    <div className="wgrid">
      <section className={`wc span12 bud-hero ${over ? 'over' : ''}`} data-tour="bud-hero">
        <span className="meter bud-ring"><Arc size={150} sw={14} color={over ? 'var(--bad)' : 'var(--money)'} p={k} /><em><span className={mb}>{Math.round(k * 100)}%</span><small>потрачено</small></em></span>
        <div className="bud-main">
          <span className="ov-k">{over ? 'Перерасход' : isToday ? 'Сегодня можно потратить' : d > o.now ? 'В этот день можно будет' : 'В этот день оставалось'}</span>
          <b className={`bud-v ${mb}`}>{over ? '−' : ''}{money(Math.abs(o.leftToday), cur)}</b>
          <span className="bud-s">лимит дня <span className={mb}>{money(o.allow, cur)}</span> · потрачено <span className={mb}>{money(o.today, cur)}</span></span>
          <span className={`bud-tip ${mb}`}>{o.tomorrow !== null ? (over ? `Завтра на день будет ${money(o.tomorrow, cur)}` : o.tomorrow > o.allow + 0.005 ? `Если больше не тратить — завтра ${money(o.tomorrow, cur)}` : `Завтра — ${money(o.tomorrow, cur)}`) : 'Последний день периода'}</span>
        </div>
        <div className="bud-side">
          <div><span>Осталось в месяце</span><b className={`${o.leftPeriod < 0 ? 'neg' : ''} ${mb}`}>{money(o.leftPeriod, cur)}</b><small className={mb}>из {money(o.total, cur)}</small></div>
          <div><span>До {human(addDays(o.to, 1))}</span><b>{o.daysLeft} {plural(o.daysLeft, 'день', 'дня', 'дней')}</b><small>{human(o.from)} — {human(o.to)}</small></div>
        </div>
      </section>
      {o.recurring && <Recurring r={o.recurring} cats={cats} cur={cur} mb={mb} today={o.now} onPay={pay} onSkip={skip} onEdit={x => setSheet({ rec: x })} />}
      <section className="wc span5" data-tour="bud-add"><div className="card-head"><h2>Записать</h2><button className="btn-accent" onClick={() => setSheet('cats')}><Icon name="palette" />Категории</button></div>
        <EntryForm day={d} cur={cur} cats={cats} hidden={hidden} onNewCat={kind => editCat(null, kind)} onDone={done} /></section>
      <section className="wc span7" data-tour="bud-list"><div className="card-head"><h2>{isToday ? 'Сегодня' : human(d)}</h2>{ops.length > 0 && <span className="count">{ops.length} {plural(ops.length, 'запись', 'записи', 'записей')}</span>}</div>
        {ops.length ? <ul className="m-list">{ops.map((x: any) => { const c = catOf(cats, x.kind, x.category); return <li key={x.id} className="m-row">
          <span className="bc-ic sm" style={{ ['--dot' as string]: c.color }} aria-hidden="true">{c.icon}</span><button className="m-txt" onClick={() => setSheet({ entry: x })}><b>{x.note || c.name}</b><span>{x.note ? c.name : ''}{x.note && x.time ? ' · ' : ''}{x.time ?? ''}</span></button>
          <b className={`m-sum ${x.kind === 'in' ? 'in' : ''} ${mb}`}>{x.kind === 'in' ? '+' : '−'}{money(x.amount, cur)}</b>
          <button className="ico" onClick={() => setSheet({ entry: x })} aria-label="Изменить"><Icon name="edit" /></button><button className="ico del" onClick={() => remove(x, x.note || c.name)} aria-label="Удалить">×</button></li>; })}</ul>
          : <p className="card-note">{isToday ? 'Сегодня трат ещё нет.' : 'В этот день записей нет.'}</p>}
      </section>
      <section className="wc span7"><div className="card-head"><h2>По дням</h2></div>
        <div className={mb}><Bars rows={o.days.map((x: any) => ({ label: String(+x.day.slice(8, 10)), v: x.spent, hint: hidden ? human(x.day) : `${human(x.day)}: ${money(x.spent, cur)}`, color: x.spent > o.base * 1.5 ? 'var(--bad)' : null }))} color="var(--money)" target={o.base} unit={cur} every={5} /></div>
        <p className="card-note">Линия — ровный лимит <span className={mb}>{money(o.base, cur)}</span> в день. В среднем тратишь <span className={mb}>{money(o.avgPerDay, cur)}</span> в день.</p></section>
      <section className="wc span5" data-tour="bud-cats"><div className="card-head"><h2>Куда уходят деньги</h2></div>
        {o.byCat.length ? <div className="macro-wrap"><Donut parts={o.byCat.map((x: any) => ({ name: x.name, v: x.sum, color: x.color }))} center={<><b className={mb}>{money(o.spent, cur)}</b><small>за месяц</small></>} />
          <ul className="macro-list">{o.byCat.map((x: any) => <li key={x.key}><i style={{ background: x.color }} /><span>{x.icon ? `${x.icon} ` : ''}{x.name}</span><b className={mb}>{money(x.sum, cur)}</b><em className={mb}>{Math.round(x.sum / o.spent * 100)}%</em></li>)}</ul></div>
          : <p className="card-note">Траты за месяц появятся здесь.</p>}</section>
    </div>
    <Sheet open={!!sheet} onClose={() => { setSheet(null); setBack(null); }} title={title}>
      {sheet === 'settings' && <Setup s={o.settings} onDone={done} />}
      {sheet === 'cats' && <CatManager cats={cats} onEdit={(c, kind) => editCat(c, kind, 'cats')} />}
      {sheet && typeof sheet === 'object' && 'entry' in sheet && <EntryForm day={sheet.entry.day} cur={cur} entry={sheet.entry} cats={cats} hidden={hidden} onNewCat={() => {}} onDone={done} />}
      {sheet && typeof sheet === 'object' && 'cat' in sheet && pal && <CatEditor key={sheet.cat?.id ?? `new-${sheet.kind}`} cat={sheet.cat} kind={sheet.kind} icons={pal.icons} colors={pal.colors} onDone={catDone} />}
      {sheet && typeof sheet === 'object' && 'rec' in sheet && <RecForm key={sheet.rec?.id ?? 'new'} rec={sheet.rec} cats={cats} cur={cur} onNewCat={() => editCat(null, 'out', sheet)} onDone={done} />}
    </Sheet>
  </div>;
}
