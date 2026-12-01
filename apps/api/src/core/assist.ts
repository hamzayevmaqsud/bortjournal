/**
 * Помощник ввода: POST /api/assist — фраза текстом или голосом → список предложенных записей (ничего не пишет сам).
 * mode:
 * - command (по умолчанию) — «Скажи — Lumi запишет»: в одной фразе может быть несколько записей (еда с КБЖУ, вода, шаги, вес,
 *   привычка, трата, важная дата, заметка, учёба, задача с повтором или подзадачами). Клиент показывает карточку, человек
 *   правит и подтверждает, записи уходят в обычные маршруты модулей.
 * - review — проверка набранного в поле (context): опечатки, «когда», повтор, список, «это скорее заметка».
 *   ИИ зовётся только по явной кнопке «✨ Проверить» (explicit: true); фоновая проверка (пока печатаешь, после добавления
 *   задачи) — всегда локальная и бесплатная. Без согласия, лимита или ключа ИИ — тоже тихо только локальные проверки.
 * - dictate — только распознать речь в текст для поля.
 * Ответ ИИ проверяется здесь: виды, границы чисел, даты, привычка и категория — только свои.
 * Без ключа ИИ голос не разобрать (понятная ошибка), а текст разбирается локально (localParse в packages/core/src/assist-local.ts):
 * вода, шаги, вес, траты, еда по справочнику, привычки, учёба, задачи — по частям фразы; ничего не узнали — unsure, клиент
 * предлагает плитки «Еда / Вода / Задача / Заметка», а выбранную плитку присылает как as — разбор этим видом, без ИИ.
 * Тариф: оценка еды ИИ — это «Фото и описание еды» (Pro, раздел food). Без него еда из ответа ИИ пересчитывается по справочнику.
 * Записи платных разделов (трата, учёба, повтор) помощник предлагает всем, а карточка у бесплатного показывает их с «PRO»
 * и ссылкой на подписку — подтверждение не упирается в 402.
 */
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { addDays, ASSIST_CONTEXTS, DRINKS, fuzzyFind, hasFeature, isDay, LOCAL_AS, localNow, localParse, parseDay, REPEAT_KINDS, suggestFromActions, suggestLocal,
  type AssistAction, type AssistContext, type LocalAs, type MealItem, type MealSlot, type RepeatRule } from '@bortjournal/core';
import type { DB, Tx } from '../db/index.js';
import { MODULES_LIST } from '../modules/index.js';
import { ConsentError, takeAi } from './ai-quota.js';
import { requireUser } from './auth.js';
import { subscription } from './billing.js';
import { AI, aiEnabled, gemini } from './gemini.js';
import { bad, HttpError, uid } from './http.js';
import type { AssistHints } from './module.js';
import { cleanFoodItem, NUTRITION as N } from './nutrition.js';
import { users } from './schema.js';

const WD = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
const SLOTS: MealSlot[] = ['breakfast', 'lunch', 'dinner', 'snack'];
const PLACE: Record<AssistContext, string> = { any: 'общая строка «Скажи — Lumi запишет»', task: 'поле новой задачи', note: 'поле заметки', habit: 'название новой привычки', date: 'название важной даты', food: 'описание еды', expense: 'заметка к трате' };
const ITEM = { type: 'OBJECT', properties: { name: { type: 'STRING' }, grams: { type: 'NUMBER' }, kcal: { type: 'NUMBER' }, protein: { type: 'NUMBER' }, fat: { type: 'NUMBER' }, carbs: { type: 'NUMBER' }, fiber: { type: 'NUMBER' }, sugar: { type: 'NUMBER' }, salt: { type: 'NUMBER' } }, required: ['name', 'grams', 'kcal', 'protein', 'fat', 'carbs'] };
const S = { type: 'STRING', nullable: true }, NUM = { type: 'NUMBER', nullable: true };
export const ASSIST_SCHEMA = { type: 'OBJECT', properties: {
  heard: { type: 'STRING' },
  actions: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
    type: { type: 'STRING', enum: ['task', 'note', 'meal', 'drink', 'steps', 'weight', 'habitCheck', 'habit', 'expense', 'date', 'study'] },
    title: S, text: S, day: S, time: S, minutes: NUM, note: S,
    subtasks: { type: 'ARRAY', items: { type: 'STRING' } },
    repeat: { type: 'STRING', enum: ['none', ...REPEAT_KINDS] }, repeatDays: { type: 'ARRAY', items: { type: 'INTEGER' } },
    slot: { type: 'STRING', enum: ['none', ...SLOTS] }, items: { type: 'ARRAY', items: ITEM },
    drink: { type: 'STRING', enum: Object.keys(DRINKS) }, ml: NUM, steps: NUM, kg: NUM, habit: S,
    amount: NUM, flow: { type: 'STRING', enum: ['out', 'in'] }, category: S, month: NUM, dayOfMonth: NUM, year: NUM, topic: S
  }, required: ['type'] } }
}, required: ['heard', 'actions'] };
const DICTATE_SCHEMA = { type: 'OBJECT', properties: { heard: { type: 'STRING' } }, required: ['heard'] };

