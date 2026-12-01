/** Учёба: время во вкладке копится само (tick), минуты дня — большее из вписанного вручную и времени во вкладке */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, localNow } from '@bortjournal/core';
import { hashPassword } from '../src/core/auth.js';
import { grant, grantFree } from '../src/core/entitlements.js';
import * as s from '../src/schema.js';
import { buildApp } from '../src/server.js';
import { freshDb } from './db.js';

let conn: Awaited<ReturnType<typeof freshDb>>, app: Awaited<ReturnType<typeof buildApp>>, cookie = '';
const H = { host: 'localhost' }, today = localNow(240).day;
const req = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}) => app.inject({ method, url, payload: payload as any, headers: { ...H, cookie, ...headers } });
const todayMin = async () => (await req('GET', '/api/today')).json().parts.study.minutes as number;

beforeAll(async () => {
  conn = await freshDb();
  const [u] = await conn.db.insert(s.users).values({ username: 'ticker', passwordHash: await hashPassword('secret12'), tzOffset: 240 }).returning();
  await grantFree(conn.db, u!.id); await grant(conn.db, u!.id, 'pro', 'free');
  app = await buildApp({ db: conn.db, serveWeb: false });
  cookie = String((await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { username: 'ticker', password: 'secret12' } })).headers['set-cookie']).split(';')[0]!;
}, 60000);
afterAll(async () => { await app?.close(); await conn?.pool.end(); });

describe('время во вкладке «Учёба»', () => {
  it('копится по минутам; повтор с тем же ключом не задваивает', async () => {
    expect(await todayMin()).toBe(0);
    expect((await req('POST', '/api/study/time/tick', { day: today, minutes: 1 })).json()).toMatchObject({ ok: true, tab: 1 });
    expect((await req('POST', '/api/study/time/tick', { day: today, minutes: 2 }, { 'idempotency-key': 'tick-1' })).json().tab).toBe(3);
    expect((await req('POST', '/api/study/time/tick', { day: today, minutes: 2 }, { 'idempotency-key': 'tick-1' })).json().tab).toBe(3);
    expect(await todayMin()).toBe(3);
    const o = (await req('GET', '/api/study/overview')).json();
    expect(o.tabToday).toBe(3);
    expect(o.days.at(-1).minutes).toBe(3);
  });
  it('проверка: минуты 1–60, день — не старше двух дней', async () => {
    expect((await req('POST', '/api/study/time/tick', { day: today, minutes: 0 })).statusCode).toBe(400);
    expect((await req('POST', '/api/study/time/tick', { day: today, minutes: 61 })).statusCode).toBe(400);
    expect((await req('POST', '/api/study/time/tick', { day: addDays(today, -5), minutes: 5 })).statusCode).toBe(400);
    // вчерашнее из очереди без сети — во вчерашний день
    expect((await req('POST', '/api/study/time/tick', { day: addDays(today, -1), minutes: 4 })).json()).toMatchObject({ day: addDays(today, -1), tab: 4 });
    expect((await req('GET', `/api/today?day=${addDays(today, -1)}`)).json().parts.study.minutes).toBe(4);
  });
  it('вписанное вручную и время во вкладке не складываются: берётся большее', async () => {
    await req('POST', '/api/study/sessions', { day: today, topic: 'Алгоритмы', minutes: 2 });
    expect(await todayMin()).toBe(3); // во вкладке 3 > вручную 2
    await req('PUT', '/api/study/time', { key: 'note-1', day: today, minutes: 20 });
    expect(await todayMin()).toBe(22); // вручную 22 > во вкладке 3
    const st = (await req('GET', '/api/study/stats?days=7')).json();
    expect(st.perDay.at(-1).minutes).toBe(22);
    expect(st.perDay.at(-2).minutes).toBe(4);
  });
});
