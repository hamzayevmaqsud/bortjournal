/**
 * Помощник ввода без ИИ: фраза → записи своими силами, мгновенно и бесплатно (нет ключа ИИ, нет согласия, бесплатный тариф).
 *
 * Фраза делится на части по «,», «;», переводам строк, «. », «а ещё», «потом»; по «и» и «плюс» — только если дальше начинается
 * новое дело («выпил…», «потратил…», «на обед…», число), чтобы «молоко и хлеб» и «Ромео и Джульетта» не рвались.
 * Каждая часть проходит правила по порядку: заметка явно → важная дата → трата/доход → вес → шаги → напитки → еда → учёба →
 * привычка → задача с «когда»/повтором. Нераспознанные части рядом склеиваются обратно и разбираются как раньше
 * (список → задача с подзадачами, «купить хлеб» → задача, иначе заметка). Ни одна часть не узналась — всё как раньше,
 * а unsure подсказывает клиенту предложить плитки «Еда / Вода / Задача / Заметка», а не молча делать заметку.
 *
 * Еда оценивается справочником сервера (hints.food), без него — позиции «оценить вручную».
 */
import { DEFAULT_CATS } from './budget.js';
import { detectList, detectMinutes, fuzzyFind, normText, type AssistAction, type MealItem, type MealSlot } from './assist.js';
import type { RepeatRule } from './periods.js';
import { parseWhen } from './when.js';

export interface LocalHints {
  habits?: Array<{ id: string; title: string }>;
  categories?: Array<{ key: string; name: string; kind: 'in' | 'out' }>;
  /** еда по описанию → позиции по справочнику (сервер); нет — позиции без оценки, «оценить вручную» */
  food?: (text: string) => MealItem[];
  /** день записи фактов (еда, вода, шаги, вес, траты, учёба); по умолчанию today */
  target?: string;
}
/** «записать как…» — плитка, выбранная человеком, когда фраза не узналась */
export type LocalAs = 'meal' | 'drink' | 'task' | 'note' | 'expense';
export const LOCAL_AS: LocalAs[] = ['meal', 'drink', 'task', 'note', 'expense'];
export interface LocalResult { actions: AssistAction[]; /** ничего не узнали — фраза записана бы заметкой как есть */ unsure: boolean }

const cap = (s: string) => s ? s[0]!.toLocaleUpperCase('ru') + s.slice(1) : s;
const L = '\\p{L}', B = '(?<![\\p{L}\\d])', E = '(?![\\p{L}\\d])';
const rx = (src: string, f = 'iu') => new RegExp(src, f);
const tidy = (s: string) => s.replace(/\s+/g, ' ').replace(/^[\s,.;:—–\-!]+|[\s,.;:—–\-!]+$/g, '').trim();
const numOf = (s: string) => Number(s.replace(/\s/g, '').replace(',', '.'));

