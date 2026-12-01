/**
 * «Еда» — одна страница: сверху день (дата, одна кнопка «Добавить», кольцо КБЖУ, записи по приёмам пищи, напитки),
 * ниже — анализ (Pro): большой график по дням (неделя / месяц / полгода, ряды включаются чипами, норма — посередине),
 * средние за период против нормы, что выбивается, баланс БЖУ, когда ешь и главные источники калорий.
 */
import { can } from '../lib/features';
import { useCallback, useEffect, useRef, useState } from 'react';
import { addDays, parseDay } from '@bortjournal/core';
import { api, ApiError, type Drink, type FoodDay, type Meal, type Subscription } from '../lib/api';
import { fmt, fmt1, plural, WDF } from '../lib/format';
import { judge, judgeCaf, judgeNut, judgeWater, type Verdict } from '../lib/judge';
import { buzz, useCountUp } from '../lib/motion';
import { Donut, HBars, human } from '../components/Charts';
import { FoodChart, FoodTable, normOf, SER, serOf, val, type FoodSeries, type SKey } from '../components/FoodChart';
import { Icon } from '../components/Icon';
import { HelpButton } from '../components/HelpButton';
import { useToast } from '../components/Toasts';
import '../styles/food.css';

const SLOTS: Array<[string, string]> = [['breakfast', 'Завтрак'], ['lunch', 'Обед'], ['dinner', 'Ужин'], ['snack', 'Перекусы']];
// завтрак 5–11, обед 11–16, ужин 18–22, остальное — перекус (как в старом журнале)
const slotOf = (m: { slot: string | null; time: string | null }) => {
  if (m.slot && SLOTS.some(s => s[0] === m.slot)) return m.slot;
  const t = m.time ? +m.time.slice(0, 2) * 60 + +m.time.slice(3) : null;
  return t === null ? 'snack' : t >= 300 && t < 660 ? 'breakfast' : t >= 660 && t < 960 ? 'lunch' : t >= 1080 && t < 1320 ? 'dinner' : 'snack';
};
const MON = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
/** запомнить период графика — только в этом браузере; нет хранилища — живём без него */
const recall = <T,>(k: string): T | null => { try { const s = localStorage.getItem(k); return s ? JSON.parse(s) as T : null; } catch { return null; } };
const remember = <T,>(k: string, v: T): T => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* приватное окно — не страшно */ } return v; };

export const Chip = ({ v }: { v: Verdict }) => <span className={`st st-${v.lvl}`}><i aria-hidden="true">{v.icon}</i>{v.text}</span>;

/* ---------------- кольцо КБЖУ: круг из трёх третей, каждая заполняется к своей норме ---------------- */
const MAC: Array<['protein' | 'fat' | 'carbs', string, string]> = [['protein', 'Белки', 'var(--c-prot)'], ['fat', 'Жиры', 'var(--c-fat)'], ['carbs', 'Углеводы', 'var(--c-carb)']];
function MacroRing({ v, n, size, sw, kcalPct }: { v: Record<string, number>; n: Record<string, number>; size: number; sw: number; kcalPct: number }) {
  const r = (size - sw) / 2, C = 2 * Math.PI * r, gap = 10, seg = C * (120 - gap) / 360;
  return <span className="fring" style={{ width: size, height: size }}>
    <svg viewBox={`0 0 ${size} ${size}`} aria-hidden="true">{MAC.map(([k, , c], i) => {
      const t = `rotate(${-90 + i * 120 + gap / 2} ${size / 2} ${size / 2})`, p = n[k] ? Math.min(1, v[k]! / n[k]!) : 0;
      return <g key={k} transform={t}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={c} strokeOpacity={0.18} strokeWidth={sw} strokeLinecap="round" strokeDasharray={`${seg} ${C}`} />
        {p > 0 && <circle className="fring-fg" cx={size / 2} cy={size / 2} r={r} fill="none" stroke={c} strokeWidth={sw} strokeLinecap="round" strokeDasharray={`${Math.max(0.5, seg * p)} ${C}`} />}
      </g>; })}</svg>
    <em><b>{kcalPct}%</b><small>ккал</small></em>
  </span>;
}
/** нормы БЖУ: из настроек, а если не заданы — как на сервере: 25% белки, 28% жиры, остальное углеводы */
const macroNorm = (n: { kcal: number; protein: number; fat: number; carbs: number }) => {
  const protein = n.protein || Math.round(n.kcal * 0.25 / 4), fat = n.fat || Math.round(n.kcal * 0.28 / 9);
  return { protein, fat, carbs: n.carbs || Math.max(0, Math.round((n.kcal - protein * 4 - fat * 9) / 4)) };
};
/** маленькая полоска «значение / норма» для клетчатки, сахара, соли, воды, кофеина */
function Mini({ name, color, v, norm, unit, f, verdict }: { name: string; color: string; v: number; norm: number; unit: string; f: (n: number) => string; verdict: Verdict }) {
  const p = norm ? Math.min(1, v / norm) : 0;
  return <div className="fmini" style={{ ['--c' as string]: color }}>
    <div className="fmini-top"><span><i />{name}</span><b>{f(v)}<small> / {f(norm)} {unit}</small></b></div>
    <span className="fmini-bar"><i style={{ width: `${p * 100}%` }} /></span>
    <span className={`fmini-st st-${verdict.lvl}`}>{verdict.text}</span>
  </div>;
}

