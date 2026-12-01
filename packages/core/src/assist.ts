/**
 * ИИ-помощник ввода: общие типы действий и локальные проверки текста — без ИИ, мгновенно и бесплатно.
 * - detectList: столбик или нумерованный список («1. Салфетки\n2. Перчатки…», «купить молоко, яйца, лаваш») → задача с подзадачами;
 * - detectRepeat / detectWhen / detectMinutes: повтор, день и время, длительность — через parseWhen;
 * - suggestLocal: всё это одной строкой-предложением под полем; suggestFromActions — то же из ответа ИИ.
 * Ничего не меняется молча: каждое предложение — «Да» / «Оставить как есть».
 */
import { parseWhen } from './when.js';
import type { RepeatRule } from './periods.js';

/* ---------- действия: что помощник предлагает записать ---------- */
export type MealSlot = 'breakfast' | 'lunch' | 'dinner' | 'snack';
export interface MealItem { name: string; grams: number; kcal: number; protein: number; fat: number; carbs: number; fiber?: number; sugar?: number; salt?: number }
export type AssistAction =
  | { type: 'task'; title: string; day: string | null; time: string | null; minutes: number | null; note: string | null; subtasks: string[]; repeat: RepeatRule | null }
  | { type: 'note'; text: string }
  | { type: 'meal'; day: string; time: string | null; slot: MealSlot | null; items: MealItem[] }
  | { type: 'drink'; day: string; time: string | null; drink: string; ml: number; name?: string | null }
  | { type: 'steps'; day: string; steps: number }
  | { type: 'weight'; day: string; kg: number }
  /** отметить свою привычку (habitId — найдена по названию) */
  | { type: 'habitCheck'; day: string; habitId: string; title: string }
  /** новая привычка; check — сразу отметить сегодня */
  | { type: 'habit'; title: string; days: number[]; minutes: number | null; check: boolean }
  | { type: 'expense'; day: string; kind: 'out' | 'in'; amount: number; category: string; categoryName: string; note: string | null }
  | { type: 'date'; title: string; month: number; day: number; year: number | null }
  | { type: 'study'; day: string; topic: string; minutes: number };
export type AssistType = AssistAction['type'];
export const ASSIST_TYPES: AssistType[] = ['task', 'note', 'meal', 'drink', 'steps', 'weight', 'habitCheck', 'habit', 'expense', 'date', 'study'];
/** где набран текст: от этого зависит, что считать «тем же самым», а что — «это скорее заметка» */
export type AssistContext = 'any' | 'task' | 'note' | 'habit' | 'date' | 'food' | 'expense';
export const ASSIST_CONTEXTS: AssistContext[] = ['any', 'task', 'note', 'habit', 'date', 'food', 'expense'];
const TYPE_OF: Partial<Record<AssistContext, AssistType>> = { task: 'task', note: 'note', habit: 'habit', date: 'date', food: 'meal', expense: 'expense' };

/* ---------- мелочи текста ---------- */
const cap = (s: string) => s ? s[0]!.toLocaleUpperCase('ru') + s.slice(1) : s;
/** сравнение без регистра, ё/е и знаков */
export const normText = (s: string) => s.toLocaleLowerCase('ru').replace(/ё/g, 'е').replace(/[^\p{L}\d]+/gu, ' ').trim();
/** нечёткое совпадение названий: «медитацию» ↔ «Медитация», «английским» ↔ «Английский язык» */
export function fuzzyFind<T>(name: string, list: T[], key: (x: T) => string): T | null {
  const q = normText(name); if (!q) return null;
  const stems = (s: string) => normText(s).split(' ').filter(w => w.length > 2).map(w => w.slice(0, Math.max(4, w.length - 2)));
  const qs = stems(name);
  let best: T | null = null, score = 0;
  for (const x of list) {
    const n = normText(key(x)); if (!n) continue;
    let s = n === q ? 100 : n.includes(q) || q.includes(n) ? 60 : 0;
    if (!s) { const ns = stems(key(x)); const hit = qs.filter(a => ns.some(b => a.startsWith(b) || b.startsWith(a))).length; if (hit) s = 20 + 30 * hit / Math.max(qs.length, ns.length); }
    if (s > score) { score = s; best = x; }
  }
  return score >= 35 ? best : null;
}

