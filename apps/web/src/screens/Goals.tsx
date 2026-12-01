/**
 * Цели живут внутри «Планов»: полоса GoalsStrip на «Стене» (неделя, месяц, квартал, год с прогрессом)
 * и полный вид Goals — периоды, цели с прогрессом по задачам и подцелям, календарь месяца (день открывает «Стену»).
 * Набор «Цели и повторы»; без него — карточка Pro. Старые ссылки #goals ведут сюда же (App.tsx).
 */
import { useCallback, useEffect, useState } from 'react';
import { addDays, mondayOf, parseDay, PERIOD_ACC, PERIOD_KINDS, PERIOD_NAMES, PERIOD_PARENT, periodKey, periodLabel, periodRange, shiftPeriod, type PeriodKind } from '@bortjournal/core';
import { api, ApiError, type Goal, type Subscription, type TaskFull } from '../lib/api';
import { can } from '../lib/features';
import { plural } from '../lib/format';
import { buzz } from '../lib/motion';
import { Icon } from '../components/Icon';
import { Glyph } from '../components/Glyph';
import { Arc } from '../components/Ring';
import { Sheet } from '../components/Sheet';
import { useToast } from '../components/Toasts';

const WD = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
const NOW_BTN: Record<PeriodKind, string> = { week: 'К этой неделе', month: 'К этому месяцу', quarter: 'К этому кварталу', year: 'К этому году' };
const PH: Record<PeriodKind, string> = { week: 'Например: дочитать раздел и ответить на вопросы', month: 'Например: закончить проект и написать отчёт', quarter: 'Например: выйти на 10 000 шагов каждый день', year: 'Например: сдать сертификацию' };

function GoalRow({ g, parent, onToggle, onOpen }: { g: Goal; parent?: Goal; onToggle: () => void; onOpen: () => void }) {
  const sub = [parent ? `↳ ${parent.title}` : '', g.tasks ? `${g.tasksDone}/${g.tasks} ${plural(g.tasks, 'задача', 'задачи', 'задач')}` : '', g.kids ? `${g.kids} ${plural(g.kids, 'подцель', 'подцели', 'подцелей')}` : ''].filter(Boolean).join(' · ');
  return <div className={`goal-r ${g.progress >= 100 ? 'done' : ''}`}>
    <button className={`cbx ${g.done ? 'on' : ''}`} aria-label={g.done ? 'Снять отметку' : 'Отметить выполненной'} aria-pressed={g.done} onClick={() => { buzz(g.done ? 8 : [10, 30, 10]); onToggle(); }}><Icon name="check" className="" /></button>
    <button className="goal-main" onClick={onOpen}><b>{g.title}</b>{sub && <small>{sub}</small>}</button>
    <span className="goal-pr"><span className="wbar"><i style={{ width: `${g.progress}%`, background: g.progress >= 100 ? 'var(--good)' : 'var(--orange)' }} /></span><b>{g.progress}%</b></span>
  </div>;
}

