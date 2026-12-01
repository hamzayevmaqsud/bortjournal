/**
 * Учёт обращений к ИИ, чтобы расходы на Gemini не вышли из-под контроля. Перед первым обращением нужно согласие:
 * фото и тексты уходят в Google Gemini (это написано в политике конфиденциальности).
 *
 * Лимиты — за местный день (сервер складывает записи за этот день):
 * 1. На человека по видам — DEFAULTS, перекрываются AI_LIMIT_<ВИД>. Помощник (assist) — 60 в день: команда «Скажи — Lumi
 *    запишет», голос в поле и «✨ Проверить». Фоновая проверка поля ИИ не зовёт вовсе (core/assist.ts).
 * 2. Общий потолок сервера — AI_DAILY_CAP (2000 обращений в день на всех).
 * 3. Своя доля вида в общем потолке — SHARE, перекрывается AI_SHARE_<ВИД> (в процентах): помощник — не больше 30% потолка
 *    (600 из 2000), вопросы и шпаргалки — по 15%: один вид не выест день остальным.
 * 4. Запас под фото еды — AI_FOOD_RESERVE (25%): все виды, кроме food, вместе — не больше 75% потолка. Даже если помощник,
 *    вопросы и советы выбрали всё своё, распознаванию еды остаётся четверть дня.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { localNow } from '@bortjournal/core';
import type { DB, Tx } from '../db/index.js';
import { requireUser } from './auth.js';
import { aiEnabled } from './gemini.js';
import { HttpError } from './http.js';
import { aiUsage, profiles, users } from './schema.js';

export const AI_KINDS = { food: 'распознаваний еды', questions: 'наборов вопросов', capture: 'голосовых записей', cheatsheet: 'шпаргалок', tip: 'советов дня', category: 'подсказок категорий', assist: 'разборов помощника' } as const;
export type AiKind = keyof typeof AI_KINDS;
const DEFAULTS: Record<AiKind, number> = { food: 15, questions: 5, capture: 60, cheatsheet: 5, tip: 6, category: 30, assist: 60 };
/** доля вида в общем дневном потолке, % (нет в списке — без своей доли, только общий запас под еду) */
const SHARE: Partial<Record<AiKind, number>> = { assist: 30, questions: 15, cheatsheet: 15 };
export const limitOf = (k: AiKind) => { const v = Number(process.env[`AI_LIMIT_${k.toUpperCase()}`]); return Number.isFinite(v) && v > 0 ? v : DEFAULTS[k]; };
const envNum = (name: string, def: number, max = Infinity) => { const v = Number(process.env[name]); return Number.isFinite(v) && v > 0 && v <= max ? v : def; };
const serverCap = () => envNum('AI_DAILY_CAP', 2000);
/** сколько обращений этого вида на весь сервер в день */
export const shareOf = (k: AiKind) => { const p = envNum(`AI_SHARE_${k.toUpperCase()}`, SHARE[k] ?? 100, 100); return Math.floor(serverCap() * p / 100); };
/** сколько остаётся всем видам, кроме еды: остальное — запас под фото еды */
export const nonFoodCap = () => Math.floor(serverCap() * (100 - envNum('AI_FOOD_RESERVE', 25, 100)) / 100);

/** нужно согласие на ИИ — клиент покажет экран согласия */
export class ConsentError extends HttpError { constructor() { super(428, 'Сначала разреши ИИ-помощника: фото и тексты для разбора уходят в Google Gemini.'); } }

async function dayOf(db: Tx, userId: string) { const [u] = await db.select({ tz: users.tzOffset }).from(users).where(eq(users.id, userId)); return localNow(u?.tz ?? 0).day; }

/** взять одно обращение к ИИ: проверить согласие, лимит человека и общий потолок; иначе — понятная ошибка */
export async function takeAi(db: Tx, userId: string, kind: AiKind) {
  const [p] = await db.select({ s: profiles.settings }).from(profiles).where(eq(profiles.userId, userId));
  if (!(p?.s as Record<string, unknown> | undefined)?.aiConsent) throw new ConsentError();
  const day = await dayOf(db, userId);
  const [all] = await db.select({ n: sql<number>`coalesce(sum(${aiUsage.count}), 0)::int`, food: sql<number>`coalesce(sum(${aiUsage.count}) filter (where ${aiUsage.kind} = 'food'), 0)::int`,
    own: sql<number>`coalesce(sum(${aiUsage.count}) filter (where ${aiUsage.kind} = ${kind}), 0)::int` }).from(aiUsage).where(eq(aiUsage.day, day));
  const total = all?.n ?? 0, own = all?.own ?? 0, notFood = total - (all?.food ?? 0);
  const busy = new HttpError(429, 'ИИ на сегодня перегружен — попробуй завтра или запиши вручную.');
  if (total >= serverCap() || own >= shareOf(kind)) throw busy;
  if (kind !== 'food' && notFood >= nonFoodCap()) throw busy; // запас под фото еды
  const [row] = await db.insert(aiUsage).values({ userId, day, kind, count: 1 })
    .onConflictDoUpdate({ target: [aiUsage.userId, aiUsage.day, aiUsage.kind], set: { count: sql`${aiUsage.count} + 1` } }).returning({ n: aiUsage.count });
  if (row!.n > limitOf(kind)) {
    await db.update(aiUsage).set({ count: sql`${aiUsage.count} - 1` }).where(and(eq(aiUsage.userId, userId), eq(aiUsage.day, day), eq(aiUsage.kind, kind)));
    throw new HttpError(429, `На сегодня лимит ${AI_KINDS[kind]} исчерпан (${limitOf(kind)} в день). Завтра — снова.`);
  }
  return { left: limitOf(kind) - row!.n };
}

export async function aiQuotaRoutes(app: FastifyInstance, { db }: { db: DB }) {
  // есть ли на сервере ключ ИИ: без него клиент прячет микрофоны и «✨ Проверить», фото еды — недоступно, текст — по справочнику
  app.get('/api/ai/status', { preHandler: requireUser }, async () => ({ enabled: aiEnabled() }));
  app.get('/api/ai/quota', { preHandler: requireUser }, async req => {
    const day = await dayOf(db, req.userId!);
    const rows = await db.select().from(aiUsage).where(and(eq(aiUsage.userId, req.userId!), eq(aiUsage.day, day)));
    const [p] = await db.select({ s: profiles.settings }).from(profiles).where(eq(profiles.userId, req.userId!));
    return { enabled: aiEnabled(), consent: !!(p?.s as Record<string, unknown> | undefined)?.aiConsent, kinds: Object.fromEntries((Object.keys(AI_KINDS) as AiKind[]).map(k => { const used = rows.find(r => r.kind === k)?.count ?? 0; return [k, { used, limit: limitOf(k), left: Math.max(0, limitOf(k) - used) }]; })) };
  });
}
