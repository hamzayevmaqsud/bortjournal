/**
 * Админка беты: сколько людей и насколько активны, кто что записывает, расход ИИ, регистрации, отзывы.
 * Видна только логинам из ADMIN_USERS на сервере.
 */
import { useCallback, useEffect, useState } from 'react';
import { addDays } from '@bortjournal/core';
import { api, ApiError } from '../lib/api';
import { fmt, num, plural } from '../lib/format';
import { Bars, human } from '../components/Charts';
import { Icon } from '../components/Icon';
import { useToast } from '../components/Toasts';
import '../styles/admin-cohorts.css';

const ago = (iso: string | null) => { if (!iso) return 'не заходил'; const m = Math.round((Date.now() - Date.parse(iso)) / 60e3); return m < 2 ? 'сейчас' : m < 60 ? `${m} мин назад` : m < 1440 ? `${Math.round(m / 60)} ч назад` : `${Math.round(m / 1440)} дн. назад`; };
const money = (n: number) => `${num(Math.round(n * 100) / 100, 2, n % 1 ? 2 : 0)} $`;
type Cohort = { week: string; signups: number; activated: number; activatedOf: number; activatedDone: number; d7: number; d7of: number; d30: number; d30of: number; pro: number };
/** ячейка когорты: число и доля от базы; база ещё пустая (рано считать) — прочерк */
const share = (n: number, of: number) => of ? <><b>{fmt(n)}</b><small>{Math.round(n / of * 100)}%</small></> : <small className="ad-co-wait">рано</small>;
const MONS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const weekName = (w: string) => { const e = addDays(w, 6); return `${+w.slice(8)}${w.slice(5, 7) === e.slice(5, 7) ? '' : ` ${MONS[+w.slice(5, 7) - 1]}`}–${+e.slice(8)} ${MONS[+e.slice(5, 7) - 1]}`; };

const SECT: Record<string, string> = { food: 'еда', water: 'вода', steps: 'шаги', tasks: 'задачи', gym: 'зал', study: 'учёба', budget: 'бюджет', books: 'книги' };

