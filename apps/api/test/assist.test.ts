/**
 * Помощник ввода POST /api/assist: несколько записей из одной фразы, проверка ответа ИИ (мусор и чужое отбрасываются),
 * привычка и категория — свои, согласие и лимит, проверка поля (review) без окна согласия, без ключа ИИ — локальный разбор.
 * ИИ — локальный сервер с заранее заданным ответом.
 */
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, localNow } from '@bortjournal/core';
import { eq } from 'drizzle-orm';
import { hashPassword } from '../src/core/auth.js';
import { grantFree } from '../src/core/entitlements.js';
import * as s from '../src/schema.js';
import { buildApp } from '../src/server.js';
import { freshDb } from './db.js';

let conn: Awaited<ReturnType<typeof freshDb>>, app: Awaited<ReturnType<typeof buildApp>>, ai: http.Server, cookie = '', userId = '';
let reply: unknown = {}, lastPrompt = '', lastAudio = false, calls = 0, status = 200;
const H = { host: 'localhost' }, TZ = 240, today = localNow(TZ).day;
const req = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url, payload: payload as any, headers: { ...H, cookie } });
const assist = (body: object) => req('POST', '/api/assist', body);

beforeAll(async () => {
  ai = http.createServer((r, res) => { let b = ''; r.on('data', c => b += c); r.on('end', () => {
    calls++; const parts = JSON.parse(b).contents[0].parts; lastPrompt = parts.find((p: any) => p.text).text; lastAudio = !!parts[0].inline_data;
    if (status !== 200) { res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'boom' } })); return; }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(reply) }] } }] })); }); });
  await new Promise<void>(ok => ai.listen(0, '127.0.0.1', ok));
  Object.assign(process.env, { GEMINI_API_KEY: 'test-key', GEMINI_BASE_URL: `http://127.0.0.1:${(ai.address() as { port: number }).port}`, GEMINI_RETRY_MS: '0' });
  conn = await freshDb();
  const [u] = await conn.db.insert(s.users).values({ username: 'assist', passwordHash: await hashPassword('secret12'), tzOffset: TZ }).returning();
  userId = u!.id; await grantFree(conn.db, userId);
  await conn.db.insert(s.profiles).values({ userId, heightCm: 180, settings: {} });
  app = await buildApp({ db: conn.db, serveWeb: false });
  cookie = String((await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { username: 'assist', password: 'secret12' } })).headers['set-cookie']).split(';')[0]!;
  await req('POST', '/api/habits', { title: 'Медитация' });
  await req('GET', '/api/budget/categories');
}, 60000);
afterAll(async () => { await app?.close(); await conn?.pool.end(); ai?.close(); delete process.env.GEMINI_API_KEY; delete process.env.GEMINI_BASE_URL; delete process.env.GEMINI_RETRY_MS; });