/* ---------------- одна кнопка «Добавить» и выбор способа ---------------- */
function AddButton({ sub, onPick }: { sub: Subscription; onPick: (how: 'photo' | 'text' | 'template' | 'manual') => void }) {
  const [open, setOpen] = useState(false), wrap = useRef<HTMLDivElement>(null), first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    first.current?.focus();
    const out = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); wrap.current?.querySelector<HTMLButtonElement>('.fadd')?.focus(); } };
    document.addEventListener('pointerdown', out); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', out); document.removeEventListener('keydown', esc); };
  }, [open]);
  const pro = can(sub, 'food');
  const ITEMS: Array<['photo' | 'text' | 'template' | 'manual', string, string, string, boolean]> = [
    ['photo', 'camera', 'Фото', 'ИИ разберёт тарелку и посчитает', !pro],
    ['text', 'edit', 'Описать словами', '«гречка 200 г, грудка» — ИИ посчитает', !pro],
    ['template', 'star', 'Шаблон', 'твои блюда и справочник продуктов', !pro],
    ['manual', 'plus', 'Вручную', 'название и калории, БЖУ по желанию', false]];
  const pick = (k: typeof ITEMS[number][0]) => { setOpen(false); buzz(6); onPick(k); };
  return <div className="fadd-wrap" ref={wrap} data-tour="food-add">
    <button type="button" className={`fadd ${open ? 'on' : ''}`} aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen(o => !o); buzz(6); }}>
      <span className="fadd-plus"><Icon name="plus" /></span>Добавить<Icon name="chev" className="ic fadd-caret" />
    </button>
    {open && <div className="fadd-menu" role="menu" aria-label="Как записать еду">
      {ITEMS.map(([k, ic, title, hint, lock], i) => <button key={k} ref={i === 0 ? first : undefined} type="button" role="menuitem" className={`fadd-it fa-${k}`} onClick={() => pick(k)}
        onKeyDown={e => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const bs = [...(wrap.current?.querySelectorAll<HTMLButtonElement>('.fadd-it') ?? [])]; bs[(i + (e.key === 'ArrowDown' ? 1 : bs.length - 1)) % bs.length]?.focus(); } }}>
        <span className="fadd-ic"><Icon name={ic} /></span><span className="mid"><b>{title}</b><small>{hint}</small></span>{lock && <span className="lock">PRO</span>}
      </button>)}
    </div>}
  </div>;
}

