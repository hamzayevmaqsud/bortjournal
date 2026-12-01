/**
 * Важные даты: «День рождения дочки — 2 октября». Повторяются каждый год, год — по желанию (тогда видно «исполнится N»).
 * Бесплатно, как задачи. В свой день — напоминание утром (вид «задачи» в настройках напоминаний).
 */
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { diffDays, nextYearly } from '@bortjournal/core';
import { bad, guard, idParam, notFound, uid } from '../../core/http.js';
import type { Nudge } from '../../core/module.js';
import type { DB, Tx } from '../../db/index.js';
import { localToday } from './goals.js';
import { dates } from './schema.js';

type DateRow = typeof dates.$inferSelect;
/** утро дня: в 9:00 по времени человека */
const DATE_AT = 9 * 60;

/** ближайший день, сколько до него и сколько лет исполнится (если год известен) */
export const datePub = (d: DateRow, today: string) => {
  const next = nextYearly(d.month, d.day, today), y = +next.slice(0, 4);
  return { id: d.id, title: d.title, month: d.month, day: d.day, year: d.year, next, daysLeft: diffDays(today, next), years: d.year && d.year < y ? y - d.year : null };
};

const dateBody = (b: Record<string, unknown>) => {
  const title = String(b.title ?? '').replace(/\s+/g, ' ').trim();
  if (!title) throw bad('Напиши, что за дата.');
  if ([...title].length > 120) throw bad('Название — до 120 символов.');
  const month = Number(b.month), day = Number(b.day);
  if (!Number.isInteger(month) || month < 1 || month > 12) throw bad('Месяц — от 1 до 12.');
  const max = new Date(Date.UTC(2024, month, 0)).getUTCDate(); // високосный год: 29 февраля можно
  if (!Number.isInteger(day) || day < 1 || day > max) throw bad('Такого числа в этом месяце нет.');
  const year = b.year === null || b.year === undefined || b.year === '' ? null : Number(b.year);
  if (year !== null && (!Number.isInteger(year) || year < 1900 || year > 2200)) throw bad('Год — от 1900 до 2200.');
  return { title, month, day, year };
};

export async function dateRoutes(app: FastifyInstance, { db }: { db: DB }) {
  const preHandler = guard(db, 'base');
  // все даты по близости: ближайшая — первой
  app.get('/dates', { preHandler }, async req => {
    const userId = uid(req), today = await localToday(db, userId);
    const rows = await db.select().from(dates).where(eq(dates.userId, userId)).orderBy(asc(dates.month), asc(dates.day));
    return { today, items: rows.map(d => datePub(d, today)).sort((a, b) => a.daysLeft - b.daysLeft || a.title.localeCompare(b.title)) };
  });
  app.post('/dates', { preHandler }, async (req, reply) => {
    const userId = uid(req), v = dateBody((req.body ?? {}) as Record<string, unknown>);
    const [d] = await db.insert(dates).values({ userId, ...v }).returning();
    return reply.code(201).send(datePub(d!, await localToday(db, userId)));
  });
  app.put('/dates/:id', { preHandler }, async (req, reply) => {
    const userId = uid(req), v = dateBody((req.body ?? {}) as Record<string, unknown>);
    const [d] = await db.update(dates).set(v).where(and(eq(dates.userId, userId), eq(dates.id, idParam((req.params as { id: string }).id)))).returning();
    return d ? datePub(d, await localToday(db, userId)) : notFound(reply);
  });
  app.delete('/dates/:id', { preHandler }, async (req, reply) => {
    const del = await db.delete(dates).where(and(eq(dates.userId, uid(req)), eq(dates.id, idParam((req.params as { id: string }).id)))).returning({ id: dates.id });
    return del.length ? { ok: true } : notFound(reply);
  });
}

/** напоминание в сам день: ключ с годом — раз в год, повторы того же дня отсекает reminder_log */
export async function dateNudges(db: Tx, userId: string, today: string): Promise<Nudge[]> {
  const rows = await db.select().from(dates).where(eq(dates.userId, userId));
  return rows.map(d => datePub(d, today)).filter(d => d.daysLeft === 0)
    .map(d => ({ key: `date:${d.id}:${today.slice(0, 4)}`, kind: 'tasks', title: `Сегодня: ${d.title}`, body: d.years ? `Исполняется ${d.years} — не забудь поздравить.` : 'Важная дата — не забудь.', url: '/#plans', at: DATE_AT }));
}
