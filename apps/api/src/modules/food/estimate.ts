/**
 * Еда по описанию без ИИ — по справочнику (catalog-data): «гречка 200 г, грудка 150 г», «курица с рисом», «2 яйца»,
 * «средняя порция плова», «тарелка борща». Для помощника ввода без ИИ, бесплатного тарифа и «Описать словами» без ключа ИИ.
 * Порция: граммы/мл, штуки (у позиций «1 шт», «4 шт»), «порция» (обычная из справочника), «большая» ×1,5, «маленькая» ×0,7,
 * «половина» ×0,5, «тарелка» (300 г, у супов — их тарелка), «ложка» 15 г, «стакан» 250 г. Не нашлось — позиция «оценить вручную».
 */
import { normPhrase, type MealItem } from '@bortjournal/core';
import { CATALOG } from './catalog-data.js';
import { CATALOG_NUT } from './nutrients.js';

const norm = (s: string) => s.toLocaleLowerCase('ru').replace(/ё/g, 'е');
const r1 = (n: number) => Math.round(n * 10) / 10;
const ROWS = CATALOG.map(([name, kcal, protein, fat, carbs, grams, unit, key]) => {
  const pcs = /(\d+)\s*шт/.exec(unit), each = pcs ? grams / Number(pcs[1]) : /^(?:1\s*)?(?:шт|кусок|ломтик)/.test(unit) ? grams : null;
  return { name, kcal, protein, fat, carbs, grams, unit, each, key: ` ${norm(key)} ${norm(name)} `.replace(/яиц/g, 'яйц'), n: norm(name), nut: CATALOG_NUT[name] };
});
type Row = typeof ROWS[number];
const byName = new Map(ROWS.map(r => [r.n, r]));
/** голое слово → самое обычное блюдо (иначе «курица» станет «курицей с кожей», а «рис» — бурым) */
const PLAIN: Record<string, string> = {
  куриц: 'Куриная грудка варёная', курк: 'Куриная грудка варёная', грудк: 'Куриная грудка варёная', филе: 'Куриная грудка варёная', рис: 'Рис белый варёный',
  гречк: 'Гречка варёная', картошк: 'Картофель варёный', картофел: 'Картофель варёный', пюр: 'Картофельное пюре', макарон: 'Макароны варёные', паст: 'Макароны варёные',
  яйц: 'Яйцо варёное', хлеб: 'Хлеб белый', салат: 'Салат из овощей с маслом', суп: 'Суп куриный с лапшой', творог: 'Творог 5%', сыр: 'Сыр твёрдый',
  мяс: 'Говядина тушёная', говядин: 'Говядина варёная', рыб: 'Треска запечённая', овсянк: 'Овсянка на воде', каш: 'Овсянка на воде', плов: 'Плов с бараниной',
  котлет: 'Котлета говяжья', шаурм: 'Шаурма с курицей', пицц: 'Пицца маргарита', йогурт: 'Йогурт греческий 2%', шашлык: 'Шашлык из курицы'
};
const STOP = new Set(['на', 'с', 'со', 'и', 'в', 'из', 'по', 'без', 'под', 'для', 'порция', 'порции', 'порцию', 'тарелка', 'тарелку', 'тарелки', 'средняя', 'среднюю', 'средней', 'обычная', 'обычную',
  'большая', 'большую', 'большой', 'маленькая', 'маленькую', 'небольшая', 'небольшую', 'половина', 'половину', 'пол', 'кусок', 'куска', 'кусочек', 'кусочка', 'штук', 'штуки', 'шт', 'грамм', 'граммов', 'г', 'гр',
  'мл', 'кг', 'немного', 'чуть', 'ложка', 'ложки', 'ложку', 'столовая', 'чайная', 'стакан', 'стакана', 'двойная', 'двойную', 'еще', 'ещё', 'немножко', 'пару', 'пара', 'мой', 'моя', 'домашний', 'домашняя']);
const ENDINGS = /(?:ами|ями|ого|его|ому|ему|ыми|ими|ой|ей|ою|ею|ом|ем|ам|ям|ах|ях|ов|ев|ые|ие|ый|ий|ая|яя|ое|ее|ую|юю|ы|и|а|я|у|ю|е|о|ь)$/;
const stem = (w: string) => { const s = w.replace(ENDINGS, ''); return s.length >= 3 ? s : w.slice(0, Math.max(3, Math.min(w.length, 3))); };
/** слова порции в любом падеже: «тарелкой», «порцией», «кусочком» */
const PORTION = /^(?:тарел|порци|кус|ломт|ложк|стакан|средн|больш|маленьк|небольш|половин|штук|грамм|двойн|огромн)/u;
const stemsOf = (s: string) => norm(s).split(/[^\p{L}]+/u).filter(w => w.length >= 3 && !STOP.has(w) && !PORTION.test(w)).map(stem);