/* ---------------- день ---------------- */
function DayView({ day, today, sub, version, wide, extra, onAddDrink, onMeal, onDrink, onPro, onChanged }: {
  day: string; today: string; sub: Subscription; version: number; wide: boolean; extra: any;
  onAddDrink: () => void; onMeal: (m: Meal) => void; onDrink: (d: Drink) => void; onPro: (what: string) => void; onChanged: () => void;
}) {
  const toast = useToast(), [d, setD] = useState<FoodDay | null>(null), [norm, setNorm] = useState<any>(null);
  const hidden = useRef(new Set<string>()), [, force] = useState(0);
  const shownKcal = useCountUp(d?.totals.kcal ?? 0);
  const load = useCallback(async () => {
    try {
      const [f, t] = await Promise.all([api<FoodDay>(`/api/food/day?day=${day}`), api<any>(`/api/today?day=${day}`)]);
      setD(f); setNorm(t.parts.food?.norm ?? null);
    } catch { /* сеть — оставим прошлое */ }
  }, [day]);
  useEffect(() => { load(); }, [load, version]);
  const live = day === today;
  if (!d || !norm) return <div className="wgrid"><div className="skel span12" style={{ height: 230 }} /><div className="skel span12" style={{ height: 240 }} /></div>;

  // удаление: сразу с экрана, на сервер — через 5 секунд, если не вернули
  const remove = (id: string, title: string) => {
    hidden.current.add(id); force(x => x + 1); buzz(14);
    const tm = setTimeout(async () => { try { await api(`/api/food/entries/${id}`, { method: 'DELETE' }); onChanged(); await load(); } catch (e) { toast(e instanceof ApiError ? e.message : 'Не получилось удалить', { err: true }); } finally { hidden.current.delete(id); force(x => x + 1); } }, 5000);
    toast(`«${title}» удалено`, { undo: () => { clearTimeout(tm); hidden.current.delete(id); force(x => x + 1); } });
  };
  const water = async (ml: number) => {
    buzz([8, 40, 8]);
    try { await api('/api/food/drinks', { method: 'POST', body: { day, time: live ? undefined : '12:00', type: 'water', ml } }); toast(`+${ml} мл воды`); onChanged(); load(); } catch (e) { toast(e instanceof ApiError ? e.message : 'Не получилось', { err: true }); }
  };

  const meals = d.meals.filter(m => !hidden.current.has(m.id)), drinks = d.drinks.filter(x => !hidden.current.has(x.id));
  const t = d.totals, st = judge('kcal', t.kcal, norm.kcal, live), mn = macroNorm(norm), mv = { protein: t.protein, fat: t.fat, carbs: t.carbs };
  const kcalPct = norm.kcal ? Math.round(t.kcal / norm.kcal * 100) : 0, left = norm.kcal - t.kcal;
  // клетчатка, сахар, соль, кофеин — из анализа (Pro) за этот же день
  const x = extra?.day === day ? extra : null, nn = x?.nutNorms, xt = x?.totals;
  return <div className="wgrid">
    <section className="wc span12 fsum" data-tour="food-sum">
      <div className="card-head"><h2>{live ? 'КБЖУ за сегодня' : `КБЖУ · ${human(day)}`}</h2>{st.lvl !== 'info' && <Chip v={st} />}</div>
      <div className="fsum-row">
        <MacroRing v={mv} n={mn} size={wide ? 168 : 124} sw={wide ? 15 : 12} kcalPct={kcalPct} />
        <div className="fsum-head">
          <div className="fsum-k"><b>{fmt(shownKcal)}</b><span>/ {fmt(norm.kcal)} ккал</span></div>
          <p className="fsum-left">{!t.kcal ? (live ? 'Сегодня ещё ничего не записано' : 'За этот день записей нет') : left >= 0 ? <>{live ? 'Осталось' : 'Не добрано'} <b>{fmt(left)} ккал</b></> : <>Сверх нормы <b>{fmt(-left)} ккал</b></>}</p>
          {!!t.draft?.kcal && <small className="summary-draft">в т. ч. {fmt(t.draft.kcal)} ккал по фото — ждут подтверждения</small>}
        </div>
          <ul className="fmac">{MAC.map(([k, name, c]) => { const v = mv[k], nk = mn[k], r = nk ? v / nk : 0, rest = nk - v;
            return <li key={k} style={{ ['--c' as string]: c }}>
              <span className="fmac-n"><i />{name}</span>
              <span className="fmac-v"><b>{fmt(v)}</b> / {fmt(nk)} г</span>
              <span className="fmac-bar" aria-hidden="true"><i style={{ width: `${Math.min(100, r * 100)}%` }} /></span>
              <span className={`fmac-r ${r > 1.15 ? 'over' : ''}`}>{!v ? '—' : rest > 0.5 ? `ещё ${fmt(rest)} г` : rest < -0.5 ? `+${fmt(-rest)} г` : 'ровно'}</span>
            </li>; })}</ul>
      </div>
      <div className="fminis">
        <Mini name="Вода" color="var(--c-water)" v={t.waterMl / 1000} norm={norm.water / 1000} unit="л" f={fmt1} verdict={judgeWater(t.waterMl, norm.water, live)} />
        {xt && nn ? <>
          <Mini name="Клетчатка" color="var(--c-fiber)" v={xt.fiber} norm={nn.fiber} unit="г" f={fmt1} verdict={xt.nutMeals ? judgeNut('fiber', xt.fiber, nn.fiber, live) : { lvl: 'info', icon: '•', text: 'нет данных' }} />
          <Mini name="Сахар" color="var(--c-sugar)" v={xt.sugar} norm={nn.sugar} unit="г" f={fmt} verdict={xt.nut ? judgeNut('sugar', xt.sugar, nn.sugar, live) : { lvl: 'info', icon: '•', text: 'нет данных' }} />
          <Mini name="Соль" color="var(--c-salt)" v={xt.salt} norm={nn.salt} unit="г" f={fmt1} verdict={xt.nutMeals ? judgeNut('salt', xt.salt, nn.salt, live) : { lvl: 'info', icon: '•', text: 'нет данных' }} />
          <Mini name="Кофеин" color="var(--c-caf)" v={xt.caffeine} norm={x.cafMax} unit="мг" f={fmt} verdict={judgeCaf(xt.caffeine, x.cafMax)} />
        </> : !can(sub, 'food') && <button type="button" className="link-btn fminis-pro" onClick={() => onPro('Анализ еды')}>Клетчатка, сахар, соль и кофеин за день<span className="lock">PRO</span></button>}
      </div>
    </section>
    <section className="wc span12" data-tour="food-list">
      <div className="card-head"><h2>{live ? 'Записи за сегодня' : `Записи за ${human(day)}`}</h2></div>
      {SLOTS.map(([k, name]) => { const items = meals.filter(m => slotOf(m) === k); if (!items.length) return null; return <div className="slot" key={k}>
        <div className="slot-head"><b>{name}</b><span className="slot-kcal">{fmt(items.reduce((a, m) => a + m.kcal, 0))} ккал</span></div>
        <div className="list">{items.map(m => <div className="item" key={m.id}>
          <span className="item-time">{m.time ?? ''}</span>
          <button className="item-main" onClick={() => onMeal(m)}><b>{m.name}</b><small>Б {fmt1(m.protein)} · Ж {fmt1(m.fat)} · У {fmt1(m.carbs)}{m.source === 'photo' ? ' · по фото' : m.source === 'text' ? ' · по описанию' : ''}</small></button>
          <span className="item-k"><b>{fmt(m.kcal)}</b><small>ккал</small></span>
          <button className="ico" onClick={() => onMeal(m)} aria-label="Изменить"><Icon name="edit" /></button>
          <button className="ico del" onClick={() => remove(m.id, m.name)} aria-label="Удалить">×</button>
        </div>)}</div>
      </div>; })}
      {!meals.length && <p className="card-note">{live ? 'Еды сегодня ещё нет — нажми «Добавить» вверху: фото, пара слов, шаблон или вручную.' : 'Еды за этот день нет.'}</p>}
      <div className="slot slot-drinks">
        <div className="slot-head"><b>Напитки</b>{drinks.length > 0 && <span className="slot-kcal">{fmt1(t.waterMl / 1000)} л воды{drinks.some(x => x.kcal) ? ` · ${fmt(drinks.reduce((a, x) => a + x.kcal, 0))} ккал` : ''}</span>}
          <span className="slot-quick" data-tour="food-water"><button className="slot-btn" onClick={() => water(250)}><Icon name="plus" />Вода 250</button><button className="slot-btn" onClick={() => water(500)}><Icon name="plus" />500</button><button className="slot-btn" onClick={onAddDrink}><Icon name="plus" />Напиток</button></span></div>
        {drinks.length > 0 && <div className="drinks-list">{drinks.map(x => <span className="drink-chip" key={x.id}><i />{x.time && <em>{x.time}</em>}<button onClick={() => onDrink(x)}><b>{x.title}</b> {fmt(x.ml)} мл</button><button className="ico del" onClick={() => remove(x.id, x.title)} aria-label="Удалить">×</button></span>)}</div>}
      </div>
    </section>
  </div>;
}

