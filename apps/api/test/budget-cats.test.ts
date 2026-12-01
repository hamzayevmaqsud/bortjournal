/**
 * Бюджет: свои категории (набор по умолчанию, создание, правка, архив, удаление пустой), подсказка значка (ИИ и без него),
 * перенос старых ключей категорий миграцией, ежемесячные платежи («к оплате», оплачено, пропуск), траты дня на «Сегодня».
 */
import fs from 'node:fs';
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, dueDay, guessCat, localNow } from '@bortjournal/core';
import { eq } from 'drizzle-orm';
import { hashPassword } from '../src/core/auth.js';
import { grant, grantFree } from '../src/core/entitlements.js';
import * as s from '../src/schema.js';
import { buildApp } from '../src/server.js';
import { freshDb } from './db.js';

let conn: Awaited<ReturnType<typeof freshDb>>, app: Awaited<ReturnType<typeof buildApp>>, cookie = '', userId = '', ai: http.Server, aiReply: unknown = {}, aiCalls = 0;
const H = { host: 'localhost' }, today = localNow(240).day;
const req = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) => app.inject({ method, url, payload: payload as any, headers: { ...H, cookie } });

beforeAll(async () => {
  ai = http.createServer((r, res) => { r.resume(); r.on('end', () => { aiCalls++; res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(aiReply) }] } }] })); }); });
  await new Promise<void>(ok => ai.listen(0, '127.0.0.1', ok));
  Object.assign(process.env, { GEMINI_API_KEY: 'test-key', GEMINI_BASE_URL: `http://127.0.0.1:${(ai.address() as { port: number }).port}` });
  conn = await freshDb();
  const [u] = await conn.db.insert(s.users).values({ username: 'cats', passwordHash: await hashPassword('secret12'), tzOffset: 240 }).returning();
  userId = u!.id;
  await grantFree(conn.db, userId); await grant(conn.db, userId, 'pro', 'free');
  app = await buildApp({ db: conn.db, serveWeb: false });
  cookie = String((await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { username: 'cats', password: 'secret12' } })).headers['set-cookie']).split(';')[0]!;
}, 60000);
afterAll(async () => { await app?.close(); await conn?.pool.end(); ai?.close(); delete process.env.GEMINI_API_KEY; delete process.env.GEMINI_BASE_URL; });

