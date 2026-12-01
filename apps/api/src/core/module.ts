/**
 * Контракт модуля. Модули общаются с остальным кодом только через свой index.ts,
 * который экспортирует объект AppModule. Внутренности модуля (schema, service, legacy)
 * снаружи не импортируются — это проверяет test/boundaries.test.ts.
 */
import type { FastifyInstance } from 'fastify';
import type { MealItem, ModuleName } from '@bortjournal/core';
import type { DB, Tx } from '../db/index.js';

/** Состояние пользователя в старом журнале (data/state/<user>.json → state). Поля необязательны и не проверены */
export type LegacyState = Record<string, any>;

export interface ImportContext {
  db: Tx;
  userId: string;
  /** записывает расхождение, не прерывая перенос */
  warn(msg: string): void;
  /** папка data старого журнала и логин в нём — чтобы забрать файлы (свои обложки) */
  dataDir?: string;
  username?: string;
  /** импорт в живой аккаунт: сверка считает только перенесённые записи (с legacy_id) */
  legacyOnly?: boolean;
}

/** Для проверки переноса: сколько было в старом журнале и сколько легло в базу */
/** сверка переноса; atLeast — в базе может быть больше (импорт в аккаунт, где уже есть свои записи) */
export interface ImportCheck { name: string; source: number; db: number; atLeast?: boolean }

/** Всё, что нужно модулю, чтобы отдать свою часть экрана «Сегодня» */
export interface DayContext {
  db: Tx;
  userId: string;
  day: string;
  /** «сейчас» у пользователя */
  now: { day: string; hm: string };
  settings: Record<string, any>;
  profile: Record<string, any> | null;
}

/** Факты одного дня — из них ядро считает оценку дня, статистику и достижения. Каждый модуль заполняет свои поля */
export interface DayFacts {
  meals?: number; kcal?: number; protein?: number; fat?: number; carbs?: number; waterMl?: number;
  steps?: number; weightKg?: number;
  studyMin?: number; quizTotal?: number; quizAnswered?: number; quizGood?: number;
  workouts?: number; gymMin?: number;
  pages?: number;
  tasks?: number; tasksDone?: number;
  budgetOk?: boolean; spent?: number;
  /** настроение дня 1–5 (day_journal) — кладёт ядро, не модули */
  mood?: number;
}
/** Пункт для Google Календаря: key — постоянный ключ (вид:id), time null — на весь день, minutes — длительность */
export interface CalendarItem { key: string; title: string; day: string; time: string | null; minutes?: number; done?: boolean }
/** Итоги за всё время, которые не сложить из дней */
export interface Totals { tasksDone?: number; booksDone?: number; booksOwned?: number; quotes?: number; pagesTotal?: number; booksDoneInRange?: Array<{ title: string; day: string }> }

/**
 * Подсказка-напоминание от модуля. Ядро решает, отправлять ли: at — время (минуты от полуночи), окно 30 минут,
 * не чаще раза в день по ключу; every — повторяемая (например вода): не чаще, чем раз в every минут.
 * Ключ начинается с вида напоминания (food, water, tasks, gym, quiz…) — по нему его можно выключить в настройках.
 */
export interface Nudge { key: string; kind: string; title: string; body: string; url: string; at?: number; every?: number }

/** что помощнику ввода нужно знать о человеке, чтобы «отметь медитацию» и «потратил на продукты» попали в его привычку и категорию */
export interface AssistHints { habits?: Array<{ id: string; title: string }>; categories?: Array<{ key: string; name: string; kind: 'in' | 'out' }>
  /** еда по описанию без ИИ → позиции по справочнику (модуль food) */
  food?: (text: string) => MealItem[] }

export interface AppModule {
  name: ModuleName;
  importLegacy?(ctx: ImportContext, state: LegacyState): Promise<void>;
  /** сверка после переноса — считает и источник, и базу */
  verifyLegacy?(ctx: ImportContext, state: LegacyState): Promise<ImportCheck[]>;
  routes?(app: FastifyInstance, deps: { db: DB }): Promise<void> | void;
  /** часть экрана «Сегодня»: короткая сводка модуля за день */
  today?(ctx: DayContext): Promise<Record<string, unknown>>;
  /** факты по дням за период (включительно); дни без данных можно не возвращать */
  daily?(db: Tx, userId: string, from: string, to: string): Promise<Array<{ day: string } & DayFacts>>;
  /** итоги за всё время — для достижений */
  totals?(db: Tx, userId: string): Promise<Totals>;
  /** напоминания на «сейчас» (ctx.now) — ядро само проверит время, повторы и настройки */
  remind?(ctx: DayContext & { min: number }): Promise<Nudge[]>;
  /** дни, которые модуль считает активными сверх событий (например, фото еды, ждущее подтверждения) — для серии */
  activeDays?(db: Tx, userId: string, since: string): Promise<string[]>;
  /** что показать в Google Календаре за [from, to]: задачи с датой, тренировки по плану (ядро само создаёт и меняет события) */
  calendarItems?(db: Tx, userId: string, from: string, to: string, today: string): Promise<CalendarItem[]>;
  /** фоновые задания модуля: один проход по всему, чему пора (at — «сейчас»). Вызывает воркер, не API. Возвращает число обработанных */
  work?(db: DB, at?: Date): Promise<number>;
  /** подсказки для помощника ввода (core/assist.ts): свои привычки, категории трат */
  assistHints?(db: Tx, userId: string): Promise<AssistHints>;
}