/* ---------------- анализ: сводка периода ---------------- */
type Tone = 'good' | 'warn' | 'bad' | 'info';
const verdictOf = (k: SKey, v: number, n: number): Verdict =>
  k === 'kcal' || k === 'protein' || k === 'fat' || k === 'carbs' ? judge(k, v, n, false)
    : k === 'fiber' || k === 'sugar' || k === 'salt' ? judgeNut(k, v, n, false) : k === 'water' ? judgeWater(v, n, false) : judgeCaf(v, n);
/** средние за период против нормы и что выбивается: дни с записями, без сегодняшнего (он ещё идёт) */
function summarize(s: FoodSeries) {
  const done = s.days.filter(d => d.logged && d.day !== s.today), past = s.days.filter(d => d.day < s.today).length;
  const rows = SER.map(def => {
    const vs = done.map(d => ({ d, v: val(d, def.k) })).filter((p): p is { d: typeof p.d; v: number } => p.v !== null), nn = normOf(s, def.k);
    const avg = vs.length ? vs.reduce((a, p) => a + p.v, 0) / vs.length : null;
    return { def, vs, n: nn.n, real: nn.real, avg };
  }).filter(r => r.avg !== null);
  const notes: Array<{ tone: Tone; text: string; day?: string }> = [];
  const K = rows.find(r => r.def.k === 'kcal');
  if (!done.length) return { rows, notes, done: 0 };
  notes.push({ tone: 'info', text: `Записи есть в ${done.length} из ${past} ${plural(past, 'дня', 'дней', 'дней')}.` });
  if (K && K.vs.length) {
    const good = K.vs.filter(p => judge('kcal', p.v, K.n, false).lvl === 'good').length;
    notes.push({ tone: good / K.vs.length >= 0.6 ? 'good' : 'warn', text: `Калории в норме — ${good} из ${K.vs.length} ${plural(K.vs.length, 'дня', 'дней', 'дней')}.` });
    if (K.vs.length >= 3) {
      const by = K.vs.slice().sort((a, b) => Math.abs(a.v - K.n) - Math.abs(b.v - K.n)), best = by[0]!, worst = by.at(-1)!;
      notes.push({ tone: 'good', text: `Ближе всего к норме — ${human(best.d.day)}: ${fmt(best.v)} ккал.`, day: best.d.day });
      notes.push({ tone: 'warn', text: `Дальше всего — ${human(worst.d.day)}: ${fmt(worst.v)} ккал (${worst.v > K.n ? '+' : '−'}${fmt(Math.abs(worst.v - K.n))}).`, day: worst.d.day });
    }
    if (K.vs.length >= 10) {
      const h = Math.floor(K.vs.length / 2), a1 = K.vs.slice(0, h).reduce((a, p) => a + p.v, 0) / h, a2 = K.vs.slice(h).reduce((a, p) => a + p.v, 0) / (K.vs.length - h);
      if (Math.abs(a2 - a1) / a1 > 0.07) notes.push({ tone: 'info', text: `Калории ${a2 > a1 ? 'растут' : 'снижаются'}: в первой половине периода ${fmt(a1)}, во второй ${fmt(a2)} ккал в среднем.` });
    }
  }
  // постоянно не хватает (белок, клетчатка, вода) или постоянно сверх (сахар, соль, кофеин, калории)
  for (const r of rows) {
    if (!r.real || r.vs.length < 3) continue;
    const short = r.vs.filter(p => p.v < r.n * 0.8).length, over = r.vs.filter(p => p.v > r.n * (r.def.kind === 'max' ? 1 : 1.1)).length, all = r.vs.length;
    const of = `${all} ${plural(all, 'дня', 'дней', 'дней')}`;
    if (r.def.kind === 'min' && short / all >= 0.6) notes.push({ tone: 'bad', text: `${r.def.name}: не хватает в ${short} из ${of} — в среднем ${r.def.f(r.avg!)} из ${r.def.f(r.n)} ${r.def.unit}.` });
    else if (r.def.kind !== 'min' && over / all >= 0.5) notes.push({ tone: 'bad', text: `${r.def.name}: выше ${r.def.kind === 'max' ? 'предела' : 'нормы'} в ${over} из ${of} — в среднем ${r.def.f(r.avg!)} при ${r.def.kind === 'max' ? 'пределе' : 'норме'} ${r.def.f(r.n)} ${r.def.unit}.` });
  }
  if (!notes.some(n => n.tone === 'bad')) notes.push({ tone: 'good', text: 'Постоянных недоборов и переборов не видно — так держать.' });
  return { rows, notes, done: done.length };
}

