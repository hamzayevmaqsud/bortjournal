/** Активация (записи в ≥3 разных днях из первых 7) и когорты по неделям: активировались → вернулись D7/D30 → Pro */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays } from '@bortjournal/core';
import { activationCohorts } from '../src/core/admin.js';
import { hashPassword } from '../src/core/auth.js';
import { grant, grantFree } from '../src/core/entitlements.js';
import * as s from '../src/schema.js';
import { buildApp } from '../src/server.js';
import { freshDb } from './db.js';

let conn: Awaited<ReturnType<typeof freshDb>>;
// «сегодня» — среда; когорта A — регистрация в понедельник 5 недель назад, B — в понедельник 2 недели назад, C — вчера
const TODAY = '2026-11-25', A = addDays(TODAY, -37), B = addDays(TODAY, -9), C = addDays(TODAY, -1);
const ids: Record<string, string> = {};

async function user(name: string, d0: string) {
  const [u] = await conn.db.insert(s.users).values({ username: name, passwordHash: await hashPassword('secret12'), createdAt: new Date(`${d0}T09:00:00Z`) }).returning();
  await grantFree(conn.db, u!.id); ids[name] = u!.id;
  return u!.id;
}
const steps = (id: string, ...days: string[]) => conn.db.insert(s.bodyDays).values(days.map(day => ({ userId: id, day, steps: 5000 })));
const visit = (id: string, ...days: string[]) => conn.db.insert(s.userVisits).values(days.map(day => ({ userId: id, day })));

beforeAll(async () => {
  conn = await freshDb();
  // A1: записи в 3 дня из первых 7 (шаги, привычка, настроение) → активирован; вернулся на 8-й и 31-й день; купил Pro
  const a1 = await user('a1', A);
  await steps(a1, A);
  const [h] = await conn.db.insert(s.habits).values({ userId: a1, title: 'Вода' }).returning();
  await conn.db.insert(s.habitChecks).values({ habitId: h!.id, userId: a1, day: addDays(A, 2) });
  await conn.db.insert(s.dayJournal).values({ userId: a1, day: addDays(A, 6), mood: 4 });
  await visit(a1, addDays(A, 8), addDays(A, 31));
  await grant(conn.db, a1, 'pro', 'web');
  // A2: 3 записи, но третья — на 8-й день (вне окна), и две в один день → не активирован; на 7-й день вернулся, на 30-й — нет
  const a2 = await user('a2', A);
  await steps(a2, A, addDays(A, 7));
  await conn.db.insert(s.dayJournal).values({ userId: a2, day: A, note: 'начало' });
  await visit(a2, addDays(A, 7));
  // B1: активирован, D30 ещё рано считать
  const b1 = await user('b1', B);
  await steps(b1, B, addDays(B, 1), addDays(B, 3));
  // C1: зарегистрировался вчера, уже 2 дня с записями — окно не закрыто
  const c1 = await user('c1', C);
  await steps(c1, C, TODAY);
  // демо в когорты не попадает
  await conn.db.insert(s.users).values({ username: 'demo-x', createdAt: new Date(`${B}T09:00:00Z`), demoUntil: new Date(Date.now() + 864e5) });
}, 60000);
afterAll(async () => { await conn?.pool.end(); });

describe('активация и когорты', () => {
  it('по неделям регистрации: активация, D7, D30, Pro', async () => {
    const c = await activationCohorts(conn.db, { today: TODAY });
    expect(c.map(r => r.week)).toEqual(['2026-11-23', '2026-11-16', '2026-10-19']);
    const [wc, wb, wa] = c;
    expect(wa).toEqual({ week: '2026-10-19', signups: 2, activated: 1, activatedOf: 2, activatedDone: 1, d7: 2, d7of: 2, d30: 1, d30of: 2, pro: 1 });
    expect(wb).toMatchObject({ signups: 1, activated: 1, activatedOf: 1, activatedDone: 1, d7: 0, d7of: 1, d30: 0, d30of: 0, pro: 0 });
    expect(wc).toMatchObject({ signups: 1, activated: 0, activatedOf: 0, d7of: 0 });
    // на день позже C1 добирает третий день — активирован, но его окно ещё идёт
    await steps(ids.c1!, addDays(TODAY, 1));
    expect((await activationCohorts(conn.db, { today: addDays(TODAY, 1) }))[0]).toMatchObject({ activated: 1, activatedOf: 0, activatedDone: 0 });
    // окно недель: только последние weeks недель
    expect((await activationCohorts(conn.db, { today: TODAY, weeks: 2 })).map(r => r.week)).toEqual(['2026-11-23', '2026-11-16']);
  });

  it('в админке: шаг «Активировались» в воронке и таблица когорт', async () => {
    process.env.ADMIN_USERS = 'a1';
    const app = await buildApp({ db: conn.db, serveWeb: false });
    try {
      const H = { host: 'localhost' };
      const cookie = String((await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { username: 'a1', password: 'secret12' } })).headers['set-cookie']).split(';')[0]!;
      const o = (await app.inject({ method: 'GET', url: '/api/admin/overview', headers: { ...H, cookie } })).json();
      // настоящее «сегодня» админки позже TODAY: A1 и B1 точно активированы и их окна закрыты
      const f = o.funnel.find((x: any) => x.key === 'activated');
      expect(f.n).toBeGreaterThanOrEqual(2);
      expect(f.n).toBeLessThanOrEqual(f.of);
      expect(o.cohorts.length).toBeGreaterThanOrEqual(3);
      expect(o.cohorts.every((r: any) => typeof r.week === 'string' && r.signups >= 1)).toBe(true);
    } finally { delete process.env.ADMIN_USERS; await app.close(); }
  });
});