function GoalForm({ g, kind, pkey, parents, onDone }: { g?: Goal; kind: PeriodKind; pkey: string; parents: Goal[]; onDone: () => void }) {
  const toast = useToast(), [v, setV] = useState({ title: g?.title ?? '', note: g?.note ?? '', parentId: g?.parentId ?? '' }), [busy, setBusy] = useState(false);
  const pk = PERIOD_PARENT[kind];
  const run = async (fn: () => Promise<unknown>, ok: string) => { setBusy(true); try { await fn(); toast(ok); onDone(); } catch (e) { toast(e instanceof ApiError ? e.message : 'Не получилось', { err: true }); } finally { setBusy(false); } };
  const body = { title: v.title, note: v.note, parentId: v.parentId || null };
  return <form className="form" onSubmit={e => { e.preventDefault(); run(() => g ? api(`/api/plans/goals/${g.id}`, { method: 'PUT', body }) : api('/api/plans/goals', { method: 'POST', body: { ...body, period: kind, periodKey: pkey } }), g ? 'Сохранено' : 'Цель добавлена'); }}>
    <label className="fld"><span>Цель · {periodLabel(kind, pkey)}</span><input className="in" required maxLength={200} autoComplete="off" placeholder={PH[kind]} value={v.title} onChange={e => setV({ ...v, title: e.target.value })} /></label>
    {pk && parents.length > 0 && <label className="fld"><span>Часть цели на {PERIOD_ACC[pk]}</span><select className="in" value={v.parentId} onChange={e => setV({ ...v, parentId: e.target.value })}><option value="">— не связана —</option>{parents.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}</select></label>}
    <label className="fld"><span>Заметка</span><textarea className="in" rows={2} placeholder="Зачем, критерий готовности" value={v.note} onChange={e => setV({ ...v, note: e.target.value })} /></label>
    {g && <p className="card-note">Прогресс считается по задачам этой цели{kind !== 'week' ? ' и по вложенным целям' : ''}. Привязать задачу к цели можно в форме задачи. Если задач нет — отметь цель галочкой.</p>}
    <div className="row-btns">
      {g && <button type="button" className="danger" disabled={busy} onClick={() => run(() => api(`/api/plans/goals/${g.id}`, { method: 'DELETE' }), 'Цель удалена')}>Удалить</button>}
      <button className="primary" disabled={busy}>{g ? 'Сохранить' : 'Добавить'}</button>
    </div>
  </form>;
}