/* ---------- список ---------- */
export interface ListGuess { title: string; items: string[]; shopping: boolean }
// продукты и хозтовары: по ним список узнаётся как «покупки»
const GROCERY = /(молок|кефир|йогурт|творог|сыр|сметан|масл|яйц|яиц|хлеб|лаваш|батон|булк|мяс|кур|филе|фарш|рыб|колбас|сосис|рис|греч|овсян|круп|макарон|мук|сахар|соль|чай|кофе|сок|вод|лук|картоф|морков|капуст|огур|помидор|томат|зелен|укроп|петрушк|яблок|банан|апельсин|лимон|фрукт|овощ|ягод|орех|шоколад|печень|конфет|салфет|бумаг|перчат|пакет|мыло|шампун|порош|губк|зубн|памперс|подгуз|фольг|плёнк|пленк|батарейк|корм|бульон|соус|майонез|кетчуп|горчиц|специ|перец|чеснок|грибы|творожк|сливк|морожен|вино|пиво)/i;
const SHOP_HEAD = /(покуп|магазин|продукт|купить|заказать)/i, SHOP_TITLE = /^(?:купить|докупить|заказать|покупки|продукты|в магазин\p{L}*)$/iu;
const NUM = /^\s*(?:\d{1,3}\s*[.)\]:]|\d{1,3}\s+-|[-*•–—·▪✓☐□]|\[[ xх]?\])\s*/i;
/** строка списка → позиции: без номера и точек в конце; «Лук ? Картофель ?» — две позиции; «сыры / греческий / творог» — одна */
const itemsOf = (line: string) => line.replace(NUM, '').split(/\s*\?+\s*/).map(x => x.replace(/^[\s,.;:–—-]+|[\s,.;:–—-]+$/g, '').replace(/\s+/g, ' ')).filter(x => x.length > 0).map(x => cap(x).slice(0, 200));

export function detectList(text: string): ListGuess | null {
  const raw = text.replace(/\r/g, '').trim(); if (!raw) return null;
  let lines = raw.split('\n').map(x => x.trim()).filter(Boolean), header: string | null = null, marked = false;
  if (lines.length === 1) {
    const one = lines[0]!, verb = /^(?:(?:надо|нужно|не забыть)\s+)?(купить|докупить|взять|заказать|в магазин[еа]?|список покупок|покупки|список)\s*:?\s+(.+)$/iu.exec(one);
    if ((one.match(/(?:^|\s)\d{1,2}[.)]\s/g) ?? []).length >= 2) { lines = one.split(/(?:^|\s)(?=\d{1,2}[.)]\s)/).map(x => x.trim()).filter(Boolean); marked = true; }
    else if (one.split(';').filter(x => x.trim()).length >= 2) lines = one.split(';');
    else if (verb && verb[2]!.split(/\s*,\s*|\s+и\s+/).filter(Boolean).length >= 2) { header = verb[1]!; lines = verb[2]!.split(/\s*,\s*|\s+и\s+/); marked = true; }
    else {
      const parts = one.split(/\s*,\s*/).filter(Boolean);
      // просто перечисление через запятую: от трёх коротких позиций без глаголов-«когда»
      if (parts.length >= 3 && parts.every(p => p.split(/\s+/).length <= 3 && !/\d{1,2}:\d{2}/.test(p))) lines = parts; else return null;
    }
  } else {
    // «Купить:» или «Список покупок» сверху, без номера — заголовок
    if (/:\s*$/.test(lines[0]!) || (!NUM.test(lines[0]!) && NUM.test(lines[1]!) && lines[0]!.split(/\s+/).length <= 5)) header = lines.shift()!.replace(/:\s*$/, '');
    marked = marked || lines.filter(l => NUM.test(l)).length >= Math.ceil(lines.length / 2);
  }
  if (lines.some(l => l.length > 120 || l.split(/\s+/).length > 14)) return null; // абзацы, а не список
  const seen = new Set<string>(), items: string[] = [];
  for (const l of lines) for (const it of itemsOf(l)) { const k = normText(it); if (k && !seen.has(k)) { seen.add(k); items.push(it); } }
  if (items.length < 2 || (!marked && !header && items.length < 3)) return null;
  const groc = items.filter(x => GROCERY.test(x)).length;
  const shopping = (!!header && SHOP_HEAD.test(header)) || groc / items.length >= 0.4;
  const head = header ? cap(header.replace(/^(?:список\s+)?(?:покупок|покупки)$/i, '').trim()) : '';
  return { title: shopping && (!head || SHOP_TITLE.test(head)) ? 'Список покупок' : head || 'Список', items: items.slice(0, 50), shopping };
}

