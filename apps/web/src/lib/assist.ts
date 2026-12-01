/**
 * Помощник ввода на клиенте: запрос к /api/assist, кэш проверок по тексту, подписи предложений и запись действий
 * через обычные маршруты модулей (то же, что делают формы). Ничего не пишется без «Да» или «Записать всё».
 */
import { addDays, DRINKS, parseDay, type AssistAction, type AssistContext, type LocalAs, type RepeatRule, type Suggestion } from '@bortjournal/core';
import { api } from './api';
import { MONG } from './format';

export type { AssistAction, AssistContext, Suggestion };
/** unsure — фраза не узналась (без ИИ): клиент предлагает плитки «Еда / Вода / Задача / Заметка» */
export interface AssistReply { heard: string; actions: AssistAction[]; suggestions?: Suggestion[]; via: 'ai' | 'local'; message?: string; reason?: 'consent' | 'limit'; unsure?: boolean }

export const nowHm = () => { const d = new Date(); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
export const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const toB64 = (blob: Blob) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] ?? ''); r.onerror = no; r.readAsDataURL(blob); });

/** голос или текст → предложенные записи; as — записать фразу выбранным видом (без ИИ) */
export const assistCommand = (body: { text?: string; audio?: { data: string; mime: string }; day?: string; context?: AssistContext; as?: LocalAs }) =>
  api<AssistReply>('/api/assist', { method: 'POST', body: { ...body, mode: 'command' } });
/** надиктовать в поле: только текст */
export const dictate = (audio: { data: string; mime: string }, context: AssistContext) =>
  api<{ heard: string }>('/api/assist', { method: 'POST', body: { audio, context, mode: 'dictate' } }).then(r => r.heard);

// проверка набранного — одна на текст и место: повторный ввод того же ничего не стоит (ответы «без согласия/лимит» не запоминаются)
const reviews = new Map<string, Promise<AssistReply>>();
/**
 * проверить набранный текст ИИ — только по явной кнопке «✨ Проверить» (стоит обращения к ИИ). Фоновые проверки — suggestLocal
 * на клиенте, без сети. Без согласия и сверх лимита сервер тихо отвечает локальными проверками (reason)
 */
export function review(text: string, context: AssistContext) {
  const key = `${context}|${text.trim()}`;
  let p = reviews.get(key);
  if (!p) {
    p = api<AssistReply>('/api/assist', { method: 'POST', body: { text, context, mode: 'review', explicit: true } }).then(r => { if (r.reason) reviews.delete(key); return r; },
      () => { reviews.delete(key); return { heard: text, actions: [], suggestions: [], via: 'local' as const }; });
    reviews.set(key, p); if (reviews.size > 200) reviews.delete(reviews.keys().next().value!);
  }
  return p;
}
/** стоит ли звать ИИ: короткое и простое проверять незачем */
export const worthReview = (text: string) => { const t = text.trim(); return t.length >= 12 && t.split(/\s+/).length >= 2; };

/* ---------- подписи ---------- */
const WD = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
export const SLOT_NAMES: Record<string, string> = { breakfast: 'Завтрак', lunch: 'Обед', dinner: 'Ужин', snack: 'Перекус' };
export const dayWords = (d: string, today: string) => d === today ? 'сегодня' : d === addDays(today, 1) ? 'завтра' : d === addDays(today, -1) ? 'вчера' : d === addDays(today, 2) ? 'послезавтра' : `${parseDay(d).getUTCDate()} ${MONG[parseDay(d).getUTCMonth()]}`;
export function ruleWords(r: RepeatRule) {
  if (r.kind === 'daily') return 'каждый день';
  if (r.kind === 'weekdays') return 'по будням';
  if (r.kind === 'weekly') return 'каждую неделю';
  if (r.kind === 'monthly') return 'каждый месяц';
  const d = [...(r.days ?? [])].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  return d.length === 2 && d.includes(6) && d.includes(0) ? 'по выходным' : `по ${d.map(x => WD[x]).join(', ')}`;
}
const plural = (n: number, one: string, few: string, many: string) => { const a = n % 10, b = n % 100; return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many; };
export const items = (n: number) => `${n} ${plural(n, 'позиция', 'позиции', 'позиций')}`;
const KIND_AS: Record<string, string> = { note: 'заметка', habit: 'привычка', habitCheck: 'отметка привычки', date: 'важная дата', task: 'задача', meal: 'еда', drink: 'напиток', expense: 'трата', study: 'учёба', steps: 'шаги', weight: 'вес' };