export function Goals({ today, sub, version, start, onPro, onOpenDay, onChanged, onBack }: {
  today: string; sub: Subscription; version: number; start?: { kind: PeriodKind; t: number };
  onPro: (what: string) => void; onOpenDay: (d: string) => void; onChanged: () => void; onBack: () => void;
}) {
  const pro = can(sub, 'plans');
  const [kind, setKind] = useState<PeriodKind>(start?.kind ?? 'week'), [anchor, setAnchor] = useState(today), [v, setV] = useState(0);
  const [goals, setGoals] = useState<Goal[]>([]), [items, setItems] = useState<TaskFull[]>([]);
  const [sheet, setSheet] = useState<null | { g?: Goal; kind: PeriodKind; key: string }>(null), [formParents, setFormParents] = useState<Goal[]>([]);
  useEffect(() => { if (start) { setKind(start.kind); setAnchor(today); } }, [start?.t]); // eslint-disable-line react-hooks/exhaustive-deps
  const key = periodKey(kind, anchor), [from, to] = periodRange(kind, key);
  const load = useCallback(() => {
    if (!pro) return;
    api<{ items: Goal[] }>(`/api/plans/goals?from=${from}&to=${to}`).then(r => setGoals(r.items), () => setGoals([]));
    if (kind === 'month') api<{ items: TaskFull[] }>(`/api/plans/tasks?from=${from}&to=${to}`).then(r => setItems(r.items.filter(t => !t.parentId)), () => setItems([]));
  }, [pro, from, to, kind]);
  useEffect(() => { load(); }, [load, version, v]);
  useEffect(() => {
    if (!sheet) return; const par = PERIOD_PARENT[sheet.kind]; if (!par) { setFormParents([]); return; }
    const start = periodRange(sheet.kind, sheet.key)[0];
    api<{ items: Goal[] }>(`/api/plans/goals?from=${start}&to=${start}`).then(r => setFormParents(r.items.filter(g => g.period === par)), () => setFormParents([]));
  }, [sheet]);
  const toggle = async (id: string) => { setGoals(gs => gs.map(g => g.id === id ? { ...g, done: !g.done } : g)); await api(`/api/plans/goals/${id}/toggle`, { method: 'POST' }).catch(() => {}); setV(x => x + 1); };
  const byId = new Map(goals.map(g => [g.id, g]));
  const goalsOf = (pk: PeriodKind, pkey: string) => goals.filter(g => g.period === pk && g.periodKey === pkey);
  const rows = (gs: Goal[]) => <div className="goals-l">{gs.map(g => <GoalRow key={g.id} g={g} parent={g.parentId ? byId.get(g.parentId) : undefined} onToggle={() => toggle(g.id)} onOpen={() => setSheet({ g, kind: g.period, key: g.periodKey })} />)}</div>;
  const goalBlock = (pk: PeriodKind, pkey: string) => { const gs = goalsOf(pk, pkey); return <>
    {gs.length ? rows(gs) : <p className="hint" style={{ textAlign: 'left', margin: 2 }}>Целей на {pk === 'week' ? 'эту неделю' : periodLabel(pk, pkey).toLowerCase()} пока нет.</p>}
    <button className="add-row" onClick={() => setSheet({ kind: pk, key: pkey })}><Icon name="plus" />Цель на {PERIOD_ACC[pk]}</button></>; };
  const isNow = key === periodKey(kind, today);

  const body = () => {
    if (!pro) return <button className="pro-card" onClick={() => onPro('Цели и повторы')}>
      <span className="chip-ic" style={{ ['--c' as string]: 'var(--orange)' }}><Icon name="flag" /></span>
      <span className="mid"><b>Цели на неделю–год и повторяющиеся задачи</b><small>в Pro или в своём наборе «Цели и повторы»</small></span>
      <span className="lock">PRO</span></button>;
    const nav = <div className="plan-bar" data-tour="goals-periods">
      <div className="seg-tabs" role="tablist">{PERIOD_KINDS.map(p => <button key={p} role="tab" aria-selected={kind === p} className={kind === p ? 'on' : ''} onClick={() => { setKind(p); buzz(6); }}>{PERIOD_NAMES[p]}</button>)}</div>
      <div className="period-nav"><button className="nav" onClick={() => setAnchor(shiftPeriod(kind, anchor, -1))} aria-label="Назад"><Icon name="chevL" /></button><b>{periodLabel(kind, key)}</b><button className="nav" onClick={() => setAnchor(shiftPeriod(kind, anchor, 1))} aria-label="Вперёд"><Icon name="chev" /></button>
        {!isNow && <button className="btn-accent" onClick={() => setAnchor(today)} title={NOW_BTN[kind]}>Сейчас</button>}</div>
    </div>;
    if (kind === 'week') {
      const ups = (['month', 'quarter', 'year'] as const).flatMap(pk => goalsOf(pk, periodKey(pk, key)));
      return <>{nav}
        <section className="panel span-all" data-tour="goals-list"><div className="panel-h"><h2>Цели недели</h2></div>{goalBlock('week', key)}</section>
        {ups.length > 0 && <section className="panel span-all"><div className="panel-h"><h2>Большие цели</h2></div>{rows(ups)}</section>}
      </>;
    }
    if (kind === 'month') {
      const lead = (parseDay(from).getUTCDay() + 6) % 7, n = parseDay(to).getUTCDate();
      const weeks: string[] = []; for (let d = mondayOf(from); d <= to; d = addDays(d, 7)) weeks.push(d);
      const wg = weeks.flatMap(w => goalsOf('week', w)), ofDay = (d: string) => items.filter(t => t.day === d);
      return <>{nav}
        <section className="panel" data-tour="goals-list"><div className="panel-h"><h2>Цели месяца</h2></div>{goalBlock('month', key)}</section>
        <section className="panel"><div className="panel-h"><h2>Цели недель</h2></div>{wg.length ? rows(wg) : <p className="hint" style={{ textAlign: 'left', margin: 2 }}>Цели недель ставят на вкладке «Неделя» — здесь они соберутся вместе.</p>}</section>
        <section className="panel span-all"><div className="panel-h"><h2>Задачи по дням</h2><small>нажми на день — откроются «Планы»</small></div>
          <div className="mcal">{WD.map(w => <span key={w} className="mcal-wd">{w}</span>)}{Array.from({ length: lead }, (_, i) => <span key={`p${i}`} className="mcal-c pad" />)}
            {Array.from({ length: n }, (_, i) => { const d = addDays(from, i), list = ofDay(d), dn = list.filter(t => t.done).length;
              return <button key={d} className={`mcal-c ${d === today ? 'today' : ''} ${list.length && dn === list.length ? 'all' : ''}`} onClick={() => onOpenDay(d)} aria-label={`${i + 1}: ${list.length ? `${dn} из ${list.length}` : 'задач нет'}`}>
                <b>{i + 1}</b>{list.length > 0 && <><span className="mcal-dots">{list.slice(0, 4).map((t, j) => <i key={j} className={t.done ? 'on' : ''} />)}</span><small>{dn}/{list.length}</small></>}</button>; })}</div>
        </section>
      </>;
    }
    const subK: PeriodKind = kind === 'quarter' ? 'month' : 'quarter';
    const subs: string[] = []; for (let d = from; d <= to; d = shiftPeriod(subK, d, 1)) subs.push(periodKey(subK, d));
    return <>{nav}
      <section className="panel span-all" data-tour="goals-list"><div className="panel-h"><h2>Цели · {periodLabel(kind, key)}</h2></div>{goalBlock(kind, key)}</section>
      <div className="plan-subs">{subs.map(sk => { const gs = goalsOf(subK, sk); return <section key={sk} className="panel"><div className="panel-h"><h2>{periodLabel(subK, sk)}</h2></div>
        {gs.length ? rows(gs) : <p className="hint" style={{ textAlign: 'left', margin: 2 }}>Целей нет.</p>}
        <button className="link-btn" onClick={() => { setKind(subK); setAnchor(periodRange(subK, sk)[0]); }}>Открыть {subK === 'month' ? 'месяц' : 'квартал'} ›</button></section>; })}</div>
    </>;
  };

  return <div className="goals-page">
    <div className="gp-top">
      <button className="gp-back" onClick={onBack}><Icon name="chevL" />Планы</button>
      <h2><Glyph name="goal" />Цели</h2>
    </div>
    {body()}
    <Sheet open={!!sheet} onClose={() => setSheet(null)} title={sheet?.g ? 'Цель' : sheet ? `Цель на ${PERIOD_ACC[sheet.kind]}` : ''}>
      {sheet && <GoalForm key={sheet.g?.id ?? `${sheet.kind}-${sheet.key}`} g={sheet.g} kind={sheet.kind} pkey={sheet.key} parents={formParents} onDone={() => { setSheet(null); setV(x => x + 1); onChanged(); }} />}
    </Sheet>
  </div>;
}

