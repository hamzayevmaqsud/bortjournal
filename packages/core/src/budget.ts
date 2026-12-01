/**
 * Бюджет «по мотивам Budget OK»: сумма на период делится на оставшиеся дни.
 * Потратил меньше — завтра на день больше, перерасход — меньше. Доходы в периоде добавляются.
 */
import { addDays, diffDays, parseDay, z } from './dates.js';

export function budgetPeriod(day: string, startDay: number) {
  const st = Math.min(28, Math.max(1, Math.round(startDay) || 1)), d = parseDay(day);
  let y = d.getUTCFullYear(), m = d.getUTCMonth() - (d.getUTCDate() < st ? 1 : 0);
  if (m < 0) { m += 12; y -= 1; }
  const from = `${y}-${z(m + 1)}-${z(st)}`;
  const ny = m === 11 ? y + 1 : y, nm = (m + 1) % 12;
  const to = addDays(`${ny}-${z(nm + 1)}-${z(st)}`, -1);
  return { from, to, days: diffDays(from, to) + 1 };
}

export interface MoneyEntry { day: string; kind: 'in' | 'out' | string; amount: number }
export function budgetDay(day: string, settings: { amount: number; startDay: number; savings: number }, entries: MoneyEntry[]) {
  const p = budgetPeriod(day, settings.startDay);
  const inP = entries.filter(x => x.day >= p.from && x.day <= p.to);
  const outs = inP.filter(x => x.kind !== 'in');
  const sum = (xs: MoneyEntry[]) => xs.reduce((a, x) => a + x.amount, 0);
  const income = sum(inP.filter(x => x.kind === 'in'));
  const total = settings.amount + income - settings.savings;
  const before = sum(outs.filter(x => x.day < day)), today = sum(outs.filter(x => x.day === day)), spent = sum(outs);
  const daysLeft = diffDays(day, p.to) + 1, allow = Math.max(0, (total - before) / daysLeft);
  const round = (v: number) => Math.round(v * 100) / 100;
  return {
    ...p, total: round(total), income: round(income), spent: round(spent), today: round(today), daysLeft,
    allow: round(allow), leftToday: round(allow - today), leftPeriod: round(total - spent),
    tomorrow: daysLeft > 1 ? round(Math.max(0, (total - before - today) / (daysLeft - 1))) : null
  };
}

/** категории операций: ключ, название, цвет */
export const MONEY_CATS: Record<'out' | 'in', Array<[key: string, name: string, color: string]>> = {
  out: [['food', 'Продукты', '#D9622B'], ['cafe', 'Кафе', '#B5891E'], ['transport', 'Транспорт', '#4D7B78'], ['home', 'Дом и счета', '#2F3B4F'],
    ['shop', 'Покупки', '#8E2F22'], ['health', 'Здоровье', '#3C5B38'], ['fun', 'Отдых', '#C0794F'], ['other', 'Другое', '#A19682']],
  in: [['salary', 'Зарплата', '#3C5B38'], ['side', 'Подработка', '#4D7B78'], ['gift', 'Подарок', '#B5891E'], ['other', 'Другое', '#A19682']]
};
export const CURRENCIES = ['₼', '₽', '$', '€', '₸', '₺', '£'];
/**
 * Валюта по умолчанию: ₽, а ₼ — только для Азербайджана: язык «az» (navigator.language или первый в Accept-Language),
 * часовой пояс Asia/Baku, или смещение UTC+4 вместе с «az» где-то в списке языков (одно +4 — это и Самара, и Дубай).
 */
export function defaultCurrency(o: { lang?: string | null; timeZone?: string | null; tzOffset?: number | null } = {}): string {
  const langs = String(o.lang ?? '').toLowerCase().split(',').map(x => x.split(';')[0]!.trim()).filter(Boolean);
  const az = (l: string) => l === 'az' || l.startsWith('az-');
  if (o.timeZone === 'Asia/Baku' || (langs[0] && az(langs[0])) || (o.tzOffset === 240 && langs.some(az))) return '₼';
  return '₽';
}
export const moneyCat = (kind: string, key: string) => MONEY_CATS[kind === 'in' ? 'in' : 'out'].find(c => c[0] === key) ?? ['other', 'Другое', '#A19682'] as [string, string, string];
/** «12,5+3» — как в калькуляторе */
export const parseAmount = (v: unknown) => Math.round(String(v ?? '').split('+').reduce((a, x) => a + (Number(x.replace(',', '.').trim()) || 0), 0) * 100) / 100;