export interface AssistNow { day: string; hm: string; target: string }
function promptOf(mode: 'command' | 'review', context: AssistContext, now: AssistNow, hints: AssistHints, input: { text: string; audio: boolean }) {
  const cats = (k: 'out' | 'in') => (hints.categories ?? []).filter(c => c.kind === k).map(c => `${c.key} — ${c.name}`).join('; ') || 'нет';
  const habits = (hints.habits ?? []).map(h => `«${h.title}»`).join(', ') || 'нет';
  return [`Ты — помощник ввода личного журнала Lumi. Пользователь пишет или говорит по-русски.`,
    `Сейчас у пользователя: ${now.day} (${WD[parseDay(now.day).getUTCDay()]}), ${now.hm}. День записи по умолчанию (еда, вода, шаги, вес, траты, учёба): ${now.target}.`,
    input.audio ? 'Сначала распознай речь из аудио и запиши дословно в heard (с заглавной и знаками препинания).' : `Текст: «${input.text.slice(0, 3000)}». heard — этот текст.`,
    mode === 'review'
      ? `Человек набрал этот текст в месте «${PLACE[context]}». Проверь его и верни, как правильнее записать (обычно ОДНА запись): исправь опечатки, сделай название ясным и коротким с заглавной, вынеси дату, время, длительность и повтор из текста в поля. Если это скорее другой вид записи (заметка, привычка, важная дата, задача) — верни запись этого вида. Если перечислено несколько вещей — одна задача со subtasks. Если всё уже хорошо — верни запись того же вида с тем же текстом.`
      : `Место ввода: ${PLACE[context]}. Разбери фразу на записи (actions). В одной фразе может быть несколько записей — верни все, по порядку. Не придумывай записей, которых нет во фразе. Числа словами переводи в цифры.`,
    `Виды записей и поля:
- meal — еда: slot (breakfast — завтрак, lunch — обед, dinner — ужин, snack — перекус; по словам, иначе по времени; не ясно — none), time ЧЧ:ММ если названо, items — позиции с весом и КБЖУ по правилам ниже. Блюдо из нескольких продуктов дели на позиции («курица с рисом» — курица и рис отдельно).
- drink — напиток: drink — ключ (${Object.entries(DRINKS).filter(([k]) => k !== 'custom').map(([k, d]) => `${k} — ${d.name}`).join(', ')}), ml. Стакан и чашка — 250 мл, кружка — 300, бутылка воды — 500, эспрессо — 50. «Два стакана воды» — 500 мл. Каждый напиток — отдельная запись.
- steps — шаги (steps): «восемь тысяч» = 8000.
- weight — вес в кг (kg): «77 и 3», «77 с половиной» = 77.3, 77.5.
- habitCheck — отметить свою привычку: habit — название из списка привычек пользователя: ${habits}. Похожей нет — habit (новая) с title.
- habit — новая привычка: title; repeat и repeatDays — дни недели, если названы.
- expense — трата или доход: amount (число), flow out/in, category — ключ категории. Расходы: ${cats('out')}. Доходы: ${cats('in')}. note — на что, коротко (до 80 знаков), если сказано.
- date — важная дата, повторяется каждый год (день рождения, годовщина): title, month, dayOfMonth, year — только если назван год события.
- study — занятие учёбой: topic (предмет, с заглавной: «Английский»), minutes.
- task — дело: title (коротко, с заглавной, без «напомни», «надо», «не забыть»), day ГГГГ-ММ-ДД (ближайшая подходящая в будущем), time ЧЧ:ММ («в 3 дня» = 15:00), minutes — длительность, если названа, note — подробности. repeat (daily, weekdays, weekly, monthly, days + repeatDays: 0 — вс, 1 — пн … 6 — сб) для «каждый день», «по понедельникам»; иначе none. subtasks — если перечислено несколько вещей: «купить молоко, яйца, лаваш» → title «Список покупок», subtasks ["Молоко", "Яйца", "Лаваш"].
- note — мысль, идея, факт без срока: text («запиши заметку: …» — только сама заметка).`,
    `Правила оценки еды:\n${N.per}\n${N.hidden}\n${N.dishes}\n${N.check}\n- Если вес не назван — типичная порция для этого блюда; «средняя порция» — стандартная, «большая» — ×1,5, «маленькая» — ×0,7. Если вес назван — бери его.`
  ].join('\n\n');
}

