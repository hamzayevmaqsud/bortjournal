/**
 * Ежемесячные платежи: аренда, коммуналка, связь, подписки. Сами расход не создают: в свой день платёж встаёт
 * «к оплате», человек одним касанием записывает его (или пропускает месяц). Так нет трат, которых не было.
 * Месяц платежа — календарный (ГГГГ-ММ); к оплате — этот и прошлый месяц, не раньше дня, когда платёж завели.
 */
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance, RouteShorthandOptions } from 'fastify';
import { addDays, dueDay, parseAmount } from '@bortjournal/core';
import { userContext } from '../../core/context.js';
import { recordEvent, removeEvents } from '../../core/events.js';
import { bad, dayParam, idParam, notFound, uid } from '../../core/http.js';
import type { DB, Tx } from '../../db/index.js';
import { catKey, catsOf } from './categories.js';
import { budgetEntries, budgetRecurring, budgetRecurringMarks } from './schema.js';

type Rec = typeof budgetRecurring.$inferSelect;
const prevMonth = (m: string) => addDays(`${m}-01`, -1).slice(0, 7);
const nextMonth = (m: string) => addDays(`${m}-28`, 7).slice(0, 7);
const live = (r: Rec, due: string) => due >= r.startDay && (!r.endDay || due <= r.endDay);

/** платежи, к оплате, ближайшие даты и сумма в месяц */
export async function recurringState(db: Tx, userId: string, today: string) {
  const items = await db.select().from(budgetRecurring).where(eq(budgetRecurring.userId, userId)).orderBy(asc(budgetRecurring.dayOfMonth), asc(budgetRecurring.createdAt));
  if (!items.length) return { items: [], due: [], monthTotal: 0 };
  const marks = await db.select().from(budgetRecurringMarks).where(inArray(budgetRecurringMarks.recurringId, items.map(r => r.id)));
  const markOf = (id: string, m: string) => marks.find(x => x.recurringId === id && x.month === m)?.status ?? null;
  const cur = today.slice(0, 7), due: Array<{ id: string; month: string; due: string; title: string; amount: number; category: string }> = [];
  const out = items.map(r => {
    for (const m of [prevMonth(cur), cur]) { const d = dueDay(m, r.dayOfMonth); if (d <= today && live(r, d) && !markOf(r.id, m)) due.push({ id: r.id, month: m, due: d, title: r.title, amount: r.amount, category: r.category }); }
    // ближайший день платежа после сегодня (или null — платёж закончился)
    let next: string | null = null;
    for (let m = cur, k = 0; k < 3 && !next; m = nextMonth(m), k++) { const d = dueDay(m, r.dayOfMonth); if (d > today && live(r, d) && !markOf(r.id, m)) next = d; }
    const ended = !!r.endDay && r.endDay < today;
    return { id: r.id, title: r.title, amount: r.amount, category: r.category, dayOfMonth: r.dayOfMonth, endDay: r.endDay, startDay: r.startDay, next, ended, thisMonth: markOf(r.id, cur) };
  });
  const monthTotal = Math.round(out.filter(r => !r.ended).reduce((a, r) => a + r.amount, 0) * 100) / 100;
  return { items: out, due: due.sort((a, b) => a.due.localeCompare(b.due)), monthTotal };
}