/* ---------- числа словами ---------- */
const NUMS: Record<string, number> = {
  ноль: 0, один: 1, одна: 1, одну: 1, одного: 1, одной: 1, два: 2, две: 2, двух: 2, пару: 2, пара: 2, три: 3, трех: 3, четыре: 4, четырех: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9,
  десять: 10, одиннадцать: 11, двенадцать: 12, тринадцать: 13, четырнадцать: 14, пятнадцать: 15, шестнадцать: 16, семнадцать: 17, восемнадцать: 18, девятнадцать: 19,
  двадцать: 20, тридцать: 30, сорок: 40, пятьдесят: 50, шестьдесят: 60, семьдесят: 70, восемьдесят: 80, девяносто: 90,
  сто: 100, двести: 200, триста: 300, четыреста: 400, пятьсот: 500, шестьсот: 600, семьсот: 700, восемьсот: 800, девятьсот: 900, полтора: 1.5, полторы: 1.5
};
const THOUSAND = /^тысяч[аиу]?$/;
/** «восемь тысяч» → 8000, «два стакана» → «2 стакана»; текст в нижнем регистре, ё → е */
export function wordsToNumbers(text: string): string {
  const parts = text.split(/(\s+)/), out: string[] = [];
  const word = (i: number) => { const w = parts[i] ?? '', core = w.replace(/[.,;:!?)]+$/, ''); return { core, tail: w.slice(core.length) }; };
  const isNum = (w: string) => w in NUMS || THOUSAND.test(w);
  for (let i = 0; i < parts.length;) {
    const { core } = word(i);
    if (!isNum(core)) { out.push(parts[i]!); i++; continue; }
    let total = 0, cur = 0, j = i, last = i, tail = '';
    while (j < parts.length) {
      const w = word(j); if (!isNum(w.core)) break;
      if (THOUSAND.test(w.core)) { total += (cur || 1) * 1000; cur = 0; } else cur += NUMS[w.core]!;
      last = j; tail = w.tail;
      if (tail) break;
      j += 2;
    }
    out.push(String(total + cur) + tail); i = last + 1;
  }
  return out.join('');
}
/** нижний регистр, ё → е, числа словами → цифры, «8 тысяч», «8 тыс», «8к» → 8000, «1 200» → 1200 */
export function normPhrase(text: string): string {
  let s = text.toLocaleLowerCase('ru').replace(/ё/g, 'е');
  s = s.replace(/(?<![\d,.])(\d{1,3})[ \u00a0](\d{3})(?![\d])/g, '$1$2');
  // «8 тысяч» — до слов-чисел, иначе одиночное «тысяч» станет 1000
  s = s.replace(rx(`(\\d+(?:[.,]\\d+)?)\\s*(?:тысяч${L}*|тыс\\.?)(?!${L})`, 'giu'), (_, n: string) => String(Math.round(numOf(n) * 1000)));
  s = wordsToNumbers(s);
  s = s.replace(rx(`(\\d+(?:[.,]\\d+)?)к(?!${L})`, 'giu'), (_, n: string) => String(Math.round(numOf(n) * 1000)));
  return s;
}

/* ---------- деление фразы на части ---------- */
const VERBS = ['выпил', 'выпила', 'попил', 'попила', 'пил', 'пила', 'прошел', 'прошла', 'находил', 'нашагал', 'потратил', 'заплатил', 'оплатил', 'отдал', 'купил', 'получил', 'заработал',
  'вешу', 'вес', 'взвесил', 'отметь', 'отметить', 'отметил', 'сделал', 'выполнил', 'позанимал', 'занимал', 'учил', 'поучил', 'выучил', 'съел', 'поел', 'скушал', 'позавтракал', 'пообедал', 'поужинал', 'перекусил',
  'напомни', 'запиши', 'заметка', 'надо', 'нужно', 'не забыть', 'день рождения', 'на завтрак', 'на обед', 'на ужин', 'на перекус', 'на полдник', 'завтрак', 'обед', 'ужин'];
const TRIG = rx(`^(?:\\d|(?:${VERBS.join('|')})${L}*(?!${L}))`);
const ALWAYS = /\s+(?:а\s+ещ[её]|а\s+также|потом|затем|после\s+этого)\s+/iu, MAYBE = /\s+(?:и|плюс|а)\s+/iu;

/** части фразы: сырой текст каждой (для названий) */
export function splitClauses(text: string): string[] {
  const out: string[] = [];
  // «вешу 77 и 3», «77 с половиной» — одно число, а не две части
  const pre = text.replace(rx(`(вешу|вес${L}*|взвесил${L}*)\\s+(\\d{2,3})\\s+(?:и|с)\\s+(\\d)(?!\\d)`, 'giu'), '$1 $2,$3')
    .replace(rx(`(\\d{2,3})\\s+с\\s+половиной`, 'giu'), '$1,5');
  for (const line of pre.split(/\n+/)) {
    for (const p0 of line.split(/;\s*|,\s+|\.\s+(?=\p{Lu})/u)) {
      for (const p1 of p0.split(ALWAYS)) {
        // «и» / «плюс» / «а» режут только перед новым делом
        let rest = p1, m: RegExpExecArray | null, acc = '';
        while ((m = MAYBE.exec(rest))) {
          const right = rest.slice(m.index + m[0].length);
          if (TRIG.test(normPhrase(right))) { out.push(tidy(acc + rest.slice(0, m.index))); acc = ''; rest = right; }
          else { acc += rest.slice(0, m.index + m[0].length); rest = right; }
        }
        out.push(tidy(acc + rest));
      }
    }
  }
  return out.filter(Boolean);
}