describe('/api/assist', () => {
  it('без входа — 401; пусто — 400; без согласия — 428 (клиент покажет окно согласия), ИИ не зовётся', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/assist', headers: H, payload: { text: 'x' } })).statusCode).toBe(401);
    expect((await assist({ text: '  ' })).statusCode).toBe(400);
    const r = await assist({ text: 'выпил стакан воды' });
    expect(r.statusCode).toBe(428); expect(calls).toBe(0);
  });
  it('проверка поля без согласия — тихо локально: список покупок, без 428', async () => {
    const r = await assist({ mode: 'review', context: 'task', text: '1. Салфетки; 2. Кофе; 3. Лук ? Картофель ?' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ via: 'local', suggestions: [{ kind: 'list', title: 'Список покупок', items: ['Салфетки', 'Кофе', 'Лук', 'Картофель'] }] });
    expect(calls).toBe(0);
    expect((await req('PUT', '/api/profile/settings', { aiConsent: true })).statusCode).toBe(200);
  });
  it('одна фраза — несколько записей; ИИ знает «сейчас», привычки и категории; чужое и мусор отбрасываются', async () => {
    reply = { heard: 'На обед курица с рисом, выпил два стакана воды и кофе, прошёл 8000 шагов, вешу 77 и 3, отметь медитацию, потратил 1200 на продукты', actions: [
      { type: 'meal', slot: 'lunch', items: [{ name: 'Куриное филе гриль', grams: 150, kcal: 248, protein: 46.5, fat: 5.4, carbs: 0 }, { name: 'Рис отварной', grams: 150, kcal: 195, protein: 4, fat: 0.5, carbs: 42, fiber: 99999 }] },
      { type: 'drink', drink: 'water', ml: 500 }, { type: 'drink', drink: 'coffee', ml: 250 },
      { type: 'steps', steps: 8000 }, { type: 'weight', kg: 77.3 },
      { type: 'habitCheck', habit: 'медитацию' }, { type: 'expense', amount: 1200, flow: 'out', category: 'food' },
      { type: 'weight', kg: 9000 }, { type: 'drink', drink: 'water', ml: -5 }, { type: 'meal', items: [] }, { type: 'hack', title: 'x' }, 'мусор', null
    ] };
    const r = await assist({ text: 'на обед …', day: today });
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.via).toBe('ai');
    expect(b.actions.map((a: any) => a.type)).toEqual(['meal', 'drink', 'drink', 'steps', 'weight', 'habitCheck', 'expense']);
    expect(b.actions[0]).toMatchObject({ slot: 'lunch', day: today, items: [{ name: 'Куриное филе гриль', grams: 150, kcal: 248 }, { name: 'Рис отварной', fiber: 200 }] });
    expect(b.actions[0].items[0].confidence).toBeUndefined();
    const habit = (await req('GET', '/api/habits')).json().items[0];
    expect(b.actions[5]).toEqual({ type: 'habitCheck', day: today, habitId: habit.id, title: 'Медитация' });
    expect(b.actions[6]).toMatchObject({ type: 'expense', kind: 'out', amount: 1200, category: 'food', categoryName: 'Продукты' });
    expect(lastPrompt).toContain(today); expect(lastPrompt).toContain('«Медитация»'); expect(lastPrompt).toContain('food — Продукты');
    // помощник сам ничего не пишет — только предлагает
    expect((await req('GET', `/api/food/day?day=${today}`)).json().meals ?? []).toEqual([]);
  });
  it('задача: повтор, подзадачи, неверные даты и время; важная дата; учёба; неизвестная привычка → новая; категория по названию', async () => {
    reply = { heard: 'x', actions: [
      { type: 'task', title: 'здороваться с вахтером', repeat: 'daily', day: '2020-01-01' },
      { type: 'task', title: 'Список покупок', subtasks: ['молоко', 'яйца', '', 'лаваш'], repeat: 'none' },
      { type: 'task', title: 'Врач', day: addDays(today, 3), time: '25:99', minutes: 99999 },
      { type: 'date', title: 'день рождения дочки', month: 10, dayOfMonth: 2 }, { type: 'date', title: 'x', month: 2, dayOfMonth: 31 },
      { type: 'study', topic: 'английский', minutes: 40 },
      { type: 'habitCheck', habit: 'бег по утрам' },
      { type: 'expense', amount: '350,5', category: 'нет такой', note: 'Транспорт: такси' },
      { type: 'note', text: 'Идея: виджет для воды' }
    ] };
    const b = (await assist({ text: 'много всего' })).json();
    expect(b.actions).toEqual([
      { type: 'task', title: 'Здороваться с вахтером', day: null, time: null, minutes: null, note: null, subtasks: [], repeat: { kind: 'daily' } },
      { type: 'task', title: 'Список покупок', day: null, time: null, minutes: null, note: null, subtasks: ['Молоко', 'Яйца', 'Лаваш'], repeat: null },
      { type: 'task', title: 'Врач', day: addDays(today, 3), time: null, minutes: null, note: null, subtasks: [], repeat: null },
      { type: 'date', title: 'День рождения дочки', month: 10, day: 2, year: null },
      { type: 'study', day: today, topic: 'Английский', minutes: 40 },
      { type: 'habit', title: 'Бег по утрам', days: [0, 1, 2, 3, 4, 5, 6], minutes: null, check: true },
      { type: 'expense', day: today, kind: 'out', amount: 350.5, category: 'transport', categoryName: 'Транспорт', note: 'Транспорт: такси' },
      { type: 'note', text: 'Идея: виджет для воды' }
    ]);
  });
  it('голос: аудио уходит в ИИ; dictate — только текст', async () => {
    reply = { heard: 'Выпил стакан воды', actions: [{ type: 'drink', drink: 'water', ml: 250 }] };
    const r = (await assist({ audio: { data: 'A'.repeat(200), mime: 'audio/webm;codecs=opus' } })).json();
    expect(lastAudio).toBe(true); expect(r).toMatchObject({ heard: 'Выпил стакан воды', actions: [{ type: 'drink', ml: 250 }] });
    reply = { heard: 'Купить хлеб' };
    expect((await assist({ mode: 'dictate', audio: { data: 'A'.repeat(200), mime: 'audio/mp4' } })).json()).toEqual({ heard: 'Купить хлеб' });
  });
  it('review: поправка названия и «это скорее заметка» приходят предложениями', async () => {
    reply = { heard: 'купить хлеп', actions: [{ type: 'task', title: 'Купить хлеб' }] };
    expect((await assist({ mode: 'review', context: 'task', text: 'купить хлеп' })).json().suggestions).toEqual([{ kind: 'title', title: 'Купить хлеб' }]);
    reply = { heard: 'x', actions: [{ type: 'note', text: 'Идея: виджет для воды' }] };
    expect((await assist({ mode: 'review', context: 'task', text: 'идея виджет для воды' })).json().suggestions).toEqual([{ kind: 'as', action: { type: 'note', text: 'Идея: виджет для воды' } }]);
  });
  it('ИИ упал — текст разбирается локально, голос — ошибка; пустой ответ ИИ — тоже локально', async () => {
    status = 400;
    const r = (await assist({ text: 'каждый день здороваться с вахтером' })).json();
    expect(r).toMatchObject({ via: 'local', actions: [{ type: 'task', title: 'Здороваться с вахтером', repeat: { kind: 'daily' } }] });
    expect(r.message).toMatch(/без ИИ/);
    expect((await assist({ audio: { data: 'A'.repeat(200), mime: 'audio/mp4' } })).statusCode).toBe(502);
    status = 200; reply = { heard: 'купить молоко, яйца, лаваш', actions: [] };
    expect((await assist({ text: 'купить молоко, яйца, лаваш' })).json().actions[0]).toMatchObject({ type: 'task', subtasks: ['Молоко', 'Яйца', 'Лаваш'] });
  });
  it('лимит: сверх дневного — 429 для команды, тихо локально для проверки поля', async () => {
    await conn.db.update(s.aiUsage).set({ count: 80 }).where(eq(s.aiUsage.userId, userId));
    const before = calls;
    expect((await assist({ text: 'выпил воды' })).statusCode).toBe(429);
    const r = await assist({ mode: 'review', context: 'task', text: 'каждый день здороваться с вахтером' });
    expect(r.statusCode).toBe(200); expect(r.json()).toMatchObject({ via: 'local', suggestions: [{ kind: 'repeat' }] });
    expect(calls).toBe(before);
    expect((await req('GET', '/api/ai/quota')).json().kinds.assist).toMatchObject({ limit: 80, left: 0 });
  });
  it('без ключа ИИ: голос — понятная ошибка, текст — локально', async () => {
    delete process.env.GEMINI_API_KEY;
    const v = await assist({ audio: { data: 'A'.repeat(200), mime: 'audio/mp4' } });
    expect(v.statusCode).toBe(503); expect(v.json().error).toMatch(/нет ключа ИИ/);
    expect((await assist({ text: 'идея: виджет' })).json()).toMatchObject({ via: 'local', actions: [{ type: 'note', text: 'идея: виджет' }] });
    expect((await assist({ text: 'в 18 зал' })).json().actions[0]).toMatchObject({ type: 'task', title: 'Зал', time: '18:00' });
    process.env.GEMINI_API_KEY = 'test-key';
  });
});