/** одна строка предложения под полем */
const SAME: Partial<Record<AssistContext, AssistAction['type']>> = { habit: 'habit', date: 'date', note: 'note', task: 'task', food: 'meal', expense: 'expense' };
export function suggestionText(s: Suggestion, today: string, context?: AssistContext): string {
  switch (s.kind) {
    case 'list': return `${s.shopping ? 'Похоже на список покупок' : `Похоже на список «${s.title}»`} — создать? (${items(s.items.length)})`;
    case 'repeat': return `Сделать повторяющейся: ${ruleWords(s.rule)}${s.time ? ` в ${s.time}` : ''}? «${s.title}»`;
    case 'when': return `Поставить на ${s.day ? dayWords(s.day, today) : 'сегодня'}${s.time ? `, ${s.time}` : ''}? «${s.title}»`;
    case 'minutes': return `Длительность ${s.minutes} мин? «${s.title}»`;
    case 'title': return `Исправить: «${s.title}»?`;
    case 'as': {
      const a = s.action, body = a.type === 'note' ? `«${a.text.slice(0, 80)}${a.text.length > 80 ? '…' : ''}»` : a.type === 'habit' ? `«${a.title}»${a.days.length < 7 ? ` (${a.days.length === 5 && !a.days.includes(0) && !a.days.includes(6) ? 'по будням' : `${a.days.length} дн. в неделю`})` : ''}` : actionText(a, today);
      return context && SAME[context] === a.type ? `Заполнить: ${body}?` : `Это скорее ${KIND_AS[a.type] ?? 'другое'}: ${body} — так и записать?`;
    }
    case 'many': return `Тут ${s.actions.length} ${plural(s.actions.length, 'запись', 'записи', 'записей')}: ${s.actions.map(a => actionText(a, today)).join('; ')} — записать все?`;
  }
}
/** действие одной строкой: для карточки, предложений и итогового тоста */
export function actionText(a: AssistAction, today: string): string {
  const fmt = (n: number) => String(Math.round(n * 10) / 10).replace('.', ',');
  switch (a.type) {
    case 'task': return `${a.repeat ? '↻ ' : ''}«${a.title}»${a.repeat ? ` ${ruleWords(a.repeat)}` : a.day ? ` ${dayWords(a.day, today)}` : ''}${a.time ? ` ${a.time}` : ''}${a.subtasks.length ? ` (${a.subtasks.length} ${plural(a.subtasks.length, 'пункт', 'пункта', 'пунктов')})` : ''}`;
    case 'note': return `заметка «${a.text.slice(0, 60)}${a.text.length > 60 ? '…' : ''}»`;
    case 'meal': return `${a.slot ? SLOT_NAMES[a.slot]!.toLowerCase() : 'еда'}: ${a.items.map(i => i.name.toLowerCase()).join(', ')} — ${Math.round(a.items.reduce((s, i) => s + i.kcal, 0))} ккал`;
    case 'drink': return `${(a.drink === 'custom' ? a.name : DRINKS[a.drink]?.name ?? 'напиток')!.toLowerCase()} ${a.ml} мл`;
    case 'steps': return `${a.steps.toLocaleString('ru')} шагов`;
    case 'weight': return `вес ${fmt(a.kg)} кг`;
    case 'habitCheck': return `отметить «${a.title}»`;
    case 'habit': return `привычка «${a.title}»${a.check ? ' + отметка' : ''}`;
    case 'expense': return `${a.kind === 'in' ? 'доход' : 'трата'} ${a.amount.toLocaleString('ru')} — ${a.categoryName}`;
    case 'date': return `«${a.title}» — ${a.day} ${MONG[a.month - 1]}`;
    case 'study': return `${a.topic} — ${a.minutes} мин`;
  }
}