/* ---------- когда, повтор, длительность ---------- */
export interface RepeatGuess { title: string; rule: RepeatRule; time: string | null }
export function detectRepeat(text: string, today: string): RepeatGuess | null {
  const w = parseWhen(text, today);
  return w.repeat ? { title: cap(w.title), rule: w.repeat, time: w.time } : null;
}
export interface WhenGuess { title: string; day: string | null; time: string | null }
export function detectWhen(text: string, today: string): WhenGuess | null {
  const w = parseWhen(text, today);
  return !w.repeat && (w.day || w.time) ? { title: cap(w.title), day: w.day, time: w.time } : null;
}
/** «40 минут», «полчаса», «1,5 часа», «на 2 часа» → минуты и название без них */
export function detectMinutes(text: string): { title: string; minutes: number } | null {
  const B = '(?<![\\p{L}\\d])', E = '(?![\\p{L}\\d])';
  const tries: Array<[RegExp, (m: RegExpExecArray) => number]> = [
    [new RegExp(`${B}(?:на\\s+)?полчаса${E}`, 'iu'), () => 30],
    [new RegExp(`${B}(?:на\\s+)?полтора\\s+часа${E}`, 'iu'), () => 90],
    [new RegExp(`${B}(?:на\\s+)?(\\d+(?:[.,]\\d+)?)\\s*(?:ч|час|часа|часов)${E}`, 'iu'), m => Math.round(Number(m[1]!.replace(',', '.')) * 60)],
    [new RegExp(`${B}(?:на\\s+)?(\\d{1,4})\\s*(?:мин|минут[аы]?|минуту)${E}`, 'iu'), m => Number(m[1])]
  ];
  for (const [re, val] of tries) {
    const m = re.exec(text); if (!m) continue;
    const minutes = val(m); if (!(minutes >= 1 && minutes <= 1440)) return null;
    const title = (text.slice(0, m.index) + ' ' + text.slice(m.index + m[0].length)).replace(/\s+/g, ' ').replace(/^[\s,.\-–—]+|[\s,\-–—]+$/g, '').trim();
    return { title: cap(title || text.trim()), minutes };
  }
  return null;
}

/* ---------- предложения под полем ---------- */
export type Suggestion =
  | { kind: 'list'; title: string; items: string[]; shopping: boolean }
  | { kind: 'repeat'; title: string; rule: RepeatRule; time: string | null }
  | { kind: 'when'; title: string; day: string | null; time: string | null }
  | { kind: 'minutes'; title: string; minutes: number }
  | { kind: 'title'; title: string }
  /** «это скорее заметка / привычка / важная дата» — записать другим видом */
  | { kind: 'as'; action: AssistAction }
  /** в одной фразе несколько записей */
  | { kind: 'many'; actions: AssistAction[] };