/* ---------- напитки ---------- */
const DRINK_WORDS: Array<[RegExp, string, number]> = [
  [rx(`(?:кол${L}*|газировк${L}*|пепси)\\s+(?:зеро|без\\s+сахара|лайт)|(?:зеро|лайт)(?!${L})`), 'zero', 330],
  [rx(`${B}(?:кол[аыуе]|колу|пепси|спрайт${L}*|фант${L}*|лимонад${L}*|газировк${L}*)${E}`), 'cola', 330],
  [rx(`минералк${L}*|вод${L}*\\s+с\\s+газом|газированн${L}*\\s+вод${L}*`), 'soda', 250],
  [rx(`латте|капучино|раф${E}|флэт|флет|кофе\\s+с\\s+молоком`), 'latte', 300],
  [rx(`эспрессо`), 'coffee', 50],
  [rx(`${B}(?:кофе|кофейк${L}*|американо)${E}`), 'coffee', 200],
  [rx(`${B}(?:ча[йяюе]|чаек|чайк${L}*|чаем)${E}`), 'tea', 250],
  [rx(`${B}(?:сок${L}{0,2}|смузи)${E}`), 'juice', 250],
  [rx(`${B}молок${L}*`), 'milk', 250],
  [rx(`${B}(?:кефир${L}*|айран${L}*)`), 'kefir', 250],
  [rx(`энергетик${L}*`), 'energy', 250],
  [rx(`${B}пив${L}{1,2}${E}`), 'beer', 500],
  [rx(`${B}(?:вод${L}{0,3}|водичк${L}*)${E}`), 'water', 250]
];
const DRINK_VERB = rx(`${B}(?:вы|по)?пил${L}{0,2}${E}|${B}пью${E}|выпито`);
const CONTAINERS: Array<[RegExp, number]> = [[rx(`полстакан${L}*`), 125], [rx(`стакан${L}*`), 250], [rx(`чаш${L}*`), 250], [rx(`круж${L}*`), 300], [rx(`бутыл${L}*`), 500], [rx(`банк${L}*`), 330], [rx(`${B}глот${L}*`), 30]];
/** объём из части: «300 мл», «1,5 л», «2 стакана», «пол-литра»; null — не назван */
function volumeOf(s: string, drink: string): number | null {
  let m = rx(`(\\d+(?:[.,]\\d+)?)\\s*(?:мл|миллилитр${L}*)${E}`).exec(s); if (m) return Math.round(numOf(m[1]!));
  m = rx(`(\\d+(?:[.,]\\d+)?)\\s*(?:л|литр${L}*)${E}`).exec(s); if (m) return Math.round(numOf(m[1]!) * 1000);
  if (rx(`пол-?\\s?литр${L}*|поллитр${L}*`).test(s)) return 500;
  if (rx(`${B}литр${L}*`).test(s)) return 1000;
  for (const [re, ml] of CONTAINERS) {
    const c = re.exec(s); if (!c) continue;
    const n = rx(`(\\d+(?:[.,]\\d+)?)\\s*$`).exec(s.slice(0, c.index).trimEnd() + ' ');
    const per = drink === 'beer' && ml === 330 ? 500 : ml;
    return Math.round((n ? numOf(n[1]!) : 1) * per);
  }
  return null;
}
const drinkKind = (s: string) => DRINK_WORDS.find(([re]) => re.test(s)) ?? null;
/** части с напитками: «2 стакана воды и кофе» → вода 500, кофе 200 */
function drinksOf(n: string, day: string, loose: boolean): AssistAction[] | null {
  const verb = DRINK_VERB.test(n);
  const segs = n.replace(DRINK_VERB, ' ').split(/\s+и\s+|,\s*|\s+плюс\s+/).map(tidy).filter(Boolean);
  const out: AssistAction[] = [];
  for (const seg of segs) {
    const k = drinkKind(seg);
    if (!k) {
      // «выпил компот» — свой напиток
      if (verb && seg.split(' ').length <= 3 && !/\d/.test(seg)) out.push({ type: 'drink', day, time: null, drink: 'custom', ml: 250, name: cap(seg).slice(0, 60) });
      continue;
    }
    const ml = volumeOf(seg, k[1]);
    if (!verb && ml === null && !loose) continue;
    out.push({ type: 'drink', day, time: null, drink: k[1], ml: Math.min(5000, ml ?? k[2]) });
  }
  return out.length && (verb || out.length === segs.length || loose) ? out : null;
}