/** цвет периода: неделя — терракота, месяц — горчица, квартал — хвоя, год — синий */
const PC: Record<PeriodKind, string> = { week: 'var(--orange)', month: 'var(--quiz)', quarter: 'var(--gym)', year: 'var(--water)' };
const SHORT: Record<PeriodKind, (k: string) => string> = {
  week: k => periodLabel('week', k), month: k => periodLabel('month', k).split(' ')[0]!,
  quarter: k => `${k.split('-Q')[1]} квартал`, year: k => `${k} год`,
};
/**
 * Полоса целей на «Стене»: по умолчанию свёрнута в одну строку («Цели», «2 из 4 выполнены», четыре точки периодов).
 * Нажатие раскрывает четыре плитки текущих периодов — кольцо среднего прогресса, «2 из 3», первая незакрытая цель;
 * открыта или нет — запоминается на устройстве. Плитка открывает полный вид целей на этом периоде. Без набора — одна строка с PRO.
 */
const GS_KEY = 'lumi.plans.goalsOpen';
export function GoalsStrip({ today, sub, version, onOpen, onPro }: { today: string; sub: Subscription; version: number; onOpen: (k: PeriodKind) => void; onPro: (what: string) => void }) {
  const pro = can(sub, 'plans'), [goals, setGoals] = useState<Goal[] | null>(null);
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(GS_KEY) === '1'; } catch { return false; } });
  const flip = () => { const o = !open; setOpen(o); buzz(6); try { localStorage.setItem(GS_KEY, o ? '1' : '0'); } catch { /* приватный режим */ } };
  useEffect(() => { if (pro) api<{ items: Goal[] }>(`/api/plans/goals?from=${today}&to=${today}`).then(r => setGoals(r.items), () => setGoals([])); }, [pro, today, version]);
  if (!pro) return <button className="gs gs-lock" onClick={() => onPro('Цели и повторы')}>
    <span className="gs-badge"><Glyph name="goal" /></span><span className="mid"><b>Цели на неделю, месяц, квартал и год</b><small>прогресс считается по задачам сам</small></span><span className="lock">PRO</span></button>;
  const all = goals ?? [], doneAll = all.filter(g => g.done || g.progress >= 100).length;
  const per = PERIOD_KINDS.map(k => {
    const key = periodKey(k, today), gs = all.filter(g => g.period === k && g.periodKey === key);
    const pct = gs.length ? Math.round(gs.reduce((a, g) => a + (g.done ? 100 : g.progress), 0) / gs.length) : 0, dn = gs.filter(g => g.done || g.progress >= 100).length;
    return { k, key, gs, pct, dn, next: gs.find(g => !g.done && g.progress < 100) ?? gs[0] };
  });
  // на телефоне — коротко («2 из 4»), хвост «выполнены» прячется
  const summary = all.length ? <>{doneAll} из {all.length}<span className="gs-long"> {plural(all.length, 'выполнена', 'выполнены', 'выполнено')}</span></> : 'поставь первую — на неделю или на год';
  return <section className={`gs ${open ? 'open' : ''}`} aria-labelledby="gs-h" data-tour="plans-goals">
    <header className="gs-head">
      <button className="gs-tog" onClick={flip} aria-expanded={open} aria-controls="gs-body">
        <span className="gs-badge"><Glyph name="goal" /></span>
        <b className="gs-name" id="gs-h">Цели</b>
        <small>{summary}</small>
        <span className="gs-dots" aria-hidden="true">{per.map(p => <i key={p.k} className={p.gs.length ? (p.pct >= 100 ? 'full' : '') : 'none'} style={{ ['--c' as string]: PC[p.k], ['--p' as string]: `${p.pct}%` }} title={PERIOD_NAMES[p.k]} />)}</span>
        <Icon name="chev" className="ic gs-chev" />
      </button>
      <button className="gs-all" onClick={() => onOpen('week')}>Все цели<Icon name="chev" /></button>
    </header>
    <div className="gs-body" id="gs-body" inert={!open}><div className="gs-clip"><div className="gs-row">{per.map(({ k, key, gs, pct, dn, next }) => {
      return <button key={k} className={`gs-t ${gs.length ? '' : 'empty'}`} style={{ ['--c' as string]: PC[k] }} onClick={() => { buzz(6); onOpen(k); }}
        aria-label={`${PERIOD_NAMES[k]}: ${gs.length ? `${dn} из ${gs.length}, ${pct}%` : 'целей нет'}`}>
        <span className="gs-top"><span className="gs-k">{PERIOD_NAMES[k]}</span><span className="gs-p">{SHORT[k](key)}</span></span>
        {gs.length ? <span className="gs-mid"><span className="gs-ring"><Arc size={44} sw={5} color={PC[k]} p={pct / 100} /><em>{pct >= 100 ? <Icon name="check" /> : <>{pct}<small>%</small></>}</em></span>
          <span className="gs-txt"><b>{dn} из {gs.length}</b><small>{next ? next.title : ''}</small></span></span>
          : <span className="gs-mid gs-add"><Icon name="plus" />Поставить цель</span>}
      </button>; })}</div></div></div>
  </section>;
}