/** строка справочника по названию: все основы слов есть в ключе; голое слово — обычное блюдо */
function find(text: string): Row | null {
  const st = stemsOf(text); if (!st.length) return null;
  if (st.length === 1 && PLAIN[st[0]!]) return byName.get(norm(PLAIN[st[0]!]!)) ?? null;
  const all = ROWS.filter(r => st.every(s => r.key.includes(` ${s}`)));
  if (!all.length) return null;
  const score = (r: Row) => (r.n.startsWith(st[0]!) ? 3 : 0) + (stem(r.n.split(' ')[0]!) === st[0] ? 2 : 0) - r.n.length / 100;
  return all.sort((a, b) => score(b) - score(a))[0]!;
}

/** сколько граммов: из текста части или обычная порция справочника */
function gramsOf(t: string, row: Row | null): number | null {
  let m = /(\d+(?:[.,]\d+)?)\s*(?:кг|килограмм\p{L}*)(?!\p{L})/u.exec(t); if (m) return Number(m[1]!.replace(',', '.')) * 1000;
  m = /(\d+(?:[.,]\d+)?)\s*(?:г|гр|грамм\p{L}*|мл)(?!\p{L})/u.exec(t); if (m) return Number(m[1]!.replace(',', '.'));
  const count = /(?:^|\s)(\d+(?:[.,]\d+)?)(?=\s|$)/u.exec(t), k = count ? Number(count[1]!.replace(',', '.')) : 1;
  const mult = /(?:^|\s)(?:больш\p{L}*|огромн\p{L}*)/u.test(t) ? 1.5 : /(?:^|\s)(?:маленьк\p{L}*|небольш\p{L}*)/u.test(t) ? 0.7 : /(?:^|\s)(?:половин\p{L}*|пол(?:\s|-)|полпорц)/u.test(t) ? 0.5 : /(?:^|\s)двойн/u.test(t) ? 2 : 1;
  if (/(?:^|\s)(?:столов\p{L}*\s+)?ложк\p{L}*/u.test(t)) return /чайн/u.test(t) ? 5 * k : 15 * k;
  if (/(?:^|\s)стакан\p{L}*/u.test(t)) return 250 * k * mult;
  if (/(?:^|\s)тарел\p{L}*/u.test(t)) return (row?.unit === 'тарелка' ? row.grams : 300) * k * mult;
  if (!row) return null;
  if (count && /(?:^|\s)порци/u.test(t)) return row.grams * k * mult;
  if (count && /(?:шт|штук)/u.test(t) || (count && row.each)) return (row.each ?? row.grams) * k * mult;
  if (/(?:^|\s)(?:кус\p{L}*|ломтик\p{L}*)/u.test(t)) return (row.each ?? 100) * k * mult;
  return row.grams * k * mult;
}

function itemOf(part: string): MealItem | null {
  const t = part.trim(); if (!t) return null;
  const row = find(t), grams = Math.round(Math.min(3000, gramsOf(t, row) ?? 0));
  if (!row) {
    const name = t.replace(/(?:^|\s)\d+(?:[.,]\d+)?\s*(?:г|гр|грамм\p{L}*|мл|кг|шт\.?|штук\p{L}*)?(?=\s|$)/gu, ' ').replace(/\s+/g, ' ').trim();
    return name ? { name: name[0]!.toLocaleUpperCase('ru') + name.slice(1, 80), grams, kcal: 0, protein: 0, fat: 0, carbs: 0, unknown: true } : null;
  }
  const k = grams / 100;
  return { name: row.name, grams, kcal: Math.round(row.kcal * k), protein: r1(row.protein * k), fat: r1(row.fat * k), carbs: r1(row.carbs * k),
    ...(row.nut ? { fiber: r1(row.nut[0] * k), sugar: r1(row.nut[1] * k), salt: r1(row.nut[2] * k) } : {}) };
}

/** описание еды → позиции по справочнику; «курица с рисом» — две позиции, если такого блюда целиком нет */
export function estimateFood(text: string): MealItem[] {
  const out: MealItem[] = [];
  for (const raw of normPhrase(text).split(/,\s*|;\s*|\n+|\s+и\s+|\s+плюс\s+|\s+\+\s+/)) {
    const part = raw.trim(); if (!part) continue;
    const whole = find(part), subs = part.split(/\s+(?:с|со)\s+/);
    if (whole || subs.length === 1) { const it = itemOf(part); if (it) out.push(it); continue; }
    // «300 г» на всё блюдо — поровну на части
    const g = /(\d+(?:[.,]\d+)?)\s*(?:г|гр|грамм\p{L}*)(?!\p{L})/u.exec(part), each = g ? Math.round(Number(g[1]!.replace(',', '.')) / subs.length) : null;
    for (const s of subs) { const it = itemOf(each && !/\d/.test(s) ? `${s} ${each} г` : s); if (it) out.push(it); }
    if (out.length >= 20) break;
  }
  return out.slice(0, 20);
}
