/** Помощник ввода без ИИ: список, повтор, когда, длительность — packages/core/src/assist.ts */
import { describe, expect, it } from 'vitest';
import { detectList, detectMinutes, detectRepeat, detectWhen, fuzzyFind, localActions, suggestFromActions, suggestLocal } from '@bortjournal/core';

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