/* ---------- траты ---------- */
const CUR = `(?:₽|руб${L}*|р\\.|р${E}|ман${L}*|azn|₼|\\$|usd|долл${L}*|евро|€|сом${L}*|тенге|тг${E}|грн|лир${L}*)`;
const SPEND = rx(`${B}(?:потратил${L}*|потрачено|заплатил${L}*|оплатил${L}*|отдал${L}*|расход${L}*|трата|минус)${E}`);
const BUY = rx(`${B}(?:купил${L}*|взял${L}*)${E}`);
const EARN = rx(`${B}(?:получил${L}*|заработал${L}*|пришл${L}*|зарплат${L}*|аванс|доход${L}*|подработк${L}*|преми${L}*|кэшбэк|кешбэк|кешбек|плюс)${E}`);
const CAT_WORDS: Array<[RegExp, string]> = [
  [/такси|метро|автобус|проезд|транспорт|бензин|заправ|парковк|маршрутк|электричк|поезд/, 'transport'],
  [/продукт|магазин|супермаркет|рынок|хлеб|молок|овощ|фрукт|мяс/, 'food'],
  [/кафе|кофе|ресторан|обед|ужин|завтрак|доставк|шаурм|пицц|бургер|фастфуд|столов/, 'cafe'],
  [/аптек|лекарств|врач|клиник|стомат|анализ|здоров|витамин/, 'health'],
  [/одежд|обув|кроссовк|куртк|футболк|джинс|вещ/, 'clothes'],
  [/кино|театр|концерт|игр|развлеч|бар|клуб|боулинг/, 'fun'],
  [/подар|цвет/, 'gifts'],
  [/связь|телефон|мобил|интернет|сим/, 'phone'],
  [/квартир|аренд|коммунал|жкх|свет|электр|газ|ремонт|мебел|дом/, 'home'],
  [/зарплат|оклад|аванс/, 'salary'], [/подработ|фриланс|заказ/, 'side'], [/подар/, 'gift']
];
type Cat = { key: string; name: string; kind: 'in' | 'out' };
function catOf(note: string, kind: 'in' | 'out', hints: LocalHints): { category: string; categoryName: string } {
  const cats: Cat[] = (hints.categories?.length ? hints.categories : [...DEFAULT_CATS.out.map(c => ({ ...c, kind: 'out' as const })), ...DEFAULT_CATS.in.map(c => ({ ...c, kind: 'in' as const }))]).filter(c => c.kind === kind);
  const n = normText(note);
  // «на детей» ↔ «Дети», «за кафе» ↔ «Кафе»: основы слов без окончаний
  const stem = (w: string) => { const s = w.replace(/(?:ами|ями|ов|ев|ей|ой|ом|ем|ам|ям|ах|ях|ы|и|а|я|у|ю|е|о|ь)$/u, ''); return s.length >= 3 ? s : w; };
  const words = n.split(' ').filter(w => w.length >= 3).map(stem);
  const byStem = cats.find(c => normText(c.name).split(' ').some(w => w.length >= 3 && words.includes(stem(w))));
  const byName = byStem ?? (n ? fuzzyFind(n, cats, c => c.name) : null);
  const key = CAT_WORDS.find(([re]) => re.test(n))?.[1];
  const c = byName ?? cats.find(x => x.key === key) ?? cats.find(x => x.key === 'other');
  return { category: c?.key ?? 'other', categoryName: c?.name ?? 'Другое' };
}
function expenseOf(n: string, raw: string, day: string, hints: LocalHints): AssistAction | null {
  const spend = SPEND.test(n), buy = BUY.test(n), earn = !spend && !buy && EARN.test(n);
  const withCur = rx(`(\\d+(?:[.,]\\d{1,2})?)\\s*${CUR}`).exec(n) ?? rx(`${CUR}\\s*(\\d+(?:[.,]\\d{1,2})?)`).exec(n);
  // «450 на такси», «за 300»: число не время и не «в 18»
  const bare = rx(`(?<![\\d.,:]|(?:${B}(?:в|к|до|с|по|через|на|за)\\s))(\\d{2,}(?:[.,]\\d{1,2})?)\\s+(?:на|за)\\s+(?!(?:утро|вечер|ночь|завтра|сегодня|неделю|час|минут|день|дни|выходные|обед|завтрак|ужин|перекус)${E})(${L})`).exec(n);
  const forN = rx(`${B}за\\s+(\\d+(?:[.,]\\d{1,2})?)(?!\\s*(?:мин|час|сек|день|дня|дней|раз|км|шаг))`).exec(n);
  let m: RegExpExecArray | null = withCur ?? (spend || earn ? rx(`(\\d+(?:[.,]\\d{1,2})?)(?!\\s*(?:мин|час|шаг|км|мл|л${E}|г${E}|кг|раз|стакан))`).exec(n) : null) ?? (buy ? forN : null) ?? (bare && !buy ? bare : null);
  if (!m && !spend && !earn && bare) m = bare;
  if (!m) return null;
  const amount = Math.round(numOf(m[1]!) * 100) / 100; if (!(amount > 0 && amount < 1e9)) return null;
  // на что: «на такси», «за обед», «кроссовки за 5000» — остаток фразы без глаголов, числа и валюты
  const note = tidy(n.replace(SPEND, ' ').replace(BUY, ' ').replace(EARN, ' ').replace(rx(`(\\d+(?:[.,]\\d{1,2})?)\\s*${CUR}?`, 'giu'), ' ').replace(rx(`${CUR}`, 'giu'), ' ')
    .replace(rx(`${B}(?:на|за|сегодня|вчера|я|всего|еще|ещё)${E}`, 'giu'), ' ')).slice(0, 80);
  const kind = earn ? 'in' : 'out';
  void raw;
  return { type: 'expense', day, kind, amount, ...catOf(note, kind, hints), note: note ? cap(note) : null };
}

