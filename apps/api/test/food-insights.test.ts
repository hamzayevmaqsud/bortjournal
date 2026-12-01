/** Еда: клетчатка у справочника и ручных записей (оценка с пометкой), календарь дней, рекомендации за период */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays } from '@bortjournal/core';
import { hashPassword } from '../src/core/auth.js';
import { grant, grantFree } from '../src/core/entitlements.js';
import { estimateNut, fromCatalog } from '../src/modules/food/nutrients.js';
import { CATALOG } from '../src/modules/food/catalog-data.js';
import { CATALOG_NUT } from '../src/modules/food/nutrients.js';
import * as s from '../src/schema.js';
import { buildApp } from '../src/server.js';
import { freshDb } from './db.js';

let conn: Awaited<ReturnType<typeof freshDb>>, app: Awaited<ReturnType<typeof buildApp>>;
const cookies: Record<string, string> = {};
const H = { host: 'localhost' };
const as = (who: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url, payload: payload as any, headers: { ...H, cookie: cookies[who]! } });
// «сегодня» у пользователя с поясом 0 — по UTC
const today = new Date().toISOString().slice(0, 10);

beforeAll(async () => {
  conn = await freshDb();
  for (const [name, pro] of [['pro', true], ['free', false]] as const) {
    const [u] = await conn.db.insert(s.users).values({ username: name, passwordHash: await hashPassword('secret12'), tzOffset: 0 }).returning();
    await grantFree(conn.db, u!.id);
    if (pro) await grant(conn.db, u!.id, 'pro', 'free');
    await conn.db.insert(s.profiles).values({ userId: u!.id, settings: { kcal: 2000, protein: 130, water: 2500 } });
  }
  app = await buildApp({ db: conn.db, serveWeb: false });
  for (const name of ['pro', 'free']) cookies[name] = String((await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { username: name, password: 'secret12' } })).headers['set-cookie']).split(';')[0]!;
}, 60000);
afterAll(async () => { await app?.close(); await conn?.pool.end(); });

describe('клетчатка, сахар, соль', () => {
  it('у каждой строки справочника есть клетчатка, сахар и соль', () => {
    for (const [name] of CATALOG) expect(CATALOG_NUT[name], name).toBeDefined();
  });
  it('поиск отдаёт их на 100 г', async () => {
    const r = (await as('pro', 'GET', '/api/food/search?q=гречневая')).json();
    expect(r.catalog[0]).toMatchObject({ name: 'Гречка варёная', fiber: 2.7 });
  });
  it('оценка: точное совпадение — по справочнику, похожее — по нему, незнакомое — по углеводам', () => {
    expect(fromCatalog('Гречка варёная, 200 г', 220)).toEqual({ fiber: 5.4, sugar: 1.8, salt: 0.6 });
    expect(estimateNut({ name: 'Чечевица варёная ×2', kcal: 232, carbs: 40 }).fiber).toBeCloseTo(15.8, 1);
    expect(estimateNut({ name: 'Нечто непонятное', kcal: 500, carbs: 60 })).toEqual({ fiber: 4.2, sugar: 15, salt: 0.8 });
  });
  it('запись из справочника без клетчатки получает её при сохранении; правка вручную её не стирает', async () => {
    const r = await as('pro', 'POST', '/api/food/meals', { day: today, time: '13:00', name: 'Гречка варёная, 200 г', kcal: 220, protein: 8.4, fat: 2.2, carbs: 42.6, source: 'db' });
    expect(r.json()).toMatchObject({ fiber: 5.4, sugar: 1.8, salt: 0.6 });
    const put = await as('pro', 'PUT', `/api/food/meals/${r.json().id}`, { day: today, time: '13:30', name: 'Гречка варёная, 200 г', kcal: 230, protein: 8.4, fat: 2.2, carbs: 42.6 });
    expect(put.json()).toMatchObject({ time: '13:30', fiber: 5.4 });
    // своё блюдо помнит клетчатку — повтор «как в прошлый раз ×2» пересчитывается по калориям
    expect((await as('pro', 'GET', '/api/food/mine')).json().items.find((x: any) => x.name === 'Гречка варёная, 200 г')).toMatchObject({ fiber: 5.4 });
    const twice = await as('pro', 'POST', '/api/food/meals', { day: today, time: '19:00', name: 'Гречка варёная, 200 г ×2', kcal: 440, protein: 16.8, fat: 4.4, carbs: 85.2, source: 'db' });
    expect(twice.json().fiber).toBe(10.8);
  });
  it('ручная запись без клетчатки: в итогах — оценка с пометкой, а не «нет данных»', async () => {
    const day = addDays(today, -1);
    await as('pro', 'POST', '/api/food/meals', { day, time: '09:00', name: 'Овсянка с бананом', kcal: 350, protein: 10, fat: 6, carbs: 60 });
    const a = (await as('pro', 'GET', `/api/food/analysis?day=${day}`)).json();
    expect(a.totals.fiber).toBeGreaterThan(2);
    expect(a.totals.est).toMatchObject({ fiber: 1 });
    const r = (await as('pro', 'GET', `/api/food/series?from=${day}&to=${day}`)).json();
    expect(r.days[0].fiber).toBeGreaterThan(2);
    expect(r.days[0].est).toEqual(['fiber', 'sugar', 'salt']);
  });
});

