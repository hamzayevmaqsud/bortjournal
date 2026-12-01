/**
 * «Планы-газета»: привычки по дням недели (серия не рвётся в дни вне расписания), описание, длительность и фото;
 * длительность задач и повторов, описание повтора в каждой задаче; заметки-стикеры с «действует до» и архивом;
 * важные даты (каждый год, ближайшая первой, напоминание в сам день).
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, localNow, nextYearly, weekday } from '@bortjournal/core';
import { hashPassword } from '../src/core/auth.js';
import { grant, grantFree } from '../src/core/entitlements.js';
import * as s from '../src/schema.js';
import { buildApp } from '../src/server.js';
import { plansRemind } from '../src/modules/plans/service.js';
import { freshDb } from './db.js';

let conn: Awaited<ReturnType<typeof freshDb>>, app: Awaited<ReturnType<typeof buildApp>>;
const H = { host: 'localhost' }, TZ = 240, today = localNow(TZ).day;
const cookies: Record<string, string> = {}, ids: Record<string, string> = {};
const as = (u: string) => (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) => app.inject({ method, url, payload: payload as any, headers: { ...H, cookie: cookies[u]! } });
const photos = path.join(os.tmpdir(), `lumi-habit-photos-${process.pid}`);

beforeAll(async () => {
  process.env.HABIT_PHOTOS_DIR = photos;
  conn = await freshDb();
  for (const name of ['paper', 'stranger']) {
    const [u] = await conn.db.insert(s.users).values({ username: name, passwordHash: await hashPassword('secret12'), tzOffset: TZ }).returning();
    ids[name] = u!.id; await grantFree(conn.db, u!.id); await grant(conn.db, u!.id, 'pro', 'free');
  }
  app = await buildApp({ db: conn.db, serveWeb: false });
  for (const name of ['paper', 'stranger']) cookies[name] = String((await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { username: name, password: 'secret12' } })).headers['set-cookie']).split(';')[0]!;
}, 60000);
afterAll(async () => { await app?.close(); await conn?.pool.end(); await fs.rm(photos, { recursive: true, force: true }); });

describe('привычки по дням недели', () => {
  const r = (...a: Parameters<ReturnType<typeof as>>) => as('paper')(...a);
  it('описание, дни, начало и длительность сохраняются; все 7 дней — «каждый день»', async () => {
    const a = await r('POST', '/api/habits', { title: 'Бассейн', note: '  Дорожка 3  ', days: [weekday(today), weekday(today), (weekday(today) + 3) % 7], minutes: 45, color: 'water', icon: 'ic:drop' });
    expect(a.statusCode).toBe(201);
    expect(a.json()).toMatchObject({ title: 'Бассейн', note: 'Дорожка 3', minutes: 45, planned: true, icon: 'ic:drop', photo: null });
    expect(a.json().days).toEqual([weekday(today), (weekday(today) + 3) % 7].sort());
    const all = (await r('POST', '/api/habits', { title: 'Вода', days: [0, 1, 2, 3, 4, 5, 6] })).json();
    expect(all.days).toBeNull();
    for (const bad of [{ days: [] }, { days: [7] }, { minutes: 0 }, { minutes: 2000 }, { startOn: '2026-13-01' }, { note: 'x'.repeat(501) }])
      expect((await r('POST', '/api/habits', { title: 'Плохая', ...bad })).statusCode).toBe(400);
    const e = await r('PUT', `/api/habits/${all.id}`, { minutes: 5, note: '' });
    expect(e.json()).toMatchObject({ minutes: 5, note: null, days: null });
  });

  it('вне расписания: planned = false, а серия через такие дни не рвётся', async () => {
    const list = (await r('GET', '/api/habits')).json().items;
    const h = list.find((x: any) => x.title === 'Бассейн');
    // вчера — не день бассейна (если только вчера не попадает на второй день недели)
    const off = [1, 2, 4, 5, 6].map(k => addDays(today, -k)).find(d => !h.days.includes(weekday(d)))!;
    expect((await r('GET', `/api/habits?day=${off}`)).json().items.find((x: any) => x.id === h.id).planned).toBe(false);
    await r('PUT', `/api/habits/${h.id}/check`, { day: addDays(today, -7), done: true });
    const c = (await r('PUT', `/api/habits/${h.id}/check`, { done: true })).json();
    // если в эти 7 дней был ещё день по расписанию (+3), серия честно прервалась; иначе 2
    const mid = Array.from({ length: 6 }, (_, k) => addDays(today, -1 - k)).some(d => h.days.includes(weekday(d)));
    expect(c.streak).toBe(mid ? 1 : 2);
    // ежедневная привычка: пропуск рвёт серию как раньше
    const w = list.find((x: any) => x.title === 'Вода');
    await r('PUT', `/api/habits/${w.id}/check`, { day: addDays(today, -2), done: true });
    expect((await r('PUT', `/api/habits/${w.id}/check`, { done: true })).json().streak).toBe(1);
  });

  it('привычка с началом в будущем: в днях до начала её нет, серия не уходит в прошлое', async () => {
    const h = (await r('POST', '/api/habits', { title: 'Бег', startOn: addDays(today, 2) })).json();
    expect(h).toMatchObject({ planned: false, streak: 0, startOn: addDays(today, 2) });
    expect((await r('GET', `/api/habits?day=${addDays(today, 2)}`)).json().items.find((x: any) => x.id === h.id).planned).toBe(true);
  });

  it('своё фото: только JPEG, чужому не видно, новое заменяет старое, можно убрать', async () => {
    const h = (await r('GET', '/api/habits')).json().items[0];
    expect((await r('POST', `/api/habits/${h.id}/photo`, { image: Buffer.from('not a jpeg'.repeat(20)).toString('base64') })).statusCode).toBe(400);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7)]).toString('base64');
    const up = await r('POST', `/api/habits/${h.id}/photo`, { image: jpeg });
    expect(up.statusCode).toBe(200);
    expect(up.json().photo).toMatch(new RegExp(`^/api/habits/${h.id}/photo\\?v=\\d+$`));
    const got = await r('GET', `/api/habits/${h.id}/photo`);
    expect(got.statusCode).toBe(200); expect(got.headers['content-type']).toBe('image/jpeg');
    expect((await as('stranger')('GET', `/api/habits/${h.id}/photo`)).statusCode).toBe(404);
    expect((await as('stranger')('POST', `/api/habits/${h.id}/photo`, { image: jpeg })).statusCode).toBe(404);
    expect((await r('DELETE', `/api/habits/${h.id}/photo`)).json().ok).toBe(true);
    expect((await r('GET', `/api/habits/${h.id}/photo`)).statusCode).toBe(404);
    expect((await fs.readdir(path.join(photos, 'u', ids.paper!)))).toEqual([]);
  });
});

describe('задачи: длительность и описание повтора', () => {
  const r = (...a: Parameters<ReturnType<typeof as>>) => as('paper')(...a);
  it('длительность у задачи и у повтора; неверная — 400', async () => {
    const t = (await r('POST', '/api/plans/tasks', { title: 'Созвон', day: today, time: '10:00', minutes: 90 })).json();
    expect(t.minutes).toBe(90);
    expect((await r('POST', '/api/plans/tasks', { title: 'Плохо', minutes: -5 })).statusCode).toBe(400);
    expect((await r('PUT', `/api/plans/tasks/${t.id}`, { title: 'Созвон', day: today, time: '10:00', minutes: null })).json().minutes).toBeNull();
  });
  it('описание повтора видно в каждой задаче серии, даже созданной до правки описания', async () => {
    const sr = (await r('POST', '/api/plans/series', { title: 'Зарядка', time: '07:00', minutes: 20, note: 'Комплекс А', rule: { kind: 'daily' } })).json();
    const items = (await r('GET', `/api/plans/tasks?from=${today}&to=${addDays(today, 3)}`)).json().items.filter((t: any) => t.seriesId === sr.id);
    expect(items.length).toBe(4);
    expect(items.every((t: any) => t.note === 'Комплекс А' && t.minutes === 20)).toBe(true);
    // задачи, у которых своей заметки нет (как у старых повторов), берут описание серии
    await conn.db.update(s.tasks).set({ note: null });
    const again = (await r('GET', `/api/plans/tasks?from=${today}&to=${addDays(today, 3)}`)).json().items.filter((t: any) => t.seriesId === sr.id);
    expect(again.every((t: any) => t.note === 'Комплекс А')).toBe(true);
  });
});

describe('заметки-стикеры', () => {
  const r = (...a: Parameters<ReturnType<typeof as>>) => as('paper')(...a);
  it('переходят изо дня в день до «действует до», потом — в архиве', async () => {
    const a = (await r('POST', '/api/plans/notes', { text: 'Позвонить маме', until: addDays(today, 2), color: 'pink' })).json();
    expect(a).toMatchObject({ day: today, until: addDays(today, 2), color: 'pink' });
    const b = (await r('POST', '/api/plans/notes', { text: 'Пароль от Wi-Fi на холодильнике' })).json();
    expect((await r('POST', '/api/plans/notes', { text: 'x', until: addDays(today, -1) })).statusCode).toBe(400);
    expect((await r('POST', '/api/plans/notes', { text: 'x', color: 'violet' })).statusCode).toBe(400);
    const on = async (d: string) => (await r('GET', `/api/plans/notes?day=${d}`)).json().items.map((n: any) => n.text).sort();
    expect(await on(today)).toEqual(['Позвонить маме', 'Пароль от Wi-Fi на холодильнике'].sort());
    expect(await on(addDays(today, 2))).toEqual(['Позвонить маме', 'Пароль от Wi-Fi на холодильнике'].sort());
    expect(await on(addDays(today, 3))).toEqual(['Пароль от Wi-Fi на холодильнике']);
    expect(await on(addDays(today, -1))).toEqual([]); // до дня заметки её не было
    // сделанная — уходит из дня в архив, не удаляется
    await r('PUT', `/api/plans/notes/${b.id}`, { done: true });
    expect(await on(today)).toEqual(['Позвонить маме']);
    expect((await r('GET', '/api/plans/notes?archive=1')).json().items.map((n: any) => n.id)).toEqual([b.id]);
    // срок сдвинули в прошлое — тоже архив
    await conn.db.update(s.notes).set({ day: addDays(today, -5), until: addDays(today, -1) }).where((await import('drizzle-orm')).eq(s.notes.id, a.id));
    expect((await r('GET', '/api/plans/notes?archive=1')).json().items.map((n: any) => n.id).sort()).toEqual([a.id, b.id].sort());
    // без параметров — все, как раньше
    expect((await r('GET', '/api/plans/notes')).json().items.length).toBe(2);
    expect((await r('PUT', `/api/plans/notes/${a.id}`, { until: null, color: 'blue' })).json()).toMatchObject({ until: null, color: 'blue' });
  });
});

describe('важные даты', () => {
  const r = (...a: Parameters<ReturnType<typeof as>>) => as('paper')(...a);
  it('каждый год: ближайшая — первой, «исполнится N», проверка ввода, чужие не видны', async () => {
    const t = new Date(today + 'T12:00:00Z'), tm = t.getUTCMonth() + 1, td = t.getUTCDate();
    const soon = addDays(today, 5), sm = +soon.slice(5, 7), sd = +soon.slice(8, 10);
    const a = await r('POST', '/api/plans/dates', { title: 'День рождения дочки', month: sm, day: sd, year: 2019 });
    expect(a.statusCode).toBe(201);
    expect(a.json()).toMatchObject({ next: soon, daysLeft: 5, years: +soon.slice(0, 4) - 2019 });
    await r('POST', '/api/plans/dates', { title: 'Годовщина', month: tm, day: td });
    const past = addDays(today, -3);
    await r('POST', '/api/plans/dates', { title: 'Прошла', month: +past.slice(5, 7), day: +past.slice(8, 10) });
    const l = (await r('GET', '/api/plans/dates')).json();
    expect(l.items.map((x: any) => x.title)).toEqual(['Годовщина', 'День рождения дочки', 'Прошла']);
    expect(l.items[0]).toMatchObject({ daysLeft: 0, next: today, years: null });
    expect(l.items[2].next).toBe(nextYearly(+past.slice(5, 7), +past.slice(8, 10), today));
    for (const bad of [{ title: '', month: 1, day: 1 }, { title: 'x', month: 13, day: 1 }, { title: 'x', month: 4, day: 31 }, { title: 'x', month: 1, day: 1, year: 1500 }])
      expect((await r('POST', '/api/plans/dates', bad)).statusCode).toBe(400);
    expect((await r('POST', '/api/plans/dates', { title: 'Високосный', month: 2, day: 29 })).statusCode).toBe(201);
    expect((await as('stranger')('GET', '/api/plans/dates')).json().items).toEqual([]);
    expect((await as('stranger')('DELETE', `/api/plans/dates/${a.json().id}`)).statusCode).toBe(404);
    const e = await r('PUT', `/api/plans/dates/${a.json().id}`, { title: 'ДР Маши', month: sm, day: sd, year: null });
    expect(e.json()).toMatchObject({ title: 'ДР Маши', years: null });
  });
  it('в сам день — напоминание утром, раз в год', async () => {
    const now = { ...localNow(TZ), minutes: 9 * 60 + 5 };
    const list = await plansRemind({ db: conn.db, userId: ids.paper!, day: today, now, settings: {}, min: now.minutes } as any);
    const d = list.filter(n => n.key.startsWith('date:'));
    expect(d.map(n => n.title)).toEqual(['Сегодня: Годовщина']);
    expect(d[0]).toMatchObject({ kind: 'tasks', at: 540, url: '/#plans' });
  });
  it('удаление; 29 февраля в невисокосный год — 28-го', async () => {
    expect(nextYearly(2, 29, '2027-01-10')).toBe('2027-02-28');
    expect(nextYearly(2, 29, '2028-01-10')).toBe('2028-02-29');
    expect(nextYearly(1, 5, '2026-12-01')).toBe('2027-01-05');
    const l = (await as('paper')('GET', '/api/plans/dates')).json().items;
    expect((await as('paper')('DELETE', `/api/plans/dates/${l[0].id}`)).json().ok).toBe(true);
    expect((await as('paper')('GET', '/api/plans/dates')).json().items.length).toBe(l.length - 1);
  });
});