/* ---------- вес, шаги ---------- */
function weightOf(n: string, day: string): AssistAction | null {
  const m = rx(`${B}(?:вешу|вес|взвесил${L}*|мой\\s+вес)${E}\\s*(?:—|-|:|=)?\\s*(\\d{2,3}(?:[.,]\\d{1,2})?)`).exec(n)
    ?? (rx(`${B}(?:вешу|вес|взвесил${L}*)${E}`).test(n) ? rx(`(\\d{2,3}(?:[.,]\\d{1,2})?)\\s*(?:кг|килограмм${L}*)?`).exec(n) : null);
  if (!m) return null;
  const kg = Math.round(numOf(m[1]!) * 10) / 10;
  return kg >= 20 && kg <= 400 ? { type: 'weight', day, kg } : null;
}
function stepsOf(n: string, day: string): AssistAction | null {
  const m = rx(`(\\d{2,6})\\s*шаг${L}*`).exec(n) ?? rx(`${B}шаг${L}*\\s*(?:—|-|:)?\\s*(\\d{2,6})`).exec(n)
    ?? rx(`${B}(?:прош[её]л|прошла|находил${L}*|нашагал${L}*)${E}\\s+(?:сегодня\\s+|за\\s+день\\s+)?(\\d{3,6})(?!\\s*(?:км|м${E}|метр|мин|час|раз))`).exec(n);
  if (!m) return null;
  const steps = Math.round(numOf(m[1]!));
  return steps >= 1 && steps <= 200000 ? { type: 'steps', day, steps } : null;
}

/* ---------- еда ---------- */
const SLOT_OF: Record<string, MealSlot> = { завтрак: 'breakfast', обед: 'lunch', ужин: 'dinner', перекус: 'snack', полдник: 'snack' };
const SLOT_VERB: Array<[RegExp, MealSlot]> = [[rx(`(?:по)?завтракал${L}*`), 'breakfast'], [rx(`(?:по)?обедал${L}*`), 'lunch'], [rx(`(?:по)?ужинал${L}*`), 'dinner'], [rx(`перекусил${L}*`), 'snack']];
const EAT = rx(`${B}(?:съел${L}*|поел${L}*|скушал${L}*|ел|ела|кушал${L}*|покушал${L}*)${E}`);
/** позиции еды без справочника: каждая — «оценить вручную» */
const rawItems = (text: string): MealItem[] => text.split(/,\s*|\s+и\s+|\s+плюс\s+|;\s*/).map(tidy).filter(Boolean).slice(0, 12)
  .map(x => ({ name: cap(x).slice(0, 80), grams: 0, kcal: 0, protein: 0, fat: 0, carbs: 0, unknown: true }));