export function Admin({ wide, onBack }: { wide: boolean; onBack: () => void }) {
  // все хуки — до раннего выхода «ещё грузится», иначе React падает (ошибка #310)
  const toast = useToast(), [d, setD] = useState<any>(null), [all, setAll] = useState(false), [links, setLinks] = useState<Record<string, string>>({});
  const load = useCallback(async () => { try { setD(await api<any>('/api/admin/overview')); } catch (e) { toast(e instanceof ApiError ? e.message : 'Не получилось загрузить', { err: true }); } }, [toast]);
  useEffect(() => { load(); }, [load]);
  if (!d) return <div className="day"><div className="skel" style={{ height: 400 }} /></div>;
  const today = new Date().toISOString().slice(0, 10), days = Array.from({ length: 14 }, (_, k) => addDays(today, k - 13));
  const series = (rows: Array<{ day: string; n: number }>) => days.map(day => { const n = rows.filter(r => r.day === day).reduce((a, r) => a + r.n, 0); return { label: String(+day.slice(8)), v: n, hint: `${human(day)}: ${n}` }; });
  const resetLink = async (id: string) => { try { const r = await api<{ link: string }>(`/api/admin/users/${id}/reset-link`, { method: 'POST' }); setLinks(l => ({ ...l, [id]: r.link })); } catch (e) { toast(e instanceof ApiError ? e.message : 'Не получилось', { err: true }); } };
  const toggle = async (id: string) => { await api(`/api/admin/feedback/${id}/done`, { method: 'POST' }).catch(() => {}); load(); };
  const people = all ? d.people : d.people.slice(0, 30);
  return <div className="day admin-page">
    <header className="dayhead">
      {!wide && <button className="nav" onClick={onBack} aria-label="Назад"><Icon name="chevL" /></button>}
      <div className="daytitle"><span>бета · только для тебя</span><b>Админка</b></div>
      <button className="nav" onClick={load} aria-label="Обновить"><Icon name="repeat" /></button>
    </header>
    <div className="kpis">
      <div className="kpi"><span>Людей</span><b>{d.totals.users}</b><small>анкету прошли {d.totals.onboarded}</small></div>
      <div className="kpi"><span>Сейчас в Lumi</span><b>{d.totals.online}</b><small>за 15 минут · демо за сутки {d.totals.demo1}</small></div>
      <div className="kpi"><span>Заходили</span><b>{d.totals.active1}</b><small>за сутки · 7 дн. {d.totals.active7} · 30 дн. {d.totals.active30}</small></div>
      <div className="kpi"><span>Купили Pro</span><b>{d.billing.active}</b><small>{d.billing.beta ? 'бета: Pro у всех бесплатно' : `≈ ${money(d.billing.mrr)} в месяц`}</small></div>
      <div className="kpi"><span>Вернулись</span><b>{d.retention.cohort ? `${Math.round(d.retention.back / d.retention.cohort * 100)}%` : '—'}</b><small>{d.retention.back} из {d.retention.cohort} · с нами &gt; недели</small></div>
      <div className="kpi"><span>ИИ за 7 дней</span><b>{fmt(d.totals.ai7)}</b><small>обращений</small></div>
      <div className="kpi"><span>Отзывы</span><b>{d.totals.feedbackNew}</b><small>не разобрано</small></div>
    </div>
    <section className="panel"><div className="panel-h"><h2>Воронка</h2><small>все, кроме демо · «вернулись» — среди тех, кто с нами не меньше этого срока</small></div>
      <div className="ad-funnel">{(d.funnel ?? []).map((f: { key: string; name: string; n: number; of: number }) => { const p = f.of ? Math.round(f.n / f.of * 100) : 0; return <div key={f.key} className="ad-fn">
        <span className="ad-fn-name">{f.name}</span>
        <span className="ad-fn-bar"><i style={{ width: `${f.of ? Math.max(2, p) : 0}%` }} /></span>
        <b>{fmt(f.n)}</b><small>{f.of ? `${p}% из ${fmt(f.of)}` : 'пока некого считать'}</small>
      </div>; })}</div>
    </section>
    {(d.cohorts ?? []).length > 0 && <section className="panel"><div className="panel-h"><h2>Когорты по неделям</h2><small>активация — записи в 3 из первых 7 дней · D7/D30 — заходил на 7-й/30-й день или позже · % — от тех, для кого срок уже прошёл</small></div>
      <div className="ad-co-wrap"><table className="ad-co">
        <thead><tr><th>Неделя регистрации</th><th>Регистрации</th><th>Активировались</th><th>Вернулись D7</th><th>Вернулись D30</th><th>Pro</th></tr></thead>
        <tbody>{(d.cohorts as Cohort[]).map(c => <tr key={c.week}>
          <th scope="row">{weekName(c.week)}</th><td><b>{fmt(c.signups)}</b></td>
          <td>{c.activatedOf ? share(c.activatedDone, c.activatedOf) : <><b>{fmt(c.activated)}</b><small className="ad-co-wait">неделя идёт</small></>}</td>
          <td>{share(c.d7, c.d7of)}</td><td>{share(c.d30, c.d30of)}</td><td>{share(c.pro, c.signups)}</td>
        </tr>)}</tbody>
      </table></div>
    </section>}
    <section className="panel"><div className="panel-h"><h2>Заходили по дням</h2><small>открыли приложение</small></div><Bars rows={series(d.visits ?? [])} color="var(--navy)" every={2} /></section>
    <section className="panel"><div className="panel-h"><h2>Активные по дням</h2><small>сделали хоть одну запись</small></div><Bars rows={series(d.active)} color="var(--good)" every={2} /></section>
    <section className="panel"><div className="panel-h"><h2>Регистрации</h2></div><Bars rows={series(d.signups)} color="var(--orange)" every={2} /></section>
    <section className="panel"><div className="panel-h"><h2>Подписки и покупки</h2><small>{d.billing.beta ? 'бета: оплата выключена' : 'по прейскуранту, без комиссий'}</small></div>
      <div className="ad-nums ad-stats">{([['сейчас Pro', d.billing.active], ['месяц', d.billing.month], ['год', d.billing.year], ['свой набор', d.billing.custom], ['отменили продление', d.billing.cancelled], ['закончились', d.billing.expired], ['покупателей всего', d.billing.buyersEver], ['пробный сейчас', d.billing.trialActive], ['пробовали всего', d.billing.trialEver]] as Array<[string, number]>).map(([n, v]) => <span key={n} className={v ? '' : 'zero'}><b>{fmt(v)}</b>{n}</span>)}
        <span><b>{money(d.billing.mrr)}</b>в месяц</span><span><b>{money(d.billing.boughtTotal)}</b>куплено на сумму</span>
        {(['web', 'apple', 'google'] as const).map(k => <span key={k} className={d.billing.bySource[k] ? '' : 'zero'}><b>{d.billing.bySource[k]}</b>{({ web: 'сайт', apple: 'App Store', google: 'Google Play' })[k]}</span>)}</div>
      <Bars rows={series(d.purchases)} color="var(--orange)" every={2} />
    </section>
    <section className="panel"><div className="panel-h"><h2>Как и откуда</h2><small>способы входа · устройства · разделы</small></div>
      <div className="ad-nums ad-stats">
        {([['пароль', d.logins.password], ['Google', d.logins.google], ['Apple', d.logins.apple]] as Array<[string, number]>).map(([n, v]) => <span key={n} className={v ? '' : 'zero'}><b>{fmt(v)}</b>{n}</span>)}
        {Object.entries(d.devices as Record<string, number>).sort((a, b) => b[1] - a[1]).map(([n, v]) => <span key={n}><b>{fmt(v)}</b>{n}</span>)}
      </div>
      <div className="ad-nums ad-stats">{Object.entries(d.sections as Record<string, number>).sort((a, b) => b[1] - a[1]).map(([k, v]) => <span key={k}><b>{fmt(v)}</b>{SECT[k] ?? k}</span>)}</div>
    </section>
    <section className="panel"><div className="panel-h"><h2>ИИ по дням</h2><small>еда, вопросы, голос, шпаргалки</small></div><Bars rows={series(d.ai)} color="var(--quiz)" every={2} /></section>

    <section className="panel"><div className="panel-h"><h2>Отзывы</h2><small>{d.feedback.length}</small></div>
      {d.feedback.length ? <div className="fb-list">{d.feedback.map((f: any) => <article key={f.id} className={`fb ${f.done ? 'done' : ''}`}>
        <div className="fb-head"><b>@{f.username ?? 'удалён'}</b><span>{human(String(f.createdAt).slice(0, 10))} · {f.context?.screen || '—'}{f.context?.size ? ` · ${f.context.size}` : ''}</span></div>
        <p>{f.text}</p>
        <div className="fb-foot"><small>{(f.context?.device ?? '').replace(/^Mozilla\/5\.0 /, '').slice(0, 80)}</small><button className="btn-accent" onClick={() => toggle(f.id)}>{f.done ? 'Вернуть' : 'Разобрано'}</button></div>
      </article>)}</div> : <p className="hint" style={{ textAlign: 'left', margin: 2 }}>Отзывов пока нет.</p>}
    </section>

    <section className="panel"><div className="panel-h"><h2>Люди</h2><small>по последнему входу</small></div>
      <div className="ad-people">{people.map((p: any) => <div key={p.id} className="ad-p">
        <div className="ad-p-head"><b>@{p.username}</b><span>{ago(p.lastSeenAt)}</span></div>
        <small>с {human(String(p.createdAt).slice(0, 10))}{p.onboarded ? '' : ' · анкета не пройдена'}{Array.isArray(p.sections) ? ` · ${p.sections.map((x: string) => SECT[x] ?? x).join(', ')}` : ''}</small>
        <button className="link-btn ad-reset" onClick={() => resetLink(p.id)}>Ссылка для нового пароля</button>
        {links[p.id] && <div className="vs-key"><code>{links[p.id]}</code><button className="btn-accent" onClick={() => navigator.clipboard.writeText(links[p.id]!).then(() => toast('Ссылка скопирована — действует 30 минут'), () => {})}>Скопировать</button></div>}
        <div className="ad-nums">{([['еда', p.meals], ['напитки', p.drinks], ['задачи', p.tasks], ['трен.', p.workouts], ['конспекты', p.materials], ['траты', p.spends], ['дней из 7', p.days7], ['ИИ 7д', p.ai7]] as Array<[string, number]>).map(([n, v]) => <span key={n} className={v ? '' : 'zero'}><b>{fmt(v)}</b>{n}</span>)}</div>
      </div>)}</div>
      {!all && d.people.length > 30 && <button className="link-btn" onClick={() => setAll(true)}>Показать всех · {d.people.length} {plural(d.people.length, 'человек', 'человека', 'человек')}</button>}
    </section>
  </div>;
}
