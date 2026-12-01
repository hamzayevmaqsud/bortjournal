/**
 * Свои категории бюджета: название, значок (эмодзи), цвет, архив. Операции и платежи хранят ключ категории.
 * Новому человеку — набор по умолчанию; «Подобрать» — значок и цвет от ИИ (с согласием и лимитом), без ИИ — по словам.
 */
import { and, asc, count, eq, sql } from 'drizzle-orm';
import type { FastifyInstance, RouteShorthandOptions } from 'fastify';
import { CAT_COLORS, CAT_ICONS, DEFAULT_CATS, guessCat, LEGACY_CATS, tidyCatName, type CatKind } from '@bortjournal/core';
import { ConsentError, takeAi } from '../../core/ai-quota.js';
import { AI, aiEnabled, gemini } from '../../core/gemini.js';
import { bad, HttpError, idParam, notFound, uid } from '../../core/http.js';
import type { DB, Tx } from '../../db/index.js';
import { budgetCategories, budgetEntries, budgetRecurring } from './schema.js';

export type Cat = typeof budgetCategories.$inferSelect;
const OTHER = { icon: '📦', color: '#A19682' };
export const kindOf = (v: unknown): CatKind => v === 'in' ? 'in' : 'out';
export const pubCat = (c: Cat) => ({ id: c.id, kind: c.kind, key: c.key, name: c.name, icon: c.icon, color: c.color, sort: c.sort, archived: !!c.archivedAt });

/**
 * Категории человека есть всегда: нет ни одной — набор по умолчанию; ключи из операций без категории (перенос из старого
 * журнала) — отдельные категории с тем же ключом. full — проверить и ключи операций (после переноса).
 */
export async function ensureCats(db: Tx, userId: string, full = false) {
  const [n] = await db.select({ n: count() }).from(budgetCategories).where(eq(budgetCategories.userId, userId));
  if (!n?.n) {
    const rows = (['out', 'in'] as const).flatMap(kind => DEFAULT_CATS[kind].map((c, i) => ({ userId, kind, ...c, sort: i })));
    await db.insert(budgetCategories).values(rows).onConflictDoNothing();
  } else if (!full) return;
  const used = await db.selectDistinct({ kind: budgetEntries.kind, key: budgetEntries.category }).from(budgetEntries)
    .where(and(eq(budgetEntries.userId, userId), sql`not exists (select 1 from ${budgetCategories} c where c.user_id = ${budgetEntries.userId} and c.kind = ${budgetEntries.kind} and c.key = ${budgetEntries.category})`));
  if (used.length) await db.insert(budgetCategories).values(used.map(u => {
    const l = u.kind === 'out' ? LEGACY_CATS[u.key] : undefined;
    return { userId, kind: u.kind, key: u.key, name: l?.name ?? (tidyCatName(u.key) || u.key), icon: l?.icon ?? OTHER.icon, color: l?.color ?? OTHER.color, sort: 100 };
  })).onConflictDoNothing();
}

/** для помощника ввода: категории человека без архивных — «потратил на продукты» попадёт в его «Продукты» */
export async function catHints(db: Tx, userId: string) {
  return { categories: (await catsOf(db, userId)).filter(c => !c.archivedAt).map(c => ({ key: c.key, name: c.name, kind: c.kind as 'in' | 'out' })) };
}
export async function catsOf(db: Tx, userId: string) {
  await ensureCats(db, userId);
  return db.select().from(budgetCategories).where(eq(budgetCategories.userId, userId)).orderBy(asc(budgetCategories.sort), asc(budgetCategories.createdAt));
}
/** ключ категории для записи: есть у человека — он, иначе «Другое» (его создаём, если удалили из набора) */
export async function catKey(db: Tx, userId: string, kind: CatKind, key: unknown) {
  const all = await catsOf(db, userId), k = String(key ?? '');
  if (all.some(c => c.kind === kind && c.key === k)) return k;
  if (!all.some(c => c.kind === kind && c.key === 'other')) await db.insert(budgetCategories).values({ userId, kind, key: 'other', name: 'Другое', ...OTHER, sort: 99 }).onConflictDoNothing();
  return 'other';
}

const iconOf = (v: unknown) => CAT_ICONS.includes(String(v)) ? String(v) : null;
const colorOf = (v: unknown) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toUpperCase() : null;
const newKey = () => `c${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 6)}`;

const SCHEMA = { type: 'OBJECT', properties: { name: { type: 'STRING' }, icon: { type: 'STRING', enum: CAT_ICONS }, color: { type: 'STRING', enum: CAT_COLORS } }, required: ['name', 'icon', 'color'] };
/** значок и цвет по названию: сначала ИИ (если есть ключ, согласие и лимит), иначе — по словам */
export async function suggestCat(db: Tx, userId: string, name: string, kind: CatKind) {
  const clean = tidyCatName(name), local = () => ({ name: clean, ...(guessCat(clean) ?? (kind === 'in' ? { icon: '💰', color: '#2E6B57' } : OTHER)), source: 'local' as const });
  if (!clean) throw bad('Напиши название категории.');
  if (!aiEnabled()) return local();
  try { await takeAi(db, userId, 'category'); } catch (e) { if (e instanceof ConsentError || (e instanceof HttpError && e.status === 429)) return { ...local(), note: e.message }; throw e; }
  try {
    const out = await gemini([{ text: `Категория ${kind === 'in' ? 'доходов' : 'расходов'} в личном бюджете: «${clean}».
Подбери один значок из списка: ${CAT_ICONS.join(' ')}
и цвет из списка: ${CAT_COLORS.join(', ')} (по смыслу: еда — тёплые, транспорт — сине-зелёные, здоровье — зелёный, долги — тёмно-красный).
name — то же название, но аккуратно: исправь опечатки, с заглавной, коротко (до 30 знаков), по-русски, без эмодзи.` }], SCHEMA, AI.quick);
    const icon = iconOf(out?.icon), color = colorOf(out?.color);
    if (!icon || !color) return local();
    return { name: tidyCatName(out?.name) || clean, icon, color, source: 'ai' as const };
  } catch { return local(); }
}