/* ---------- свои категории: значок (эмодзи) и цвет ---------- */
export type CatKind = 'out' | 'in';
export interface CatDef { key: string; name: string; icon: string; color: string }
/** палитра категорий — тёплые тона Lumi, читаемы как точка и как заливка под светлым текстом */
export const CAT_COLORS = ['#D9622B', '#B5891E', '#4D7B78', '#2F3B4F', '#3C5B38', '#8E2F22', '#C0794F', '#B0476B', '#5B6FA8', '#7A4B2A', '#2E6B57', '#6B4E8E', '#A19682'];
/** значки категорий: эмодзи, без своих картинок */
export const CAT_ICONS = ['🛒', '☕', '🍽️', '🚌', '🚕', '⛽', '🏠', '💡', '🔥', '💧', '📱', '🌐', '💊', '🩺', '👕', '👟', '🎬', '🎮', '🎵', '🎁', '✈️', '🏖️', '📚', '🎓', '🐾', '👶', '💄', '💇', '🏋️', '🧾', '💳', '🏦', '🔁', '🛠️', '🚗', '🍷', '🚬', '❤️', '💼', '💻', '💰', '📦'];
/** категории нового человека */
export const DEFAULT_CATS: Record<CatKind, CatDef[]> = {
  out: [
    { key: 'food', name: 'Продукты', icon: '🛒', color: '#D9622B' }, { key: 'cafe', name: 'Кафе', icon: '☕', color: '#B5891E' },
    { key: 'transport', name: 'Транспорт', icon: '🚌', color: '#4D7B78' }, { key: 'home', name: 'Дом', icon: '🏠', color: '#2F3B4F' },
    { key: 'health', name: 'Здоровье', icon: '💊', color: '#3C5B38' }, { key: 'clothes', name: 'Одежда', icon: '👕', color: '#8E2F22' },
    { key: 'fun', name: 'Развлечения', icon: '🎬', color: '#C0794F' }, { key: 'gifts', name: 'Подарки', icon: '🎁', color: '#B0476B' },
    { key: 'phone', name: 'Связь', icon: '📱', color: '#5B6FA8' }, { key: 'other', name: 'Другое', icon: '📦', color: '#A19682' }
  ],
  in: [
    { key: 'salary', name: 'Зарплата', icon: '💼', color: '#3C5B38' }, { key: 'side', name: 'Подработка', icon: '💻', color: '#4D7B78' },
    { key: 'gift', name: 'Подарок', icon: '🎁', color: '#B5891E' }, { key: 'other', name: 'Другое', icon: '💰', color: '#A19682' }
  ]
};
/** ключи из старых версий, которых нет среди новых по умолчанию */
export const LEGACY_CATS: Record<string, CatDef> = { shop: { key: 'shop', name: 'Покупки', icon: '🛍️', color: '#8E2F22' } };

// слово → значок и цвет: подсказка без ИИ
const HINTS: Array<[RegExp, string, string]> = [
  [/продукт|магазин|супермаркет|еда|grocer/i, '🛒', '#D9622B'], [/кафе|кофе|ресторан|обед|доставк|фастфуд|(?<![а-яё])бар(?![а-яё])/i, '☕', '#B5891E'],
  [/такси/i, '🚕', '#4D7B78'], [/бензин|топлив|заправ|азс/i, '⛽', '#7A4B2A'], [/машин|авто|парков|штраф/i, '🚗', '#2F3B4F'],
  [/транспорт|метро|автобус|проезд/i, '🚌', '#4D7B78'], [/аренд|ипотек|квартир|жиль|(?<![а-яё])дом(?![а-яё])/i, '🏠', '#2F3B4F'],
  [/свет|электр|коммунал|жкх|утилит/i, '💡', '#B5891E'], [/(?<![а-яё])газ(?![а-яё])|отоплен/i, '🔥', '#D9622B'], [/вод[аы]/i, '💧', '#5B6FA8'],
  [/связь|телефон|мобил/i, '📱', '#5B6FA8'], [/интернет|wi-?fi|хостинг|домен/i, '🌐', '#5B6FA8'], [/подписк|netflix|spotify|youtube|сервис/i, '🔁', '#6B4E8E'],
  [/аптек|лекарств|здоров/i, '💊', '#3C5B38'], [/врач|клиник|стомат|анализ/i, '🩺', '#3C5B38'], [/одежд|вещи/i, '👕', '#8E2F22'], [/обув|кроссов/i, '👟', '#8E2F22'],
  [/кино|развлеч|театр|концерт/i, '🎬', '#C0794F'], [/игр|steam/i, '🎮', '#6B4E8E'], [/музык/i, '🎵', '#6B4E8E'], [/подар|праздн/i, '🎁', '#B0476B'],
  [/путешеств|отпуск|отдых|билет|авиа/i, '✈️', '#4D7B78'], [/книг/i, '📚', '#7A4B2A'], [/учёб|учеб|курс|школ|универ|образован/i, '🎓', '#2F3B4F'],
  [/живот|кошк|собак|питом|вет/i, '🐾', '#7A4B2A'], [/дет|ребён|ребен|игрушк/i, '👶', '#B0476B'], [/космет|красот/i, '💄', '#B0476B'], [/стрижк|барбер|парикмах/i, '💇', '#B0476B'],
  [/спорт|зал|фитнес|абонем/i, '🏋️', '#3C5B38'], [/налог|сбор|пошлин/i, '🧾', '#A19682'], [/кредит|долг|займ|рассроч/i, '💳', '#8E2F22'], [/вклад|накоплен|копилк|инвест/i, '🏦', '#2E6B57'],
  [/ремонт|инструмент|хозтовар/i, '🛠️', '#7A4B2A'], [/алкогол|вино|пиво/i, '🍷', '#8E2F22'], [/сигарет|табак|вейп/i, '🚬', '#A19682'], [/благотвор|помощь|донат/i, '❤️', '#B0476B'],
  [/зарплат|оклад|аванс/i, '💼', '#3C5B38'], [/подработ|фриланс|заказ/i, '💻', '#4D7B78'], [/кэшбэк|кешбек|процент|дивиденд/i, '💰', '#2E6B57']
];
/** подобрать значок и цвет по названию — без ИИ; null — не узнали */
export function guessCat(name: string): { icon: string; color: string } | null {
  const n = name.trim(); if (!n) return null;
  for (const [re, icon, color] of HINTS) if (re.test(n)) return { icon, color };
  return null;
}
/** название в порядок: без лишних пробелов, с заглавной */
export const tidyCatName = (s: unknown) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 30); return t ? t[0]!.toUpperCase() + t.slice(1) : ''; };
/** день платежа в месяце: 31-е в коротком месяце — последний день */
export function dueDay(month: string, dayOfMonth: number) {
  const [y, m] = month.split('-').map(Number) as [number, number], last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month}-${String(Math.min(last, Math.max(1, dayOfMonth))).padStart(2, '0')}`;
}
