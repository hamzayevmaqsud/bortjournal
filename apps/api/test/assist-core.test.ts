/** Помощник ввода без ИИ: список, повтор, когда, длительность — packages/core/src/assist.ts */
import { describe, expect, it } from 'vitest';
import { detectList, detectMinutes, detectRepeat, detectWhen, fuzzyFind, localActions, localParse, normPhrase, splitClauses, suggestFromActions, suggestLocal } from '@bortjournal/core';
import { estimateFood } from '../src/modules/food/index.js';

const T = '2026-10-26'; // понедельник
const SHOP = `1. Салфетки
2. Перчатки одноразовые
3. Туалетная бумага
4. Влажные салфетки
4. Кофе
5. сыры / Греческий / творог
6. Молоко
17. Лук ? Картофель ?
18. Пакеты (пингвин)`;

describe('detectList', () => {
  it('нумерованный список покупок: номера убраны, дубли номеров не мешают, «?» делит позиции, «/» — нет', () => {
    const l = detectList(SHOP)!;
    expect(l.shopping).toBe(true);
    expect(l.title).toBe('Список покупок');
    expect(l.items).toEqual(['Салфетки', 'Перчатки одноразовые', 'Туалетная бумага', 'Влажные салфетки', 'Кофе', 'Сыры / Греческий / творог', 'Молоко', 'Лук', 'Картофель', 'Пакеты (пингвин)']);
  });
  it('вставка в однострочное поле («; » вместо переводов строк) и номера в строку', () => {
    expect(detectList('1. Салфетки; 2. Кофе; 3. Лук')!.items).toEqual(['Салфетки', 'Кофе', 'Лук']);
    expect(detectList('1. Салфетки 2. Кофе 3. Лук')!.items).toEqual(['Салфетки', 'Кофе', 'Лук']);
  });
  it('«купить молоко, яйца, лаваш» и перечисление через запятую', () => {
    expect(detectList('купить молоко, яйца, лаваш')).toEqual({ title: 'Список покупок', items: ['Молоко', 'Яйца', 'Лаваш'], shopping: true });
    expect(detectList('купить молоко и хлеб')!.items).toEqual(['Молоко', 'Хлеб']);
    expect(detectList('паспорт, зарядка, наушники')).toMatchObject({ title: 'Список', shopping: false, items: ['Паспорт', 'Зарядка', 'Наушники'] });
  });
  it('заголовок сверху становится названием; повторы убираются', () => {
    expect(detectList('Взять в поход:\n- палатка\n- спальник\n- Палатка\n- фонарик')).toEqual({ title: 'Взять в поход', items: ['Палатка', 'Спальник', 'Фонарик'], shopping: false });
    expect(detectList('Отпуск\n1. Билеты\n2. Страховка')).toMatchObject({ title: 'Отпуск', items: ['Билеты', 'Страховка'] });
  });
  it('обычная фраза и абзацы — не список', () => {
    expect(detectList('Позвонить маме завтра в 19:00')).toBeNull();
    expect(detectList('Сходить в магазин, потом позвонить маме и забрать посылку на почте')).toBeNull();
    expect(detectList('Сегодня был длинный день, я много успел сделать на работе и вечером ещё погулял с собакой в парке у дома.\nЗавтра надо выспаться.')).toBeNull();
    expect(detectList('молоко\nхлеб')).toBeNull(); // две строки без номеров — мало
  });
});

describe('повтор, когда, длительность', () => {
  it('каждый день здороваться с вахтером', () => {
    expect(detectRepeat('каждый день здороваться с вахтером', T)).toEqual({ title: 'Здороваться с вахтером', rule: { kind: 'daily' }, time: null });
    expect(detectRepeat('по будням в 7 зарядка', T)).toEqual({ title: 'Зарядка', rule: { kind: 'weekdays' }, time: '07:00' });
    expect(detectRepeat('позвонить маме', T)).toBeNull();
  });
  it('когда и длительность', () => {
    expect(detectWhen('позвонить маме завтра в 19:00', T)).toEqual({ title: 'Позвонить маме', day: '2026-10-27', time: '19:00' });
    expect(detectMinutes('английский 40 минут')).toEqual({ title: 'Английский', minutes: 40 });
    expect(detectMinutes('прогулка на полчаса')).toEqual({ title: 'Прогулка', minutes: 30 });
    expect(detectMinutes('уборка 1,5 часа')).toEqual({ title: 'Уборка', minutes: 90 });
    expect(detectMinutes('прочитать главу 3')).toBeNull();
  });
  it('suggestLocal по месту ввода', () => {
    expect(suggestLocal('каждый день здороваться с вахтером', T, 'task')).toEqual([{ kind: 'repeat', title: 'Здороваться с вахтером', rule: { kind: 'daily' }, time: null }]);
    expect(suggestLocal(SHOP, T, 'note')[0]).toMatchObject({ kind: 'list', shopping: true });
    expect(suggestLocal('День рождения дочки 2 октября', T, 'date')).toEqual([{ kind: 'as', action: { type: 'date', title: 'День рождения дочки', month: 10, day: 2, year: null } }]);
    expect(suggestLocal('зарядка по будням', T, 'habit')).toEqual([{ kind: 'as', action: { type: 'habit', title: 'Зарядка', days: [1, 2, 3, 4, 5], minutes: null, check: false } }]);
    expect(suggestLocal('уборка 1 час', T, 'task')).toEqual([{ kind: 'minutes', title: 'Уборка', minutes: 60 }]);
    expect(suggestLocal('Помыть пол', T, 'task')).toEqual([]);
  });
});