const itemsFor = (text: string, hints: LocalHints) => (hints.food ? hints.food(text) : rawItems(text)).slice(0, 20);
/** напитки внутри еды («на завтрак кофе и бутерброд») — отдельными записями, остальное — еда */
function splitMealDrinks(text: string, day: string): { rest: string; drinks: AssistAction[] } {
  const drinks: AssistAction[] = [], rest: string[] = [];
  for (const seg of text.split(/,\s*|\s+и\s+|\s+плюс\s+/).map(tidy).filter(Boolean)) {
    const k = drinkKind(seg);
    // напиток — если кроме него в части почти ничего («чай с сахаром», «стакан сока»), а не «курица в соевом соусе»
    if (k && seg.split(' ').length <= 4 && !rx(`${B}(?:с|со)\\s+(?!сахар|молок|лимон|газ)`).test(seg)) drinks.push({ type: 'drink', day, time: null, drink: k[1], ml: Math.min(5000, volumeOf(seg, k[1]) ?? k[2]) });
    else rest.push(seg);
  }
  return { rest: rest.join(', '), drinks };
}
function mealOf(n: string, day: string, hints: LocalHints): AssistAction[] | null {
  let slot: MealSlot | null = null, text: string | null = null, m: RegExpExecArray | null;
  if ((m = rx(`(?:^|\\s)(?:на|в|к)\\s+(завтрак|обед|ужин|перекус|полдник)[ае]?${E}`).exec(n)) || (m = rx(`^(завтрак|обед|ужин|перекус|полдник)\\s*(?:[:—–-]|был${L}*)?\\s`).exec(n))) {
    slot = SLOT_OF[m[1]!]!; text = n.slice(0, m.index) + ' ' + n.slice(m.index + m[0].length);
  } else {
    for (const [re, s] of SLOT_VERB) if ((m = re.exec(n))) { slot = s; text = n.slice(0, m.index) + ' ' + n.slice(m.index + m[0].length); break; }
    if (!text && (m = EAT.exec(n))) text = n.slice(0, m.index) + ' ' + n.slice(m.index + m[0].length);
  }
  if (text === null) return null;
  text = tidy(text.replace(EAT, ' ').replace(rx(`${B}(?:я|у меня|был${L}*|сегодня|съел${L}*)${E}`, 'giu'), ' '));
  if (!text) return null;
  const { rest, drinks } = splitMealDrinks(text, day);
  const items = rest ? itemsFor(rest, hints) : [];
  const out: AssistAction[] = [];
  if (items.length) out.push({ type: 'meal', day, time: null, slot, items });
  return [...out, ...drinks].length ? [...out, ...drinks] : null;
}