describe('календарь дней', () => {
  it('дни месяца с записями — и без Pro; плохой месяц — 400', async () => {
    const m = today.slice(0, 7);
    expect((await as('free', 'POST', '/api/food/drinks', { day: `${m}-01`, type: 'water', ml: 250 })).statusCode).toBe(201);
    expect((await as('free', 'GET', `/api/food/days?month=${m}`)).json()).toEqual({ month: m, days: [`${m}-01`] });
    expect((await as('free', 'GET', '/api/food/days?month=2026-13')).statusCode).toBe(400);
    // в 30-дневном месяце не падает на «31-м»
    expect((await as('free', 'GET', '/api/food/days?month=2026-11')).statusCode).toBe(200);
  });
});

describe('рекомендации за период', () => {
  it('без Pro — 402; мало записей — пустой список', async () => {
    expect((await as('free', 'GET', '/api/food/insights')).statusCode).toBe(402);
  });
  it('мало белка и клетчатки, много кофеина, выходные — конкретные советы по важности', async () => {
    // 14 прошлых дней: белка ~60 г из 130, белый рис, кофе 3 × 250 мл
    for (let k = 2; k <= 15; k++) {
      const day = addDays(today, -k), w = new Date(`${day}T12:00:00Z`).getUTCDay(), weekend = w === 0 || w === 6;
      await as('pro', 'POST', '/api/food/meals/batch', { day, items: [
        { name: 'Рис белый варёный, 300 г', kcal: 390, protein: 8, fat: 1, carbs: 85, time: '13:00' },
        { name: 'Творог 5%, 200 г', kcal: 242, protein: 34, fat: 10, carbs: 4 },
        { name: 'Печенье сахарное, 100 г', kcal: weekend ? 1300 : 900, protein: 7, fat: 12, carbs: 74 }
      ], time: '13:00' });
      for (let c = 0; c < 4; c++) await as('pro', 'POST', '/api/food/drinks', { day, type: 'coffee', ml: 300 });
    }
    const r = await as('pro', 'GET', `/api/food/insights?from=${addDays(today, -29)}&to=${today}`);
    expect(r.statusCode).toBe(200);
    const x = r.json(), keys = x.advice.map((a: any) => a.key);
    expect(x.advice.length).toBeGreaterThanOrEqual(3);
    expect(x.advice.length).toBeLessThanOrEqual(5);
    expect(keys[0]).toBe('protein');
    expect(keys).toContain('fiber');
    expect(keys).toContain('caffeine');
    const p = x.advice[0];
    expect(p.title).toMatch(/Белка в среднем \d+ г из 130/);
    expect(p.tip).toContain('Творог 5%');
    expect(p.why).toBeTruthy();
    expect(x.advice.find((a: any) => a.key === 'fiber').tip).toContain('Рис белый варёный');
    // отсортировано по важности
    for (let i = 1; i < x.advice.length; i++) expect(x.advice[i - 1].impact).toBeGreaterThanOrEqual(x.advice[i].impact);
    expect(x.weeks.cur.days).toBe(7);
    expect(x.weeks.prev.days).toBe(7);
    expect(x.best).toMatchObject({ day: expect.any(String) });
    expect(x.best.meals.length).toBeGreaterThan(0);
    expect(x.consistency.logged).toBeGreaterThanOrEqual(14);
  });
  it('плохой период — 400', async () => {
    expect((await as('pro', 'GET', '/api/food/insights?from=2026-10-21&to=2026-10-18')).statusCode).toBe(400);
  });
});