const RANGES: Array<[string, string, number]> = [['week', 'Неделя', 7], ['month', 'Месяц', 30], ['half', '6 месяцев', 183]];
const RNAME: Record<string, string> = { week: 'неделю', month: 'месяц', half: 'полгода' };
function Analysis({ today, day, a, version, onDay }: { today: string; day: string; a: any; version: number; onDay: (d: string) => void }) {
  const [range, setRange] = useState<string>(() => recall<string>('food-range') ?? 'month');
  const [sel, setSel] = useState<SKey[]>(['kcal']); // по умолчанию — только калории
  const [data, setData] = useState<FoodSeries | null>(null), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  useEffect(() => {
    const len = RANGES.find(r => r[0] === range)![2]; setBusy(true); setErr('');
    api<FoodSeries>(`/api/food/series?from=${addDays(today, -(len - 1))}&to=${today}`).then(setData, e => setErr(e instanceof ApiError ? e.message : 'Не получилось загрузить')).finally(() => setBusy(false));
  }, [range, today, version]);
  const toggle = (k: SKey) => { buzz(6); setSel(s => s.includes(k) ? (s.length > 1 ? s.filter(x => x !== k) : s) : [...s, k]); };
  const sum = data ? summarize(data) : null;
  const has = (k: SKey) => !!data?.days.some(d => val(d, k) !== null);
  const SPLIT: Record<string, [string, string]> = { protein: ['Белки', 'var(--c-prot)'], fat: ['Жиры', 'var(--c-fat)'], carbs: ['Углеводы', 'var(--c-carb)'] };
  const TIME_C = ['#F2B48C', '#E3874F', '#B9531F', '#7A2A17'];
  const noNorm = data ? sel.filter(k => !normOf(data, k).real) : [];
  return <section className="fan" aria-labelledby="fan-h" data-tour="food-an">
    <div className="fan-head">
      <div><h2 id="fan-h">Анализ</h2><p>Как ты ешь за {RNAME[range]}: калории и всё остальное против нормы</p></div>
      <div className="seg-tabs" role="group" aria-label="Период">{RANGES.map(([k, name]) => <button key={k} type="button" aria-pressed={range === k} className={range === k ? 'on' : ''} onClick={() => { setRange(remember('food-range', k)); buzz(6); }}>{name}</button>)}</div>
    </div>
    {err && <p className="form-err">{err}</p>}
    <div className="wgrid">
      <section className="wc span12 fch-card">
        <div className="fch-chips" role="group" aria-label="Что показать на графике">{SER.map(s => { const on = sel.includes(s.k);
          return <button key={s.k} type="button" aria-pressed={on} className={`fchip ${on ? 'on' : ''} ${s.k === 'kcal' ? 'k' : ''} ${data && !has(s.k) ? 'empty' : ''}`} style={{ ['--c' as string]: s.color }} onClick={() => toggle(s.k)} title={data && !has(s.k) ? 'За этот период данных нет' : undefined}>
            <i aria-hidden="true" />{s.name}{data && !has(s.k) && <small>нет данных</small>}</button>; })}</div>
        {data ? <FoodChart data={data} sel={sel} onDay={onDay} busy={busy} /> : <div className="skel" style={{ height: 300 }} />}
        <p className="card-note fch-note">Каждая линия — в своём масштабе: <b>середина — её норма</b>, верх — двойная норма. Шкала слева — {serOf(sel[0] ?? 'kcal').name.toLowerCase()}, остальное — при наведении на день.
          {noNorm.length > 0 && ` У ряда «${noNorm.map(k => serOf(k).name).join('», «')}» нормы нет — масштаб по максимуму за период.`} Клетчатка, сахар и соль известны для еды по фото и описанию.</p>
        {data && <FoodTable data={data} sel={sel} />}
      </section>
      {sum && <section className="wc span7">
        <div className="card-head"><h2>В среднем за {RNAME[range]}</h2>{sum.done > 0 && <span className="count">{sum.done} {plural(sum.done, 'день', 'дня', 'дней')} с записями</span>}</div>
        {sum.rows.length ? <div className="favg">{sum.rows.map(r => { const p = r.avg! / r.n;
          return <div key={r.def.k} className="favg-r" style={{ ['--c' as string]: r.def.color }}>
            <span className="favg-n"><i />{r.def.name}</span>
            <span className="favg-v"><b>{r.def.f(r.avg!)}</b>{r.real ? ` / ${r.def.f(r.n)}` : ''} {r.def.unit}</span>
            {/* полоса до двойной нормы, отметка — норма посередине, как на графике */}
            <span className="favg-bar" aria-hidden="true"><i style={{ width: `${Math.min(100, p / 2 * 100)}%` }} /><em /></span>
            {r.real ? <Chip v={verdictOf(r.def.k, r.avg!, r.n)} /> : <span />}
          </div>; })}</div> : <p className="card-note">За этот период завершённых дней с записями нет.</p>}
      </section>}
      {sum && <section className="wc span5">
        <div className="card-head"><h2>Что видно</h2></div>
        {sum.notes.length ? <ul className="fnotes">{sum.notes.map(n => <li key={n.text} className={`t-${n.tone}`}>{n.day ? <button type="button" className="fnote-day" onClick={() => onDay(n.day!)}>{n.text}<Icon name="chev" /></button> : n.text}</li>)}</ul>
          : <p className="card-note">Появится, когда за период будут дни с записями.</p>}
      </section>}
      {a && <section className="wc span6">
        <div className="card-head"><h2>Баланс БЖУ · {a.live ? 'сегодня' : human(a.day)}</h2></div>
        {a.split ? <div className="split">
          <Donut parts={a.split.map((s: any) => ({ name: SPLIT[s.key]![0], v: s.kcal, color: SPLIT[s.key]![1] }))} size={150} center={<><b>{fmt(a.split.reduce((x: number, s: any) => x + s.kcal, 0))}</b><small>ккал из БЖУ</small></>} />
          <div className="split-rows">{a.split.map((s: any) => { const [lo, hi] = s.range, v: Verdict = s.pct < lo ? { lvl: 'low', icon: '▼', text: `ниже нормы ${lo}–${hi}%` } : s.pct > hi ? { lvl: 'warn', icon: '▲', text: `выше нормы ${lo}–${hi}%` } : { lvl: 'good', icon: '✓', text: `норма ${lo}–${hi}%` };
            return <div className="split-row" key={s.key}><span className="split-name"><i style={{ background: SPLIT[s.key]![1] }} />{SPLIT[s.key]![0]}</span>
              <span className="split-bar"><span className="split-band" style={{ left: `${lo}%`, width: `${hi - lo}%` }} /><span className="split-mark" style={{ left: `${Math.min(100, s.pct)}%`, background: SPLIT[s.key]![1] }} /></span><b className="split-pct">{s.pct}%</b><Chip v={v} /></div>; })}
            <p className="card-note">Полоса — здоровый диапазон доли калорий (AMDR), точка — выбранный день.</p>
            {a.goal === 'lose' && a.split[0].pct > 25 && <p className="card-note">На похудении белка больше обычного — это нормально: он сохраняет мышцы.</p>}
          </div></div> : <p className="card-note">Запиши еду с БЖУ за {a.live ? 'сегодня' : human(a.day)} — и здесь появится баланс.</p>}
      </section>}
      {a && <section className="wc span6">
        <div className="card-head"><h2>Когда ешь · 7 дней</h2></div>
        {a.timing ? <div className="split">
          <Donut parts={a.timing.slots.map((s: any, i: number) => ({ name: s.name, v: s.pct, color: TIME_C[i]! }))} size={150} center={<><b>{a.timing.days} {plural(a.timing.days, 'день', 'дня', 'дней')}</b><small>с записями</small></>} />
          <div className="split-rows">{a.timing.slots.map((s: any, i: number) => <div className="split-row slim" key={s.key}><span className="split-name"><i style={{ background: TIME_C[i] }} />{s.name} <small>{s.hint}</small></span><b className="split-pct">{s.pct}%</b><span className="muted">{fmt(s.perDay)} ккал/день</span></div>)}
            {a.timing.days >= 3 && <Chip v={a.timing.late > 0.25 ? { lvl: 'warn', icon: '▲', text: `Поздно съедается ${Math.round(a.timing.late * 100)}% калорий — это мешает сну` } : { lvl: 'good', icon: '✓', text: 'Поздних калорий немного' }} />}
          </div></div> : <p className="card-note">Здесь будет видно, в какое время ты съедаешь больше всего. Время берётся из записей еды.</p>}
      </section>}
      {a?.report && <section className="wc span12">
        <div className="card-head"><h2>Источники калорий · 7 дней</h2></div>
        <div className="report-cols">
          <div><h3 className="sub-h">Главные источники</h3><HBars rows={a.report.top.map((x: any) => ({ label: x.name, v: x.pct, text: `${x.pct}%` }))} color="var(--c-kcal)" /></div>
          <div><h3 className="sub-h">Заметки</h3><ul className="goal-lines">{a.report.notes.map((n: string) => <li key={n}>{n.replace(/ — подсказки в «Чем закрыть норму»/, '')}</li>)}</ul></div>
        </div>
        <p className="card-note">За {a.report.days} {plural(a.report.days, 'день', 'дня', 'дней')} с записями из последних 7 (без сегодняшнего).</p>
      </section>}
    </div>
    {day !== today && <p className="card-note fan-foot">Баланс БЖУ — за {human(day)}; график и средние — по сегодня.</p>}
  </section>;
}