describe('категории', () => {
  it('новому — набор по умолчанию со значками и цветами', async () => {
    const c = (await req('GET', '/api/budget/categories')).json();
    expect(c.out.map((x: any) => x.name)).toEqual(['Продукты', 'Кафе', 'Транспорт', 'Дом', 'Здоровье', 'Одежда', 'Развлечения', 'Подарки', 'Связь', 'Другое']);
    expect(c.out[0]).toMatchObject({ key: 'food', icon: '🛒', archived: false });
    expect(c.in.some((x: any) => x.key === 'salary')).toBe(true);
    expect(c.icons.length).toBeGreaterThan(20);
  });
  it('создать, переименовать, архив, удалить пустую; с записями — только в архив', async () => {
    const r = await req('POST', '/api/budget/categories', { kind: 'out', name: '  коммуналка ', icon: '💡', color: '#B5891E' });
    expect(r.statusCode).toBe(201);
    const c = r.json();
    expect(c).toMatchObject({ name: 'Коммуналка', icon: '💡', color: '#B5891E', kind: 'out' });
    expect((await req('POST', '/api/budget/categories', { kind: 'out', name: 'КОММУНАЛКА' })).statusCode).toBe(400);
    // значок не из набора — подбирается по названию
    expect((await req('POST', '/api/budget/categories', { kind: 'out', name: 'Такси', icon: '<b>' })).json().icon).toBe('🚕');
    expect((await req('PUT', `/api/budget/categories/${c.id}`, { name: 'ЖКХ', color: '#2f3b4f' })).json()).toMatchObject({ name: 'ЖКХ', color: '#2F3B4F', icon: '💡' });
    // трата с новой категорией; неизвестная категория → «Другое»
    expect((await req('POST', '/api/budget/entries', { day: today, kind: 'out', category: c.key, amount: 50 })).json().category).toBe(c.key);
    expect((await req('POST', '/api/budget/entries', { day: today, kind: 'out', category: 'nope', amount: 5 })).json().category).toBe('other');
    expect((await req('DELETE', `/api/budget/categories/${c.id}`)).statusCode).toBe(409);
    expect((await req('PUT', `/api/budget/categories/${c.id}`, { archived: true })).json().archived).toBe(true);
    // архивная подписывает старые записи и принимается при правке
    expect((await req('POST', '/api/budget/entries', { day: today, kind: 'out', category: c.key, amount: 1 })).json().category).toBe(c.key);
    const other = (await req('GET', '/api/budget/categories')).json().out.find((x: any) => x.key === 'other');
    expect((await req('PUT', `/api/budget/categories/${other.id}`, { archived: true })).statusCode).toBe(400);
    const empty = (await req('POST', '/api/budget/categories', { kind: 'in', name: 'Кэшбэк' })).json();
    expect(empty.icon).toBe('💰');
    expect((await req('DELETE', `/api/budget/categories/${empty.id}`)).statusCode).toBe(200);
  });
  it('обзор: «Куда уходят деньги» — по своим категориям', async () => {
    await req('PUT', '/api/budget/settings', { amount: 3000, startDay: 1, currency: '₼' });
    const o = (await req('GET', '/api/budget/overview')).json();
    expect(o.byCat.find((x: any) => x.name === 'ЖКХ')).toMatchObject({ sum: 51, icon: '💡' });
    expect(o.categories.length).toBeGreaterThan(10);
  });
  it('подсказка: ИИ с согласием, без согласия — по словам и без обращения к ИИ', async () => {
    aiCalls = 0;
    const local = (await req('POST', '/api/budget/categories/suggest', { name: 'бензин', kind: 'out' })).json();
    expect(local).toMatchObject({ name: 'Бензин', icon: '⛽', source: 'local' });
    expect(aiCalls).toBe(0);
    await conn.db.insert(s.profiles).values({ userId, settings: { aiConsent: true } }).onConflictDoUpdate({ target: s.profiles.userId, set: { settings: { aiConsent: true } } });
    aiReply = { name: 'Абонемент в зал', icon: '🏋️', color: '#3C5B38' };
    expect((await req('POST', '/api/budget/categories/suggest', { name: 'абонимент в зал' })).json()).toEqual({ name: 'Абонемент в зал', icon: '🏋️', color: '#3C5B38', source: 'ai' });
    // ИИ ответил не из набора — подсказка по словам
    aiReply = { name: 'x', icon: '🦄', color: 'red' };
    expect((await req('POST', '/api/budget/categories/suggest', { name: 'Аптека' })).json()).toMatchObject({ icon: '💊', source: 'local' });
    expect(aiCalls).toBe(2);
    expect(guessCat('Домен и хостинг')?.icon).toBe('🌐');
    expect(guessCat('Дом')?.icon).toBe('🏠');
  });
});

describe('ежемесячные платежи', () => {
  it('к оплате в свой день, оплачено одним касанием, пропуск, сумма в месяц', async () => {
    const cats = (await req('GET', '/api/budget/categories')).json();
    const home = cats.out.find((x: any) => x.key === 'home').key;
    const dom = +today.slice(8, 10);
    // платёж сегодня и платёж через несколько дней (или в начале следующего месяца)
    const a = (await req('POST', '/api/budget/recurring', { title: 'Аренда', amount: '500', category: home, dayOfMonth: dom })).json();
    const later = dom >= 28 ? 1 : dom + 1;
    const b = (await req('POST', '/api/budget/recurring', { title: 'Интернет', amount: 20, category: 'nope', dayOfMonth: later })).json();
    expect(b.category).toBe('other');
    expect((await req('POST', '/api/budget/recurring', { title: 'x', amount: 1, dayOfMonth: 32 })).statusCode).toBe(400);
    expect((await req('POST', '/api/budget/recurring', { title: 'x', amount: 1, dayOfMonth: 3, endDay: addDays(today, -1) })).statusCode).toBe(400);
    let st = (await req('GET', '/api/budget/recurring')).json();
    expect(st.monthTotal).toBe(520);
    expect(st.due.map((d: any) => d.title)).toEqual(['Аренда']);
    expect(st.items.find((x: any) => x.id === b.id).next).toBe(later > dom ? dueDay(today.slice(0, 7), later) : dueDay(addDays(`${today.slice(0, 7)}-28`, 7).slice(0, 7), later));
    // в обзоре тоже
    expect((await req('GET', '/api/budget/overview')).json().recurring.due).toHaveLength(1);
    const spent0 = (await req('GET', '/api/budget/overview')).json().today;
    const p = await req('POST', `/api/budget/recurring/${a.id}/pay`, { month: today.slice(0, 7), amount: '510' });
    expect(p.statusCode).toBe(200);
    expect(p.json().entry).toMatchObject({ amount: 510, category: home, note: 'Аренда', day: today });
    expect((await req('POST', `/api/budget/recurring/${a.id}/pay`, { month: today.slice(0, 7) })).statusCode).toBe(409);
    expect((await req('GET', '/api/budget/overview')).json().today).toBe(spent0 + 510);
    st = (await req('GET', '/api/budget/recurring')).json();
    expect(st.due).toHaveLength(0);
    expect(st.items.find((x: any) => x.id === a.id).thisMonth).toBe('paid');
    // снять отметку — расход удаляется
    expect((await req('DELETE', `/api/budget/recurring/${a.id}/mark/${today.slice(0, 7)}`)).statusCode).toBe(200);
    expect((await req('GET', '/api/budget/overview')).json().today).toBe(spent0);
    expect((await req('POST', `/api/budget/recurring/${a.id}/skip`, { month: today.slice(0, 7) })).json()).toMatchObject({ ok: true, entry: null });
    expect((await req('GET', '/api/budget/recurring')).json().due).toHaveLength(0);
    // будущий месяц не отметить; чужой платёж — 404
    expect((await req('POST', `/api/budget/recurring/${b.id}/pay`, { month: '2999-01' })).statusCode).toBe(400);
    expect((await req('POST', '/api/budget/recurring/00000000-0000-0000-0000-000000000000/pay', {})).statusCode).toBe(404);
    expect((await req('PUT', `/api/budget/recurring/${b.id}`, { title: 'Интернет', amount: 25, category: home, dayOfMonth: later })).json().amount).toBe(25);
    expect((await req('DELETE', `/api/budget/recurring/${b.id}`)).statusCode).toBe(200);
    expect((await req('GET', '/api/budget/recurring')).json().monthTotal).toBe(500);
  });
  it('платёж, заведённый после своего дня, в этом месяце не просит оплаты', async () => {
    const dom = +today.slice(8, 10);
    if (dom === 1) return;
    const r = (await req('POST', '/api/budget/recurring', { title: 'Подписка', amount: 5, dayOfMonth: dom - 1 })).json();
    expect((await req('GET', '/api/budget/recurring')).json().due.some((d: any) => d.id === r.id)).toBe(false);
  });
});

