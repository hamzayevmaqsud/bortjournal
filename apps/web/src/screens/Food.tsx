/**
 * «Еда» — одна страница: сверху день (дата с календарём, одна кнопка «Добавить», кольцо КБЖУ, записи по приёмам пищи, напитки),
 * ниже — анализ (Pro): график по дням (неделя / месяц / полгода, калории и БЖУ на одном графике, у каждого норма пунктиром),
 * рекомендации по важности, неделя к неделе, средние против нормы, ровность и лучший день.
 */
import { can } from '../lib/features';
import { useCallback, useEffect, useRef, useState } from 'react';
import { addDays, parseDay } from '@bortjournal/core';
import { api, ApiError, type Drink, type FoodDay, type Meal, type Subscription } from '../lib/api';
import { fmt, fmt1, plural, WDF } from '../lib/format';
import { judge, judgeCaf, judgeNut, judgeWater, type Verdict } from '../lib/judge';
import { buzz, useCountUp } from '../lib/motion';
import { human } from '../components/Charts';
import { CHART_KEYS, estOf, FoodChart, FoodTable, isNut, normOf, SER, serOf, val, type FoodSeries, type SKey } from '../components/FoodChart';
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
/** записано только калориями (БЖУ не указали): в базе нули, показываем «—», а не «Б 0 · Ж 0 · У 0» */
export const noMacros = (m: { kcal: number; protein: number; fat: number; carbs: number }) => m.kcal > 0 && !m.protein && !m.fat && !m.carbs;
const macroNorm = (n: { kcal: number; protein: number; fat: number; carbs: number }) => {
  const protein = n.protein || Math.round(n.kcal * 0.25 / 4), fat = n.fat || Math.round(n.kcal * 0.28 / 9);
  return { protein, fat, carbs: n.carbs || Math.max(0, Math.round((n.kcal - protein * 4 - fat * 9) / 4)) };
};
/** маленькая полоска «значение / норма» для клетчатки, сахара, соли, воды, кофеина */
function Mini({ name, color, v, norm, unit, f, verdict, est }: { name: string; color: string; v: number; norm: number; unit: string; f: (n: number) => string; verdict: Verdict; est?: boolean }) {
  const p = norm ? Math.min(1, v / norm) : 0;
  return <div className="fmini" style={{ ['--c' as string]: color }}>
    <div className="fmini-top"><span><i />{name}</span><b title={est ? 'Часть блюд без этих данных — оценка по названию' : undefined}>{est ? '≈' : ''}{f(v)}<small> / {f(norm)} {unit}</small></b></div>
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
      {meals.some(noMacros) && <p className="fminis-est">{(n => `${n} ${plural(n, 'запись', 'записи', 'записей')} без БЖУ — в белках, жирах и углеводах не учтены`)(meals.filter(noMacros).length)}</p>}
      <div className="fminis">
        <Mini name="Вода" color="var(--c-water)" v={t.waterMl / 1000} norm={norm.water / 1000} unit="л" f={fmt1} verdict={judgeWater(t.waterMl, norm.water, live)} />
        {xt && nn ? <>
          <Mini name="Клетчатка" color="var(--c-fiber)" v={xt.fiber} norm={nn.fiber} unit="г" f={fmt1} est={!!xt.est?.fiber} verdict={xt.nutMeals ? judgeNut('fiber', xt.fiber, nn.fiber, live) : { lvl: 'info', icon: '•', text: 'нет записей' }} />
          <Mini name="Сахар" color="var(--c-sugar)" v={xt.sugar} norm={nn.sugar} unit="г" f={fmt} est={!!xt.est?.sugar} verdict={xt.nut ? judgeNut('sugar', xt.sugar, nn.sugar, live) : { lvl: 'info', icon: '•', text: 'нет записей' }} />
          <Mini name="Соль" color="var(--c-salt)" v={xt.salt} norm={nn.salt} unit="г" f={fmt1} est={!!xt.est?.salt} verdict={xt.nutMeals ? judgeNut('salt', xt.salt, nn.salt, live) : { lvl: 'info', icon: '•', text: 'нет записей' }} />
          <Mini name="Кофеин" color="var(--c-caf)" v={xt.caffeine} norm={x.cafMax} unit="мг" f={fmt} verdict={judgeCaf(xt.caffeine, x.cafMax)} />
          {(xt.est?.fiber || xt.est?.sugar || xt.est?.salt) ? <p className="fminis-est">≈ — у {xt.est.fiber === xt.nutMeals ? 'всех' : 'части'} записей нет клетчатки, сахара или соли: посчитано по похожим продуктам из справочника</p> : null}
        </> : !can(sub, 'food') && <button type="button" className="link-btn fminis-pro" onClick={() => onPro('Анализ еды')}>Клетчатка, сахар, соль и кофеин за день<span className="lock">PRO</span></button>}
      </div>
    </section>
    <section className="wc span12" data-tour="food-list">
      <div className="card-head"><h2>{live ? 'Записи за сегодня' : `Записи за ${human(day)}`}</h2></div>
      {SLOTS.map(([k, name]) => { const items = meals.filter(m => slotOf(m) === k); if (!items.length) return null; return <div className="slot" key={k}>
        <div className="slot-head"><b>{name}</b><span className="slot-kcal">{fmt(items.reduce((a, m) => a + m.kcal, 0))} ккал</span></div>
        <div className="list">{items.map(m => <div className="item" key={m.id}>
          <span className="item-time">{m.time ?? ''}</span>
          <button className="item-main" onClick={() => onMeal(m)}><b>{m.name}</b><small>{noMacros(m) ? 'Б — · Ж — · У —' : `Б ${fmt1(m.protein)} · Ж ${fmt1(m.fat)} · У ${fmt1(m.carbs)}`}{m.source === 'photo' ? ' · по фото' : m.source === 'text' ? ' · по описанию' : ''}</small></button>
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

/* ---------------- анализ: средние, рекомендации, неделя к неделе, лучший день ---------------- */
const verdictOf = (k: SKey, v: number, n: number): Verdict =>
  k === 'kcal' || k === 'protein' || k === 'fat' || k === 'carbs' ? judge(k, v, n, false)
    : k === 'fiber' || k === 'sugar' || k === 'salt' ? judgeNut(k, v, n, false) : k === 'water' ? judgeWater(v, n, false) : judgeCaf(v, n);
/** средние за период против нормы: дни с записями, без сегодняшнего (он ещё идёт) */
function summarize(s: FoodSeries) {
  const done = s.days.filter(d => d.logged && d.day !== s.today);
  const rows = SER.map(def => {
    const vs = done.map(d => ({ d, v: val(d, def.k) })).filter((p): p is { d: typeof p.d; v: number } => p.v !== null), nn = normOf(s, def.k);
    const avg = vs.length ? vs.reduce((a, p) => a + p.v, 0) / vs.length : null;
    return { def, n: nn.n, real: nn.real, avg, est: vs.some(p => estOf(p.d, def.k)) };
  }).filter(r => r.avg !== null);
  return { rows, done: done.length };
}
interface Advice { key: string; icon: string; tone: 'bad' | 'warn' | 'good' | 'info'; title: string; tip: string; why: string; day?: string }
interface WeekAvg { days: number; kcal: number; protein: number; fiber: number; sugar: number; water: number }
interface Insights {
  logged: number; advice: Advice[]; norms: Record<string, number>;
  consistency: { period: number; logged: number; kcal: number; protein: number; both: number; streak: number };
  best: { day: string; kcal: number; protein: number; fiber: number; why: string[]; meals: string[] } | null;
  weeks: { cur: WeekAvg; prev: WeekAvg } | null;
}
/** уровень калорий дня — как на сервере (kcalLevel): в норме 70–103% */
const kcalGood = (v: number, n: number) => v > 0 && v / n >= 0.7 && v / n <= 1.03;

/** неделя к неделе: стрелка — куда сдвинулось, цвет — ближе к норме стало или дальше */
function WeekRow({ k, cur, prev, norm }: { k: SKey; cur: number; prev: number; norm: number }) {
  const s = serOf(k), d = cur - prev, unit = k === 'water' ? 'л' : s.unit, f = (v: number) => s.f(v);
  const small = Math.abs(d) < (k === 'kcal' ? 40 : k === 'water' ? 100 : k === 'fiber' ? 1 : 3);
  const dist = (v: number) => s.kind === 'min' ? Math.max(0, norm - v) : s.kind === 'max' ? Math.max(0, v - norm) : Math.abs(v - norm);
  // оба значения в пределах нормы — сдвиг не хорош и не плох
  const better = dist(cur) < dist(prev), tone = small || dist(cur) === dist(prev) ? 'same' : better ? 'up' : 'down';
  return <div className={`fwk-r t-${tone}`} style={{ ['--c' as string]: s.color }}>
    <span className="fwk-n"><i />{s.name}</span>
    <span className="fwk-p">{f(prev)}</span>
    <span className="fwk-v"><b>{f(cur)}</b> {unit}</span>
    <span className="fwk-d" aria-label={small ? 'почти без изменений' : `${d > 0 ? 'больше' : 'меньше'} на ${f(Math.abs(d))} ${unit}, ${dist(cur) === dist(prev) ? 'в пределах нормы' : better ? 'ближе к норме' : 'дальше от нормы'}`}>
      {small ? '≈' : <>{d > 0 ? '↑' : '↓'} {f(Math.abs(d))}</>}</span>
  </div>;
}

const RANGES: Array<[string, string, number]> = [['week', 'Неделя', 7], ['month', 'Месяц', 30], ['half', '6 месяцев', 183]];
const RNAME: Record<string, string> = { week: 'неделю', month: 'месяц', half: 'полгода' };
const SEL0: SKey[] = ['kcal'];
function Analysis({ today, version, onDay }: { today: string; version: number; onDay: (d: string) => void }) {
  const [range, setRange] = useState<string>(() => recall<string>('food-range') ?? 'month');
  // выбранные ряды помним; пустой выбор тоже можно — тогда подсказка
  const [sel, setSel] = useState<SKey[]>(() => { const v = recall<SKey[]>('food-sel'); return Array.isArray(v) ? v.filter(k => CHART_KEYS.includes(k)) : SEL0; });
  const [data, setData] = useState<FoodSeries | null>(null), [ins, setIns] = useState<Insights | null>(null), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  useEffect(() => {
    const len = RANGES.find(r => r[0] === range)![2], q = `from=${addDays(today, -(len - 1))}&to=${today}`; setBusy(true); setErr('');
    Promise.all([api<FoodSeries>(`/api/food/series?${q}`).then(setData), api<Insights>(`/api/food/insights?${q}`).then(setIns, () => setIns(null))])
      .catch(e => setErr(e instanceof ApiError ? e.message : 'Не получилось загрузить')).finally(() => setBusy(false));
  }, [range, today, version]);
  const toggle = (k: SKey) => { buzz(6); setSel(s => remember('food-sel', s.includes(k) ? s.filter(x => x !== k) : [...s, k])); };
  const sum = data ? summarize(data) : null;
  const has = (k: SKey) => !!data?.days.some(d => val(d, k) !== null);
  const noNorm = data ? sel.filter(k => !normOf(data, k).real) : [];
  // ровность: квадратик на день периода (до месяца) — в норме калорий, записан, пусто
  const strip = data && range !== 'half' ? data.days.filter(d => d.day < today).map(d => ({ d: d.day, lvl: !d.logged || !(d.meals || d.kcal) ? 'none' : kcalGood(d.kcal, data.norms.kcal ?? 0) ? 'good' : 'off' })) : null;
  const c = ins?.consistency, b = ins?.best, wk = ins?.weeks, N = ins?.norms ?? {};
  return <section className="fan" aria-labelledby="fan-h" data-tour="food-an">
    <div className="fan-head">
      <div><h2 id="fan-h">Анализ</h2><p>Как ты ешь за {RNAME[range]}: каждый показатель против своей нормы и что с этим делать</p></div>
      <div className="seg-tabs" role="group" aria-label="Период">{RANGES.map(([k, name]) => <button key={k} type="button" aria-pressed={range === k} className={range === k ? 'on' : ''} onClick={() => { setRange(remember('food-range', k)); buzz(6); }}>{name}</button>)}</div>
    </div>
    {err && <p className="form-err">{err}</p>}
    <div className="wgrid">
      <section className="wc span12 fch-card">
        <div className="fch-chips" role="group" aria-label="Что показать на графике">{SER.filter(s => CHART_KEYS.includes(s.k)).map(s => { const on = sel.includes(s.k);
          return <button key={s.k} type="button" aria-pressed={on} className={`fchip ${on ? 'on' : ''} ${s.k === 'kcal' ? 'k' : ''} ${data && !has(s.k) ? 'empty' : ''}`} style={{ ['--c' as string]: s.color }} onClick={() => toggle(s.k)} title={data && !has(s.k) ? 'За этот период данных нет' : undefined}>
            <i aria-hidden="true" />{s.name}{data && !has(s.k) && <small>нет данных</small>}</button>; })}
          {sel.length > 1 && <button type="button" className="fchip-clear" onClick={() => { buzz(6); setSel(remember('food-sel', [])); }}>Снять все</button>}</div>
        {data ? <FoodChart data={data} sel={sel} onDay={onDay} busy={busy} /> : <div className="skel" style={{ height: 300 }} />}
        {sel.length > 0 && <p className="card-note fch-note">Калории — по левой шкале, белки, жиры и углеводы — по правой, в граммах. <b>Норма каждого — пунктир его цвета</b>; у калорий мягкая полоса — ±10% от нормы.
          {noNorm.length > 0 && ` У ряда «${noNorm.map(k => serOf(k).name).join('», «')}» нормы нет.`}{sel.some(isNut) && ' Клетчатка, сахар и соль — из фото, описания и справочника; где их нет, оценка по названию блюда (≈).'}</p>}
        {data && <FoodTable data={data} sel={sel} />}
      </section>

      <section className="wc span7 frec-card">
        <div className="card-head"><h2>Рекомендации</h2>{ins && ins.logged > 0 && <span className="count">за {ins.logged} {plural(ins.logged, 'день', 'дня', 'дней')}</span>}</div>
        {!ins ? <div className="skel" style={{ height: 180 }} /> : ins.advice.length ? <ol className="frec">{ins.advice.map(a => <li key={a.key} className={`t-${a.tone}`}>
          <span className="frec-ic" aria-hidden="true"><Icon name={a.icon} /></span>
          <div><b>{a.title}</b><p>{a.tip}</p>{a.why && <small>{a.why}</small>}</div>
        </li>)}</ol> : <p className="card-note">Советы появятся, когда за период будет хотя бы три дня с записями еды.</p>}
      </section>

      <section className="wc span5 fwk-card">
        <div className="card-head"><h2>Неделя к неделе</h2></div>
        {wk ? <>
          <div className="fwk-h" aria-hidden="true"><span /><span>прошлая</span><span>эта</span><span /></div>
          <div className="fwk">
            <WeekRow k="kcal" cur={wk.cur.kcal} prev={wk.prev.kcal} norm={N.kcal ?? 0} />
            <WeekRow k="protein" cur={wk.cur.protein} prev={wk.prev.protein} norm={N.protein ?? 0} />
            <WeekRow k="fiber" cur={wk.cur.fiber} prev={wk.prev.fiber} norm={N.fiber ?? 0} />
            <WeekRow k="sugar" cur={wk.cur.sugar} prev={wk.prev.sugar} norm={N.sugar ?? 0} />
            {wk.cur.water > 0 && <WeekRow k="water" cur={wk.cur.water} prev={wk.prev.water} norm={N.water ?? 0} />}
          </div>
          <p className="card-note">Средние за 7 завершённых дней против 7 до них. Зелёная стрелка — ближе к норме, красная — дальше.</p>
        </> : <p className="card-note">Нужно хотя бы по два дня с записями на этой и прошлой неделе.</p>}
      </section>

      {sum && <section className="wc span7">
        <div className="card-head"><h2>В среднем за {RNAME[range]}</h2>{sum.done > 0 && <span className="count">{sum.done} {plural(sum.done, 'день', 'дня', 'дней')}</span>}</div>
        {sum.rows.length ? <div className="favg">{sum.rows.map(r => { const p = r.avg! / r.n;
          return <div key={r.def.k} className="favg-r" style={{ ['--c' as string]: r.def.color }}>
            <span className="favg-n"><i />{r.def.name}</span>
            <span className="favg-v"><b>{r.est ? '≈' : ''}{r.def.f(r.avg!)}</b>{r.real ? ` / ${r.def.f(r.n)}` : ''} {r.def.unit}</span>
            {/* полоса до двойной нормы, отметка — норма посередине */}
            <span className="favg-bar" aria-hidden="true"><i style={{ width: `${Math.min(100, p / 2 * 100)}%` }} /><em /></span>
            {r.real ? <Chip v={verdictOf(r.def.k, r.avg!, r.n)} /> : <span />}
          </div>; })}</div> : <p className="card-note">За этот период завершённых дней с записями нет.</p>}
      </section>}

      {ins && c && <section className="wc span5 fbest-card">
        <div className="card-head"><h2>Ровность</h2>{c.logged > 0 && <span className="count">{Math.round(c.kcal / c.logged * 100)}% в норме</span>}</div>
        {c.logged ? <>
          <p className="fcons"><b>{c.kcal}</b> из {c.logged} {plural(c.logged, 'дня', 'дней', 'дней')} — калории в норме{N.protein ? <>, <b>{c.protein}</b> — белок добран</> : null}{c.streak >= 2 ? <>. Серия: <b>{c.streak} {plural(c.streak, 'день', 'дня', 'дней')}</b> подряд</> : '.'}</p>
          {strip && <div className="fstrip" role="img" aria-label={`По дням: ${strip.filter(x => x.lvl === 'good').length} в норме, ${strip.filter(x => x.lvl === 'off').length} вне нормы, ${strip.filter(x => x.lvl === 'none').length} без записей`}>
            {strip.map(x => <i key={x.d} className={`l-${x.lvl}`} title={`${human(x.d)}: ${x.lvl === 'good' ? 'в норме' : x.lvl === 'off' ? 'вне нормы' : 'нет записей'}`} />)}</div>}
          {strip && <div className="fstrip-key" aria-hidden="true"><span><i className="l-good" />в норме</span><span><i className="l-off" />вне нормы</span><span><i className="l-none" />нет записей</span></div>}
        </> : <p className="card-note">Пока нет завершённых дней с записями.</p>}
        {b && <div className="fbest">
          <h3 className="sub-h">Лучший день — {human(b.day)}</h3>
          <div className="fbest-why">{b.why.map(w => <span key={w} className="st st-good"><i aria-hidden="true">✓</i>{w}</span>)}</div>
          {b.meals.length > 0 && <p className="card-note">Ел: {b.meals.join(', ')}</p>}
          <button type="button" className="link-btn" onClick={() => onDay(b.day)}>Открыть день<Icon name="chev" /></button>
        </div>}
      </section>}
    </div>
  </section>;
}

/* ---------------- выбор дня: календарь месяца, точки — дни с записями ---------------- */
const MONN = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const monthAdd = (m: string, k: number) => { const [y, mm] = m.split('-').map(Number) as [number, number], d = new Date(Date.UTC(y, mm - 1 + k, 1)); return d.toISOString().slice(0, 7); };
function DatePick({ day, today, wide, label, onPick }: { day: string; today: string; wide: boolean; label: string; onPick: (d: string) => void }) {
  const [open, setOpen] = useState(false), [month, setMonth] = useState(day.slice(0, 7)), [focus, setFocus] = useState(day);
  const [marks, setMarks] = useState<Record<string, Set<string>>>({}), wrap = useRef<HTMLDivElement>(null), grid = useRef<HTMLDivElement>(null);
  const hoverT = useRef<number | undefined>(undefined), byHover = useRef(false), last = addDays(today, 7);
  useEffect(() => { if (!open) { setMonth(day.slice(0, 7)); setFocus(day); } }, [day, open]);
  // точки: дни с записями — по месяцу, один раз за открытие
  useEffect(() => {
    if (!open || marks[month]) return;
    api<{ days: string[] }>(`/api/food/days?month=${month}`).then(r => setMarks(m => ({ ...m, [month]: new Set(r.days) })), () => {});
  }, [open, month]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return;
    const out = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', out); return () => document.removeEventListener('pointerdown', out);
  }, [open]);
  // фокус — на выбранный день, и следом при ходьбе стрелками
  useEffect(() => { if (open && !byHover.current) grid.current?.querySelector<HTMLButtonElement>(`[data-day="${focus}"]`)?.focus(); }, [open, focus]);
  const close = (back = true) => { setOpen(false); byHover.current = false; if (back) wrap.current?.querySelector<HTMLButtonElement>('.cur')?.focus(); };
  const pick = (d: string) => { if (d > last) return; onPick(d); buzz(6); close(); };
  const go = (d: string) => { if (d > last) d = last; setFocus(d); setMonth(d.slice(0, 7)); byHover.current = false; };
  const key = (e: React.KeyboardEvent) => {
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (e.key in step) { e.preventDefault(); go(addDays(focus, step[e.key]!)); }
    else if (e.key === 'PageUp' || e.key === 'PageDown') { e.preventDefault(); const m = monthAdd(focus.slice(0, 7), e.key === 'PageUp' ? -1 : 1), dd = Math.min(+focus.slice(8), new Date(Date.UTC(+m.slice(0, 4), +m.slice(5), 0)).getUTCDate()); go(`${m}-${String(dd).padStart(2, '0')}`); }
    else if (e.key === 'Home') { e.preventDefault(); go(today); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
  };
  // наведение мышью открывает с задержкой и закрывает, если открыло наведение; касание и клик — переключают
  const enter = (e: React.PointerEvent) => { if (e.pointerType !== 'mouse' || open) return; clearTimeout(hoverT.current); hoverT.current = window.setTimeout(() => { byHover.current = true; setOpen(true); }, 260); };
  const leave = (e: React.PointerEvent) => { if (e.pointerType !== 'mouse') return; clearTimeout(hoverT.current); if (byHover.current) hoverT.current = window.setTimeout(() => { if (byHover.current) close(false); }, 320); };
  useEffect(() => () => clearTimeout(hoverT.current), []);

  const [y, m] = month.split('-').map(Number) as [number, number], len = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7, has = marks[month];
  const cells = Array.from({ length: len }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`), tabDay = focus.slice(0, 7) === month ? focus : cells[0];
  return <div className="fdp" ref={wrap} onPointerEnter={enter} onPointerLeave={leave}>
    <button type="button" className={`cur ${day !== today ? 'not-today' : ''} ${open ? 'on' : ''}`} aria-haspopup="dialog" aria-expanded={open}
      aria-label={`${label}. Выбрать день в календаре`} onClick={() => { clearTimeout(hoverT.current); if (open && byHover.current) { byHover.current = false; setFocus(day); grid.current?.querySelector<HTMLButtonElement>(`[data-day="${day}"]`)?.focus(); return; } setOpen(o => !o); byHover.current = false; buzz(6); }}>
      <Icon name="calendar" className="ic fdp-ic" />{wide || day !== today ? <span>{label}</span> : null}
    </button>
    {open && <div className="fdp-pop" role="dialog" aria-label="Выбор дня" onKeyDown={key} onPointerDown={() => { byHover.current = false; }}>
      <div className="fdp-head">
        <button type="button" onClick={() => setMonth(monthAdd(month, -1))} aria-label="Предыдущий месяц"><Icon name="chevL" /></button>
        <b aria-live="polite">{MONN[m - 1]} {y}</b>
        <button type="button" onClick={() => setMonth(monthAdd(month, 1))} disabled={monthAdd(month, 1) > last.slice(0, 7)} aria-label="Следующий месяц"><Icon name="chev" /></button>
      </div>
      <div className="fdp-wd" aria-hidden="true">{['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'].map(w => <span key={w}>{w}</span>)}</div>
      <div className="fdp-grid" ref={grid} role="group" aria-label={`${MONN[m - 1]} ${y}`}>
        {Array.from({ length: lead }, (_, i) => <span key={`e${i}`} />)}
        {cells.map(d => { const off = d > last, rec = !!has?.has(d), dt = parseDay(d);
          return <button key={d} type="button" data-day={d} tabIndex={d === tabDay ? 0 : -1} disabled={off}
            className={`${d === day ? 'sel' : ''} ${d === today ? 'today' : ''} ${rec ? 'rec' : ''}`} aria-pressed={d === day} aria-current={d === today ? 'date' : undefined}
            aria-label={`${dt.getUTCDate()} ${MON[dt.getUTCMonth()]}, ${WDF[dt.getUTCDay()]}${d === today ? ', сегодня' : ''}${rec ? ', есть записи' : ''}`}
            onClick={() => pick(d)} onFocus={() => setFocus(d)}>{+d.slice(8)}<i aria-hidden="true" /></button>; })}
      </div>
      <div className="fdp-foot"><span><i aria-hidden="true" />есть записи</span>{day !== today && <button type="button" onClick={() => pick(today)}>Сегодня</button>}</div>
    </div>}
  </div>;
}

export function Food({ today, sub, version, wide, onAddMeal, onAddDrink, onMeal, onDrink, onPro, onChanged }: {
  today: string; sub: Subscription; version: number; wide: boolean;
  onAddMeal: (day: string) => void; onAddDrink: (day: string) => void; onMeal: (m: Meal) => void; onDrink: (d: Drink) => void; onPro: (what: string, day?: string) => void; onChanged: () => void;
}) {
  const [day, setDay] = useState(today), [a, setA] = useState<any>(null), top = useRef<HTMLDivElement>(null), pro = can(sub, 'food');
  useEffect(() => { setDay(today); }, [today]);
  // анализ выбранного дня (Pro): клетчатка, сахар, соль и кофеин в карточке дня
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
          <DatePick day={day} today={today} wide={wide} label={`${rel || human(day)}${rel && wide ? ` · ${human(day)}` : ''}`} onPick={setDay} />
          <button onClick={() => setDay(addDays(day, 1))} disabled={day >= addDays(today, 7)} aria-label="Следующий день"><Icon name="chev" /></button>
        </div>
        <AddButton sub={sub} onPick={add} />
      </div>
    </header>
    <DayView day={day} today={today} sub={sub} version={version} wide={wide} extra={a} onAddDrink={() => onAddDrink(day)} onMeal={onMeal} onDrink={onDrink} onPro={w => onPro(w, day)} onChanged={onChanged} />
    {pro ? <Analysis today={today} version={version} onDay={openDay} />
      : <section className="fan" aria-labelledby="fan-h">
        <div className="fan-head"><div><h2 id="fan-h">Анализ</h2><p>График по дням за неделю, месяц и полгода: калории, БЖУ, клетчатка, сахар, соль, кофеин и вода против нормы</p></div></div>
        <button type="button" className="wc fan-lock" onClick={() => onPro('Анализ еды')}>
          <svg viewBox="0 0 320 90" aria-hidden="true" preserveAspectRatio="none"><line x1="0" x2="320" y1="45" y2="45" /><path d="M0,52 L40,38 L80,47 L120,30 L160,50 L200,41 L240,56 L280,36 L320,44" /></svg>
          <span><b>Открыть анализ</b><small>график с нормами, рекомендации по твоим записям, неделя к неделе и лучший день</small></span><span className="lock">PRO</span>
        </button>
      </section>}
  </div>;
}