describe('без ИИ и из ответа ИИ', () => {
  it('localActions: список, повтор, заметка', () => {
    expect(localActions('купить молоко, яйца, лаваш', T)[0]).toMatchObject({ type: 'task', title: 'Список покупок', subtasks: ['Молоко', 'Яйца', 'Лаваш'] });
    expect(localActions('каждый день здороваться с вахтером', T)[0]).toMatchObject({ type: 'task', title: 'Здороваться с вахтером', repeat: { kind: 'daily' }, day: null });
    expect(localActions('в 18 зал', T)[0]).toMatchObject({ type: 'task', title: 'Зал', day: T, time: '18:00' });
    expect(localActions('идея: виджет для воды', T)).toEqual([{ type: 'note', text: 'идея: виджет для воды' }]);
  });
  it('suggestFromActions: поправка названия, «это скорее заметка», несколько записей', () => {
    const task = (x: object) => ({ type: 'task' as const, title: 'Купить хлеб', day: null, time: null, minutes: null, note: null, subtasks: [], repeat: null, ...x });
    expect(suggestFromActions('купить хлеп', 'task', [task({})])).toEqual([{ kind: 'title', title: 'Купить хлеб' }]);
    expect(suggestFromActions('купить хлеб', 'task', [task({})])).toEqual([]);
    expect(suggestFromActions('идея про виджет', 'task', [{ type: 'note', text: 'Идея про виджет' }])[0]).toMatchObject({ kind: 'as', action: { type: 'note' } });
    expect(suggestFromActions('x', 'any', [{ type: 'steps', day: T, steps: 8000 }, { type: 'weight', day: T, kg: 77.3 }])[0]!.kind).toBe('many');
  });
  it('fuzzyFind: падежи и части названия', () => {
    const list = [{ t: 'Медитация' }, { t: 'Английский язык' }, { t: 'Зарядка' }];
    expect(fuzzyFind('медитацию', list, x => x.t)?.t).toBe('Медитация');
    expect(fuzzyFind('английским', list, x => x.t)?.t).toBe('Английский язык');
    expect(fuzzyFind('бег', list, x => x.t)).toBeNull();
  });
});

