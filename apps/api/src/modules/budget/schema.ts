/** Бюджет: настройки периода и операции. Деньги — numeric, без ошибок округления float */
import { sql } from 'drizzle-orm';
import { check, date, index, integer, numeric, pgTable, primaryKey, smallint, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from '../../core/schema.js';
import { createdAt, hhmm, id, legacyId, owner } from '../../db/columns.js';

export const budgets = pgTable('budget_settings', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  amount: numeric('amount', { precision: 14, scale: 2, mode: 'number' }).notNull(),
  /** с какого числа начинается месяц (1–28) */
  startDay: smallint('start_day').notNull().default(1),
  savings: numeric('savings', { precision: 14, scale: 2, mode: 'number' }).notNull().default(0),
  currency: text('currency').notNull().default('₼')
}, t => [check('budget_start_ck', sql`${t.startDay} between 1 and 28`)]);

export const budgetEntries = pgTable('budget_entries', {
  id: id(), userId: owner(), legacyId: legacyId(),
  day: date('day', { mode: 'string' }).notNull(),
  time: hhmm('time'),
  /** out — расход, in — доход */
  kind: text('kind').notNull(),
  category: text('category').notNull(),
  amount: numeric('amount', { precision: 14, scale: 2, mode: 'number' }).notNull(),
  note: text('note'),
  createdAt: createdAt()
}, t => [
  index('budget_entries_user_day_idx').on(t.userId, t.day),
  uniqueIndex('budget_entries_legacy_uq').on(t.userId, t.legacyId).where(sql`${t.legacyId} is not null`),
  check('budget_kind_ck', sql`${t.kind} in ('in', 'out')`),
  check('budget_amount_ck', sql`${t.amount} > 0`)
]);

/**
 * Свои категории операций. Операция хранит ключ категории (budget_entries.category) — переименование и смена значка
 * не трогают операции. Архивные не предлагаются для новых записей, но подписывают старые.
 */
export const budgetCategories = pgTable('budget_categories', {
  id: id(), userId: owner(),
  kind: text('kind').notNull(),
  key: text('key').notNull(),
  name: text('name').notNull(),
  /** эмодзи */
  icon: text('icon').notNull(),
  color: text('color').notNull(),
  sort: integer('sort').notNull().default(0),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  createdAt: createdAt()
}, t => [uniqueIndex('budget_categories_key_uq').on(t.userId, t.kind, t.key), check('budget_cat_kind_ck', sql`${t.kind} in ('in', 'out')`)]);

/** Ежемесячные платежи: аренда, коммуналка, подписки. В свой день появляются «к оплате» — человек подтверждает одним касанием */
export const budgetRecurring = pgTable('budget_recurring', {
  id: id(), userId: owner(),
  title: text('title').notNull(),
  amount: numeric('amount', { precision: 14, scale: 2, mode: 'number' }).notNull(),
  category: text('category').notNull(),
  /** число месяца 1–31; в коротком месяце — последний день */
  dayOfMonth: smallint('day_of_month').notNull(),
  /** с какого месяца ГГГГ-ММ-01 — раньше не просим оплатить */
  startDay: date('start_day', { mode: 'string' }).notNull(),
  /** после этой даты платёж больше не появляется */
  endDay: date('end_day', { mode: 'string' }),
  createdAt: createdAt()
}, t => [index('budget_recurring_user_idx').on(t.userId), check('budget_rec_day_ck', sql`${t.dayOfMonth} between 1 and 31`), check('budget_rec_amount_ck', sql`${t.amount} > 0`)]);

/** Месяц платежа отмечен: paid — записан расход (entry_id), skip — в этом месяце не платим */
export const budgetRecurringMarks = pgTable('budget_recurring_marks', {
  recurringId: uuid('recurring_id').notNull().references(() => budgetRecurring.id, { onDelete: 'cascade' }),
  /** ГГГГ-ММ */
  month: text('month').notNull(),
  status: text('status').notNull(),
  entryId: uuid('entry_id').references(() => budgetEntries.id, { onDelete: 'set null' }),
  createdAt: createdAt()
}, t => [primaryKey({ columns: [t.recurringId, t.month] }), check('budget_mark_status_ck', sql`${t.status} in ('paid', 'skip')`)]);
