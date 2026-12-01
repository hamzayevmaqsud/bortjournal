/** Планы: цели по периодам, задачи и правила повторов */
import { sql } from 'drizzle-orm';
import { type AnyPgColumn, boolean, check, date, index, integer, jsonb, smallint, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, hhmm, id, legacyId, owner, updatedAt } from '../../db/columns.js';

export const goals = pgTable('plan_goals', {
  id: id(), userId: owner(), legacyId: legacyId(),
  /** week | month | quarter | year */
  period: text('period').notNull(),
  /** ключ периода: 2026-W43, 2026-10, 2026-Q4, 2026 */
  periodKey: text('period_key').notNull(),
  title: text('title').notNull(),
  note: text('note'),
  done: boolean('done').notNull().default(false),
  parentId: uuid('parent_id'),
  createdOn: date('created_on', { mode: 'string' }),
  createdAt: createdAt()
}, t => [index('plan_goals_user_period_idx').on(t.userId, t.period, t.periodKey), uniqueIndex('plan_goals_legacy_uq').on(t.userId, t.legacyId).where(sql`${t.legacyId} is not null`)]);

/** Правило повтора: задачи по нему создаются на две недели вперёд */
export const taskSeries = pgTable('plan_task_series', {
  id: id(), userId: owner(), legacyId: legacyId(),
  title: text('title').notNull(),
  time: hhmm('time'),
  prio: boolean('prio').notNull().default(false),
  goalId: uuid('goal_id'),
  note: text('note'),
  minutes: integer('minutes'),
  rule: jsonb('rule').$type<{ kind: 'daily' | 'weekdays' | 'days' | 'weekly' | 'monthly'; days?: number[] }>().notNull(),
  startOn: date('start_on', { mode: 'string' }).notNull(),
  endOn: date('end_on', { mode: 'string' }),
  skipDays: date('skip_days', { mode: 'string' }).array().notNull().default(sql`'{}'::date[]`),
  createdAt: createdAt()
}, t => [index('plan_task_series_user_idx').on(t.userId), uniqueIndex('plan_task_series_legacy_uq').on(t.userId, t.legacyId).where(sql`${t.legacyId} is not null`)]);

export const tasks = pgTable('plan_tasks', {
  id: id(), userId: owner(), legacyId: legacyId(),
  title: text('title').notNull(),
  /** null — «без даты» */
  day: date('day', { mode: 'string' }),
  time: hhmm('time'),
  done: boolean('done').notNull().default(false),
  doneAt: timestamp('done_at', { withTimezone: true }),
  prio: boolean('prio').notNull().default(false),
  goalId: uuid('goal_id'),
  seriesId: uuid('series_id').references(() => taskSeries.id, { onDelete: 'set null' }),
  /** подзадача: родительская задача (вложенность — в несколько уровней); день — как у родителя, удаляется вместе с ним */
  parentId: uuid('parent_id').references((): AnyPgColumn => tasks.id, { onDelete: 'cascade' }),
  note: text('note'),
  /** сколько минут займёт; null — не задано (в календаре — 30) */
  minutes: integer('minutes'),
  createdOn: date('created_on', { mode: 'string' }),
  createdAt: createdAt(), updatedAt: updatedAt()
}, t => [
  index('plan_tasks_user_day_idx').on(t.userId, t.day),
  index('plan_tasks_parent_idx').on(t.parentId),
  uniqueIndex('plan_tasks_legacy_uq').on(t.userId, t.legacyId).where(sql`${t.legacyId} is not null`),
  /** один повтор серии в день — защита от дублей между устройствами */
  uniqueIndex('plan_tasks_series_day_uq').on(t.seriesId, t.day).where(sql`${t.seriesId} is not null`)
]);

/** Заметки-стикеры: переходят изо дня в день с day до until включительно; сделанная или истёкшая — в архиве, не удаляется */
export const notes = pgTable('plan_notes', {
  id: id(), userId: owner(),
  text: text('text').notNull(),
  /** voice — продиктовано, manual — написано */
  source: text('source').notNull().default('manual'),
  done: boolean('done').notNull().default(false),
  /** с какого дня видна; null — со дня создания */
  day: date('day', { mode: 'string' }),
  /** действует до (включительно); null — пока не уберут */
  until: date('until', { mode: 'string' }),
  /** цвет бумаги: yellow, pink, blue, green, orange; null — жёлтая */
  color: text('color'),
  createdAt: createdAt()
}, t => [index('plan_notes_user_idx').on(t.userId, t.createdAt)]);

/** Важные даты: день и месяц повторяются каждый год (год — по желанию: «исполнится N») */
export const dates = pgTable('plan_dates', {
  id: id(), userId: owner(),
  title: text('title').notNull(),
  month: smallint('month').notNull(),
  day: smallint('day').notNull(),
  year: smallint('year'),
  createdAt: createdAt()
}, t => [
  index('plan_dates_user_idx').on(t.userId, t.month, t.day),
  check('plan_dates_md_ck', sql`${t.month} between 1 and 12 and ${t.day} between 1 and 31`)
]);