export function Food({ today, sub, version, wide, onAddMeal, onAddDrink, onMeal, onDrink, onPro, onChanged }: {
  today: string; sub: Subscription; version: number; wide: boolean;
  onAddMeal: (day: string) => void; onAddDrink: (day: string) => void; onMeal: (m: Meal) => void; onDrink: (d: Drink) => void; onPro: (what: string, day?: string) => void; onChanged: () => void;
}) {
  const [day, setDay] = useState(today), [a, setA] = useState<any>(null), top = useRef<HTMLDivElement>(null), pro = can(sub, 'food');
  useEffect(() => { setDay(today); }, [today]);
  // анализ выбранного дня (Pro): клетчатка, сахар, соль, кофеин в карточке дня и баланс БЖУ ниже
  useEffect(() => { if (!pro) { setA(null); return; } api<any>(`/api/food/analysis?day=${day}`).then(setA, () => setA(null)); }, [day, version, pro]);
  const dt = parseDay(day), off = Math.round((dt.getTime() - parseDay(today).getTime()) / 864e5);
  const rel = off === 0 ? 'сегодня' : off === -1 ? 'вчера' : off === 1 ? 'завтра' : '';
  const add = (how: 'photo' | 'text' | 'template' | 'manual') => how === 'manual' ? onAddMeal(day) : onPro(how === 'photo' ? 'Фото и описание еды' : how === 'text' ? 'Описание еды' : 'Поиск по базе продуктов', day);
  // из графика — к дню: экран наверх, к записям (scrollIntoView сдвинул бы и саму страницу)
  const openDay = (d: string) => { setDay(d); buzz(6); top.current?.closest('.screen')?.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); };
  return <div className={`day food-page2 ${wide ? '' : 'narrow'}`} ref={top}>
    <header className="fp-top">
      <div className="daytitle"><span className={off ? 'past' : ''}>{rel ? `${rel}, ` : ''}{dt.getUTCDate()} {MON[dt.getUTCMonth()]} · {WDF[dt.getUTCDay()]}</span><b>Еда</b></div>
      <HelpButton tour="food" />
      <div className="fp-ctrl">
        <div className="datenav" data-tour="food-date">
          <button onClick={() => setDay(addDays(day, -1))} aria-label="Предыдущий день"><Icon name="chevL" /></button>
          <button className={`cur ${off ? 'not-today' : ''}`} onClick={() => setDay(today)}>{rel || human(day)}{rel && wide ? ` · ${human(day)}` : ''}</button>
          <button onClick={() => setDay(addDays(day, 1))} disabled={day >= addDays(today, 7)} aria-label="Следующий день"><Icon name="chev" /></button>
        </div>
        <AddButton sub={sub} onPick={add} />
      </div>
    </header>
    <DayView day={day} today={today} sub={sub} version={version} wide={wide} extra={a} onAddDrink={() => onAddDrink(day)} onMeal={onMeal} onDrink={onDrink} onPro={w => onPro(w, day)} onChanged={onChanged} />
    {pro ? <Analysis today={today} day={day} a={a} version={version} onDay={openDay} />
      : <section className="fan" aria-labelledby="fan-h">
        <div className="fan-head"><div><h2 id="fan-h">Анализ</h2><p>График по дням за неделю, месяц и полгода: калории, БЖУ, клетчатка, сахар, соль, кофеин и вода против нормы</p></div></div>
        <button type="button" className="wc fan-lock" onClick={() => onPro('Анализ еды')}>
          <svg viewBox="0 0 320 90" aria-hidden="true" preserveAspectRatio="none"><line x1="0" x2="320" y1="45" y2="45" /><path d="M0,52 L40,38 L80,47 L120,30 L160,50 L200,41 L240,56 L280,36 L320,44" /></svg>
          <span><b>Открыть анализ</b><small>средние против нормы, лучшие и худшие дни, чего постоянно не хватает</small></span><span className="lock">PRO</span>
        </button>
      </section>}
  </div>;
}