/* ---------- привычка, учёба, важная дата, заметка, задача ---------- */
const STUDY = rx(`^(?:я\\s+)?(?:позанимал${L}*|занимал${L}*|учил${L}*|поучил${L}*|выучил${L}*|изучал${L}*|подучил${L}*|повторял${L}*|практиковал${L}*)\\s+(.+)$`);
/** «английским» → «Английский», «математикой» → «Математика», «по физике» → «Физика» */
const topicCase = (s: string) => s.split(' ').map(w => w.replace(/(ск|цк)им$/, '$1ий').replace(/(ск|цк)ого$/, '$1ий').replace(/ой$/, w.length > 4 ? 'а' : 'ой').replace(/ике$/, 'ика')).join(' ');
function studyOf(raw: string, n: string, day: string): AssistAction | null {
  const m = STUDY.exec(n); if (!m) return null;
  const mins = detectMinutes(m[1]!); if (!mins) return null;
  const topic = cap(topicCase(tidy(mins.title.toLocaleLowerCase('ru').replace(/^(?:по|с)\s+/, ''))));
  void raw;
  return topic ? { type: 'study', day, topic: topic.slice(0, 200), minutes: mins.minutes } : null;
}
const HABIT = rx(`^(?:отметь|отметить|отметил${L}*|отмечаю|сделал${L}*|выполнил${L}*|сделано|готово)\\s*:?\\s+(.+)$`), HABIT_AFTER = rx(`^(.+?)\\s*(?:—|-|:)?\\s*(?:сделал${L}*|сделано|выполнено|готово|есть)$`);
function habitOf(n: string, day: string, hints: LocalHints): AssistAction | null {
  const m = HABIT.exec(n) ?? HABIT_AFTER.exec(n); if (!m) return null;
  const name = tidy(m[1]!.replace(rx(`${B}(?:привычк${L}*|сегодня)${E}`, 'giu'), ' ')); if (!name) return null;
  const h = fuzzyFind(name, hints.habits ?? [], x => x.title);
  if (h) return { type: 'habitCheck', day, habitId: h.id, title: h.title };
  // «отметь X» без такой привычки — новая и сразу отметка; «сделал X» — скорее не привычка
  return /^отмет/.test(n) && name.split(' ').length <= 5 ? { type: 'habit', title: cap(name).slice(0, 60), days: [0, 1, 2, 3, 4, 5, 6], minutes: null, check: true } : null;
}
const DATE_WORD = rx(`${B}(?:день\\s+рождени${L}*|др|днюх${L}*|годовщин${L}*|юбиле${L}*|именин${L}*|свадьб${L}*)${E}`);
function dateOf(raw: string, n: string, today: string): AssistAction | null {
  if (!DATE_WORD.test(n)) return null;
  const y = rx(`${B}((?:19|20|21)\\d{2})\\s*(?:г\\.?|год${L}*)?${E}`).exec(raw);
  const w = parseWhen(y ? raw.slice(0, y.index) + raw.slice(y.index + y[0].length) : raw, today);
  if (!w.day || w.time || w.repeat) return null;
  const [, month, day] = w.day.split('-').map(Number);
  const title = cap(tidy(w.title.replace(/^(?:др|днюха)(?=\s|$)/iu, 'День рождения'))).slice(0, 120);
  return title ? { type: 'date', title, month: month!, day: day!, year: y ? Number(y[1]) : null } : null;
}
const NOTE = rx(`^(?:запиши\\s+)?(?:заметк${L}*|запиши|запомни)\\s*[:—-]?\\s+(.+)$`, 'isu');
const TASK_LEAD = rx(`^(?:напомни(?:ть)?(?:\\s+мне)?|надо|нужно|не\\s+забыть|не\\s+забудь)\\s+`);
const INFINITIVE = rx(`^(?:не\\s+)?${L}{2,}(?:ть|ти|чь)(?:ся|сь)?${E}`);
const task = (title: string, day: string | null, time: string | null, repeat: RepeatRule | null, subtasks: string[] = []): AssistAction =>
  ({ type: 'task', title: cap(title).slice(0, 200), day, time, minutes: null, note: null, subtasks, repeat });
function whenTask(raw: string, today: string): AssistAction | null {
  const t = raw.replace(TASK_LEAD, '');
  const w = parseWhen(t, today);
  if (!(w.repeat || w.day || w.time)) return null;
  return task(w.title, w.repeat ? null : w.day ?? (w.time ? today : null), w.time, w.repeat ?? null);
}