export async function categoryRoutes(app: FastifyInstance, { db, preHandler }: { db: DB; preHandler: RouteShorthandOptions['preHandler'] }) {
  app.get('/categories', { preHandler }, async req => {
    const all = (await catsOf(db, uid(req))).map(pubCat);
    return { out: all.filter(c => c.kind === 'out'), in: all.filter(c => c.kind === 'in'), icons: CAT_ICONS, colors: CAT_COLORS };
  });
  app.post('/categories/suggest', { preHandler }, async req => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    return suggestCat(db, uid(req), String(b.name ?? ''), kindOf(b.kind));
  });
  // сравнение без регистра — в JS: в базе с сортировкой C lower() не трогает кириллицу
  const sameName = async (userId: string, kind: string, name: string, except?: string) => {
    const r = await db.select({ id: budgetCategories.id, name: budgetCategories.name }).from(budgetCategories)
      .where(and(eq(budgetCategories.userId, userId), eq(budgetCategories.kind, kind), sql`${budgetCategories.archivedAt} is null`));
    const low = name.toLocaleLowerCase('ru');
    return r.some(x => x.id !== except && x.name.toLocaleLowerCase('ru') === low);
  };
  app.post('/categories', { preHandler }, async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>, userId = uid(req), kind = kindOf(b.kind), name = tidyCatName(b.name);
    if (!name) throw bad('Напиши название категории.');
    const all = await catsOf(db, userId);
    if (all.filter(c => c.kind === kind && !c.archivedAt).length >= 40) throw bad('Категорий уже 40 — убери лишние в архив.');
    if (await sameName(userId, kind, name)) throw bad('Такая категория уже есть.');
    const g = guessCat(name) ?? OTHER;
    const [c] = await db.insert(budgetCategories).values({ userId, kind, key: newKey(), name, icon: iconOf(b.icon) ?? g.icon, color: colorOf(b.color) ?? g.color, sort: all.reduce((a, x) => Math.max(a, x.sort), 0) + 1 }).returning();
    return reply.code(201).send(pubCat(c!));
  });
  app.put('/categories/:id', { preHandler }, async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>, userId = uid(req), id = idParam((req.params as { id?: string }).id);
    const [c] = await db.select().from(budgetCategories).where(and(eq(budgetCategories.userId, userId), eq(budgetCategories.id, id)));
    if (!c) return notFound(reply);
    const set: Partial<Cat> = {};
    if (b.name !== undefined) { const name = tidyCatName(b.name); if (!name) throw bad('Напиши название категории.'); if (await sameName(userId, c.kind, name, c.id)) throw bad('Такая категория уже есть.'); set.name = name; }
    if (b.icon !== undefined) set.icon = iconOf(b.icon) ?? c.icon;
    if (b.color !== undefined) set.color = colorOf(b.color) ?? c.color;
    if (b.sort !== undefined && Number.isFinite(Number(b.sort))) set.sort = Math.round(Number(b.sort));
    if (b.archived !== undefined) { if (c.key === 'other' && b.archived) throw bad('«Другое» нужна всегда — её нельзя убрать.'); set.archivedAt = b.archived ? new Date() : null; }
    if (!Object.keys(set).length) return pubCat(c);
    const [r] = await db.update(budgetCategories).set(set).where(eq(budgetCategories.id, c.id)).returning();
    return pubCat(r!);
  });
  // удалить можно только пустую категорию; с операциями — в архив
  app.delete('/categories/:id', { preHandler }, async (req, reply) => {
    const userId = uid(req), id = idParam((req.params as { id?: string }).id);
    const [c] = await db.select().from(budgetCategories).where(and(eq(budgetCategories.userId, userId), eq(budgetCategories.id, id)));
    if (!c) return notFound(reply);
    if (c.key === 'other') throw bad('«Другое» нужна всегда — её нельзя удалить.');
    const [e] = await db.select({ n: count() }).from(budgetEntries).where(and(eq(budgetEntries.userId, userId), eq(budgetEntries.kind, c.kind), eq(budgetEntries.category, c.key)));
    const [r] = c.kind === 'out' ? await db.select({ n: count() }).from(budgetRecurring).where(and(eq(budgetRecurring.userId, userId), eq(budgetRecurring.category, c.key))) : [{ n: 0 }];
    if (e!.n || r!.n) return reply.code(409).send({ error: 'В категории есть записи — её можно убрать в архив.' });
    await db.delete(budgetCategories).where(eq(budgetCategories.id, c.id));
    return { ok: true };
  });
}
