/**
 * Выводы анализа еды за период (Pro): рекомендации по правилам, «неделя к неделе», лучший день и ровность.
 * Без ИИ: всё считается из записей, поэтому бесплатно, мгновенно и проверяемо тестами.
 * Сегодняшний день не судим — он ещё идёт.
 */
import { addDays, plural } from '@bortjournal/core';
import type { Norms } from '../../core/context.js';
import type { Tx } from '../../db/index.js';
import { dayTotals, entries, kcalLevel, mealNut, seriesNorms, type E } from './analysis.js';
import { baseFoodName } from './nutrients.js';

export type Tone = 'bad' | 'warn' | 'good' | 'info';
export interface Advice { key: string; icon: string; tone: Tone; title: string; tip: string; why: string; impact: number; day?: string }

const fmt = (v: number) => Math.round(v).toLocaleString('ru-RU'), f1 = (v: number) => (Math.round(v * 10) / 10).toLocaleString('ru-RU');
const days = (n: number) => `${n} ${plural(n, 'день', 'дня', 'дней')}`, ofDays = (n: number) => `${n} ${plural(n, 'дня', 'дней', 'дней')}`;
const hm = (t: string | null) => t && /^\d{2}:\d{2}$/.test(t) ? +t.slice(0, 2) * 60 + +t.slice(3) : null;
const avg = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
/** приём пищи по времени, как на экране: завтрак 5–11, обед 11–16, ужин 18–22 */
const slotOf = (m: { slot: string | null; time: string | null }) => {
  if (m.slot && ['breakfast', 'lunch', 'dinner', 'snack'].includes(m.slot)) return m.slot;
  const t = hm(m.time); return t === null ? 'snack' : t >= 300 && t < 660 ? 'breakfast' : t >= 660 && t < 960 ? 'lunch' : t >= 1080 && t < 1320 ? 'dinner' : 'snack';
};
const SLOT_IN: Record<string, string> = { breakfast: 'в завтрак', lunch: 'в обед', dinner: 'в ужин' };

/** что внесло больше всего в показатель за дни периода: название без веса → сумма */
function topBy(e: E, ds: Set<string>, f: (m: E['ms'][number]) => number, drink?: (d: E['ds'][number]) => number) {
  const by = new Map<string, { name: string; v: number; n: number }>(); let all = 0;
  const add = (name: string, v: number) => { if (v <= 0) return; const k = name.toLowerCase(), r = by.get(k) ?? by.set(k, { name, v: 0, n: 0 }).get(k)!; r.v += v; r.n++; all += v; };
  for (const m of e.ms) if (ds.has(m.day)) add(baseFoodName(m.name) || m.name, f(m));
  if (drink) for (const d of e.ds) if (ds.has(d.day)) add(d.name, drink(d));
  return { top: [...by.values()].sort((a, b) => b.v - a.v), all };
}