/* ---------- проверка ответа ИИ ---------- */
const str = (v: unknown, max: number) => typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '';
const num = (v: unknown) => { const x = Number(typeof v === 'string' ? v.replace(',', '.') : v); return Number.isFinite(x) ? x : NaN; };
const hm = (v: unknown) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null;
const cap = (s: string) => s ? s[0]!.toLocaleUpperCase('ru') + s.slice(1) : s;
const ruleOf = (kind: unknown, days: unknown): RepeatRule | null => {
  if (!REPEAT_KINDS.includes(kind as never)) return null;
  if (kind !== 'days') return { kind: kind as RepeatRule['kind'] };
  const d = [...new Set((Array.isArray(days) ? days : []).map(Number).filter(x => Number.isInteger(x) && x >= 0 && x <= 6))];
  return d.length ? { kind: 'days', days: d } : null;
};

/** одно действие от ИИ → проверенное действие или null (мусор отбрасывается, а не чинится наугад) */
export function cleanAction(a: any, now: AssistNow, hints: AssistHints): AssistAction | null {
  if (!a || typeof a !== 'object') return null;
  // день записи факта: не в будущее дальше завтра и не глубже месяца назад; иначе — день по умолчанию
  const logDay = isDay(a.day) && a.day >= addDays(now.day, -30) && a.day <= addDays(now.day, 1) ? a.day : now.target;
  switch (a.type) {
    case 'task': {
      const title = cap(str(a.title, 200) || str(a.text, 200)); if (!title) return null;
      const repeat = ruleOf(a.repeat, a.repeatDays);
      const day = !repeat && isDay(a.day) && a.day >= addDays(now.day, -1) && a.day <= addDays(now.day, 400) ? a.day : null, time = hm(a.time);
      const minutes = Math.round(num(a.minutes)), subtasks = (Array.isArray(a.subtasks) ? a.subtasks : []).map((x: unknown) => cap(str(x, 200))).filter(Boolean).slice(0, 50);
      // время без даты: сегодня, а если уже прошло — завтра (как «Запись голосом»)
      return { type: 'task', title, day: day ?? (time && !repeat ? (time > now.hm ? now.day : addDays(now.day, 1)) : null), time, minutes: minutes >= 1 && minutes <= 1440 ? minutes : null,
        note: str(a.note, 2000) || null, subtasks, repeat };
    }
    case 'note': { const text = (typeof a.text === 'string' ? a.text.trim().slice(0, 4000) : '') || str(a.title, 4000); return text ? { type: 'note', text } : null; }
    case 'meal': {
      const raw: unknown[] = Array.isArray(a.items) ? a.items : [];
      const items = raw.slice(0, 20).map(cleanFoodItem).filter(it => it.name && (it.kcal > 0 || it.grams > 0))
        .map(({ confidence: _c, source: _s, ...it }) => it);
      if (!items.length) return null;
      return { type: 'meal', day: logDay, time: hm(a.time), slot: SLOTS.includes(a.slot) ? a.slot : null, items };
    }
    case 'drink': {
      const ml = Math.round(num(a.ml)); if (!(ml >= 1 && ml <= 5000)) return null;
      const drink = Object.hasOwn(DRINKS, a.drink) ? String(a.drink) : 'custom';
      return { type: 'drink', day: logDay, time: hm(a.time), drink, ml, ...(drink === 'custom' ? { name: str(a.title, 60) || 'Напиток' } : {}) };
    }
    case 'steps': { const steps = Math.round(num(a.steps)); return steps >= 1 && steps <= 200000 ? { type: 'steps', day: logDay, steps } : null; }
    case 'weight': { const kg = Math.round(num(a.kg) * 10) / 10; return kg >= 20 && kg <= 400 ? { type: 'weight', day: logDay, kg } : null; }
    case 'habitCheck': case 'habit': {
      const name = str(a.habit, 60) || str(a.title, 60); if (!name) return null;
      const h = a.type === 'habitCheck' || !str(a.title, 60) ? fuzzyFind(name, hints.habits ?? [], x => x.title) : null;
      if (h) return { type: 'habitCheck', day: logDay, habitId: h.id, title: h.title };
      const rule = ruleOf(a.repeat, a.repeatDays), minutes = Math.round(num(a.minutes));
      const days = !rule || rule.kind === 'daily' ? [0, 1, 2, 3, 4, 5, 6] : rule.kind === 'weekdays' ? [1, 2, 3, 4, 5] : rule.days ?? [0, 1, 2, 3, 4, 5, 6];
      return { type: 'habit', title: cap(name), days, minutes: minutes >= 1 && minutes <= 1440 ? minutes : null, check: a.type === 'habitCheck' };
    }
    case 'expense': {
      const amount = Math.round(num(a.amount) * 100) / 100; if (!(amount > 0 && amount < 1e9)) return null;
      const kind = a.flow === 'in' ? 'in' : 'out', cats = (hints.categories ?? []).filter(c => c.kind === kind), note = str(a.note, 80) || null;
      const key = str(a.category, 40), cat = cats.find(c => c.key === key) ?? fuzzyFind(key, cats, c => c.name) ?? (note ? fuzzyFind(note, cats, c => c.name) : null) ?? cats.find(c => c.key === 'other');
      return { type: 'expense', day: logDay, kind, amount, category: cat?.key ?? 'other', categoryName: cat?.name ?? 'Другое', note };
    }
    case 'date': {
      const title = cap(str(a.title, 120)), month = num(a.month), day = num(a.dayOfMonth);
      if (!title || !Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(day) || day < 1 || day > new Date(Date.UTC(2024, month, 0)).getUTCDate()) return null;
      const year = num(a.year);
      return { type: 'date', title, month, day, year: Number.isInteger(year) && year >= 1900 && year <= 2200 ? year : null };
    }
    case 'study': {
      const topic = cap(str(a.topic, 200) || str(a.title, 200)), minutes = Math.round(num(a.minutes));
      return topic && minutes >= 1 && minutes <= 1440 ? { type: 'study', day: logDay, topic, minutes } : null;
    }
  }
  return null;
}