export async function recurringRoutes(app: FastifyInstance, { db, preHandler }: { db: DB; preHandler: RouteShorthandOptions['preHandler'] }) {
  const body = async (userId: string, today: string, b: Record<string, unknown>) => {
    const title = String(b.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 60), amount = parseAmount(b.amount);
    if (!title) throw bad('Напиши, что за платёж.');
    if (!(amount > 0 && amount < 1e9)) throw bad('Сумма — больше нуля.');
    const dayOfMonth = Math.round(Number(b.dayOfMonth));
    if (!(dayOfMonth >= 1 && dayOfMonth <= 31)) throw bad('День платежа — от 1 до 31.');
    const endDay = b.endDay ? dayParam(b.endDay) : null;
    if (endDay && endDay < today) throw bad('Дата окончания уже прошла.');
    return { title, amount, dayOfMonth, endDay, category: await catKey(db, userId, 'out', b.category) };
  };
  app.get('/recurring', { preHandler }, async req => { const { today } = await userContext(db, uid(req)); return recurringState(db, uid(req), today); });
  app.post('/recurring', { preHandler }, async (req, reply) => {
    const userId = uid(req), { today } = await userContext(db, userId), v = await body(userId, today, (req.body ?? {}) as Record<string, unknown>);
    const [r] = await db.insert(budgetRecurring).values({ userId, ...v, startDay: today }).returning();
    return reply.code(201).send(r);
  });
  app.put('/recurring/:id', { preHandler }, async (req, reply) => {
    const userId = uid(req), { today } = await userContext(db, userId), id = idParam((req.params as { id?: string }).id), v = await body(userId, today, (req.body ?? {}) as Record<string, unknown>);
    const [r] = await db.update(budgetRecurring).set(v).where(and(eq(budgetRecurring.userId, userId), eq(budgetRecurring.id, id))).returning();
    return r ?? notFound(reply);
  });
  // удалить платёж; записанные по нему расходы остаются
  app.delete('/recurring/:id', { preHandler }, async (req, reply) => {
    const r = await db.delete(budgetRecurring).where(and(eq(budgetRecurring.userId, uid(req)), eq(budgetRecurring.id, idParam((req.params as { id?: string }).id)))).returning({ id: budgetRecurring.id });
    return r.length ? { ok: true } : notFound(reply);
  });
  /** «Оплачено»: записать расход (сумму можно поправить) и отметить месяц; «Пропустить» — только отметить */
  const mark = (status: 'paid' | 'skip') => async (req: import('fastify').FastifyRequest, reply: import('fastify').FastifyReply) => {
    const userId = uid(req), b = (req.body ?? {}) as Record<string, unknown>, id = idParam((req.params as { id?: string }).id), { today } = await userContext(db, userId);
    const [r] = await db.select().from(budgetRecurring).where(and(eq(budgetRecurring.userId, userId), eq(budgetRecurring.id, id)));
    if (!r) return notFound(reply);
    const month = typeof b.month === 'string' && /^\d{4}-\d{2}$/.test(b.month) ? b.month : today.slice(0, 7);
    if (month > today.slice(0, 7) || month < prevMonth(prevMonth(today.slice(0, 7)))) throw bad('Этот месяц отметить нельзя.');
    const amount = b.amount === undefined || b.amount === '' ? r.amount : parseAmount(b.amount);
    if (!(amount > 0 && amount < 1e9)) throw bad('Сумма — больше нуля.');
    const day = b.day ? dayParam(b.day) : today, cats = await catsOf(db, userId);
    const res = await db.transaction(async tx => {
      const [m] = await tx.insert(budgetRecurringMarks).values({ recurringId: r.id, month, status }).onConflictDoNothing().returning();
      if (!m) return null;
      if (status === 'skip') return { ok: true, entry: null };
      const [e] = await tx.insert(budgetEntries).values({ userId, day, time: null, kind: 'out', category: r.category, amount, note: r.title.slice(0, 80) }).returning();
      await tx.update(budgetRecurringMarks).set({ entryId: e!.id }).where(and(eq(budgetRecurringMarks.recurringId, r.id), eq(budgetRecurringMarks.month, month)));
      await recordEvent(tx, { userId, module: 'budget', kind: 'money', refId: e!.id, day: e!.day, time: null, title: e!.note || (cats.find(c => c.kind === 'out' && c.key === e!.category)?.name ?? 'Платёж'), value: -e!.amount, unit: 'money' });
      return { ok: true, entry: e };
    });
    return res ?? reply.code(409).send({ error: 'Этот месяц уже отмечен.' });
  };
  app.post('/recurring/:id/pay', { preHandler }, mark('paid'));
  app.post('/recurring/:id/skip', { preHandler }, mark('skip'));
  // снять отметку (ошиблись): расход, если был, удаляется вместе с ней
  app.delete('/recurring/:id/mark/:month', { preHandler }, async (req, reply) => {
    const userId = uid(req), p = req.params as { id?: string; month?: string }, id = idParam(p.id);
    const [r] = await db.select({ id: budgetRecurring.id }).from(budgetRecurring).where(and(eq(budgetRecurring.userId, userId), eq(budgetRecurring.id, id)));
    if (!r) return notFound(reply);
    const [m] = await db.delete(budgetRecurringMarks).where(and(eq(budgetRecurringMarks.recurringId, id), eq(budgetRecurringMarks.month, String(p.month)))).returning();
    if (!m) return notFound(reply);
    if (m.entryId) { await db.delete(budgetEntries).where(and(eq(budgetEntries.userId, userId), eq(budgetEntries.id, m.entryId))); await removeEvents(db, userId, [m.entryId]); }
    return { ok: true };
  });
}
