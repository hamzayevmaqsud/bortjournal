/**
 * График питания по дням — один общий: калории (жирная линия, шкала слева) и белки, жиры, углеводы (граммы, шкала справа)
 * наложены друг на друга; у каждого — норма пунктиром своего цвета. Ось дней — общая:
 * наведение или касание показывает день во всех полосах сразу; стрелки ← → ходят по дням, Enter открывает день.
 * Под графиком — таблица по дням (то же без наведения). Клетчатка, сахар и соль с оценкой помечены «≈».
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { fmt, fmt1, plural } from '../lib/format';
import { human } from './Charts';

export type SKey = 'kcal' | 'protein' | 'fat' | 'carbs' | 'fiber' | 'sugar' | 'salt' | 'caffeine' | 'water';
export type NutKey = 'fiber' | 'sugar' | 'salt';
export interface SeriesDay { day: string; logged: boolean; meals: number; kcal: number; protein: number; fat: number; carbs: number; fiber: number | null; sugar: number | null; salt: number | null; caffeine: number; water: number; est?: NutKey[] }
export interface FoodSeries { from: string; to: string; today: string; norms: Partial<Record<SKey, number>>; days: SeriesDay[] }
/** kind: target — держаться около нормы, min — не меньше, max — не больше */
export interface SerDef { k: SKey; name: string; short: string; unit: string; color: string; kind: 'target' | 'min' | 'max'; f: (n: number) => string }
const L = (ml: number) => fmt1(ml / 1000);
export const SER: SerDef[] = [
  { k: 'kcal', name: 'Калории', short: 'Ккал', unit: 'ккал', color: 'var(--c-kcal)', kind: 'target', f: fmt },
  { k: 'protein', name: 'Белки', short: 'Белки', unit: 'г', color: 'var(--c-prot)', kind: 'min', f: fmt },
  { k: 'fat', name: 'Жиры', short: 'Жиры', unit: 'г', color: 'var(--c-fat)', kind: 'target', f: fmt },
  { k: 'carbs', name: 'Углеводы', short: 'Углев.', unit: 'г', color: 'var(--c-carb)', kind: 'target', f: fmt },
  { k: 'sugar', name: 'Сахар', short: 'Сахар', unit: 'г', color: 'var(--c-sugar)', kind: 'max', f: fmt },
  { k: 'fiber', name: 'Клетчатка', short: 'Клетч.', unit: 'г', color: 'var(--c-fiber)', kind: 'min', f: fmt1 },
  { k: 'salt', name: 'Соль', short: 'Соль', unit: 'г', color: 'var(--c-salt)', kind: 'max', f: fmt1 },
  { k: 'caffeine', name: 'Кофеин', short: 'Кофеин', unit: 'мг', color: 'var(--c-caf)', kind: 'max', f: fmt },
  { k: 'water', name: 'Вода', short: 'Вода', unit: 'л', color: 'var(--c-water)', kind: 'min', f: L }
];
export const serOf = (k: SKey) => SER.find(s => s.k === k)!;
/** на графике — только калории и БЖУ */
export const CHART_KEYS: SKey[] = ['kcal', 'protein', 'fat', 'carbs'];
/** подпись нормы: около — «норма», минимум — «от», потолок — «до» */
export const normWord = (s: SerDef) => s.kind === 'max' ? 'до' : s.kind === 'min' ? 'от' : 'норма';
export const isNut = (k: SKey): k is NutKey => k === 'fiber' || k === 'sugar' || k === 'salt';
/** значение дня оценено по названиям блюд (а не прислано фото, описанием или справочником) */
export const estOf = (d: SeriesDay, k: SKey) => isNut(k) && !!d.est?.includes(k);

/** значение ряда за день; null — данных нет (день без записей) */
export function val(d: SeriesDay, k: SKey): number | null {
  if (!d.logged) return null;
  if (k === 'kcal' || k === 'protein' || k === 'fat' || k === 'carbs') return d.meals || d.kcal ? d[k] : null;
  return d[k];
}
/** норма ряда; если её нет — половина максимума за период */
export function normOf(s: FoodSeries, k: SKey): { n: number; real: boolean } {
  const n = s.norms[k];
  if (n && n > 0) return { n, real: true };
  const mx = Math.max(0, ...s.days.map(d => val(d, k) ?? 0));
  return { n: mx ? mx / 2 : 1, real: false };
}
const WD = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'], MS = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const wd = (day: string) => WD[new Date(`${day}T12:00:00Z`).getUTCDay()]!;