/* ---------- разбор фразы без ИИ: по частям, факты, еда по справочнику ---------- */
describe('localParse: повседневные фразы без ИИ', () => {
  const H = {
    habits: [{ id: 'h1', title: 'Медитация' }, { id: 'h2', title: 'Зарядка' }, { id: 'h3', title: 'Английский язык' }],
    categories: [{ key: 'food', name: 'Продукты', kind: 'out' as const }, { key: 'cafe', name: 'Кафе', kind: 'out' as const }, { key: 'transport', name: 'Транспорт', kind: 'out' as const },
      { key: 'kids', name: 'Дети', kind: 'out' as const }, { key: 'other', name: 'Другое', kind: 'out' as const }, { key: 'salary', name: 'Зарплата', kind: 'in' as const }, { key: 'other', name: 'Другое', kind: 'in' as const }],
    food: estimateFood
  };
  const P = (t: string) => localParse(t, T, H);
  const A = (t: string) => P(t).actions;
  const types = (t: string) => A(t).map(a => a.type);

  it('фразы из разбора: не заметка, а запись', () => {
    expect(A('выпил 300 мл воды')).toEqual([{ type: 'drink', day: T, time: null, drink: 'water', ml: 300 }]);
    expect(A('прошёл 8000 шагов')).toEqual([{ type: 'steps', day: T, steps: 8000 }]);
    expect(A('потратил 450 на такси')).toEqual([{ type: 'expense', day: T, kind: 'out', amount: 450, category: 'transport', categoryName: 'Транспорт', note: 'Такси' }]);
    expect(A('вешу 76,5')).toEqual([{ type: 'weight', day: T, kg: 76.5 }]);
    const lunch = A('на обед курица с рисом');
    expect(lunch).toHaveLength(1);
    expect(lunch[0]).toMatchObject({ type: 'meal', slot: 'lunch', items: [{ name: 'Куриная грудка варёная', grams: 150 }, { name: 'Рис белый варёный', grams: 180 }] });
  });
  it('несколько частей — несколько записей', () => {
    expect(A('выпил 2 стакана воды, прошёл 8 тысяч шагов и потратил 450 на такси')).toEqual([
      { type: 'drink', day: T, time: null, drink: 'water', ml: 500 }, { type: 'steps', day: T, steps: 8000 },
      { type: 'expense', day: T, kind: 'out', amount: 450, category: 'transport', categoryName: 'Транспорт', note: 'Такси' }]);
    expect(types('выпил кофе, позвонить маме завтра в 10')).toEqual(['drink', 'task']);
    expect(types('потратил 300 на обед и выпил кофе')).toEqual(['expense', 'drink']);
    expect(types('вешу 77 и 3, прошла десять тысяч шагов, отметь медитацию')).toEqual(['weight', 'steps', 'habitCheck']);
    expect(types('купить молоко, яйца, лаваш, выпил воды')).toEqual(['task', 'drink']);
    expect(A('купить молоко, яйца, лаваш, выпил воды')[0]).toMatchObject({ title: 'Список покупок', subtasks: ['Молоко', 'Яйца', 'Лаваш'] });
  });
  it('вода и напитки: мл, литры, стаканы, бутылки, по умолчанию — порция', () => {
    const d = (t: string) => A(t).map(a => a.type === 'drink' ? `${a.drink}:${a.ml}` : a.type);
    expect(d('выпил два стакана воды и кофе')).toEqual(['water:500', 'coffee:200']);
    expect(d('выпил литр воды')).toEqual(['water:1000']);
    expect(d('попил чаю')).toEqual(['tea:250']);
    expect(d('выпил бутылку колы')).toEqual(['cola:500']);
    expect(d('выпила полтора литра воды')).toEqual(['water:1500']);
    expect(d('выпил капучино')).toEqual(['latte:300']);
    expect(d('выпил компот')).toEqual(['custom:250']);
    expect(d('стакан кефира')).toEqual(['kefir:250']);
  });
  it('шаги и вес словами', () => {
    expect(A('прошел восемь тысяч')).toEqual([{ type: 'steps', day: T, steps: 8000 }]);
    expect(A('сегодня 12к шагов')).toEqual([{ type: 'steps', day: T, steps: 12000 }]);
    expect(A('вес 77 и 3')).toEqual([{ type: 'weight', day: T, kg: 77.3 }]);
    expect(A('вешу 77 с половиной')).toEqual([{ type: 'weight', day: T, kg: 77.5 }]);
  });
  it('траты и доходы: валюта, «за», категория своя или «Другое»', () => {
    expect(A('потратил 1 200 рублей на продукты')[0]).toMatchObject({ amount: 1200, category: 'food', note: 'Продукты' });
    expect(A('купил кроссовки за 5000')[0]).toMatchObject({ amount: 5000, category: 'other', note: 'Кроссовки' }); // «Одежды» у человека нет
    expect(A('заплатил 15 манат за кафе')[0]).toMatchObject({ amount: 15, category: 'cafe' });
    expect(A('потратил 900 на детей')[0]).toMatchObject({ category: 'kids', categoryName: 'Дети' });
    expect(A('получил зарплату 50000')[0]).toMatchObject({ kind: 'in', amount: 50000, category: 'salary' });
  });
  it('еда: приём по словам, порции, напитки отдельно, неизвестное — оценить вручную', () => {
    const [m, dr] = A('на завтрак овсянка и кофе');
    expect(m).toMatchObject({ type: 'meal', slot: 'breakfast', items: [{ name: 'Овсянка на воде', grams: 250, kcal: 220 }] });
    expect(dr).toMatchObject({ type: 'drink', drink: 'coffee' });
    expect(A('съел 2 яйца и банан')[0]).toMatchObject({ slot: null, items: [{ name: 'Яйцо варёное', grams: 110 }, { name: 'Банан', grams: 120 }] });
    expect(A('на ужин средняя порция плова, салат')[0]).toMatchObject({ slot: 'dinner', items: [{ name: 'Плов с бараниной', grams: 300 }, { name: 'Салат из овощей с маслом' }] });
    expect(A('пообедал тарелкой борща')[0]).toMatchObject({ slot: 'lunch', items: [{ name: 'Борщ', grams: 300 }] });
    expect(A('на перекус 100 г творога')[0]).toMatchObject({ slot: 'snack', items: [{ name: 'Творог 5%', grams: 100, kcal: 121 }] });
    expect(A('на обед суп и хачапури-лодочка-неведомая')[0]).toMatchObject({ items: [{ name: 'Суп куриный с лапшой' }, { kcal: 0, unknown: true }] });
    // без справочника (клиент) — всё «оценить вручную»
    expect(localParse('на обед курица с рисом', T).actions[0]).toMatchObject({ type: 'meal', items: [{ name: 'Курица с рисом', kcal: 0, unknown: true }] });
  });
  it('привычки, учёба, важные даты', () => {
    expect(A('отметь медитацию')).toEqual([{ type: 'habitCheck', day: T, habitId: 'h1', title: 'Медитация' }]);
    expect(A('сделал зарядку')).toEqual([{ type: 'habitCheck', day: T, habitId: 'h2', title: 'Зарядка' }]);
    expect(A('отметь чтение')).toEqual([{ type: 'habit', title: 'Чтение', days: [0, 1, 2, 3, 4, 5, 6], minutes: null, check: true }]);
    expect(A('позанимался английским 40 минут')).toEqual([{ type: 'study', day: T, topic: 'Английский', minutes: 40 }]);
    expect(A('учил математику полчаса')).toEqual([{ type: 'study', day: T, topic: 'Математику', minutes: 30 }]);
    expect(A('день рождения мамы 2 октября')).toEqual([{ type: 'date', title: 'День рождения мамы', month: 10, day: 2, year: null }]);
    expect(A('годовщина свадьбы 14 июня 2015 года')).toEqual([{ type: 'date', title: 'Годовщина свадьбы', month: 6, day: 14, year: 2015 }]);
  });
  it('задачи, списки, заметки; «и» в названии не режет', () => {
    expect(A('позвонить маме завтра в 19')[0]).toMatchObject({ type: 'task', title: 'Позвонить маме', day: '2026-10-27', time: '19:00' });
    expect(A('напомни купить хлеб')).toEqual([{ type: 'task', title: 'Купить хлеб', day: null, time: null, minutes: null, note: null, subtasks: [], repeat: null }]);
    expect(A('купить молоко и хлеб')[0]).toMatchObject({ title: 'Список покупок', subtasks: ['Молоко', 'Хлеб'] });
    expect(A('запиши заметку: позвонить в банк про карту')).toEqual([{ type: 'note', text: 'позвонить в банк про карту' }]);
    expect(P('Ромео и Джульетта')).toEqual({ actions: [{ type: 'note', text: 'Ромео и Джульетта' }], unsure: true });
    expect(P('идея: виджет для воды').unsure).toBe(true);
    expect(P('выпил воды').unsure).toBe(false);
  });
  it('выбранная плитка: записать как еду / воду / трату / задачу', () => {
    expect(localParse('гречка 200 г', T, H, 'meal').actions[0]).toMatchObject({ type: 'meal', slot: null, items: [{ name: 'Гречка варёная', grams: 200 }] });
    expect(localParse('0,5 л', T, H, 'drink').actions).toEqual([{ type: 'drink', day: T, time: null, drink: 'water', ml: 500 }]);
    expect(localParse('такси 350', T, H, 'expense').actions[0]).toMatchObject({ type: 'expense', amount: 350, category: 'transport' });
    expect(localParse('Ромео и Джульетта', T, H, 'task').actions[0]).toMatchObject({ type: 'task', title: 'Ромео и Джульетта' });
    expect(localParse('выпил воды', T, { ...H, target: '2026-10-25' }).actions[0]).toMatchObject({ day: '2026-10-25' });
  });
  it('splitClauses и числа словами', () => {
    expect(splitClauses('выпил воды и прошёл 5000 шагов, купить молоко и хлеб')).toEqual(['выпил воды', 'прошёл 5000 шагов', 'купить молоко и хлеб']);
    expect(splitClauses('Выпил воды. Прошёл 8000 шагов\nвешу 77 и 3')).toEqual(['Выпил воды', 'Прошёл 8000 шагов', 'вешу 77,3']);
    expect(normPhrase('Двадцать пять тысяч триста')).toBe('25300');
    expect(normPhrase('восемь тысяч шагов, 8 тыс, 8к')).toBe('8000 шагов, 8000, 8000');
  });
});