/** сильные правила: факт, дата, «когда» — часть точно узнана */
function strong(raw: string, today: string, day: string, hints: LocalHints, prev: AssistAction | undefined): AssistAction[] | null {
  const n = normPhrase(raw);
  const note = NOTE.exec(raw.trim()); if (note) return [{ type: 'note', text: note[1]!.trim().slice(0, 4000) }];
  const d = dateOf(raw, n, today); if (d) return [d];
  const ex = expenseOf(n, raw, day, hints); if (ex) return [ex];
  const wt = weightOf(n, day); if (wt) return [wt];
  const st = stepsOf(n, day); if (st) return [st];
  const dr = drinksOf(n, day, prev?.type === 'drink'); if (dr) return dr;
  const ml = mealOf(n, day, hints); if (ml) return ml;
  const sd = studyOf(raw, n, day); if (sd) return [sd];
  const hb = habitOf(n, day, hints); if (hb) return [hb];
  const wn = whenTask(raw, today); if (wn) return [wn];
  return null;
}
/** слабые правила для оставшегося текста: список, «купить хлеб» → задача, иначе заметка */
function weak(raw: string, today: string): { a: AssistAction; sure: boolean } {
  const t = raw.trim();
  const list = detectList(t);
  if (list) return { a: task(list.title, null, null, null, list.items), sure: true };
  const w = whenTask(t, today); if (w) return { a: w, sure: true };
  const lead = t.replace(TASK_LEAD, '');
  if (lead !== t || INFINITIVE.test(normPhrase(lead))) return { a: task(tidy(lead), null, null, null), sure: true };
  return { a: { type: 'note', text: t.slice(0, 4000) }, sure: false };
}
/** часть после еды без своего глагола — продолжение приёма: «на обед курица с рисом, салат» */
const isBare = (n: string) => !TRIG.test(n) && !INFINITIVE.test(n) && n.split(' ').length <= 6;

/** записи из фразы без ИИ (как раньше, но по частям) */
export const localActions = (text: string, today: string, hints: LocalHints = {}) => localParse(text, today, hints).actions;
/** фраза → записи; as — человек сам выбрал, чем это записать */
export function localParse(text: string, today: string, hints: LocalHints = {}, as?: LocalAs): LocalResult {
  const t = text.trim(); if (!t) return { actions: [], unsure: false };
  const day = hints.target ?? today;
  if (as) return { actions: forced(t, today, day, hints, as), unsure: false };
  const parts = splitClauses(t);
  type Slot = { a: AssistAction[] } | { raw: string };
  const slots: Slot[] = [];
  let hit = false;
  for (const raw of parts) {
    const prevSlot = slots[slots.length - 1], prev = prevSlot && 'a' in prevSlot ? prevSlot.a[prevSlot.a.length - 1] : undefined;
    const got = strong(raw, today, day, hints, prev);
    if (got) { slots.push({ a: got }); hit = true; continue; }
    const n = normPhrase(raw);
    // продолжение еды: позиции к тому же приёму
    if (prev?.type === 'meal' && isBare(n)) { const { rest, drinks } = splitMealDrinks(n, day); if (rest) prev.items.push(...itemsFor(rest, hints)); (prevSlot as { a: AssistAction[] }).a.push(...drinks); continue; }
    if (prevSlot && 'raw' in prevSlot) prevSlot.raw += `, ${raw}`; else slots.push({ raw });
  }
  // ничего не узнали по частям — вся фраза целиком, как раньше
  if (!hit) { const w = weak(t, today); return { actions: [w.a], unsure: !w.sure }; }
  const actions: AssistAction[] = [];
  for (const s of slots) if ('a' in s) actions.push(...s.a); else actions.push(weak(s.raw, today).a);
  for (const a of actions) if (a.type === 'meal') a.items = a.items.slice(0, 20);
  return { actions: actions.slice(0, 12), unsure: false };
}
/** записать фразу видом, который выбрал человек */
function forced(t: string, today: string, day: string, hints: LocalHints, as: LocalAs): AssistAction[] {
  const n = normPhrase(t);
  switch (as) {
    case 'meal': { const { rest, drinks } = splitMealDrinks(n, day); const items = rest ? itemsFor(rest, hints) : []; return [...(items.length ? [{ type: 'meal' as const, day, time: null, slot: null, items }] : []), ...drinks]; }
    case 'drink': return drinksOf(n, day, true) ?? [{ type: 'drink', day, time: null, drink: 'water', ml: volumeOf(n, 'water') ?? 250 }];
    case 'expense': { const e = expenseOf(n, t, day, hints) ?? expenseOf(`потратил ${n}`, t, day, hints); return e ? [e] : []; }
    case 'task': { const w = whenTask(t, today); return [w ?? task(tidy(t.replace(TASK_LEAD, '')), null, null, null)]; }
    case 'note': return [{ type: 'note', text: t.slice(0, 4000) }];
  }
}