/** локальные предложения для текста в поле; не повторяют то, что поле и так понимает само (repeat/when в строке задачи) */
export function suggestLocal(text: string, today: string, context: AssistContext): Suggestion[] {
  const t = text.trim(); if (t.length < 3) return [];
  const out: Suggestion[] = [], list = detectList(t);
  if (list && context !== 'date' && context !== 'food' && context !== 'expense') return [{ kind: 'list', ...list }];
  if (t.includes('\n') && context !== 'note') return out;
  const rep = detectRepeat(t, today), when = rep ? null : detectWhen(t, today);
  if (context === 'date') {
    if (when?.day && !when.time) { const [, m, d] = when.day.split('-').map(Number); return [{ kind: 'as', action: { type: 'date', title: when.title, month: m!, day: d!, year: null } }]; }
    return out;
  }
  if (context === 'habit') {
    if (rep) out.push({ kind: 'as', action: { type: 'habit', title: rep.title, days: daysOf(rep.rule), minutes: detectMinutes(rep.title)?.minutes ?? null, check: false } });
    return out;
  }
  if (rep) out.push({ kind: 'repeat', ...rep });
  else if (when) out.push({ kind: 'when', ...when });
  const mins = context === 'task' || context === 'any' ? detectMinutes(rep?.title ?? when?.title ?? t) : null;
  if (mins && mins.title.length > 1) out.push({ kind: 'minutes', ...mins });
  return out;
}
/** дни недели привычки по правилу повтора */
export const daysOf = (r: RepeatRule) => r.kind === 'weekdays' ? [1, 2, 3, 4, 5] : r.kind === 'days' && r.days?.length ? [...r.days] : [0, 1, 2, 3, 4, 5, 6];

/** предложения из ответа ИИ: тот же вид — поправки (название, когда, повтор, список), другой вид — «это скорее…» */
export function suggestFromActions(text: string, context: AssistContext, actions: AssistAction[]): Suggestion[] {
  if (!actions.length) return [];
  if (actions.length > 1) return [{ kind: 'many', actions }];
  const a = actions[0]!, own = TYPE_OF[context];
  if (!own || context === 'any') return [{ kind: 'as', action: a }];
  if (a.type !== own) return [{ kind: 'as', action: a }];
  const out: Suggestion[] = [], same = (x: string) => normText(x) === normText(text);
  if (a.type === 'task') {
    if (a.subtasks.length >= 2) return [{ kind: 'list', title: a.title, items: a.subtasks, shopping: /покуп/i.test(a.title) }];
    if (a.repeat) out.push({ kind: 'repeat', title: a.title, rule: a.repeat, time: a.time });
    else if (a.day || a.time) out.push({ kind: 'when', title: a.title, day: a.day, time: a.time });
    if (a.minutes) out.push({ kind: 'minutes', title: a.title, minutes: a.minutes });
    if (!out.length && !same(a.title) && a.title.trim()) out.push({ kind: 'title', title: a.title });
  } else if (a.type === 'note') { if (!same(a.text) && a.text.trim()) out.push({ kind: 'title', title: a.text }); }
  else if (a.type === 'habit') { if (!same(a.title) || a.days.length < 7 || a.minutes) out.push({ kind: 'as', action: a }); }
  else out.push({ kind: 'as', action: a });
  return out;
}

/* ---------- без ИИ: разбор фразы своими силами ---------- */
/** список → задача с подзадачами; повтор/когда → задача; остальное — заметка (как «Запись голосом» без ключа) */
export function localActions(text: string, today: string): AssistAction[] {
  const t = text.trim(); if (!t) return [];
  const list = detectList(t);
  if (list) return [{ type: 'task', title: list.title, day: null, time: null, minutes: null, note: null, subtasks: list.items, repeat: null }];
  const w = parseWhen(t, today);
  if (w.repeat || w.day || w.time) {
    const day = w.repeat ? null : w.day ?? (w.time ? today : null);
    return [{ type: 'task', title: cap(w.title).slice(0, 200), day, time: w.time, minutes: null, note: null, subtasks: [], repeat: w.repeat ?? null }];
  }
  return [{ type: 'note', text: t.slice(0, 4000) }];
}