export function FoodChart({ data, sel, onDay, busy }: { data: FoodSeries; sel: SKey[]; onDay: (day: string) => void; busy?: boolean }) {
  const box = useRef<HTMLDivElement>(null), [w, setW] = useState(0), [hover, setHover] = useState<number | null>(null), [pin, setPin] = useState(false);
  useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth)); ro.observe(el); return () => ro.disconnect();
  }, []);
  useEffect(() => { setHover(null); setPin(false); }, [data]);

  // пустое начало периода (записей ещё не было) не тратит ширину: ось — с первого дня с записями
  const days = useMemo(() => { const f = data.days.findIndex(d => d.logged); return f > 0 && f > data.days.length * 0.1 ? data.days.slice(f) : data.days; }, [data]);
  const shown = SER.filter(s => sel.includes(s.k)), k = shown.length, n = days.length, narrow = w > 0 && w < 560;
  const norms = useMemo(() => Object.fromEntries(SER.map(s => [s.k, normOf(data, s.k)])) as Record<SKey, { n: number; real: boolean }>, [data]);
  const liveI = days.findIndex(d => d.day === data.today);
  const cut = days.length < data.days.length ? days[0]!.day : null;

  // один график: калории — по левой шкале, граммы (БЖУ) — по правой; без калорий граммы идут слева
  const kc = shown.find(t => t.k === 'kcal'), gs = shown.filter(t => t.k !== 'kcal'), gRight = !!kc && gs.length > 0;
  const PL = narrow ? 40 : 52, PR = gRight ? (narrow ? 36 : 46) : (narrow ? 8 : 14), TH = 30, XB = 24, pw = Math.max(10, w - PL - PR);
  const ph = narrow ? 230 : 320, H = k ? TH + ph + XB : 0, bottom = TH + ph;
  const step = n > 1 ? pw / (n - 1) : 0, x = (i: number) => PL + (n > 1 ? i * step : pw / 2);
  const maxOf = (ks: SerDef[]) => Math.max(0.1, ...ks.flatMap(t => [norms[t.k].n * 1.5, ...days.map(d => (val(d, t.k) ?? 0) * 1.06)]));
  const kMax = kc ? maxOf([kc]) : 1, gMax = gs.length ? maxOf(gs) : 1;
  const yK = (v: number) => TH + ph * (1 - Math.min(v, kMax) / kMax), yG = (v: number) => TH + ph * (1 - Math.min(v, gMax) / gMax);
  const lanes = shown.map(t => {
    const nn = norms[t.k], y = t.k === 'kcal' ? yK : yG, max = t.k === 'kcal' ? kMax : gMax;
    const pts: Array<{ i: number; v: number }> = []; days.forEach((d, i) => { const v = val(d, t.k); if (v !== null) pts.push({ i, v }); });
    const done = pts.filter(q => q.i !== liveI), live = pts.find(q => q.i === liveI), prev = done.at(-1);
    const path = (ps: typeof pts) => ps.map((q, j) => `${j ? 'L' : 'M'}${x(q.i).toFixed(1)},${y(q.v).toFixed(1)}`).join('');
    return { s: t, nn, max, y, pts, main: path(done), live: live && prev ? path([prev, live]) : '' };
  });
  // деления шкал: 0, половина, верх — круглыми числами
  const ticks = (mx: number) => [0, mx / 3, (mx * 2) / 3, mx].map(v => v >= 100 ? Math.round(v / 50) * 50 : Math.round(v));
  const leftT = kc ? ticks(kMax) : gs.length ? ticks(gMax) : [], rightT = gRight ? ticks(gMax) : [];

  // метки по X: неделя — каждый день, месяц — через несколько, полгода — первое число месяца
  const xt: Array<[number, string]> = [];
  if (n <= 8) days.forEach((d, i) => xt.push([i, narrow ? wd(d.day) : `${wd(d.day)} ${+d.day.slice(8)}`]));
  else if (n <= 40) { const e = Math.ceil(n / (narrow ? 4 : 7)); for (let i = n - 1; i >= 0; i -= e) xt.unshift([i, human(days[i]!.day)]); }
  else days.forEach((d, i) => { if (d.day.endsWith('-01')) xt.push([i, MS[+d.day.slice(5, 7) - 1]!]); });

  const at = (px: number) => Math.max(0, Math.min(n - 1, Math.round(n > 1 ? (px - PL) / step : 0)));
  const move = (e: React.PointerEvent) => { if (pin && e.pointerType === 'mouse') return; const r = box.current!.getBoundingClientRect(); setHover(at(e.clientX - r.left)); };
  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); setPin(true); setHover(h => Math.max(0, Math.min(n - 1, (h ?? n - 1) + (e.key === 'ArrowLeft' ? -1 : 1)))); }
    else if (e.key === 'Enter' && hover !== null) onDay(days[hover]!.day);
    else if (e.key === 'Escape') { setHover(null); setPin(false); }
  };

  // ничего не выбрано — мягкая подсказка вместо пустых осей
  const empty = <div className="fch-empty">
    <svg viewBox="0 0 320 80" aria-hidden="true" preserveAspectRatio="none"><line x1="0" x2="320" y1="44" y2="44" /><path d="M0,52 L40,38 L80,47 L120,30 L160,50 L200,41 L240,56 L280,36 L320,44" /></svg>
    <p><b>Выбери показатель</b><span>Нажми на чип выше — можно несколько: линии ложатся на один график, у каждой своя норма пунктиром.</span></p>
  </div>;

  // словами для читалок экрана: средние видимых рядов против нормы
  const aria = !k ? '' : `График по дням, ${n} ${plural(n, 'день', 'дня', 'дней')}. ` + shown.map(s => {
    const vs = days.filter(d => d.day !== data.today).map(d => val(d, s.k)).filter((v): v is number => v !== null);
    return vs.length ? `${s.name}: в среднем ${s.f(vs.reduce((a, b) => a + b, 0) / vs.length)} ${s.unit}, ${normWord(s)} ${s.f(norms[s.k].n)}` : `${s.name}: нет данных`;
  }).join('; ') + '. Стрелки влево и вправо — по дням.';

  const hd = hover !== null ? days[hover] : null, hx = hover !== null ? x(hover) : 0, tipLeft = hx > PL + pw * 0.55, tipW = Math.min(300, w - 8);
  return <div className={`fch ${busy ? 'busy' : ''} ${k ? '' : 'none'}`} ref={box}>
    {!k ? empty : cut && <span className="fch-cut">записи — с {human(cut)}</span>}
    {w > 0 && k > 0 && <>
      <svg width={w} height={H} role="img" aria-label={aria} className="fch-svg">
        {liveI >= 0 && <rect x={x(liveI) - Math.max(3, step / 2)} y={TH} width={Math.max(6, step)} height={bottom - TH} className="fch-live" />}
        {/* сетка и шкалы: слева — ккал (или граммы, если калории выключены), справа — граммы БЖУ */}
        {leftT.map((v, j) => { const yy = kc ? yK(v) : yG(v); return <g key={`l${j}`}><line x1={PL} x2={PL + pw} y1={yy} y2={yy} className={j ? 'fch-grid' : 'fch-base'} />
          <text x={PL - 6} y={yy + 4} textAnchor="end" className="fch-yl">{fmt(v)}</text></g>; })}
        {rightT.map((v, j) => <text key={`r${j}`} x={PL + pw + 6} y={yG(v) + 4} className="fch-yl">{fmt(v)}</text>)}
        <text x={PL - 6} y={TH - 16} textAnchor="end" className="fch-yl on">{kc ? 'ккал' : 'г'}</text>
        {gRight && <text x={PL + pw + 6} y={TH - 16} className="fch-yl on">г</text>}
        {/* нормы — пунктиром цвета ряда; у калорий — ещё мягкая полоса ±10% */}
        {lanes.map(l => l.nn.real && <g key={`n-${l.s.k}`} style={{ ['--c' as string]: l.s.color }}>
          {l.s.k === 'kcal' && <rect x={PL} y={l.y(l.nn.n * 1.1)} width={pw} height={Math.max(0, l.y(l.nn.n * 0.9) - l.y(l.nn.n * 1.1))} className="fch-band" />}
          <line x1={PL} x2={PL + pw} y1={l.y(l.nn.n)} y2={l.y(l.nn.n)} className="fch-norm" />
        </g>)}
        {lanes.map(l => <g key={`${l.s.k}-${data.from}`} style={{ ['--c' as string]: l.s.color }}>
          {l.main && <path d={l.main} pathLength={1} className={`fch-line ${l.s.k === 'kcal' ? 'bold' : ''}`} />}
          {l.live && <path d={l.live} className={`fch-line fch-line-live ${l.s.k === 'kcal' ? 'bold' : ''}`} />}
          {l.pts.length === 1 && <circle cx={x(l.pts[0]!.i)} cy={l.y(l.pts[0]!.v)} r={3.5} className="fch-dot" />}
          {/* подпись в конце линии */}
          {l.pts.length > 0 && !narrow && <text x={x(l.pts.at(-1)!.i) - 4} y={l.y(l.pts.at(-1)!.v) - 8} textAnchor="end" className="fch-end" style={{ fill: l.s.color }}>{l.s.short}</text>}
          {hd && (() => { const v = val(hd, l.s.k); return v === null ? null : <circle cx={hx} cy={l.y(v)} r={4.5} fill={l.s.color} className="fch-hdot" />; })()}
        </g>)}
        {xt.map(([i, t]) => <text key={i} x={x(i)} y={H - 6} textAnchor={i === 0 && n > 8 ? 'start' : i === n - 1 && n > 8 ? 'end' : 'middle'} className="fch-xl">{t}</text>)}
        {hd && <line x1={hx} x2={hx} y1={TH - 4} y2={bottom} className="fch-cross" />}
      </svg>
      {/* зона касания — весь график, а не тонкая линия */}
      <div className="fch-hit" tabIndex={0} aria-label="Значения по дням: стрелки влево и вправо, Enter — открыть день" onKeyDown={key}
        style={{ left: PL - Math.max(4, step / 2), top: TH, width: pw + Math.max(8, step), height: bottom - TH }}
        onPointerMove={move} onPointerLeave={() => { if (!pin) setHover(null); }}
        onPointerDown={e => { const r = box.current!.getBoundingClientRect(); setHover(at(e.clientX - r.left)); setPin(e.pointerType !== 'mouse' || !pin); }}
        onBlur={e => { if (!e.currentTarget.parentElement?.contains(e.relatedTarget as Node)) { setPin(false); setHover(null); } }} />
      {hd && <div className="fch-tip" style={{ width: tipW, left: Math.max(0, Math.min(w - tipW, tipLeft ? hx - 12 - tipW : hx + 12)), top: TH }} role="status">
        <div className="fch-tip-h"><b>{wd(hd.day)}, {human(hd.day)}</b>{hd.day === data.today && <small>день идёт</small>}</div>
        {!hd.logged ? <p>Нет записей</p> : shown.map(s => { const v = val(hd, s.k), nn = norms[s.k], e = estOf(hd, s.k);
          return <div key={s.k} className="fch-tip-r"><i style={{ background: s.color }} /><span className="fch-tip-n">{s.name}</span><b>{v === null ? '—' : `${e ? '≈' : ''}${s.f(v)}`}</b><span>{v === null ? 'нет данных' : <>{nn.real ? `/ ${s.f(nn.n)}` : ''} {s.unit}</>}</span>
            {v !== null && nn.real && <em>{Math.round(v / nn.n * 100)}%</em>}</div>; })}
        {shown.some(s => estOf(hd, s.k)) && <p className="fch-tip-est">≈ — у части блюд нет клетчатки, сахара или соли: оценка по названию</p>}
        <button type="button" className="fch-open" onClick={() => onDay(hd.day)}>Открыть день ›</button>
      </div>}
    </>}
  </div>;
}

/** то же, что на графике, — таблицей: для тех, кому неудобно наводить */
export function FoodTable({ data, sel }: { data: FoodSeries; sel: SKey[] }) {
  const shown = SER.filter(s => sel.includes(s.k)), rows = data.days.filter(d => d.logged).reverse();
  if (!shown.length) return null;
  return <details className="fch-table"><summary>Таблица по дням</summary>
    {rows.length ? <div className="fch-tw"><table><thead><tr><th>День</th>{shown.map(s => <th key={s.k}>{s.name}, {s.unit}</th>)}</tr></thead>
      <tbody>{rows.map(d => <tr key={d.day}><td>{wd(d.day)}, {human(d.day)}</td>{shown.map(s => { const v = val(d, s.k); return <td key={s.k}>{v === null ? '—' : `${estOf(d, s.k) ? '≈' : ''}${s.f(v)}`}</td>; })}</tr>)}</tbody>
      <tfoot><tr><td>Норма</td>{shown.map(s => { const nn = normOf(data, s.k); return <td key={s.k}>{nn.real ? s.f(nn.n) : '—'}</td>; })}</tr></tfoot></table></div>
      : <p className="card-note">За этот период записей нет.</p>}
  </details>;
}