describe('«Сегодня»: траты дня', () => {
  it('spentToday — с бюджетом и без него', async () => {
    const t = (await req('GET', '/api/today')).json();
    expect(t.parts.budget).toMatchObject({ configured: true, currency: '₼' });
    expect(t.parts.budget.spentToday).toBe((await req('GET', '/api/budget/overview')).json().today);
    await conn.db.delete(s.budgets).where(eq(s.budgets.userId, userId));
    const t2 = (await req('GET', '/api/today')).json();
    expect(t2.parts.budget.configured).toBe(false);
    expect(t2.parts.budget.spentToday).toBe(t.parts.budget.spentToday);
    expect(typeof t2.parts.budget.currency).toBe('string');
  });
});

describe('миграция категорий', () => {
  it('ключи старых операций становятся категориями, операции не меняются', async () => {
    const [u] = await conn.db.insert(s.users).values({ username: 'old', passwordHash: 'x', tzOffset: 0 }).returning();
    await conn.db.insert(s.budgetEntries).values([
      { userId: u!.id, day: today, kind: 'out', category: 'shop', amount: 10 },
      { userId: u!.id, day: today, kind: 'out', category: 'pets', amount: 3 },
      { userId: u!.id, day: today, kind: 'in', category: 'salary', amount: 100 }
    ]);
    const sql = fs.readFileSync(new URL('../drizzle/0021_budget_categories.sql', import.meta.url), 'utf8');
    const inserts = sql.split('--> statement-breakpoint').map(x => x.trim()).filter(x => /^(--[^\n]*\n)*\s*(WITH|INSERT)/.test(x));
    expect(inserts).toHaveLength(2);
    for (const q of inserts) { await conn.pool.query(q); await conn.pool.query(q); } // повтор не задваивает
    const cats = await conn.db.select().from(s.budgetCategories).where(eq(s.budgetCategories.userId, u!.id));
    const by = (k: string, kind = 'out') => cats.find(c => c.key === k && c.kind === kind);
    expect(by('shop')).toMatchObject({ name: 'Покупки', icon: '🛍️' });
    expect(by('pets')).toMatchObject({ name: 'pets', icon: '📦' });
    expect(by('food')?.name).toBe('Продукты');
    expect(by('salary', 'in')?.name).toBe('Зарплата');
    expect(cats.filter(c => c.kind === 'out')).toHaveLength(12);
    // у пользователя без бюджета миграция ничего не создаёт — набор появится при первом открытии
    expect((await conn.db.select().from(s.budgetCategories)).every(c => c.userId === u!.id || c.userId === userId)).toBe(true);
  });
});