/* ---------- запись действий ---------- */
const HABIT_ICON: Array<[RegExp, string]> = [[/вод|пить/i, 'drop'], [/шаг|ходь|гуля|прогул/i, 'steps'], [/зал|спорт|трен|заряд|отжим/i, 'gym'], [/чит|книг/i, 'books'], [/англ|учё|учеб|язык/i, 'study'], [/медит|дыха/i, 'leaf'], [/сон|спат/i, 'bed'], [/витамин|таблет/i, 'pill']];
/** записать одно действие обычными маршрутами; ошибка — ApiError с понятным текстом */
export async function runAction(a: AssistAction, today: string): Promise<void> {
  const timeFor = (day: string, t: string | null) => t ?? (day === today ? nowHm() : null);
  switch (a.type) {
    case 'task': {
      if (a.repeat) { await api('/api/plans/series', { method: 'POST', body: { title: a.title, time: a.time, minutes: a.minutes, note: a.note ?? '', rule: a.repeat, startOn: a.day && a.day > today ? a.day : today } }); return; }
      const t = await api<{ id?: string }>('/api/plans/tasks', { method: 'POST', body: { title: a.title, day: a.day, time: a.day ? a.time : null, minutes: a.minutes, note: a.note } });
      if (t?.id) for (const title of a.subtasks) await api('/api/plans/tasks', { method: 'POST', body: { title, parentId: t.id } });
      return;
    }
    case 'note': await api('/api/plans/notes', { method: 'POST', body: { text: a.text, day: today } }); return;
    case 'meal': await api('/api/food/meals/batch', { method: 'POST', body: { day: a.day, time: timeFor(a.day, a.time), slot: a.slot, source: 'text',
      items: a.items.map(({ unknown: _u, ...i }) => ({ ...i, name: `${i.name}${i.grams ? `, ${Math.round(i.grams)} г` : ''}` })) } }); return;
    case 'drink': await api('/api/food/drinks', { method: 'POST', body: { day: a.day, time: timeFor(a.day, a.time), type: a.drink, ml: a.ml, ...(a.drink === 'custom' ? { name: a.name, kcalPer100: 0, sugarPer100: 0 } : {}) } }); return;
    case 'steps': await api('/api/body/day', { method: 'PUT', body: { day: a.day, steps: a.steps } }); return;
    case 'weight': await api('/api/body/day', { method: 'PUT', body: { day: a.day, weightKg: a.kg } }); return;
    case 'habitCheck': await api(`/api/habits/${a.habitId}/check`, { method: 'PUT', body: { day: a.day, done: true } }); return;
    case 'habit': {
      const icon = HABIT_ICON.find(([re]) => re.test(a.title))?.[1] ?? 'star';
      const h = await api<{ id?: string }>('/api/habits', { method: 'POST', body: { title: a.title, days: a.days, minutes: a.minutes, color: 'gym', icon: `ic:${icon}` } });
      if (a.check && h?.id) await api(`/api/habits/${h.id}/check`, { method: 'PUT', body: { day: today, done: true } });
      return;
    }
    case 'expense': await api('/api/budget/entries', { method: 'POST', body: { day: a.day, time: a.day === today ? nowHm() : null, kind: a.kind, amount: a.amount, category: a.category, note: a.note ?? '' } }); return;
    case 'date': await api('/api/plans/dates', { method: 'POST', body: { title: a.title, month: a.month, day: a.day, year: a.year } }); return;
    case 'study': await api('/api/study/sessions', { method: 'POST', body: { day: a.day, topic: a.topic, minutes: a.minutes } }); return;
  }
}
