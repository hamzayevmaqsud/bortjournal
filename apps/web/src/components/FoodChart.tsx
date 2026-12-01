/**
 * График питания по дням — как график состояния в Dota 2: каждая линия в своём масштабе, середина высоты — её норма,
 * верх — двойная норма. Калории — толще; ряды включаются чипами. Наведение или касание — значения дня против нормы;
 * стрелки ← → ходят по дням, Enter открывает день. Под графиком — таблица по дням (то же без наведения).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { fmt, fmt1, plural } from '../lib/format';
import { human } from './Charts';

export type SKey = 'kcal' | 'protein' | 'fat' | 'carbs' | 'fiber' | 'sugar' | 'salt' | 'caffeine' | 'water';
export interface SeriesDay { day: string; logged: boolean; meals: number; kcal: number; protein: number; fat: number; carbs: number; fiber: number | null; sugar: number | null; salt: number | null; caffeine: number; water: number }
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

/** значение ряда за день; null — данных нет (день без записей, клетчатка неизвестна) */
export function val(d: SeriesDay, k: SKey): number | null {
  if (!d.logged) return null;
  if (k === 'kcal' || k === 'protein' || k === 'fat' || k === 'carbs') return d.meals || d.kcal ? d[k] : null;
  return d[k];
}
/** норма ряда; если её нет — половина максимума за период, чтобы линия тоже жила в середине */
export function normOf(s: FoodSeries, k: SKey): { n: number; real: boolean } {
  const n = s.norms[k];
  if (n && n > 0) return { n, real: true };
  const mx = Math.max(0, ...s.days.map(d => val(d, k) ?? 0));
  return { n: mx ? mx / 2 : 1, real: false };
}
const WD = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'], MS = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const wd = (day: string) => WD[new Date(`${day}T12:00:00Z`).getUTCDay()]!;
const TOP = 2; // верх графика — двойная норма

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
  const n = days.length, narrow = w < 560;
  const H = narrow ? 230 : 300, PL = 46, PR = 64, PT = 24, PB = 26, pw = Math.max(10, w - PL - PR), ph = H - PT - PB;
  const step = n > 1 ? pw / (n - 1) : 0, x = (i: number) => PL + (n > 1 ? i * step : pw / 2), y = (r: number) => PT + ph * (1 - Math.min(r, TOP) / TOP);
  const shown = SER.filter(s => sel.includes(s.k)), primary = sel.map(serOf)[0] ?? SER[0]!;
  const norms = useMemo(() => Object.fromEntries(SER.map(s => [s.k, normOf(data, s.k)])) as Record<SKey, { n: number; real: boolean }>, [data]);
  const liveI = days.findIndex(d => d.day === data.today);
  const cut = days.length < data.days.length ? days[0]!.day : null;

  // линии: соседние дни с данными соединяются через пропуски; отрезок к сегодняшнему (идущему) дню — бледнее
  const lines = shown.map(s => {
    const nn = norms[s.k].n, pts: Array<{ i: number; r: number }> = [];
    days.forEach((d, i) => { const v = val(d, s.k); if (v !== null) pts.push({ i, r: v / nn }); });
    const done = pts.filter(p => p.i !== liveI), live = pts.find(p => p.i === liveI), prev = done.at(-1);
    const path = (ps: typeof pts) => ps.map((p, j) => `${j ? 'L' : 'M'}${x(p.i).toFixed(1)},${y(p.r).toFixed(1)}`).join('');
    return { s, pts, main: path(done), live: live && prev ? path([prev, live]) : '', last: pts.at(-1) };
  });
  // подписи у правого края: по высоте последней точки, раздвинуты, чтобы не налезали
  const tags = lines.filter(l => l.last).map(l => ({ s: l.s, y: y(l.last!.r) })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < tags.length; i++) tags[i]!.y = Math.max(tags[i]!.y, tags[i - 1]!.y + 14);
  for (let i = tags.length - 1; i >= 0; i--) tags[i]!.y = Math.min(tags[i]!.y, (i === tags.length - 1 ? PT + ph : tags[i + 1]!.y - 14));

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

  // словами для читалок экрана: средние видимых рядов против нормы
  const aria = `График по дням, ${n} ${plural(n, 'день', 'дня', 'дней')}. ` + shown.map(s => {
    const vs = days.filter(d => d.day !== data.today).map(d => val(d, s.k)).filter((v): v is number => v !== null);
    return vs.length ? `${s.name}: в среднем ${s.f(vs.reduce((a, b) => a + b, 0) / vs.length)} ${s.unit}, норма ${s.f(norms[s.k].n)}` : `${s.name}: нет данных`;
  }).join('; ') + '. Стрелки влево и вправо — по дням.';

  const hd = hover !== null ? days[hover] : null, hx = hover !== null ? x(hover) : 0, tipLeft = hx > PL + pw * 0.55, tipW = Math.min(300, w - 8);
  return <div className={`fch ${busy ? 'busy' : ''}`} ref={box}>
    {cut && <span className="fch-cut">записи — с {human(cut)}</span>}
    {w > 0 && <>
      <svg width={w} height={H} role="img" aria-label={aria} className="fch-svg">
        {/* сетка: 0, ½ нормы, норма, 1½, двойная */}
        {[0, 0.5, 1, 1.5, 2].map(r => <g key={r}>
          <line x1={PL} x2={PL + pw} y1={y(r)} y2={y(r)} className={r === 1 ? 'fch-norm' : 'fch-grid'} />
          <text x={PL - 8} y={y(r) + 4} textAnchor="end" className={`fch-yl ${r === 1 ? 'on' : ''}`}>{primary.f(norms[primary.k].n * r)}</text>
        </g>)}
        <rect x={PL} y={y(1.1)} width={pw} height={y(0.9) - y(1.1)} className="fch-band" />
        <text x={PL - 8} y={y(1) + 16} textAnchor="end" className="fch-nl">норма</text>
        <text x={PL - 8} y={9} textAnchor="end" className="fch-unit">{primary.unit}</text>
        {xt.map(([i, t]) => <text key={i} x={x(i)} y={H - 6} textAnchor={i === 0 && n > 8 ? 'start' : i === n - 1 && n > 8 ? 'end' : 'middle'} className="fch-xl">{t}</text>)}
        {liveI >= 0 && <rect x={x(liveI) - Math.max(3, step / 2)} y={PT} width={Math.max(6, step)} height={ph} className="fch-live" />}
        {lines.map(l => <g key={`${l.s.k}-${data.from}`} style={{ ['--c' as string]: l.s.color }}>
          {l.main && <path d={l.main} pathLength={1} className={`fch-line ${l.s.k === 'kcal' ? 'bold' : ''}`} />}
          {l.live && <path d={l.live} className={`fch-line fch-line-live ${l.s.k === 'kcal' ? 'bold' : ''}`} />}
          {/* одиночная точка (одна запись за период) — кружок, иначе её не видно */}
          {l.pts.length === 1 && <circle cx={x(l.pts[0]!.i)} cy={y(l.pts[0]!.r)} r={3.5} className="fch-dot" />}
          {/* выше двойной нормы — уголок у верхнего края */}
          {l.pts.filter(p => p.r > TOP).map(p => <path key={p.i} d={`M${x(p.i) - 4},${PT + 6}L${x(p.i)},${PT}L${x(p.i) + 4},${PT + 6}Z`} className="fch-over" />)}
        </g>)}
        {tags.map(t => <g key={t.s.k} transform={`translate(${PL + pw + 8},${t.y})`}><line x1={0} x2={9} y1={0} y2={0} stroke={t.s.color} strokeWidth={t.s.k === 'kcal' ? 3 : 2} strokeLinecap="round" /><text x={13} y={4} className="fch-tag">{t.s.short}</text></g>)}
        {hd && <g>
          <line x1={hx} x2={hx} y1={PT} y2={PT + ph} className="fch-cross" />
          {shown.map(s => { const v = val(hd, s.k); return v === null ? null : <circle key={s.k} cx={hx} cy={y(v / norms[s.k].n)} r={4.5} fill={s.color} className="fch-hdot" />; })}
        </g>}
      </svg>
      {/* зона касания — весь график, а не тонкая линия */}
      <div className="fch-hit" tabIndex={0} aria-label="Значения по дням: стрелки влево и вправо, Enter — открыть день" onKeyDown={key}
        style={{ left: PL - Math.max(4, step / 2), top: PT, width: pw + Math.max(8, step), height: ph }}
        onPointerMove={move} onPointerLeave={() => { if (!pin) setHover(null); }}
        onPointerDown={e => { const r = box.current!.getBoundingClientRect(); setHover(at(e.clientX - r.left)); setPin(e.pointerType !== 'mouse' || !pin); }}
        onBlur={e => { if (!e.currentTarget.parentElement?.contains(e.relatedTarget as Node)) { setPin(false); setHover(null); } }} />
      {hd && <div className="fch-tip" style={{ width: tipW, left: Math.max(0, Math.min(w - tipW, tipLeft ? hx - 12 - tipW : hx + 12)), top: PT }} role="status">
        <div className="fch-tip-h"><b>{wd(hd.day)}, {human(hd.day)}</b>{hd.day === data.today && <small>день идёт</small>}</div>
        {!hd.logged ? <p>Нет записей</p> : shown.map(s => { const v = val(hd, s.k), nn = norms[s.k];
          return <div key={s.k} className="fch-tip-r"><i style={{ background: s.color }} /><span className="fch-tip-n">{s.name}</span><b>{v === null ? '—' : s.f(v)}</b><span>{v === null ? 'нет данных' : <>{nn.real ? `/ ${s.f(nn.n)}` : ''} {s.unit}</>}</span>
            {v !== null && nn.real && <em>{Math.round(v / nn.n * 100)}%</em>}</div>; })}
        <button type="button" className="fch-open" onClick={() => onDay(hd.day)}>Открыть день ›</button>
      </div>}
    </>}
  </div>;
}

/** то же, что на графике, — таблицей: для тех, кому неудобно наводить */
export function FoodTable({ data, sel }: { data: FoodSeries; sel: SKey[] }) {
  const shown = SER.filter(s => sel.includes(s.k)), rows = data.days.filter(d => d.logged).reverse();
  return <details className="fch-table"><summary>Таблица по дням</summary>
    {rows.length ? <div className="fch-tw"><table><thead><tr><th>День</th>{shown.map(s => <th key={s.k}>{s.name}, {s.unit}</th>)}</tr></thead>
      <tbody>{rows.map(d => <tr key={d.day}><td>{wd(d.day)}, {human(d.day)}</td>{shown.map(s => { const v = val(d, s.k); return <td key={s.k}>{v === null ? '—' : s.f(v)}</td>; })}</tr>)}</tbody>
      <tfoot><tr><td>Норма</td>{shown.map(s => { const nn = normOf(data, s.k); return <td key={s.k}>{nn.real ? s.f(nn.n) : '—'}</td>; })}</tr></tfoot></table></div>
      : <p className="card-note">За этот период записей нет.</p>}
  </details>;
}