export async function foodInsights(db: Tx, userId: string, ctx: { today: string; norms: Norms; sex: string | null }, from: string, to: string) {
  const t = ctx.today, N = seriesNorms(ctx.norms, ctx.sex), last = [to, addDays(t, -1)].sort()[0]!;
  const e = await entries(db, userId, [from, addDays(t, -14)].sort()[0]!, to);
  const period: string[] = []; for (let d = from; d <= last; d = addDays(d, 1)) period.push(d);
  const rows = period.map(d => ({ d, x: dayTotals(e, d) })).filter(r => r.x.meals > 0), n = rows.length, set = new Set(rows.map(r => r.d));
  const kOk = (r: typeof rows[number]) => kcalLevel(r.x.kcal, N.kcal) === 'good', pOk = (r: typeof rows[number]) => !N.protein || r.x.protein >= N.protein * 0.9;

  // ровность: дни в норме калорий и белка, серия до вчера
  let streak = 0;
  for (let d = last; d >= from; d = addDays(d, -1)) { const r = rows.find(x => x.d === d); if (!r || !kOk(r)) break; streak++; }
  const consistency = { period: period.length, logged: n, kcal: rows.filter(kOk).length, protein: rows.filter(pOk).length, both: rows.filter(r => kOk(r) && pOk(r)).length, streak };

  // лучший день: ближе к норме калорий, белок добран, клетчатки больше, сахар и соль в пределах
  let best = null;
  if (n >= 3) {
    const score = (x: typeof rows[number]['x']) => -Math.abs(x.kcal / N.kcal - 1) * 3 + Math.min(1, x.protein / (N.protein || 1)) + Math.min(1, x.fiber / N.fiber) * 0.6
      - Math.max(0, x.sugar / N.sugar - 1) * 0.5 - Math.max(0, x.salt / N.salt - 1) * 0.5;
    const b = rows.slice().sort((p, q) => score(q.x) - score(p.x))[0]!, x = b.x, why: string[] = [];
    if (kOk(b)) why.push(`калории — ${Math.round(x.kcal / N.kcal * 100)}% нормы`);
    if (N.protein && x.protein >= N.protein * 0.9) why.push(`белок ${fmt(x.protein)} из ${fmt(N.protein)} г`);
    if (x.fiber >= N.fiber * 0.8) why.push(`клетчатка ${f1(x.fiber)} г${x.est.fiber ? ' (≈)' : ''}`);
    if (x.sugar <= N.sugar) why.push('сахар в пределах');
    const meals = e.ms.filter(m => m.day === b.d).sort((p, q) => q.kcal - p.kcal).slice(0, 3).map(m => baseFoodName(m.name) || m.name);
    best = { day: b.d, kcal: x.kcal, protein: x.protein, fiber: x.fiber, why, meals };
  }

  // неделя к неделе: 7 завершённых дней против 7 до них — независимо от периода графика
  const week = (a: number, b: number) => {
    const ds = Array.from({ length: 7 }, (_, k) => addDays(t, -b + k)).filter(d => d <= addDays(t, -a));
    const rs = ds.map(d => dayTotals(e, d)), food = rs.filter(x => x.meals > 0), wat = rs.filter(x => x.waterMl > 0);
    return { days: food.length, kcal: Math.round(avg(food.map(x => x.kcal))), protein: Math.round(avg(food.map(x => x.protein))), fiber: Math.round(avg(food.map(x => x.fiber)) * 10) / 10,
      sugar: Math.round(avg(food.map(x => x.sugar))), water: Math.round(avg(wat.map(x => x.waterMl))) };
  };
  const cur = week(1, 7), prev = week(8, 14), weeks = cur.days >= 2 && prev.days >= 2 ? { cur, prev } : null;

  // рекомендации: каждое правило — конкретная цифра, что сделать и зачем; выше — что сильнее влияет
  const out: Advice[] = [];
  if (n >= 3) {
    const aK = avg(rows.map(r => r.x.kcal)), aP = avg(rows.map(r => r.x.protein)), aF = avg(rows.map(r => r.x.fiber)), estF = rows.some(r => r.x.est.fiber > 0);
    if (N.protein && aP < N.protein * 0.9) {
      // в какой приём белка меньше всего — туда и совет; продукты — свои, если такие уже ест
      const per: Record<string, number> = { breakfast: 0, lunch: 0, dinner: 0 }, cnt: Record<string, Set<string>> = { breakfast: new Set(), lunch: new Set(), dinner: new Set() };
      for (const m of e.ms) if (set.has(m.day)) { const s = slotOf(m); if (s in per) { per[s]! += m.protein; cnt[s]!.add(m.day); } }
      const used = Object.keys(per).filter(s => cnt[s]!.size >= n / 3), slot = used.sort((a, b) => per[a]! / cnt[a]!.size - per[b]! / cnt[b]!.size)[0];
      const mine = topBy(e, set, m => m.kcal > 40 && m.protein * 4 / m.kcal >= 0.3 && m.protein >= 10 ? 1 : 0).top.slice(0, 2).map(x => `«${x.name}»`);
      const gap = N.protein - aP;
      out.push({ key: 'protein', icon: 'target', tone: gap > N.protein * 0.25 ? 'bad' : 'warn', impact: 50 + gap / N.protein * 100,
        title: `Белка в среднем ${fmt(aP)} г из ${fmt(N.protein)}`,
        tip: `Добавь ${mine.length ? mine.join(' или ') : 'творог, яйца или курицу'}${slot ? ` ${SLOT_IN[slot]}` : ''} — это закроет ${fmt(gap)} г`,
        why: 'Белок держит сытость и сохраняет мышцы' });
    }
    if (aF < N.fiber * 0.7) {
      const white = topBy(e, set, m => /(^|\s)рис(?!\s*бур)|макарон|паста|спагетти|хлеб бел|батон|лаваш/i.test(m.name) ? 1 : 0).top[0];
      out.push({ key: 'fiber', icon: 'leaf', tone: aF < N.fiber * 0.5 ? 'bad' : 'warn', impact: 40 + (1 - aF / N.fiber) * 60,
        title: `Клетчатки мало: ${f1(aF)} из ${N.fiber} г${estF ? ' (≈)' : ''}`,
        tip: white ? `Замени «${white.name}» на гречку, булгур или цельнозерновое — плюс овощи к обеду и ужину` : 'Овощи к обеду и ужину, крупы вместо белого гарнира, бобовые 2–3 раза в неделю',
        why: estF ? 'Сытость, ровный сахар крови, кишечник. Часть посчитана по названиям блюд' : 'Сытость, ровный сахар крови, кишечник' });
    }
    if (aK > N.kcal * 1.1) {
      const src = topBy(e, set, m => m.kcal, d => d.t.kcal), top = src.top[0], drinkK = e.ds.filter(d => set.has(d.day)).reduce((a, d) => a + d.t.kcal, 0);
      out.push({ key: 'kcal-over', icon: 'flame', tone: 'bad', impact: 45 + (aK / N.kcal - 1) * 150,
        title: `Калорий в среднем ${fmt(aK)} — на ${fmt(aK - N.kcal)} больше нормы`,
        tip: src.all && drinkK / src.all > 0.1 ? `Напитки — ${Math.round(drinkK / src.all * 100)}% калорий: вода или «без сахара» — самый простой резерв`
          : top && top.v / src.all >= 0.12 ? `«${top.name}» — ${Math.round(top.v / src.all * 100)}% калорий периода: порция поменьше уже даст разницу` : 'Порции на треть меньше или перекус — фрукт вместо сладкого',
        why: `За месяц это ≈${f1((aK - N.kcal) * 30 / 7700)} кг` });
    } else if (aK < N.kcal * 0.8) {
      out.push({ key: 'kcal-under', icon: 'flame', tone: 'warn', impact: 40 + (1 - aK / N.kcal) * 100,
        title: `Калорий мало: в среднем ${fmt(aK)} из ${fmt(N.kcal)}`, tip: 'Проверь, всё ли записываешь. Если да — добавь перекус с белком',
        why: 'Сильный недобор тормозит обмен и отнимает силы' });
    }
    const sugarOver = rows.filter(r => r.x.sugar > N.sugar).length;
    if (sugarOver >= 2 && sugarOver / n >= 0.4) {
      const top = topBy(e, set, m => mealNut(m).sugar, d => d.t.sugar).top[0];
      out.push({ key: 'sugar', icon: 'drop', tone: sugarOver / n >= 0.6 ? 'bad' : 'warn', impact: 30 + sugarOver / n * 40,
        title: `Сахар выше ${N.sugar} г — ${sugarOver} из ${ofDays(n)}`, tip: top ? `Больше всего сахара даёт «${top.name}» — попробуй реже или меньше` : 'Сладкое — после еды, а не отдельным перекусом',
        why: 'Скачки энергии и тяга к сладкому' });
    }
    const saltOver = rows.filter(r => r.x.salt > N.salt).length;
    if (saltOver >= 2 && saltOver / n >= 0.5) {
      const top = topBy(e, set, m => mealNut(m).salt).top[0];
      out.push({ key: 'salt', icon: 'scale', tone: 'warn', impact: 25 + saltOver / n * 30,
        title: `Соли больше ${N.salt} г — ${saltOver} из ${ofDays(n)}`, tip: top ? `Больше всего соли — «${top.name}». Не досаливай и бери соусы реже` : 'Не досаливай за столом, соусы и колбасы — реже',
        why: 'Давление и отёки' });
    }
    const cafRows = period.map(d => dayTotals(e, d)).filter(x => x.caffeine > 0), cafOver = cafRows.filter(x => x.caffeine > N.caffeine).length;
    if (cafOver >= 2 || (cafRows.length && cafOver / cafRows.length >= 0.3 && cafOver)) {
      out.push({ key: 'caffeine', icon: 'cup', tone: 'warn', impact: 30 + cafOver / Math.max(1, period.length) * 60,
        title: `Кофеин выше ${N.caffeine} мг — ${cafOver} из ${ofDays(period.length)}`, tip: 'Последняя чашка — до 15:00, вторую замени на чай или кофе без кофеина',
        why: 'Кофеин мешает сну ещё 6–8 часов' });
    }
    const wat = period.map(d => dayTotals(e, d).waterMl).filter(w => w > 0), aW = avg(wat);
    if (N.water && wat.length >= 3 && aW < N.water * 0.8) {
      out.push({ key: 'water', icon: 'drop', tone: 'warn', impact: 25 + (1 - aW / N.water) * 50,
        title: `Воды в среднем ${f1(aW / 1000)} из ${f1(N.water / 1000)} л`, tip: 'Стакан к каждому приёму пищи — уже плюс литр', why: 'Жажду легко спутать с голодом' });
    }
    let late = 0, timed = 0;
    for (const m of e.ms) if (set.has(m.day)) { const mm = hm(m.time); if (mm === null) continue; timed += m.kcal; if (mm >= 1260 || mm < 240) late += m.kcal; }
    if (timed && late / timed > 0.25) {
      out.push({ key: 'late', icon: 'moon', tone: 'warn', impact: 20 + (late / timed - 0.25) * 100,
        title: `После 21:00 — ${Math.round(late / timed * 100)}% калорий`, tip: 'Ужин на час раньше или легче, поздний перекус — кефир или творог', why: 'Поздняя еда мешает сну и восстановлению' });
    }
    const wkd = (d: string) => { const w = new Date(`${d}T12:00:00Z`).getUTCDay(); return w === 0 || w === 6; };
    const we = rows.filter(r => wkd(r.d)), wd = rows.filter(r => !wkd(r.d));
    if (we.length >= 2 && wd.length >= 3) {
      const diff = avg(we.map(r => r.x.kcal)) - avg(wd.map(r => r.x.kcal));
      if (Math.abs(diff) / N.kcal > 0.15) out.push(diff > 0
        ? { key: 'weekend', icon: 'calendar', tone: 'warn', impact: 25 + diff / N.kcal * 60, title: `В выходные на ${fmt(diff)} ккал больше, чем в будни`,
          tip: 'Спланируй выходные: один свободный приём, а не весь день', why: `За месяц это ≈${fmt(diff * 8.6)} ккал сверху` }
        : { key: 'weekend', icon: 'calendar', tone: 'info', impact: 15 + -diff / N.kcal * 40, title: `В будни на ${fmt(-diff)} ккал больше, чем в выходные`,
          tip: 'Проверь перекусы на работе — их легко съесть, не заметив', why: 'Будни — пять дней из семи' });
    }
    if (period.length >= 5 && n / period.length < 0.6) {
      out.push({ key: 'gaps', icon: 'camera', tone: 'info', impact: 15, title: `Записи есть в ${n} из ${ofDays(period.length)}`,
        tip: 'Фото тарелки — пять секунд. Чем полнее записи, тем точнее советы', why: 'Пропуски прячут привычки' });
    }
    const aFat = avg(rows.map(r => r.x.fat));
    if (N.fat && aFat > N.fat * 1.15) {
      const top = topBy(e, set, m => m.fat).top[0];
      out.push({ key: 'fat', icon: 'drop', tone: aFat > N.fat * 1.35 ? 'bad' : 'warn', impact: 28 + (aFat / N.fat - 1) * 80,
        title: `Жиров в среднем ${fmt(aFat)} г из ${fmt(N.fat)}`, tip: top ? `Больше всего жира даёт «${top.name}» — порция поменьше или вариант постнее` : 'Масло — ложкой, а не на глаз; соусы и сыр — реже',
        why: 'Жир — самый калорийный: 9 ккал на грамм' });
    }
    // сильные стороны: в рекомендациях — чтобы было видно, что уже получается (ниже по важности)
    const okK = consistency.kcal / n;
    if (okK < 0.5 && aK >= N.kcal * 0.8 && aK <= N.kcal * 1.1) {
      const over = rows.filter(r => kcalLevel(r.x.kcal, N.kcal) === 'bad' || kcalLevel(r.x.kcal, N.kcal) === 'warn').length;
      out.push({ key: 'kcal-swing', icon: 'repeat', tone: 'warn', impact: 30 + (0.5 - okK) * 60, title: `В норме калорий только ${consistency.kcal} из ${ofDays(n)}`,
        tip: over > n - consistency.kcal - over ? 'Чаще перебор: заранее реши ужин, не доедай «чтобы не пропало»' : 'Чаще недобор: держи под рукой перекус с белком',
        why: 'В среднем норма, но дни скачут — ровные дни легче даются' });
    } else if (okK >= 0.6) out.push({ key: 'kcal-ok', icon: 'check', tone: 'good', impact: 12, title: `Калории в норме ${consistency.kcal} из ${ofDays(n)}`, tip: 'Хороший ритм — продолжай в том же духе', why: '' });
    if (N.protein && aP >= N.protein * 0.9) out.push({ key: 'protein-ok', icon: 'target', tone: 'good', impact: 11, title: `Белок добран: в среднем ${fmt(aP)} из ${fmt(N.protein)} г`, tip: 'Держи белковый продукт в каждом приёме — и так останется', why: '' });
    if (aF >= N.fiber * 0.9) out.push({ key: 'fiber-ok', icon: 'leaf', tone: 'good', impact: 10, title: `Клетчатки хватает: ${f1(aF)} г в среднем`, tip: 'Овощи и крупы делают своё дело', why: '' });
    if (streak >= 3) out.push({ key: 'streak', icon: 'medal', tone: 'good', impact: 18 + streak, title: `${days(streak)} подряд в норме калорий`, tip: 'Так держать — ровные дни важнее идеальных', why: '' });
    if (!out.some(a => a.tone !== 'info')) out.push({ key: 'ok', icon: 'check', tone: 'good', impact: 10, title: 'Постоянных перекосов не видно', tip: 'Калории, белок и остальное в среднем близко к норме', why: '' });
  }
  const advice = out.sort((a, b) => b.impact - a.impact).slice(0, 5).map(a => ({ ...a, impact: Math.round(a.impact) }));
  return { from, to: last, today: t, norms: N, logged: n, advice, consistency, best, weeks };
}