/** позиции еды от ИИ → КБЖУ по справочнику (название и вес — от ИИ); не нашлось — «оценить вручную» */
export function byReference(items: MealItem[], food: (text: string) => MealItem[]): MealItem[] {
  return items.map(it => { const [r] = food(`${it.name}${it.grams ? ` ${Math.round(it.grams)} г` : ''}`); return r && !r.unknown ? r : { name: it.name, grams: it.grams, kcal: 0, protein: 0, fat: 0, carbs: 0, unknown: true }; });
}

/* ---------- маршрут ---------- */
const MODES = ['command', 'review', 'dictate'] as const;
type Mode = (typeof MODES)[number];
async function hintsOf(db: Tx, userId: string): Promise<AssistHints> {
  const out: AssistHints = {};
  for (const m of MODULES_LIST) if (m.assistHints) Object.assign(out, await m.assistHints(db, userId).catch(() => ({})));
  return out;
}

export async function assistRoutes(app: FastifyInstance, { db }: { db: DB }) {
  app.post('/api/assist', { preHandler: requireUser, bodyLimit: 8 * 1024 * 1024 }, async req => {
    const b = (req.body ?? {}) as Record<string, unknown>, userId = uid(req);
    const mode: Mode = MODES.includes(b.mode as Mode) ? b.mode as Mode : 'command';
    const context: AssistContext = ASSIST_CONTEXTS.includes(b.context as AssistContext) ? b.context as AssistContext : 'any';
    const text = typeof b.text === 'string' ? b.text.slice(0, 4000) : '';
    const a = (b.audio ?? null) as { data?: unknown; mime?: unknown } | null;
    const audio = a && typeof a.data === 'string' && a.data.length > 100 ? { data: a.data, mime: typeof a.mime === 'string' && /^audio\/[a-z0-9.+-]+(;.*)?$/i.test(a.mime) ? a.mime.split(';')[0]! : 'audio/mp4' } : null;
    if (!text.trim() && !audio) throw bad('Скажи или напиши, что записать.');
    if (audio && audio.data.length > 7 * 1024 * 1024) throw bad('Запись слишком длинная — до минуты.');
    const [u] = await db.select({ tz: users.tzOffset }).from(users).where(eq(users.id, userId));
    const ln = localNow(u?.tz ?? 0), target = isDay(b.day) && b.day >= addDays(ln.day, -30) && b.day <= addDays(ln.day, 1) ? b.day : ln.day;
    const now: AssistNow = { day: ln.day, hm: ln.hm, target };
    const as: LocalAs | null = LOCAL_AS.includes(b.as as LocalAs) ? b.as as LocalAs : null;
    let cached: AssistHints | null = null;
    const hintsNow = async () => cached ??= await hintsOf(db, userId);
    const local = async (message?: string, reason?: 'consent' | 'limit') => {
      const r = mode === 'command' ? localParse(text, now.day, { ...await hintsNow(), target: now.target }, as ?? undefined) : { actions: [], unsure: false };
      return { heard: text.trim(), actions: r.actions, ...(r.unsure ? { unsure: true } : {}), suggestions: mode === 'review' ? suggestLocal(text, now.day, context) : [], via: 'local' as const, ...(message ? { message } : {}), ...(reason ? { reason } : {}) };
    };

    // выбранная плитка («записать как еду») и фоновая проверка поля — всегда без ИИ: бесплатно и мгновенно
    if (!audio && (as || (mode === 'review' && b.explicit !== true))) return local();
    // без ключа ИИ: голос не разобрать, текст — своими силами
    if (!aiEnabled()) {
      if (audio) throw new HttpError(503, 'Распознавание голоса не настроено: на сервере нет ключа ИИ. Напиши текстом.');
      return local(mode === 'review' ? undefined : 'ИИ не подключён — разобрал без него.');
    }
    // проверка по кнопке и команда: без согласия и сверх лимита проверка поля не мешает — только локально
    try { await takeAi(db, userId, 'assist'); }
    catch (e) { if (mode === 'review' && (e instanceof ConsentError || (e instanceof HttpError && e.status === 429))) return local(e.message, e instanceof ConsentError ? 'consent' : 'limit'); throw e; }

    if (mode === 'dictate') {
      if (!audio) return { heard: text.trim() };
      const out = await gemini([{ inline_data: { mime_type: audio.mime, data: audio.data } }, { text: 'Распознай речь из аудио (обычно русский) дословно: с заглавной буквы и знаками препинания, без пояснений. Если речи нет — пустая строка.' }], DICTATE_SCHEMA, AI.quick);
      const heard = str(out?.heard, 4000); if (!heard) throw bad('Ничего не расслышал. Попробуй ещё раз.');
      return { heard };
    }
    const hints = await hintsNow();
    const parts: unknown[] = [{ text: promptOf(mode, context, now, hints, { text, audio: !!audio }) }];
    if (audio) parts.unshift({ inline_data: { mime_type: audio.mime, data: audio.data } });
    let out: any;
    // еда с КБЖУ требует подумать — как распознавание еды; короткая проверка поля — быстрая модель
    try { out = await gemini(parts, ASSIST_SCHEMA, mode === 'review' ? AI.quick : AI.food); }
    catch (e) { if (audio || !(e instanceof HttpError)) throw e; return local(`${e.message} Разобрал без ИИ.`); }
    const heard = str(out?.heard, 4000) || text.trim();
    if (!heard) throw bad('Ничего не расслышал. Попробуй ещё раз.');
    let actions: AssistAction[] = (Array.isArray(out?.actions) ? out.actions : []).slice(0, 12).map((x: unknown) => cleanAction(x, now, hints)).filter((x: AssistAction | null): x is AssistAction => !!x);
    // оценка еды ИИ — Pro («Фото и описание еды»): без него те же позиции и граммы, но КБЖУ — по справочнику
    if (actions.some(a => a.type === 'meal') && hints.food && !hasFeature(await subscription(db, userId), 'food')) actions = actions.map(a => a.type === 'meal' ? { ...a, items: byReference(a.items, hints.food!) } : a);
    // ИИ ничего не понял — не теряем фразу: локальный разбор
    const parsed = actions.length ? null : localParse(heard, now.day, { ...hints, target: now.target });
    const final = parsed?.actions ?? actions;
    return { heard, actions: final, ...(parsed?.unsure ? { unsure: true } : {}), suggestions: mode === 'review' ? suggestFromActions(text, context, final) : [], via: 'ai' as const };
  });
}
